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
  events: array<HandlerEvent.t>,
  // The events before it ran.
  mutable next: int,
}

type batch = {events: array<HandlerEvent.t>, loader: RowsLoader.t}

type running = {
  attempt: HandlerAttempt.t,
  ahead: HandlerAttempt.ahead,
}

type t = {
  runtime: HandlerRuntime.t,
  rows: RowsAhead.t,
  // Until the front gets to their events.
  runs: Map.t<HandlerEvent.t, running>,
  // The running batch, None between two.
  mutable batch: option<batch>,
  // In the order they arrived. The chunks of a chain follow each other.
  mutable chunks: array<chunk>,
  // The batch's events before it ran.
  mutable nextInBatch: int,
  // The front waits.
  mutable isFrontWaiting: bool,
  mutable isSliceAsked: bool,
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
    runs: Map.make(),
    batch: None,
    chunks: [],
    nextInBatch: 0,
    isFrontWaiting: false,
    isSliceAsked: false,
    filters: RowsLoader.make(~hostState, ~rowsAhead=rows),
    nextPosition: 0.,
  }
}

let makeEvent = (window: t, ~subject, ~stat) => {
  let position = window.nextPosition
  window.nextPosition = position +. 1.
  HandlerEvent.make(~subject, ~stat, ~position)
}

// The events the items have handlers for.
let eventsOf = (window: t, items) =>
  items->Array.filterMap(item =>
    item->HandlerRuntime.hasHandler
      ? Some(
          window->makeEvent(~subject=Item(item), ~stat=window.runtime->HandlerRuntime.statOf(item)),
        )
      : None
  )

let run = async (window: t, event: HandlerEvent.t, run: RunScope.handlerRun) => {
  let timerRef = event.stat->Option.map(HostState.startPreloadHandler)
  // Whatever fails it is for the run at the front to meet, and report.
  try await RunScope.enter(
    Handler(run),
    HandlerRuntime.invoke,
    window.runtime,
    event.subject,
  ) catch {
  | _ => ()
  }
  switch (event.stat, timerRef) {
  | (Some(stat), Some(timerRef)) => stat->HostState.endPreloadHandler(timerRef)
  | _ => ()
  }
  run.isResolved = true
  event.hasFinishedRun = true
  event.ahead = Null.null
}

let start = (window: t, event: HandlerEvent.t, ~loader) => {
  let ahead: HandlerAttempt.ahead = {
    rows: window.rows,
    filters: loader->Option.getOr(window.filters),
    isBatchRunning: loader !== None,
  }
  let attempt = HandlerAttempt.make(~event, ~kind=Ahead(ahead))
  window.runs->Map.set(event, {attempt, ahead})
  event.ahead = window->run(event, window.runtime->HandlerRuntime.makeRun(attempt))->Null.make
}

// Whether JavaScript has nothing to do at the front.
let isIdle = (window: t) =>
  (window.isFrontWaiting || window.batch === None) &&
    !(window.runtime.params.hostState->HostState.isStopped)

let rec runSlice = (window: t) =>
  if window->isIdle {
    let clock = window.runtime.params.hostState->HostState.clock
    let startedAt = clock->Clock.readTimeRef
    let left = ref(maxRunsPerSlice)
    let isOver = ref(false)
    // Runs the events from `next` on until the slice is over, and returns where
    // it got to.
    let runFrom = (events: array<HandlerEvent.t>, ~next, ~loader) => {
      let at = ref(next)
      while !isOver.contents && at.contents < events->Array.length {
        let event = events->Array.getUnsafe(at.contents)
        at := at.contents + 1
        if !event.hasRun {
          window->start(event, ~loader)
          left := left.contents - 1
          isOver := left.contents === 0 || clock->Clock.secondsSince(startedAt) >= maxSliceSeconds
        }
      }
      at.contents
    }
    switch window.batch {
    | Some({events, loader}) =>
      window.nextInBatch = events->runFrom(~next=window.nextInBatch, ~loader=Some(loader))
      loader->RowsLoader.sendAhead
    | None => ()
    }
    window.chunks->Array.forEach(chunk =>
      if !isOver.contents {
        chunk.next = chunk.events->runFrom(~next=chunk.next, ~loader=None)
      }
    )
    window.filters->RowsLoader.sendAhead
    window.rows->RowsAhead.sendCollected
    if isOver.contents {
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
let forget = (window: t, event: HandlerEvent.t) =>
  switch window.runs->Map.get(event) {
  | Some({attempt}) =>
    window.runs->Map.delete(event)->ignore
    attempt->HandlerAttempt.setAside
    attempt.writes->HandlerAttempt.forEach(({entityConfig, changes}) =>
      switch event.subject {
      | Item(item) =>
        let scope = entityConfig->InMemoryStore.entityScope(~chainId=item->Internal.getItemChainId)
        changes->Utils.Map.forEach((_, entityKey) =>
          window.rows->RowsAhead.forgetChange(
            ~entityConfig,
            ~scope,
            ~entityKey,
            ~position=event.position,
          )
        )
      | Rollback(_) => ()
      }
    )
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
      switch window.runs->Map.get(event) {
      | Some({attempt}) => attempt.isAborted = true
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
  window.filters = RowsLoader.make(~hostState, ~rowsAhead=window.rows)
  if window.runs->Map.size > 0 {
    events->Array.forEach(event =>
      switch window.runs->Map.get(event) {
      | Some({ahead}) =>
        ahead.filters = loader
        ahead.isBatchRunning = true
        event.askedFilters->HandlerAttempt.forEach(({entityConfig, scope, filter}) =>
          loader->RowsLoader.bringFilterAhead(
            ~table=hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope),
            filter,
          )
        )
      | None => ()
      }
    )
    loader->RowsLoader.sendAhead
  }
}

let endBatch = (window: t) => {
  window.batch = None
  window->askSlice
}
