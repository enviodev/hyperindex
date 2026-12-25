// Runs the events ahead of the front while the front has nothing for JavaScript
// to do: a run at the front waits, or Rust makes the next batch. It is for each to
// find its rows and effect outputs at hand once the front gets to it. The thread
// would be idle otherwise, so nothing has to tell whether a handler is worth it.
//
// The events are those of the running batch, then of the chunks: the items of the
// batches to come, which Rust hands over once it built them.

type chunk = {
  number: int,
  chainId: ChainId.t,
  items: array<Internal.item>,
  events: array<HandlerAttempt.event>,
  loader: RowsLoader.t,
  // The events before it ran.
  mutable next: int,
}

type batch = {events: array<HandlerAttempt.event>, loader: RowsLoader.t}

type t = {
  runtime: HandlerRuntime.t,
  rows: RowsAhead.t,
  // The running batch, None between two.
  mutable batch: option<batch>,
  // In the order they arrived. The chunks of a chain follow each other.
  mutable chunks: array<chunk>,
  // The batch's events before it ran.
  mutable nextInBatch: int,
  // The front waits.
  mutable isFrontWaiting: bool,
  mutable isSliceAsked: bool,
  // How many events past the front run ahead at most. None while memory has no room for
  // the rows of more.
  mutable eventsAhead: float,
  // The furthest event that ran ahead, or needn't.
  mutable furthest: float,
  // The next event to run ahead was too far from the front.
  mutable isFarEnough: bool,
  // Events run ahead of a front that doesn't wait until they are far enough.
  mutable isRefilling: bool,
  mutable isSendAsked: bool,
  mutable nextPosition: float,
}

// A slice of runs is over after this long, for the front to go on in between.
let maxSliceSeconds = 0.005
// How many ids of a table are worth handing over before the runs ahead are over. Rust
// asks storage for so many at once.
let idsWorthHandingOver = 1_000
// More run ahead of a front that doesn't wait once less than this is left of how far
// they go.
let shareLeftToRefill = 0.6

// Whether JavaScript has nothing to do at the front.
let isIdle = (window: t) =>
  (window.isFrontWaiting || window.batch === None) &&
    !(window.runtime.params.hostState->HostState.isStopped)

let make = (runtime: HandlerRuntime.t): t => {
  let hostState = runtime.params.hostState
  let rows = RowsAhead.make(~hostState)
  let window = {
    runtime,
    rows,
    batch: None,
    chunks: [],
    nextInBatch: 0,
    isFrontWaiting: false,
    isSliceAsked: false,
    eventsAhead: 5_000.,
    furthest: 0.,
    isFarEnough: false,
    isRefilling: false,
    isSendAsked: false,
    nextPosition: 0.,
  }

  // A slice is asked for, or the front runs: either it waits before its batch is
  // over, or the batch ends, and a slice follows. That one hands over whatever it
  // finds, when nothing else.
  rows.runsAhead = () =>
    if window.isSliceAsked || !(window->isIdle) {
      GoOn
    } else if !window.isFarEnough {
      AreOver
    } else {
      switch window.batch {
      | Some({loader: {frontRead: None, aheadInFlight: 0}}) => WaitWithTheFront
      | Some(_) | None => AreFarEnough
      }
    }
  window
}

let makeEvent = (window: t, ~subject, ~depth) => {
  let position = window.nextPosition
  window.nextPosition = position +. 1.
  HandlerEvent.make(~subject, ~depth, ~position)
}

// The events the items have handlers for.
let eventsOf = (window: t, items) => {
  let events = []
  items->Array.forEach(item =>
    if item->HandlerRuntime.hasHandler {
      let depth = window.runtime->HandlerRuntime.depthOf(item)
      events->Array.push(window->makeEvent(~subject=Item(item), ~depth=Some(depth)))->ignore
    }
  )
  events
}

// Whatever fails the run is for the one at the front to meet, and report.
let runToEnd = async (
  window: t,
  event: HandlerAttempt.event,
  run: RunScope.handlerRun,
  ahead: HandlerAttempt.ahead,
) => {
  let {stat} = event.depth->Option.getUnsafe
  let timerRef = stat->Option.map(HostState.startPreloadHandler)
  try await RunScope.enter(
    Handler(run),
    HandlerRuntime.invoke,
    window.runtime,
    event.subject,
  ) catch {
  | _ => ()
  }
  switch (stat, timerRef) {
  | (Some(stat), Some(timerRef)) => stat->HostState.endPreloadHandler(timerRef)
  | _ => ()
  }
  event.depth->Option.forEach(depth => depth->RunDepth.noteEnd(~deepestMiss=ahead.deepestMiss))
  run.isResolved = true
  event.hasFinishedRun = true
  event.ahead = Null.null
}

