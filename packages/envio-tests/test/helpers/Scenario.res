// Note: `handlers` is a ReScript template string, so a literal `${` in the
// source must be escaped.

type backend = IndexerRunner.backend

// A backend this scenario can't run on, and why. The reason shows up in the
// skip message — an opt-out nobody can explain is an opt-out nobody revisits.
type unsupported = {backend: backend, reason: string}

let configuresOwnStorage = [#postgres, #both]->Array.map((backend): unsupported => {
  backend,
  reason: "configures its own storage, so it runs the same on the ClickHouse leg",
})
let noClickHouse = (reason): array<unsupported> =>
  [#clickhouse, #both]->Array.map(backend => {backend, reason})

type t = {
  config: Config.t,
  publicConfigJson: JSON.t,
  // Type-checked at `make`, written to disk per `run`: handlers register as an
  // import side effect, and a module URL only runs its side effects once.
  handlers: option<string>,
  unsupported: array<unsupported>,
  site: string,
  // Whether a multichain scenario also runs behind the barrier. Off for a
  // scenario that stages its chains at different heights and drives the
  // reorg-threshold transition itself: the hold deferring that transition is
  // the premise such a body sets up being taken away.
  supervised: bool,
  virtualTime: bool,
}

type sourceMock = {
  chain: int,
  methods?: array<MockSource.method>,
  sourceFor?: Source.sourceFor,
  pollingInterval?: int,
  // Feed this chain's items through a wildcard registration rather than an
  // address-dependent one, so its partition takes the wildcard path.
  isWildcard?: bool,
  // The contract whose address partition the source's own registration joins,
  // the config's first one by default. Name a contract with handlers when the
  // first one has none, or its addresses get fetched too.
  mockEventContract?: string,
  // Pre-configures the standing height answer before the indexer starts -
  // needed to answer a height call made during startup itself (e.g.
  // resolving a `latest` start block), which a test body can't reach in time
  // via `setAutoHeight` since it only runs once startup has already awaited.
  autoHeight?: int,
  // Answers for the first height calls, ahead of `autoHeight`, for a startup
  // height call that has to fail first.
  startupHeights?: array<MockSource.startupHeight>,
}

let defaultMethods: array<MockSource.method> = [#getHeightOrThrow, #getItemsOrThrow]

// The ClickHouse leg indexes the same scenario with every entity kept in
// ClickHouse alone, so every handler read, getWhere and rollback reads it there.
// The both leg keeps every entity in Postgres and ClickHouse, so every batch
// writes the two together. It's a config choice a user makes in YAML, so it's
// made there rather than by patching the parsed config — that way the entities
// pick up their storage flags through the same parse a user's would.
let withLegStorage = configYaml =>
  if configYaml->String.match(/^storage:/m)->Option.isSome {
    // The scenario configures storage itself; leave its choice alone.
    configYaml
  } else {
    switch IndexerRunner.selectedBackend {
    | #postgres => configYaml
    | #clickhouse => configYaml ++ "\nstorage:\n  clickhouse:\n    default: true\n"
    | #both =>
      configYaml ++ "\nstorage:\n  postgres:\n    default: true\n  clickhouse:\n    default: true\n"
    }
  }

let make = (
  ~configYaml,
  ~schema=?,
  ~env=?,
  ~files=?,
  ~handlers=?,
  ~unsupported=[],
  ~supervised=true,
  ~virtualTime=true,
): t => {
  let isUnsupported =
    unsupported->Array.some(({backend}) => backend === IndexerRunner.selectedBackend)

  // A scenario that can't run on a leg doesn't get shaped for it: some
  // schemas Postgres accepts (an unbounded BigInt id, say) fail the parse
  // outright once ClickHouse storage is on, which would take the whole file
  // down before the skip could apply.
  let configYaml = isUnsupported ? configYaml : configYaml->withLegStorage

  let withIndexerTypes = handlers->Option.isSome
  let {config: configJson, indexerTypes} = Core.fromUserApi(
    ~schema?,
    ~env?,
    ~files?,
    ~withIndexerTypes,
    configYaml,
  )

  let site = UserModule.callSite()

  switch handlers {
  | None => ()
  | Some(source) =>
    let typesDts = switch indexerTypes->Null.toOption {
    | Some(typesDts) => typesDts
    | None => JsError.throwWithMessage("Config parsed without generated indexer types.")
    }
    switch UserModule.typeErrors(~typesDts, ~handlers=source) {
    | Some(message) => JsError.throwWithMessage(message)
    | None => ()
    }
  }

  let publicConfigJson = configJson->JSON.parseOrThrow
  {
    config: Config.fromPublic(publicConfigJson),
    publicConfigJson,
    handlers,
    unsupported,
    site,
    supervised,
    virtualTime,
  }
}

// Makes a scenario the way a user's shell or `.env` file would with the
// environment variable `name` set to `value`, or unset for None: a config
// reads the environment when it is made, and the variable is restored after.
let makeWithEnvironmentVariable = (name, value: option<string>, make) => {
  let env = NodeJs.Process.process.env
  let previous = env->Dict.get(name)
  let setTo = value =>
    switch value {
    | Some(value) => env->Dict.set(name, value)
    | None => env->Dict.delete(name)
    }
  setTo(value)
  switch make() {
  | scenario =>
    setTo(previous)
    scenario
  | exception exn =>
    setTo(previous)
    throw(exn)
  }
}

// Polls until `predicate` holds. Bounded so a condition that never arrives
// fails with what it was waiting for, rather than as a suite-level timeout.
let waitUntilAsync = async (predicate, ~message, ~timeoutMs=5000.) => {
  let deadline = Date.now() +. timeoutMs
  while !(await predicate()) {
    if Date.now() > deadline {
      JsError.throwWithMessage(`Timed out waiting for ${message}`)
    }
    await Utils.delay(1)
  }
}

let waitUntil = (predicate, ~message, ~timeoutMs=?) =>
  waitUntilAsync(async () => predicate(), ~message, ~timeoutMs?)

// Every source's known height, as `envio_source_known_height` reports them
// once the first is known, for a run whose sources answer over real I/O.
let firstKnownHeights = async (indexer: IndexerRunner.t) => {
  let knownHeights = ref([])
  // The height is read over real I/O.
  await waitUntilAsync(async () => {
    knownHeights := (await indexer.metric("envio_source_known_height"))
    knownHeights.contents->Utils.Array.notEmpty
  }, ~message="a source to report its known height")
  knownHeights.contents
}

// Swap every mocked chain's source for the test double. The rest of the config
// — chains, contracts, block ranges, reorg settings — is whatever the YAML said.
//
// The runner starts every chain in the config, so a chain left unmocked would
// query the source its YAML names — a live URL. Requiring the two sets to match
// exactly turns that into a failure at setup rather than a hanging test.
let withMockSources = (config: Config.t, ~sources: array<(int, MockSource.t)>) => {
  let configured = config.chainMap->ChainMap.keys
  let mocked = sources->Array.map(((chain, _)) => chain->ChainId.fromInt)

  let missing =
    configured
    ->Array.filter(chainId => !(mocked->Array.some(mock => mock == chainId)))
    ->Array.map(ChainId.toString)
  if missing->Utils.Array.notEmpty {
    JsError.throwWithMessage(
      `Chains ${missing->Array.join(
          ", ",
        )} are configured but have no mock source. Add them to \`~sources\`, or drop them from the scenario's YAML.`,
    )
  }

  let unknown =
    mocked
    ->Array.filter(chainId => !(configured->Array.some(configured => configured == chainId)))
    ->Array.map(ChainId.toString)
  if unknown->Utils.Array.notEmpty {
    JsError.throwWithMessage(
      `Mock sources given for chains ${unknown->Array.join(
          ", ",
        )}, which the scenario's YAML doesn't configure.`,
    )
  }

  // A chain may be given several mocks — a Sync and a Realtime one, say — and
  // they reach its source config in the order `~sources` listed them.
  let chainMap = config.chainMap->ChainMap.mapWithKey((chainId, chainConfig) =>
    switch sources->Array.filter(((mockedChain, _)) => mockedChain->ChainId.fromInt == chainId) {
    | [] => chainConfig
    | mocks => {
        ...chainConfig,
        sourceConfig: Config.CustomSources(mocks->Array.map(((_, mock)) => mock.source)),
      }
    }
  )
  {...config, chainMap}
}

// Knobs a user has no say over: they exist to make a scenario reach a state
// that would otherwise need thousands of blocks or addresses. Anything a user
// can configure belongs in the YAML instead.
let withInternalOverrides = (
  config: Config.t,
  ~maxAddrInPartition,
  ~clientFilterAddressThreshold,
  ~reorgThresholdReadyTolerance,
) => {
  ...config,
  maxAddrInPartition: maxAddrInPartition->Option.getOr(config.maxAddrInPartition),
  clientFilterAddressThreshold: clientFilterAddressThreshold->Option.getOr(
    config.clientFilterAddressThreshold,
  ),
  reorgThresholdReadyTolerance: reorgThresholdReadyTolerance->Option.getOr(
    config.reorgThresholdReadyTolerance,
  ),
}

let run = async (
  scenario: t,
  ~sources: array<sourceMock>=[],
  // Leaves every chain on the source its YAML names, for a scenario whose YAML
  // points each chain at a local server the test runs.
  ~yamlSources=false,
  ~sourceTiming=?,
  // Runs the source layer's timers on a virtual clock that only the test moves,
  // with `indexer.advanceTime`. Defaults to the scenario's, which is on unless
  // `Scenario.make` turned it off; the lint wants a reason beside every
  // `~virtualTime=false`.
  ~virtualTime=?,
  // How long startup keeps asking for a `latest` start block. `Once` is what
  // `envio local db-migrate` runs with.
  ~startBlockRetry=?,
  ~targetBufferSize=?,
  ~inMemoryObjectsTarget=?,
  ~maxAddrInPartition=?,
  ~clientFilterAddressThreshold=?,
  ~reorgThresholdReadyTolerance=?,
  ~holdRealtime=?,
  ~superviseRun=?,
  ~onError=?,
  ~onExit=?,
  ~mapStorage=?,
  ~postgresPort=?,
  ~provideClickHouse=?,
  ~chains=?,
  body: (~indexer: IndexerRunner.t, ~source: (int, ~index: int=?) => MockSource.t) => promise<unit>,
) => {
  let virtualTime = virtualTime->Option.getOr(scenario.virtualTime)
  let clock = virtualTime ? Some(VirtualClock.make()) : None
  let mocks = sources->Array.mapWithIndex((
    {
      chain,
      ?methods,
      ?sourceFor,
      ?pollingInterval,
      ?isWildcard,
      ?mockEventContract,
      ?autoHeight,
      ?startupHeights,
    },
    position,
  ) => {
    // Named the way the body reaches it, so a timeline line points at the
    // mock it is about.
    let index =
      sources
      ->Array.slice(~start=0, ~end=position)
      ->Array.filter(earlier => earlier.chain === chain)
      ->Array.length
    let name =
      index === 0
        ? `source(${chain->Int.toString})`
        : `source(${chain->Int.toString}, ~index=${index->Int.toString})`
    let sharesChain = sources->Array.filter(other => other.chain === chain)->Array.length > 1
    (
      chain,
      MockSource.make(
        methods->Option.getOr(defaultMethods),
        ~chainId=chain,
        ~sourceFor?,
        ~pollingInterval?,
        ~isWildcard?,
        ~mockEventContract?,
        ~autoHeight?,
        ~startupHeights?,
        ~label=?sharesChain ? Some(name) : None,
        ~note=?clock->Option.map(clock => event => clock->VirtualClock.note(`${name}: ${event}`)),
        ~virtualTime,
      ),
    )
  })

  let config =
    (
      yamlSources ? scenario.config : scenario.config->withMockSources(~sources=mocks)
    )->withInternalOverrides(
      ~maxAddrInPartition,
      ~clientFilterAddressThreshold,
      ~reorgThresholdReadyTolerance,
    )

  // `~index` picks between several mocks given for one chain, in the order
  // `~sources` listed them.
  let source = (chain, ~index=0) =>
    switch mocks
    ->Array.filter(((mockedChain, _)) => mockedChain === chain)
    ->Array.get(index) {
    | Some((_, mock)) => mock
    | None =>
      JsError.throwWithMessage(
        `No mock source at index ${index->Int.toString} for chain ${chain->Int.toString}. Add it to \`~sources\` in Scenario.run.`,
      )
    }

  // One registration for the whole run, so a restart reuses the handlers the
  // first pass imported rather than re-importing a module the loader has
  // already cached.
  let logger = Logger.makeInMemory()
  let registration = HandlerRegister.makeRegistration(~config, ~logger)
  let imported = ref(false)

  await IndexerRunner.run(
    ~config,
    ~logger,
    ~resolveRegistrations=(~config) =>
      registration->HandlerRegister.useRegistration(async () => {
        switch (scenario.handlers, imported.contents) {
        | (Some(source), false) =>
          imported := true
          await UserModule.importModule(
            UserModule.write(~kind="handlers", ~site=scenario.site, ~source),
          )
        | _ => ()
        }
        HandlerRegister.finishRegistration(~config)
      }),
    ~sourceTiming?,
    ~clock?,
    ~startBlockRetry?,
    ~targetBufferSize?,
    ~inMemoryObjectsTarget?,
    ~holdRealtime?,
    ~superviseRun?,
    ~onError?,
    ~onExit?,
    ~mapStorage?,
    ~postgresPort?,
    ~provideClickHouse?,
    ~chains?,
    ~onIndexerStopped=() => mocks->Array.forEach(((_, mock)) => mock.dropPendingCalls()),
    ~onIndexerStarted=(indexer, ~chains) =>
      mocks
      ->Array.filter(((chain, _)) =>
        chains->Option.mapOr(true, chainIds => chainIds->Array.includes(chain->ChainId.fromInt))
      )
      ->Array.forEach(((chain, mock)) =>
        mock.attachIndexer(
          ~waitUntilIdle=indexer.waitUntilIdle,
          ~isRegisteringContracts=indexer.isRegisteringContracts,
          ~isIndexedAt=indexer.isIndexedAt(~chainId=chain, ...),
          ~progressBlock=async () =>
            (await indexer.metric("envio_progress_block"))
            ->Array.find(({labels}) => labels->Dict.get("chainId") === Some(chain->Int.toString))
            ->Option.flatMap(({value}) => value->Int.fromString),
        )
      ),
    async indexer => {
      switch {
        await body(~indexer, ~source)
        // Only after the body passed: a failing body has its own error to
        // report, and answers it never got to were never going to be claimed.
        mocks->Array.forEach(((_, mock)) => mock.validateAnswersClaimed())
      } {
      | () => ()
      // A failure says what the mocks were left holding, so finding out what
      // the indexer asked for doesn't take a probe of its own.
      | exception exn if mocks->Array.length > 0 || clock->Option.isSome =>
        exn->IndexerRunner.appendToFailureMessage(
          mocks
          ->Array.map(((_, mock)) => "\n\n" ++ mock.describeState())
          ->Array.join("") ++
            clock->Option.mapOr("", clock => "\n\n" ++ clock->VirtualClock.describe),
        )
        switch exn {
        | JsExn(error) => JsExn.throw(error)
        | exn => throw(exn)
        }
      }
    },
  )
}

let skipReason = (unsupported: array<unsupported>) =>
  unsupported
  ->Array.find(({backend}) => backend === IndexerRunner.selectedBackend)
  ->Option.map(({reason}) => reason)

// Registers a vitest test that runs `body` against this scenario. A backend the
// scenario, or this one case of it, declares unsupported is skipped by name and
// reason, so the reporter says which coverage the run is missing instead of
// quietly passing.
let it = (
  scenario: t,
  name,
  ~unsupported=[],
  ~sources: array<sourceMock>=[],
  // Shortens the stall, recovery and polling windows a test would otherwise
  // have to wait out in real time.
  ~sourceTiming=?,
  // Runs the source layer on a clock only `indexer.advanceTime` moves. See `run`.
  ~virtualTime=?,
  ~targetBufferSize=?,
  ~inMemoryObjectsTarget=?,
  ~maxAddrInPartition=?,
  ~clientFilterAddressThreshold=?,
  ~reorgThresholdReadyTolerance=?,
  ~holdRealtime=?,
  // Runs a multichain scenario a second time behind the barrier a supervised
  // worker runs behind, so the scenario covers the held path as well as the
  // plain one. `Scenario.make(~supervised=false)` opts a whole scenario out.
  ~supervised=true,
  ~onError=?,
  ~onExit=?,
  ~mapStorage=?,
  ~postgresPort=?,
  ~timeout=?,
  ~retry=?,
  body: (
    ~t: Vitest.testContext,
    ~indexer: IndexerRunner.t,
    ~source: (int, ~index: int=?) => MockSource.t,
  ) => promise<unit>,
) => {
  switch scenario.unsupported->Array.concat(unsupported)->skipReason {
  | Some(reason) =>
    Vitest.Async.it_skip(
      `${name} [no ${IndexerRunner.selectedBackend->IndexerRunner.backendName}: ${reason}]`,
      async _ => (),
    )
  | None =>
    let runBody = (~superviseRun) =>
      async (t: Vitest.testContext) =>
        await scenario->run(
          ~sources,
          ~sourceTiming?,
          ~virtualTime?,
          ~targetBufferSize?,
          ~inMemoryObjectsTarget?,
          ~maxAddrInPartition?,
          ~clientFilterAddressThreshold?,
          ~reorgThresholdReadyTolerance?,
          ~holdRealtime?,
          ~superviseRun,
          ~onError?,
          ~onExit?,
          ~mapStorage?,
          ~postgresPort?,
          (~indexer, ~source) => body(~t, ~indexer, ~source),
        )
    let register = (name, ~superviseRun) =>
      switch retry {
      | Some(retry) => Vitest.Async.itWithOptions(name, {retry, ?timeout}, runBody(~superviseRun))
      | None => Vitest.Async.it(name, runBody(~superviseRun), ~timeout?)
      }

    register(name, ~superviseRun=false)

    // One chain is a run whose every chain is its own process's already, so the
    // barrier has nothing to hold: only a multichain scenario says anything new.
    if (
      supervised && scenario.supervised && scenario.config.chainMap->ChainMap.keys->Array.length > 1
    ) {
      register(`${name} [supervised]`, ~superviseRun=true)
    }
  }
}

// The message a run that cannot start stops with, from the sources its
// config.yaml names. None for a run that started.
let startError = async (scenario: t) =>
  switch await scenario->run(~yamlSources=true, async (~indexer as _, ~source as _) => ()) {
  | () => None
  | exception exn => exn->Utils.exnMessage->Option.map(IndexerRunner.stripLogsLink)
  }

// Answers a query's attempts one after another with `reply`, advancing the
// clock by each wait the retry schedule promises before the next. An attempt
// arriving a millisecond before its wait is up breaks the schedule, so the
// result names the retries that did: an empty list is the schedule kept.
let failThroughBackoff = async (
  ~indexer: IndexerRunner.t,
  ~source: MockSource.t,
  // Where the next attempt could land instead, after a failover.
  ~alsoWatching: array<MockSource.t>=[],
  ~reply,
  ~waits: array<int>,
) => {
  let early = []
  let watched = [source]->Array.concat(alsoWatching)
  for retryCount in 0 to waits->Array.length - 1 {
    await source.expectItemsQueries([{retryCount, reply}])
    let wait = waits->Array.getUnsafe(retryCount)
    if wait > 0 {
      await indexer.advanceTime(wait - 1)
      if watched->Array.some(mock => mock.pendingItemsQueries->Array.length > 0) {
        early->Array.push(retryCount)->ignore
      }
      await indexer.advanceTime(1)
    }
  }
  early
}

let resolveInitialHeight = async (~source: MockSource.t, ~head) => {
  await source.waitForHeightCall()
  source.resolveGetHeightOrThrow(head)
}

// Drives a chain through the reorg-threshold transition: the first query stops
// one block below the `maxReorgDepth` window under the head (block 100 for the
// default depth of 199 and a head of 300), and the response commits before the
// post-threshold range opens up. Several scenarios need to be past this point
// before the behaviour they test is reachable.
let enterReorgThreshold = async (
  ~indexer: IndexerRunner.t,
  ~source: MockSource.t,
  ~head=300,
  ~preThresholdTo=100,
  ~fromBlock=1,
) => {
  await resolveInitialHeight(~source, ~head)
  await source.expectItemsQueries([
    {
      partitionId: "0",
      fromBlock,
      toBlock: Bounded(preThresholdTo),
      retryCount: 0,
      reply: Respond({items: []}),
    },
  ])
  await indexer.getBatchWritePromise()
}

// A refused write reaches the indexer's error boundary rather than a promise the
// test could await, so `onError` captures it there. `awaitStorageError` answers
// with what an operator would have been shown: the storage error's own message
// and the reason underneath it.
type refusal = {
  onError: ErrorHandling.t => unit,
  awaitStorageError: unit => promise<option<(string, string)>>,
  // Just the reason, for a refusal whose wording is the whole point. Which
  // internal step refused the write is not something an operator acts on, so a
  // test about the wording shouldn't fail when the refusal merely moves.
  awaitRefusalReason: unit => promise<option<string>>,
}

let captureRefusal = () => {
  let captured: ref<option<ErrorHandling.t>> = ref(None)
  let awaitStorageError = async () => {
    // Generous: the refusal crosses a real ClickHouse round trip and the
    // indexer's error boundary, and a slow runner missing it fails as a
    // timeout rather than as the assertion the test is about.
    await waitUntil(
      () => captured.contents->Option.isSome,
      ~message="the write to be refused",
      ~timeoutMs=15000.,
    )
    switch captured.contents {
    | Some({exn: Persistence.StorageError({message, reason})}) =>
      Some((
        message,
        (reason->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"],
      ))
    | _ => None
    }
  }
  {
    onError: errHandler => captured := Some(errHandler),
    awaitStorageError,
    awaitRefusalReason: async () =>
      (await awaitStorageError())->Option.map(((_, reason)) => reason),
  }
}

// Runs `answer` over what the source has pending, then settles the indexer, in
// waves until a settle leaves nothing to answer. Ends on the indexer's state
// rather than after a number of turns, which slow storage outlasts.
let answerUntilSettled = async (~indexer: IndexerRunner.t, ~source: MockSource.t, answer) => {
  let hasPending = () =>
    source.pendingItemsQueries->Utils.Array.notEmpty ||
      source.getBlockHashesCalls->Utils.Array.notEmpty
  let waves = ref(0)
  let isDone = ref(false)
  while !isDone.contents && waves.contents < 1000 {
    waves := waves.contents + 1
    answer()
    await indexer.advanceTime(0)
    isDone := !hasPending()
  }
  if !isDone.contents {
    JsError.throwWithMessage(
      `The indexer kept asking the source after ${waves.contents->Int.toString} answered waves`,
    )
  }
}

// Answers whatever the reorg resolution asks for: block hashes for the depth
// search (blocks past `validUpTo` come back re-orged), and, for every query up
// to `head`, the `refetched` items of its range: what the new chain holds.
// Driven in waves until the rollback has run and its refetch is answered,
// rather than for a number of ticks: the rollback reads and writes the
// database between lookups, so slow storage outlasts any fixed count, and a
// refetch asked for after the count ran out left the rollback's diff, which
// only lands beside the next batch, unwritten.
let driveRollback = async (
  ~indexer: IndexerRunner.t,
  ~source: MockSource.t,
  ~validUpTo,
  ~head=301,
  ~refetched=[],
) => {
  let isDue = (query: MockSource.pendingItemsQuery) => query.fromBlock <= head
  let rollbacksBefore = indexer.snapshot().rollbackCount
  let hasRolledBack = () => indexer.snapshot().rollbackCount > rollbacksBefore
  let isDone = ref(false)
  let waves = ref(0)
  while !isDone.contents && waves.contents < 1000 {
    waves := waves.contents + 1
    let answeredLookups = source.getBlockHashesCalls->Utils.Array.notEmpty
    let answeredQueries = source.pendingItemsQueries->Array.some(isDue)
    if answeredLookups {
      let requested = source.getBlockHashesCalls->Array.copy
      source.resolveGetBlockHashes(
        requested
        ->Array.flat
        ->Array.map((blockNumber): BufferPage.observedBlock => {
          blockNumber,
          // Past `validUpTo` the chain is orphaned, so the hash the source
          // reports differs from the one the store recorded.
          blockHash: blockNumber <= validUpTo
            ? `0x${blockNumber->Int.toString}`
            : `0x${blockNumber->Int.toString}a`,
          blockTimestamp: blockNumber,
        }),
      )
      source.getBlockHashesCalls->Utils.Array.clearInPlace
    }
    // Replied to one by one, so a query past `head` stays pending for the
    // caller rather than failing a match that doesn't list it.
    source.pendingItemsQueries
    ->Array.filter(isDue)
    ->Array.forEach(query => {
      let latest = switch query.toBlock {
      | Bounded(toBlock) => Math.Int.min(toBlock, head)
      | Unbounded => head
      }
      (query->MockSource.control).respond({
        items: refetched->Array.filter((item: MockSource.itemMock) =>
          item.blockNumber >= query.fromBlock && item.blockNumber <= latest
        ),
        latestFetchedBlockNumber: latest,
      })
    })
    await indexer.waitUntilIdle()
    isDone :=
      hasRolledBack() &&
      !answeredLookups &&
      !answeredQueries &&
      !indexer.isResolvingReorg() &&
      source.getBlockHashesCalls->Utils.Array.isEmpty &&
      !(source.pendingItemsQueries->Array.some(isDue))
  }
  if !isDone.contents {
    JsError.throwWithMessage(
      hasRolledBack()
        ? "The rollback's refetch was still being asked for"
        : "The rollback never finished",
    )
  }
}

// Reorgs the chain above `validUpTo`: the next response arrives with block
// `head` re-orged, and the rollback that follows is driven to completion. The
// new chain holds `refetched` up to `head`.
let reorgAbove = async (
  ~indexer: IndexerRunner.t,
  ~source: MockSource.t,
  ~head,
  ~validUpTo,
  ~refetched=?,
) => {
  source.resolveGetHeightOrThrow(head + 1)
  await source.expectItemsQueries([
    {
      reply: Respond({
        items: [],
        latestFetchedBlockNumber: head + 1,
        prevRangeLastBlock: {blockNumber: head, blockHash: `0x${head->Int.toString}a`},
      }),
    },
  ])
  await driveRollback(~indexer, ~source, ~validUpTo, ~head=head + 1, ~refetched?)
  await indexer.waitUntilIdle()
}
