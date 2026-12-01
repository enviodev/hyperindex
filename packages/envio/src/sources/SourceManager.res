type sourceManagerStatus = Idle | WaitingForNewBlock | Querying

// Cumulative per-method request stats for a source, aggregated from the
// requestStat arrays returned by its methods. Rendered into the
// envio_source_request_* and envio_source_response_* metrics.
type requestStatAgg = {
  mutable count: int,
  mutable seconds: float,
  mutable responseBlocks: option<int>,
  mutable emptyResponseCount: int,
}

// Whether a source takes queries lives in the chain's `SourcePool`. A failing
// source is given another try once the recovery timeout passes. A source that
// stopped following its chain isn't: a timeout would hand it queries back every
// time it ran out, for as long as the indexer runs. It is held until its own
// height moves back near the head, which `holdWatch` waits for.
type sourceState = {
  // Its place in the pool.
  index: int,
  source: Source.t,
  feed: HeightFeed.t,
  mutable holdWatch: option<HeightFeed.subscription>,
  requestStats: dict<requestStatAgg>,
}

let recordStatsInto = (
  aggregates: dict<requestStatAgg>,
  requestStats: array<Source.requestStat>,
) => {
  requestStats->Array.forEach(({method, seconds, ?responseBlocks}) => {
    let agg = switch aggregates->Utils.Dict.dangerouslyGetNonOption(method) {
    | Some(agg) => agg
    | None =>
      let agg = {count: 0, seconds: 0., responseBlocks: None, emptyResponseCount: 0}
      aggregates->Dict.set(method, agg)
      agg
    }
    agg.count = agg.count + 1
    agg.seconds = agg.seconds +. seconds
    switch responseBlocks {
    | Some(responseBlocks) =>
      agg.responseBlocks = Some(agg.responseBlocks->Option.getOr(0) + responseBlocks)
      if responseBlocks === 0 {
        agg.emptyResponseCount = agg.emptyResponseCount + 1
      }
    | None => ()
    }
  })
}

let recordRequestStats = (sourceState: sourceState, requestStats: array<Source.requestStat>) =>
  sourceState.requestStats->recordStatsInto(requestStats)

// Flattened (source, method) aggregates for Metrics.renderSourceRequests to
// inline into the /metrics response.
type requestStatSample = {
  sourceName: string,
  chainId: ChainId.t,
  method: string,
  count: int,
  seconds: float,
  responseBlocks: option<int>,
  emptyResponseCount: int,
}

// Encapsulates the fetching logic for a chain's sources.
// with a mutable state for easier reasoning and testing.
type t = {
  sourcesState: array<sourceState>,
  pool: SourcePool.t,
  logger: Logger.t,
  mutable statusStart: Clock.timeRef,
  mutable status: sourceManagerStatus,
  // Cumulative time spent in each status, rendered into the
  // envio_indexing_idle/source_waiting/source_querying_seconds counters.
  mutable idleSeconds: float,
  mutable waitingForNewBlockSeconds: float,
  mutable queryingSeconds: float,
  newBlockStallTimeout: int,
  newBlockStallTimeoutRealtime: int,
  stalledPollingInterval: int,
  reducedPollingInterval: int,
  mutable waitingForNewBlockStateId: option<int>,
  // Dedupes the "waiting for new blocks" trace so it fires once per contiguous
  // wait period instead of on every epoch that re-enters the wait before any
  // new block is found. Reset when blocks are found.
  mutable waitingLogged: bool,
  // Includes requests still out for a state before a rollback.
  mutable requestsInFlight: int,
  recoveryTimeout: float,
  clock: Clock.t,
  driver: QueryDriver.t,
  // The requests of queries running, by the id the driver names them with to
  // a source written in JavaScript.
  queries: Map.t<int, IndexingPlan.fetchRequest>,
  // What a source written in JavaScript threw, by query: rethrown to whoever
  // ran the query.
  thrown: Map.t<int, exn>,
  // Who waits on each query's end.
  ending: Map.t<int, QueryDriver.outcome => unit>,
  mutable nextQuery: int,
  mutable pumping: bool,
  // Tells the loop the chain can take queries again once its rate limits end.
  mutable onRateLimitOver: unit => unit,
  mutable stopped: bool,
}

let getActiveSource = sourceManager =>
  (sourceManager.sourcesState->Array.getUnsafe(sourceManager.pool->SourcePool.active)).source