let makeAhead = (window: t, ~stopAt, ~isShared, ~loader): HandlerAttempt.ahead => {
  rows: window.rows,
  loader,
  isShared,
  stopAt,
  go: 0,
  tick: -1,
  isStopped: false,
  deepestMiss: 0,
}

// Whatever fails a run that is to stop is for the front to meet too.
let invokeToStop = (runtime, subject) =>
  try runtime
  ->HandlerRuntime.invoke(subject)
  ->HandlerAttempt.onSettled(ignore, ignore)
  ->ignore catch {
  | _ => ()
  }

// Starts a run that goes further than its first go.
let start = (window: t, event: HandlerAttempt.event, ~stopAt, ~loader) => {
  let ahead = window->makeAhead(~stopAt, ~isShared=false, ~loader)
  let attempt = HandlerAttempt.make(~event, ~kind=Ahead(ahead))
  let run = window.runtime->HandlerRuntime.makeRun(attempt)
  if stopAt === RunDepth.toEnd {
    event.run = attempt->Null.make
    event.ahead = window->runToEnd(event, run, ahead)->Null.make
  } else {
    RunScope.enter(Handler(run), invokeToStop, window.runtime, event.subject)
  }
}

type shared = {
  run: RunScope.handlerRun,
  ahead: HandlerAttempt.ahead,
  next: int,
  loader: RowsLoader.t,
}

// Reads what runs ahead filter by. One read at a time for the running batch, whose
// front may wait for it, and one for those to come, a whole chunk's at once: many
// small ones would take the connections the front's need.
let sendFilters = (window: t) => {
  switch window.batch {
  | Some({loader}) if loader.aheadInFlight === 0 => loader->RowsLoader.sendAhead
  | _ => ()
  }
  if window.chunks->Array.every(({loader}) => loader.aheadInFlight === 0) {
    switch window.chunks->Array.find(({loader}) => loader.nextAhead !== None) {
    | Some({loader, next, events}) if next >= events->Array.length || !window.isSliceAsked =>
      loader->RowsLoader.sendAhead
    | _ => ()
    }
  }
}

let askSendFilters = (window: t) =>
  if !window.isSendAsked {
    window.isSendAsked = true
    NodeJs.setImmediate(() => {
      window.isSendAsked = false
      window->sendFilters
    })
  }

// Whether the front, which doesn't wait, has few events left that ran ahead of it.
let isRefillDue = ({eventsAhead, furthest, rows: {front, hostState}} as window: t) =>
  !(window->isIdle) &&
  !(hostState->HostState.isStopped) &&
  furthest -. front < eventsAhead *. shareLeftToRefill

