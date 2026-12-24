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
  // Memory has room for the rows of more events.
  mutable hasRoom: bool,
  // Where filters asked for ahead of their batch are read into.
  mutable filters: RowsLoader.t,
  mutable nextPosition: float,
}

// A slice of runs is over after either, for the front to go on in between.
let maxSliceSeconds = 0.001
let maxRunsPerSlice = 64

let make = (runtime: HandlerRuntime.t): t => {
  let hostState = runtime.params.hostState
  let rows = RowsAhead.make(~hostState)
  {
    runtime,
    rows,
    batch: None,
    chunks: [],
    nextInBatch: 0,
    isFrontWaiting: false,
    isSliceAsked: false,
    hasRoom: true,
    filters: RowsLoader.make(~hostState),
    nextPosition: 0.,
  }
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
let runToEnd = async (window: t, event: HandlerAttempt.event, run: RunScope.handlerRun, ahead) => {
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
  run.attempt->HandlerAttempt.noteOwnWaits(ahead)
  event.depth->Option.forEach(RunDepth.noteEnd)
  run.isResolved = true
  event.hasFinishedRun = true
  event.ahead = Null.null
}

let makeAhead = (window: t, ~stopAt, ~isShared, ~loader): HandlerAttempt.ahead => {
  rows: window.rows,
  filters: loader->Option.getOr(window.filters),
  isBatchRunning: loader !== None,
  isShared,
  stopAt,
  go: 0,
  isInGo: false,
  isStopped: false,
  openWaits: 0,
  turn: window.rows.turn,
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

// Whether JavaScript has nothing to do at the front.
let isIdle = (window: t) =>
  (window.isFrontWaiting || window.batch === None) &&
    !(window.runtime.params.hostState->HostState.isStopped)

type shared = {
  run: RunScope.handlerRun,
  ahead: HandlerAttempt.ahead,
  next: int,
  loader: option<RowsLoader.t>,
}

let rec runSlice = (window: t) =>
  if window->isIdle && window.hasRoom {
    window.rows.turn = window.rows.turn + 1
    let clock = window.runtime.params.hostState->HostState.clock
    let startedAt = clock->Clock.readTimeRef
    let lastAt = ref(startedAt)
    let left = ref(maxRunsPerSlice)
    let isOver = ref(false)
    // Runs the events from `next` on until the slice is over, and returns where
    // it got to. Entered with the run that those that stop at their first go share.
    let runFrom = (shared: shared, events: array<HandlerAttempt.event>) => {
      let {run, ahead} = shared
      let at = ref(shared.next)
      while !isOver.contents && at.contents < events->Array.length {
        let event = events->Array.getUnsafe(at.contents)
        at := at.contents + 1
        if !event.hasRun {
          switch event.depth {
          | Some({stat} as depth) =>
            let stopAt = depth->RunDepth.nextStop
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
              left := left.contents - 1
              isOver :=
                left.contents === 0 ||
                  Clock.secondsBetween(~from=startedAt, ~to=at) >= maxSliceSeconds
            }
          | None => ()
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
        let hasRun = event.hasRun
        let attempt = HandlerAttempt.make(~event, ~kind=Ahead(ahead))
        event.hasRun = hasRun
        let run = window.runtime->HandlerRuntime.makeRun(attempt)
        RunScope.enter(Handler(run), runFrom, {run, ahead, next, loader}, events)
      | None => next
      }
    switch window.batch {
    | Some({events, loader}) =>
      window.nextInBatch = events->runEvents(~next=window.nextInBatch, ~loader=Some(loader))
      loader->RowsLoader.sendAhead
    | None => ()
    }
    window.chunks->Array.forEach(chunk =>
      if !isOver.contents {
        chunk.next = chunk.events->runEvents(~next=chunk.next, ~loader=None)
      }
    )
    window.filters->RowsLoader.sendAhead
    window.hasRoom = window.rows->RowsAhead.handOver(~isIdle=!isOver.contents)
    if isOver.contents && window.hasRoom {
      window->askSlice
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

let drop = (window: t, isDropped: chunk => bool) => {
  let (dropped, kept) = window.chunks->Array.reduce(([], []), ((dropped, kept), chunk) => {
    (chunk->isDropped ? dropped : kept)->Array.push(chunk)->ignore
    (dropped, kept)
  })
  window.chunks = kept
  dropped->Array.forEach(chunk => {
    chunk.events->Array.forEach(event => {
      switch event.run->Null.toOption {
      | Some(attempt) => attempt.isAborted = true
      | None => ()
      }
      window->forget(event)
    })
  })
}

// Every item handed over may be of blocks a rollback took back.
let dropChunks = (window: t) => window->drop(_ => true)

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
  window.chunks
  ->Array.push({number, chainId, items, events: window->eventsOf(items), next: 0})
  ->ignore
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
    window.chunks = window.chunks->Array.filter(other => other !== chunk)
    chunk
  | None =>
    JsError.throwWithMessage(
      `Internal error: a batch of chain ${chainId->ChainId.toString} names chunk ${number->Int.toString} of its items, which JavaScript doesn't hold.`,
    )
  }
}

// The chain's batch comes with items of its own.
let dropChunksOf = (window: t, ~chainId) => window->drop(chunk => chunk.chainId === chainId)

// The batch runs now: from here on what ran ahead for it reads into its tables.
// The filters asked for before are read into them once more, all together.
let startBatch = (window: t, events, ~loader: RowsLoader.t) => {
  let hostState = window.runtime.params.hostState
  window.batch = Some({events, loader})
  window.nextInBatch = 0
  window.filters = RowsLoader.make(~hostState)
  events->Array.forEach(event => {
    switch event.run->Null.toOption {
    | Some({kind: Ahead(ahead)}) =>
      ahead.filters = loader
      ahead.isBatchRunning = true
    | _ => ()
    }
    event.askedFilters->HandlerAttempt.forEach(({entityConfig, scope, filter}) =>
      loader->RowsLoader.bringFilterAhead(
        ~table=hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope),
        filter,
      )
    )
  })
  loader->RowsLoader.sendAhead
}

// The front moved on, which may make room.
let frontMoved = (window: t) => window.hasRoom = window.rows->RowsAhead.handOver(~isIdle=false)

let endBatch = (window: t) => {
  window.batch = None
  window->askSlice
}