let capacityOfSourcesWithoutOne = 100

// How many requests the source the chain reads from takes at once.
// Zero while every source the chain could ask waits out a rate limit: a query
// started then would only wait too.
let capacity = (sourceManager, ~isRealtime) =>
  sourceManager.pool->SourcePool.isRateLimited(~isRealtime, ~now=sourceManager.clock.now())
    ? 0
    : (sourceManager->getActiveSource).capacity->Option.getOr(capacityOfSourcesWithoutOne)

let getRequestStatSamples = (sourceManager: t): array<requestStatSample> => {
  let samples = []
  sourceManager.sourcesState->Array.forEach(sourceState => {
    let chainId = sourceState.source.chainId
    sourceState.requestStats->Utils.Dict.forEachWithKey((agg, method) => {
      samples
      ->Array.push({
        sourceName: sourceState.source.name,
        chainId,
        method,
        count: agg.count,
        seconds: agg.seconds,
        responseBlocks: agg.responseBlocks,
        emptyResponseCount: agg.emptyResponseCount,
      })
      ->ignore
    })
  })
  samples
}

// Per-source known heights for envio_source_known_height. Sources with no
// observed height yet are skipped.
type sourceHeightSample = {
  sourceName: string,
  chainId: ChainId.t,
  height: int,
}

let getSourceHeightSamples = (sourceManager: t): array<sourceHeightSample> => {
  let samples = []
  sourceManager.sourcesState->Array.forEach(sourceState => {
    let knownHeight = sourceState.feed->HeightFeed.knownHeight
    if knownHeight > 0 {
      samples->Array.push({
        sourceName: sourceState.source.name,
        chainId: sourceState.source.chainId,
        height: knownHeight,
      })
    }
  })
  samples
}

// Per-source height subscription health for envio_source_height_stream_*.
// Every source a wait has asked for a stream is reported, including one whose
// stream has never come up — that is a stream nothing else would say anything
// about. A source that was never asked is skipped, so a chain that only ever
// polls renders none of it rather than sitting at zero on it.
type heightStreamSample = {
  sourceName: string,
  chainId: ChainId.t,
  stream: HeightFeed.streamSample,
}

let getHeightStreamSamples = (sourceManager: t): array<heightStreamSample> => {
  let samples = []
  sourceManager.sourcesState->Array.forEach(sourceState =>
    switch sourceState.feed->HeightFeed.sample {
    | Some(stream) =>
      samples->Array.push({
        sourceName: sourceState.source.name,
        chainId: sourceState.source.chainId,
        stream,
      })
    | None => ()
    }
  )
  samples
}

// Each accessor adds the in-progress interval of the current status, so a
// scrape during a long idle/wait/query isn't stale until the next transition.
let idleSeconds = (sourceManager: t) =>
  sourceManager.idleSeconds +.
  switch sourceManager.status {
  | Idle => sourceManager.clock->Clock.secondsSince(sourceManager.statusStart)
  | _ => 0.
  }

let waitingForNewBlockSeconds = (sourceManager: t) =>
  sourceManager.waitingForNewBlockSeconds +.
  switch sourceManager.status {
  | WaitingForNewBlock => sourceManager.clock->Clock.secondsSince(sourceManager.statusStart)
  | _ => 0.
  }

let queryingSeconds = (sourceManager: t) =>
  sourceManager.queryingSeconds +.
  switch sourceManager.status {
  | Querying => sourceManager.clock->Clock.secondsSince(sourceManager.statusStart)
  | _ => 0.
  }

// Item requests currently in flight on this chain's sources.

let getRateLimitTimeMs = sourceManager => sourceManager.driver->QueryDriver.rateLimitedMs

let getRateLimitResetInMs = sourceManager =>
  sourceManager.driver->QueryDriver.rateLimitResetsInMs->Nullable.toOption

let onReorg = (sourceManager: t) => {
  sourceManager.sourcesState->Array.forEach(({source}) => {
    switch source.onReorg {
    | Some(cb) => cb()
    | None => ()
    }
  })
}

type sourceRole = Primary | Secondary