let rec runSlice = (window: t) => {
  let {rows} = window
  let isWaited = window->isIdle
  if window->isRefillDue {
    window.isRefilling = true
  }

  // Memory may have room again, as the front moved on. While it hasn't, the front may
  // still wait for a run that started before.
  if isWaited && window.eventsAhead === 0. {
    rows->RowsAhead.handOver
    window->sendFilters
  }
  if window.eventsAhead > 0. && (isWaited || window.isRefilling) {
    let {risen} = window.runtime
    if risen.isRisen {
      // Events that were passed over, or whose runs stopped too soon, are for runs
      // to go further.
      risen.isRisen = false
      window.nextInBatch = 0
      window.chunks->Array.forEach(chunk => chunk.next = 0)
      window.furthest = rows.front
    }
    let clock = window.runtime.params.hostState->HostState.clock
    let startedAt = clock->Clock.readTimeRef
    let lastAt = ref(startedAt)
    let isOver = ref(false)
    let isHandlerUnknown = ref(false)
    window.isFarEnough = false
    // Runs the events from `next` on until the slice is over, and returns where
    // it got to. Entered with the run that those that stop at their first go share.
    let runFrom = (shared: shared, events: array<HandlerAttempt.event>) => {
      let {run, ahead} = shared
      let at = ref(shared.next)
      while !isOver.contents && at.contents < events->Array.length {
        let event = events->Array.getUnsafe(at.contents)
        if event.position -. rows.front >= window.eventsAhead {
          window.isFarEnough = true
          isOver := true
        } else {
          switch event.depth {
          // A front that doesn't wait may find all at hand: as long as nobody knows, it
          // is not to wait for runs.
          | Some({isKnown: false}) if !isWaited =>
            isHandlerUnknown := true
            isOver := true
          | Some({stat} as depth) if !event.isAtFront =>
            let stopAt = depth->RunDepth.nextStop(~ranTo=event.ranTo)
            if stopAt > event.ranTo {
              event.ranTo = stopAt
              if stopAt === 0 {
                event.stoppedAt = 0
              }
            }
            if stopAt > 0 {
              if stopAt === 1 {
                run.attempt->HandlerAttempt.startShared(ahead, event)
                run.subject = event.subject
                invokeToStop(window.runtime, event.subject)
              } else {
                window->start(event, ~stopAt, ~loader=shared.loader)
              }
              let at = clock->Clock.readTimeRef
              if stopAt !== RunDepth.toEnd {
                stat->Option.forEach(stat =>
                  stat->HostState.recordPreload(
                    ~duration=Clock.secondsBetween(~from=lastAt.contents, ~to=at),
                  )
                )
              }
              lastAt := at
              isOver := Clock.secondsBetween(~from=startedAt, ~to=at) >= maxSliceSeconds
            }
            at := at.contents + 1
          | Some(_) | None => at := at.contents + 1
          }
          if event.position > window.furthest {
            window.furthest = event.position
          }
        }
      }
      ahead.isStopped = true
      run.attempt.isAborted = true
      at.contents
    }
    let runEvents = (events: array<HandlerAttempt.event>, ~next, ~loader) =>
      switch events->Array.get(next) {
      | Some(event) =>
        let ahead = window->makeAhead(~stopAt=1, ~isShared=true, ~loader)
        let attempt = HandlerAttempt.make(~event, ~kind=Ahead(ahead))
        let run = window.runtime->HandlerRuntime.makeRun(attempt)
        RunScope.enter(Handler(run), runFrom, {run, ahead, next, loader}, events)
      | None => next
      }
    switch window.batch {
    | Some({events, loader}) =>
      window.nextInBatch = events->runEvents(~next=window.nextInBatch, ~loader)
    | None => ()
    }
    window.chunks->Array.forEach(chunk =>
      if !isOver.contents {
        chunk.next = chunk.events->runEvents(~next=chunk.next, ~loader=chunk.loader)
      }
    )
    window->sendFilters
    // Where a front that doesn't wait stopped it, nobody goes on.
    let goesOn = isOver.contents && !window.isFarEnough && !isHandlerUnknown.contents
    if goesOn {
      window->askSlice
    } else {
      window.isRefilling = false
    }
    if !goesOn || rows->RowsAhead.isWorthHandingOver(~ids=idsWorthHandingOver) {
      rows->RowsAhead.handOver
    }
  }
}
// On the event loop's next turn, once what landed meanwhile went on.
and askSlice = (window: t) =>
  if !window.isSliceAsked {
    window.isSliceAsked = true
    NodeJs.setImmediate(() => {
      window.isSliceAsked = false
      window->runSlice
    })
  }

// What held the front up may have changed: Rust is to know what it waits for now, where
// that decides how far events run ahead.
let tellWhyWaiting = (window: t) =>
  if window.isFarEnough {
    window->askSlice
  }

// The front got past the event's run ahead: none of it is of use any more.
let forget = (window: t, event: HandlerAttempt.event) =>
  switch event.run->Null.toOption {
  | Some(attempt) =>
    event.run = Null.null
    attempt->HandlerAttempt.setAside
    switch (attempt.writes->Null.toOption, event.subject) {
    | (Some(writes), Item(item)) =>
      let chainId = item->Internal.getItemChainId
      writes->Array.forEach(({entityConfig, changes}) => {
        let table =
          window.rows->RowsAhead.tableOf(
            ~entityConfig,
            ~scope=entityConfig->InMemoryStore.entityScope(~chainId),
          )
        changes->Utils.Map.forEach((_, entityKey) =>
          table->RowsAhead.forgetChange(~entityKey, ~position=event.position)
        )
      })
    | _ => ()
    }
  | None => ()
  }