// Determines whether a source is Primary or Secondary given the current mode.
// isRealtime=false (backfill): Sync=Primary, Fallback=Secondary, Realtime=ignored (None).
// isRealtime=true with hasRealtime: Realtime=Primary, Sync+Fallback=Secondary.
// isRealtime=true without hasRealtime: Sync=Primary, Fallback=Secondary.
let getSourceRole = (~sourceFor: Source.sourceFor, ~isRealtime, ~hasRealtime) =>
  switch (isRealtime, sourceFor) {
  | (false, Sync) => Some(Primary)
  | (false, Fallback) => Some(Secondary)
  | (false, Realtime) => None
  | (true, Realtime) => Some(Primary)
  | (true, Sync) => hasRealtime ? Some(Secondary) : Some(Primary)
  | (true, Fallback) => Some(Secondary)
  }

let makeGetHeightRetryInterval = (
  ~initialRetryInterval,
  ~backoffMultiplicative,
  ~maxRetryInterval,
) => {
  (~retry: int) => {
    let backoff = if retry === 0 {
      1
    } else {
      retry * backoffMultiplicative
    }
    Pervasives.min(initialRetryInterval * backoff, maxRetryInterval)
  }
}

type timing = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  getHeightRetryInterval?: (~retry: int) => int,
  heightPollTimeout?: int,
  clock?: Clock.t,
}

let make = (~sources: array<Source.t>, ~logger: Logger.t, ~isRealtime, ~timing: timing={}) => {
  let clock = timing.clock->Option.getOr(Clock.real)
  let newBlockStallTimeout = timing.newBlockStallTimeout->Option.getOr(60_000)
  let newBlockStallTimeoutRealtime = timing.newBlockStallTimeoutRealtime->Option.getOr(20_000)
  let stalledPollingInterval = timing.stalledPollingInterval->Option.getOr(5_000)
  let reducedPollingInterval = timing.reducedPollingInterval->Option.getOr(60_000)
  let recoveryTimeout = timing.recoveryTimeout->Option.getOr(60_000.0)
  let getHeightRetryInterval = switch timing.getHeightRetryInterval {
  | Some(getHeightRetryInterval) => getHeightRetryInterval
  | None =>
    makeGetHeightRetryInterval(
      ~initialRetryInterval=1000,
      ~backoffMultiplicative=2,
      ~maxRetryInterval=60_000,
    )
  }
  let pool = SourcePool.make(
    ~sources=sources->Array.map(source => source.sourceFor),
    ~names=sources->Array.map(source => source.name),
    ~recoveryTimeout,
    ~isRealtime,
  )
  let driver = QueryDriver.make(~pool, ~logger, ~sourceCount=sources->Array.length, ~clock)
  clock.watchRustIdle->Option.forEach(watch => watch(() => driver->QueryDriver.isIdle))
  sources->Array.forEachWithIndex((source, index) =>
    switch source.native {
    | Some(native) => driver->QueryDriver.useNativeSource(index, native)
    | None =>
      if source.getBlockHashes->Option.isSome {
        driver->QueryDriver.javascriptSourceReadsHashes(index)
      }
    }
  )
  {
    pool,
    sourcesState: sources->Array.mapWithIndex((source, index) => {
      let requestStats = Dict.make()
      {
        source,
        feed: HeightFeed.make(
          ~source,
          ~logger,
          ~recordRequestStats=stats => requestStats->recordStatsInto(stats),
          ~getHeightRetryInterval,
          ~pollTimeoutMillis=timing.heightPollTimeout->Option.getOr(60_000),
          ~clock,
        ),
        index,
        holdWatch: None,
        requestStats,
      }
    }),
    logger,
    waitingForNewBlockStateId: None,
    waitingLogged: false,
    requestsInFlight: 0,
    newBlockStallTimeout,
    newBlockStallTimeoutRealtime,
    stalledPollingInterval,
    reducedPollingInterval,
    recoveryTimeout,
    clock,
    statusStart: clock->Clock.readTimeRef,
    status: Idle,
    idleSeconds: 0.,
    waitingForNewBlockSeconds: 0.,
    queryingSeconds: 0.,
    driver,
    queries: Map.make(),
    thrown: Map.make(),
    ending: Map.make(),
    nextQuery: 0,
    pumping: false,
    onRateLimitOver: () => (),
    stopped: false,
  }
}

let trackNewStatus = (sourceManager: t, ~newStatus) => {
  let elapsed = sourceManager.clock->Clock.secondsSince(sourceManager.statusStart)
  switch sourceManager.status {
  | Idle => sourceManager.idleSeconds = sourceManager.idleSeconds +. elapsed
  | WaitingForNewBlock =>
    sourceManager.waitingForNewBlockSeconds = sourceManager.waitingForNewBlockSeconds +. elapsed
  | Querying => sourceManager.queryingSeconds = sourceManager.queryingSeconds +. elapsed
  }
  sourceManager.statusStart = sourceManager.clock->Clock.readTimeRef
  sourceManager.status = newStatus
}

// Carries out a chain's share of a fetch tick: runs the requests the plan
// handed out, or waits for a new block.
let dispatch = async (
  sourceManager: t,
  ~knownHeight,
  ~executeQuery,
  ~waitForNewBlock,
  ~onNewBlock,
  ~work: IndexingPlan.chainFetchWork,
  ~stateId,
) =>
  if work.waitForNewBlock {
    switch sourceManager.waitingForNewBlockStateId {
    | Some(waitingStateId) if waitingStateId >= stateId => ()
    | Some(_) // Case for the prev state before a rollback
    | None =>
      sourceManager->trackNewStatus(~newStatus=WaitingForNewBlock)
      sourceManager.waitingForNewBlockStateId = Some(stateId)
      let knownHeight = await waitForNewBlock(~knownHeight)
      switch sourceManager.waitingForNewBlockStateId {
      | Some(waitingStateId) if waitingStateId === stateId => {
          sourceManager->trackNewStatus(~newStatus=Idle)
          sourceManager.waitingForNewBlockStateId = None
          onNewBlock(~knownHeight)
        }
      | Some(_) // Don't reset it if we are waiting for another state
      | None => ()
      }
    }
  } else {
    sourceManager.requestsInFlight = sourceManager.requestsInFlight + work.requests->Array.length
    sourceManager->trackNewStatus(~newStatus=Querying)
    let _ = await work.requests
    ->Array.map(request => {
      let promise = request->executeQuery
      let _ = promise->Promise.thenResolve(_ => {
        sourceManager.requestsInFlight = sourceManager.requestsInFlight - 1
        if sourceManager.requestsInFlight === 0 {
          sourceManager->trackNewStatus(~newStatus=Idle)
        }
      })
      promise
    })
    ->Promise.all
  }

// Stops the held source's height poll.
// Stops the held source's height poll.
let releaseHold = (sourceState: sourceState) =>
  switch sourceState.holdWatch {
  | Some(watch) =>
    watch.unsubscribe()
    sourceState.holdWatch = None
  | None => ()
  }

let isDisabled = (sourceManager: t, sourceState: sourceState) =>
  sourceManager.pool->SourcePool.isDisabled(sourceState.index)

// The head as far as this chain's sources have said.
let highestKnownHeight = (sourceManager: t) =>
  sourceManager.sourcesState->Array.reduce(0, (highest, {feed}) =>
    Pervasives.max(highest, feed->HeightFeed.knownHeight)
  )

// Released once its own height moves and lands within the distance the chain
// counts as near the head. Moving at all shows a source that stopped is
// following its chain again, but one resyncing from far behind would only fail
// the queries at the head it is handed. Polls at the reduced interval: nothing
// waits on the source while it is held, and a source that stopped following its
// chain can stay stopped for weeks. Polls behind its height stream too, through
// every drop and reconnect: a source that stopped following its chain is exactly
// the one whose stream can keep its keep-alives flowing while its heights stop,
// and while the fallback answers every wait, nothing else would ever ask it
// again.
let watchHeldSource = (sourceManager: t, sourceState: sourceState) => {
  let headDistance = Core.getAddon().headDistance()
  let rec watch = () =>
    sourceState.feed->HeightFeed.onHeightAbove(
      ~knownHeight=sourceState.feed->HeightFeed.knownHeight,
      ~interval=() => sourceManager.reducedPollingInterval,
      ~pollsBehindStream=true,
      ~onHeight=height =>
        if sourceManager->highestKnownHeight - height <= headDistance {
          sourceState.holdWatch = None
          sourceManager.pool->SourcePool.release(sourceState.index)
        } else {
          sourceState.holdWatch = Some(watch())
        },
    )

  sourceState.holdWatch = Some(watch())
}

// A query can fail on a source after another one benched it, and nothing would
// ever stop the poll of a hold taken then.
let holdUntilCaughtUp = (sourceManager: t, sourceState: sourceState) =>
  if sourceManager.pool->SourcePool.hold(sourceState.index) {
    sourceManager->watchHeldSource(sourceState)
  }