let setChunks = (window: t, chunks) => {
  window.chunks = chunks
  window.rows.loadersAhead = chunks->Array.map(({loader}) => loader)
}

let drop = (window: t, isDropped: chunk => bool) => {
  let (dropped, kept) = window.chunks->Array.reduce(([], []), ((dropped, kept), chunk) => {
    (chunk->isDropped ? dropped : kept)->Array.push(chunk)->ignore
    (dropped, kept)
  })
  window->setChunks(kept)
  dropped->Array.forEach(chunk => {
    chunk.events->Array.forEach(event => {
      window->forget(event)
    })
  })
}

// Every item handed over may be of blocks a rollback took back.
let dropChunks = (window: t) => {
  window->drop(_ => true)
  window.rows->RowsAhead.forgetAllBrought
}

// The items of a batch of the chain to come, after those of the chunk `follows`
// names: what JavaScript was handed after that one is not to be run any more, nor
// is any of the chain where it names none.
let receiveChunk = (window: t, ~chainId, ~number, ~follows, items) => {
  let last =
    follows->Option.flatMap(follows =>
      window.chunks->Array.findIndexOpt(chunk =>
        chunk.chainId === chainId && chunk.number === follows
      )
    )
  let chunks = window.chunks
  window->drop(chunk =>
    chunk.chainId === chainId &&
      switch last {
      | Some(last) => chunks->Array.indexOf(chunk) > last
      | None => true
      }
  )
  let loader = RowsLoader.make(~hostState=window.runtime.params.hostState, ~stage=AheadOfBatch)
  loader.onAhead = () => window->askSendFilters
  window->setChunks(
    [...window.chunks, {number, chainId, items, events: window->eventsOf(items), loader, next: 0}],
  )
  window->askSlice
}

// The chunk the chain's batch names. Those before it are not to be run.
let takeChunk = (window: t, ~chainId, ~number) => {
  let isWanted = chunk => chunk.chainId === chainId && chunk.number === number
  switch window.chunks->Array.findIndexOpt(isWanted) {
  | Some(at) =>
    let chunk = window.chunks->Array.getUnsafe(at)
    let before = window.chunks->Array.slice(~start=0, ~end=at)
    window->drop(other => other.chainId === chainId && before->Array.includes(other))
    window->setChunks(window.chunks->Array.filter(other => other !== chunk))
    chunk
  | None =>
    JsError.throwWithMessage(
      `Internal error: a batch of chain ${chainId->ChainId.toString} names chunk ${number->Int.toString} of its items, which JavaScript doesn't hold.`,
    )
  }
}

// The chain's batch comes with items of its own.
let dropChunksOf = (window: t, ~chainId) => window->drop(chunk => chunk.chainId === chainId)

// The batch runs now, with the tables the filters of its events are read into.
let startBatch = (window: t, events, ~loaders: array<RowsLoader.t>) => {
  let {hostState} = window.runtime.params
  let loader = loaders->RowsLoader.startBatch(~hostState)
  loader.onAhead = () => {
    window->askSendFilters
    window->tellWhyWaiting
  }
  loader.onFrontRead = () => window->tellWhyWaiting
  window.batch = Some({events, loader})
  window.nextInBatch = 0
  events->Array.forEach(event =>
    event.askedFilters->HandlerAttempt.forEach(({entityConfig, scope, filter}) =>
      loader->RowsLoader.bringFilterAhead(
        ~table=loader->RowsLoader.tableOf(~entityConfig, ~scope),
        filter,
      )
    )
  )
  loader->RowsLoader.sendAhead
  loader
}

// The front moved on, which may make room.
let frontMoved = (window: t) =>
  if window.eventsAhead > 0. && (window.isRefilling || window->isRefillDue) {
    window->runSlice
  } else {
    window.rows->RowsAhead.handOver
  }

let setEventsAhead = (window: t, events) => {
  let goesFurther = events > window.eventsAhead
  window.eventsAhead = events
  if goesFurther {
    window->askSlice
  }
}

let endBatch = (window: t) => {
  switch window.batch {
  | Some({loader}) => loader.stage = BatchIsOver
  | None => ()
  }
  window.batch = None
  window->askSlice
}