// Priority: working primaries > working secondaries > all primaries > all
// secondaries.
let getNextSources = (sourceManager: t, ~isRealtime) =>
  sourceManager.pool
  ->SourcePool.nextSources(~isRealtime, ~now=sourceManager.clock.now(), ~excluded=[])
  ->Array.map(index => sourceManager.sourcesState->Array.getUnsafe(index))

// Does what the driver asks of the JavaScript side: answers a source written in
// JavaScript, and keeps the height code and the metrics in step with the pool.
// Runs what the driver has ready and hands its messages out. Called by the pump
// when the driver wakes it, and at once after JavaScript starts a query or
// answers one, so a source written in JavaScript is asked and its answer taken
// in the same turn, as it would be without the driver in between.
let rec runDriver = (sourceManager: t) => {
  let {driver} = sourceManager
  driver->QueryDriver.drive
  driver
  ->QueryDriver.drainMessages
  ->Array.forEach(message => sourceManager->handleDriverMessage(message))
  if driver->QueryDriver.isIdle {
    sourceManager.clock.rustIdle->Option.forEach(rustIdle => rustIdle())
  }
}

and handleDriverMessage = (sourceManager: t, message: QueryDriver.message) => {
  let {driver} = sourceManager
  let sourceStateAt = index => sourceManager.sourcesState->Array.getUnsafe(index)
  let keepThrown = (~id, ~query, exn) => {
    sourceManager.thrown->Map.set(query, exn)
    driver->QueryDriver.answerThrew(id, "The source threw")
    sourceManager->runDriver
  }
  switch message {
  | ItemsWork({id, query, source, ?toBlock, retry, ?reorgableFrom, knownHeight}) =>
    switch sourceManager.queries->Map.get(query) {
    | Some(request) =>
      let call = async () =>
        switch await sourceStateAt(source).source.getItems(
          ~request,
          ~toBlock,
          ~retry,
          ~reorgableFrom,
          ~knownHeight,
        ) {
        | {result, requestStats} =>
          sourceStateAt(source)->recordRequestStats(requestStats)
          switch result {
          | Ok({page, latestFetchedBlockNumber, knownHeight, ?quotaResetsInMs}) =>
            driver->QueryDriver.answerItems(
              id,
              page,
              latestFetchedBlockNumber,
              knownHeight->Nullable.fromOption,
              quotaResetsInMs->Nullable.fromOption,
              [],
            )
          | Error(failure) => driver->QueryDriver.answerFailure(id, false, failure, [])
          }
          sourceManager->runDriver
        | exception exn => keepThrown(~id, ~query, exn)
        }
      call()->Promise.ignore
    | None => driver->QueryDriver.answerThrew(id, "The query is no longer running")
    }
  | HashesWork({id, query, source, blockNumbers}) =>
    switch sourceStateAt(source).source.getBlockHashes {
    | Some(getBlockHashes) =>
      let call = async () =>
        switch await getBlockHashes(blockNumbers) {
        | {result, requestStats} =>
          sourceStateAt(source)->recordRequestStats(requestStats)
          switch result {
          | Ok(page) => driver->QueryDriver.answerHashes(id, page, [])
          | Error(failure) => driver->QueryDriver.answerFailure(id, true, failure, [])
          }
          sourceManager->runDriver
        | exception exn => keepThrown(~id, ~query, exn)
        }
      call()->Promise.ignore
    | None => driver->QueryDriver.answerThrew(id, "The source can't read block hashes")
    }
  | Stats({source, requestStats}) => sourceStateAt(source)->recordRequestStats(requestStats)
  | Held({source}) => sourceManager->watchHeldSource(sourceStateAt(source))
  | Disabled({source}) =>
    let sourceState = sourceStateAt(source)
    sourceState->releaseHold
    sourceState.feed->HeightFeed.stop
  | Reorg({source}) => sourceStateAt(source).source.onReorg->Option.forEach(onReorg => onReorg())
  | RateLimitOver(_) => sourceManager.onRateLimitOver()
  | Done({query, outcome}) =>
    switch sourceManager.ending->Map.get(query) {
    | Some(end) =>
      sourceManager.ending->Map.delete(query)->ignore
      end(outcome)
    | None => ()
    }
  }
}

let startPump = (sourceManager: t) =>
  if !sourceManager.pumping {
    sourceManager.pumping = true
    let {driver} = sourceManager
    let pump = async () =>
      while !sourceManager.stopped {
        await driver->QueryDriver.waitForWork
        sourceManager->runDriver
      }
    pump()->ignore
  }

// Starts a query in the driver and waits for its end.
let runQuery = (sourceManager: t, start) => {
  sourceManager->startPump
  let query = sourceManager.nextQuery
  sourceManager.nextQuery = query + 1
  (
    query,
    Promise.make((resolve, _) => {
      sourceManager.ending->Map.set(query, resolve)
      start(query)
      sourceManager->runDriver
    }),
  )
}

let takeThrown = (sourceManager: t, ~query) => {
  let thrown = sourceManager.thrown->Map.get(query)
  sourceManager.thrown->Map.delete(query)->ignore
  thrown
}

// A rollback or a stop ends the queries still running for an earlier epoch at
// their next attempt.
let abandonQueriesBefore = (sourceManager: t, ~epoch) =>
  sourceManager.driver->QueryDriver.abandonQueriesBefore(epoch)

let stop = (sourceManager: t) => {
  sourceManager.stopped = true
  sourceManager.driver->QueryDriver.abandonQueriesBefore(2147483647)
  sourceManager.driver->QueryDriver.close
}

// Polls for a block height greater than the given block number to ensure a new block is available for indexing.
/*
Resolves at the first height above `knownHeight` that any eligible source
reports. A waiter is registered per source and the first one to fire wins,
cancelling the rest.
*/
let waitForNewBlock = (sourceManager: t, ~knownHeight, ~isRealtime, ~reducedPolling) => {
  let {sourcesState} = sourceManager

  let logger = sourceManager.logger->Logger.withFields({
    "knownHeight": knownHeight,
  })
  if !sourceManager.waitingLogged {
    logger->Logger.trace(
      reducedPolling
        ? `Waiting for new blocks with reduced polling (${(sourceManager.reducedPollingInterval / 1000)
              ->Int.toString}s) until the indexer enters realtime mode.`
        : "Initiating check for new blocks.",
    )
    sourceManager.waitingLogged = true
  }

  let mainSources = sourceManager->getNextSources(~isRealtime)

  // Whether this wait has already run out its stall window. It only changes the
  // cadence the sources poll at and the level the closing line is logged at.
  let stalled = ref(false)

  // Use a much longer stall timeout when reduced polling is active, so a chain
  // deliberately asking rarely doesn't report itself stalled between polls.
  let stallTimeout = if reducedPolling {
    sourceManager.reducedPollingInterval * 2
  } else if isRealtime {
    sourceManager.newBlockStallTimeoutRealtime
  } else {
    sourceManager.newBlockStallTimeout
  }

  Promise.make((resolve, _reject) => {
    // Every waiter this wait holds, on primaries and on any fallback recruited
    // later, so a stall reaches all of them.
    let watched: array<HeightFeed.subscription> = []
    let pokeTimeoutId = ref(None)
    let stallTimeoutId = ref(None)

    // Safe to repeat: unsubscribing twice removes a waiter that is already gone.
    let cleanup = () => {
      watched->Array.forEach(subscription => subscription.unsubscribe())
      watched->Utils.Array.clearInPlace
      sourceManager.clock->Clock.clearRef(pokeTimeoutId)
      sourceManager.clock->Clock.clearRef(stallTimeoutId)
    }

    let settled = ref(false)
    let settle = (answered: sourceState, height) =>
      if !settled.contents {
        settled := true
        // Before anything else: the sources still watching have no reason to
        // keep polling for a height this wait already has.
        cleanup()

        // A source recruited because the wait stalled answered it, so the
        // sources the wait was built on heard nothing for a whole window while
        // the chain moved on. One that ends more than a block behind has stopped
        // following its chain: a single block is too little to tell that from a
        // block it hasn't polled yet, and a source with no height has told us
        // nothing either way.
        if stalled.contents && !(mainSources->Array.includes(answered)) {
          mainSources->Array.forEach(sourceState => {
            let ownHeight = sourceState.feed->HeightFeed.knownHeight
            if ownHeight > 0 && height - ownHeight > 1 {
              sourceManager->holdUntilCaughtUp(sourceState)
            }
          })
        }
        let source = answered.source
        sourceManager.pool->SourcePool.setActive(answered.index)
        // Show a higher level log if we displayed a warning/error after newBlockStallTimeout
        let level = stalled.contents ? #info : #trace
        logger->Logger.logAt(
          level,
          `New blocks successfully found.`,
          ~params={"source": source.name, "newBlockHeight": height},
        )
        sourceManager.waitingLogged = false
        resolve(height)
      }

    // Registering can answer the wait on the spot, from a height the source
    // already knew, so every site has to cope with the wait being over — either
    // before it got here, or because of its own call. Handled once here rather
    // than at each place that registers.
    let watch = (sourceState: sourceState, ~withStream) =>
      if !settled.contents {
        if withStream {
          // Lazy and explicit: a source that can push heights subscribes when a
          // realtime wait starts wanting them, and not before. A stream outlives
          // the wait that asked for it and nothing takes it back off, so only the
          // sources this wait was built on ask for one — a source recruited
          // because another stalled is here to poll, and would otherwise hold a
          // connection open for the life of the process on the strength of one
          // stall.
          sourceState.feed->HeightFeed.enableStream
        }
        let subscription = sourceState.feed->HeightFeed.onHeightAbove(
          ~knownHeight,
          // Read per poll rather than captured, so a wait that goes on to stall
          // slows its own polling down without anything having to restart it.
          ~interval=() =>
            if reducedPolling {
              sourceManager.reducedPollingInterval
            } else if stalled.contents {
              sourceManager.stalledPollingInterval
            } else {
              sourceState.source.pollingInterval
            },
          ~onHeight=height => settle(sourceState, height),
        )
        if settled.contents {
          // This registration is what answered the wait, and the cleanup that ran
          // inside it could not reach a subscription it had not returned yet.
          subscription.unsubscribe()
        } else {
          watched->Array.push(subscription)->ignore
        }
      }

    mainSources->Array.forEach(sourceState => sourceState->watch(~withStream=isRealtime))

    if !settled.contents {
      // Spread across the window, and re-spread on every repeat: every indexer on
      // one provider goes quiet in the same instant that provider does, and
      // putting them all on one schedule is how a quiet chain becomes a stampede.
      // Re-armed because distrusting a stream is a one-shot — the next height it
      // delivers takes it back at its word — and the silence that earned it can
      // come straight back.
      let rec armPokeTimeout = () =>
        pokeTimeoutId :=
          Some(
            sourceManager.clock.setTimeout(
              ~label="stall poke",
              () => {
                pokeTimeoutId := None
                if !settled.contents {
                  watched->Array.forEach(subscription => subscription.distrustStream())
                }

                // Re-checked: distrusting can answer the wait, and a timer armed
                // after the cleanup that follows is one nothing can ever clear.
                if !settled.contents {
                  armPokeTimeout()
                }
              },
              sourceManager.clock->Clock.jitter(stallTimeout),
            ),
          )

      // Punctual, unlike the poke above: newBlockStallTimeout is a promise to the
      // operator about when they hear about a quiet chain, and spreading that
      // would report it early. Fires once — the warning is worth saying once per
      // wait, and a fallback stays recruited.
      let armStallTimeout = () =>
        stallTimeoutId :=
          Some(
            sourceManager.clock.setTimeout(
              ~label="stall timeout",
              () => {
                stallTimeoutId := None
                if !settled.contents {
                  stalled := true

                  // Build fallback: non-disabled sources not in mainSources with a valid role, even ones failing or held
                  let fallbackSources = []
                  sourcesState->Array.forEach(sourceState => {
                    if (
                      !(sourceManager->isDisabled(sourceState)) &&
                      !(mainSources->Array.includes(sourceState)) &&
                      sourceManager.pool->SourcePool.takesPart(sourceState.index, ~isRealtime)
                    ) {
                      fallbackSources->Array.push(sourceState)
                    }
                  })

                  switch fallbackSources {
                  | [] =>
                    logger->Logger.warn(
                      `No new blocks detected within ${(stallTimeout / 1000)
                          ->Int.toString}s. Polling will continue at a reduced rate. For better reliability, refer to our RPC fallback guide: https://docs.envio.dev/docs/HyperIndex/rpc-sync`,
                    )
                  | _ =>
                    logger->Logger.warn(
                      `No new blocks detected within ${(stallTimeout / 1000)
                          ->Int.toString}s. Continuing polling with secondary RPC sources from the configuration.`,
                    )
                  }

                  // Recruited to poll, not to stream: see `watch`.
                  fallbackSources->Array.forEach(sourceState =>
                    sourceState->watch(~withStream=false)
                  )

                  // A fallback recruited here can still be holding a stream from an
                  // earlier wait that made it a primary, and a live stream is not
                  // polled behind. It has to inherit the verdict the primaries
                  // already earned — this wait has heard nothing for a whole window
                  // — or it would sit silent behind that stream until the next
                  // spread poke. Distrusting a waiter that already does so is a
                  // no-op, so this reaches the new ones only.
                  if !settled.contents {
                    watched->Array.forEach(subscription => subscription.distrustStream())
                  }
                }
              },
              stallTimeout,
            ),
          )

      armPokeTimeout()
      armStallTimeout()
    }
  })
}

let executeQuery = async (
  sourceManager: t,
  ~request: IndexingPlan.fetchRequest,
  ~chainBuffer: BufferPage.buffer,
  ~knownHeight,
  ~isRealtime,
  ~reorgableFrom,
  ~epoch,
  ~toBlock,
) => {
  let logger = sourceManager.logger->Logger.withFields({
    "logType": "Block Range Query",
    "fromBlock": request->IndexingPlan.Request.fromBlock,
  })
  let (query, ended) = sourceManager->runQuery(query => {
    sourceManager.queries->Map.set(query, request)
    sourceManager.driver->QueryDriver.startQuery(
      request,
      chainBuffer,
      query,
      toBlock->Nullable.fromOption,
      knownHeight,
      isRealtime,
      reorgableFrom->Nullable.fromOption,
      epoch,
    )
  })
  let outcome = await ended
  sourceManager.queries->Map.delete(query)->ignore
  let thrown = sourceManager->takeThrown(~query)
  switch outcome {
  | Fetched({page, latestFetchedBlockNumber, knownHeight, ?reportedHeight, seconds, source}) =>
    // A height reported with the page is fresh for exactly this source, so
    // during a long backfill (when nothing is waiting on the feed) it keeps the
    // per-source envio_source_known_height current — and if a wait is in
    // flight, a height learned this way can settle it.
    reportedHeight->Option.forEach(height =>
      (sourceManager.sourcesState->Array.getUnsafe(source)).feed->HeightFeed.recordHeight(height)
    )
    Some({
      Source.page,
      latestFetchedBlockNumber,
      knownHeight,
      totalTimeElapsed: seconds,
      sourceIndex: source,
    })
  | Stale | Hashes(_) => None
  | NoSources({message}) => %raw(`null`)->ErrorHandling.mkLogAndRaise(~logger, ~msg=message)
  | Threw({message}) =>
    switch thrown {
    | Some(exn) => exn->ErrorHandling.mkLogAndRaise(~logger, ~msg="Failed to fetch block Range")
    | None =>
      JsExn.anyToExnInternal(JsError.make(message))->ErrorHandling.mkLogAndRaise(
        ~logger,
        ~msg="Failed to fetch block Range",
      )
    }
  }
}

let getBlockHashes = async (sourceManager: t, ~blockNumbers: array<int>, ~isRealtime: bool) => {
  let logger = sourceManager.logger->Logger.withFields({"logType": "Block Hash Query"})
  let (query, ended) =
    sourceManager->runQuery(query =>
      sourceManager.driver->QueryDriver.startBlockHashes(blockNumbers, isRealtime, query)
    )
  let outcome = await ended
  let thrown = sourceManager->takeThrown(~query)
  switch outcome {
  | Hashes({page}) => page
  | NoSources({message}) => %raw(`null`)->ErrorHandling.mkLogAndRaise(~logger, ~msg=message)
  | Threw({message}) =>
    switch thrown {
    | Some(exn) => exn->ErrorHandling.mkLogAndRaise(~logger, ~msg="Failed to fetch block hashes")
    | None =>
      JsExn.anyToExnInternal(JsError.make(message))->ErrorHandling.mkLogAndRaise(
        ~logger,
        ~msg="Failed to fetch block hashes",
      )
    }
  | Fetched(_) | Stale =>
    JsError.throwWithMessage("A block hash lookup was answered with something other than hashes")
  }
}

let setOnRateLimitOver = (sourceManager: t, onRateLimitOver) =>
  sourceManager.onRateLimitOver = onRateLimitOver
