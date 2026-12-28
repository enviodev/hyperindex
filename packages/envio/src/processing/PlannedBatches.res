// The events the runs are for, in chunks and batches, and what Rust tells of them.

open PlannedRun
open PlannedLoop
open RunLog
open PlannedRuns

// Returns the last item stored so.
let storeUpTo = (loop: t, front) => {
  let count = (front -. loop.front)->Float.toInt
  let last = loop.events->Array.get(count - 1)->Option.map(({item}) => item)
  if count > 0 {
    loop->stopWatching
    for at in 0 to count - 1 {
      let {run, stat} = loop.events->Array.getUnsafe(at)
      switch run->Null.toOption {
      | Some(run) =>
        run.status = Stored
        run->printHeldLines
        run->deliver
      | None => ()
      }
      stat->Option.forEach(HostState.countHandled)
    }
    loop.events->Array.splice(~start=0, ~remove=count, ~insert=[])
    loop.front = front
    loop.nextFresh = Math.max(loop.nextFresh, front)
  }
  last
}

let handlerError = (loop: t, item: Internal.item, exn) => {
  let kind = switch item {
  | Block(_) => "block"
  | Event(_) => "event"
  | Transaction({name}) => `"${name}" transaction`
  }
  RunLoop.HandlerError({
    message: `Unexpected error in the ${kind} handler. Please handle the error to keep the indexer running smoothly.`,
    exn,
    logger: loop.runtime.params.hostState->HostState.loggerForItem(item),
  })
}

// Every run up to a hand-over counts. So do those since, if each was the next event's and
// found its rows, and those to come.
let goOnInOrder = (loop: t, {position, wrongRows}: Runtime.settled, ~handOvers) =>
  if wrongRows->TypedArray.length === 0 {
    if !loop.checksRows && loop.irregularIn < handOvers && loop.stretch === Null.null {
      loop.stretch = {from: loop.nextFresh, changed: [], used: Map.make()}->Null.make
    }
  } else {
    wrongRows->TypedArray.forEach(number =>
      switch loop.cellsByNumber->Map.get(number) {
      | Some({isAtHand: true, leftAt} as cell) if leftAt < position =>
        loop->letGoOf(cell)
        loop->pushCell(LetsGoOf, cell)
        loop->isIrregular
      | _ => ()
      }
    )
  }

let receive = (
  loop: t,
  {
    epoch,
    answers,
    numbers,
    handOvers,
    mayStartUntil,
    eventsPerProbe,
    ?settled,
    front,
    hasFailed,
    ?refusal,
    ?effects,
  } as message: Runtime.runHandlers,
) => {
  if !(loop.runtime.params.hostState->HostState.isStopped) {
    // Whatever it started over since, these events are stored.
    let lastStored = loop->storeUpTo(front)
    effects->Option.forEach(effects =>
      loop->PlannedEffects.receive(effects, ~lastStored, ~isCurrent=epoch === loop.epoch)
    )
    switch loop.batch {
    | Some({end, resolve}) if front >= end =>
      loop.batch = None
      resolve()
    | _ => ()
    }
  }
  if epoch === loop.epoch && !(loop.runtime.params.hostState->HostState.isStopped) {
    let at = ref(0)
    for _ in 1 to answers {
      loop.unnumbered
      ->Array.shift
      ->Option.forEach(({namedCells: cells, keptFrom}) =>
        cells->Array.forEachWithIndex((cell, place) => {
          let number = numbers->TypedArray.get(at.contents)->Option.getUnsafe
          at := at.contents + 1
          if place >= keptFrom {
            cell.number = Some(number)
            loop.cellsByNumber->Map.set(number, cell)
          }
        })
      )
    }
    switch (refusal, loop.events->Array.get(0)) {
    | (Some({message, reason}), _) =>
      loop->failBatch(Persistence.StorageError({message, reason: Utils.Error.make(reason)}))
    | (None, Some({item, run})) if hasFailed =>
      switch run->Null.toOption {
      | Some({status: Failed(RefusedRows(_) as exn)}) => loop->failBatch(exn)
      | Some({status: Failed(exn)}) => loop->failBatch(loop->handlerError(item, exn))
      | _ => ()
      }
    | _ => ()
    }
    loop.told->Array.push({message, at: 0})->ignore
    loop.mayStartUntil = mayStartUntil
    loop.eventsPerProbe = eventsPerProbe
    settled->Option.forEach(settled => loop->goOnInOrder(settled, ~handOvers))
    if loop.usesFilters {
      // What is told of runs may be from before Rust heard of the last ones.
      let {message: {handOvers: knownUntil}} = loop.told->Array.getUnsafe(0)
      loop.leftSince = loop.leftSince->Array.filter(({leftIn}) => leftIn >= knownUntil)
    }
    loop->wake(~turn)
  }
}

let eventsOf = (loop: t, items) => {
  let first = loop.front +. loop.events->Array.length->Int.toFloat
  let events = []
  let items = items->Array.filter(HandlerRuntime.hasHandler)
  items->Array.forEachWithIndex((item, at) =>
    events
    ->Array.push({
      item,
      stat: switch item {
      | Internal.Event({eventConfig}) =>
        Some(loop.runtime.params.hostState->HostState.handlerStatFor(eventConfig))
      | Block(_) | Transaction(_) => None
      },
      position: first +. at->Int.toFloat,
      isLastOfChunk: at === items->Array.length - 1,
      run: Null.null,
      isStuck: false,
      linesPrinted: 0,
      failedCalls: Null.null,
    })
    ->ignore
  )
  events
}

// Puts the items after all others.
let addItems = (loop: t, items: array<Internal.item>): array<Runtime.addedEvents> => {
  let events = loop->eventsOf(items)
  loop.events->Array.pushMany(events)
  // It may start them already.
  loop->wake(~turn)
  let added = []
  let from = ref(0)
  events->Array.forEachWithIndex(({item}, at) => {
    let chainId = item->Internal.getItemChainId
    if (
      at === events->Array.length - 1 ||
        (events->Array.getUnsafe(at + 1)).item->Internal.getItemChainId !== chainId
    ) {
      added
      ->Array.push({
        Runtime.chainId,
        blockNumbers: Uint32Array.fromArray(
          events
          ->Array.slice(~start=from.contents, ~end=at + 1)
          ->Array.map(({item}) => item->Internal.getItemBlockNumber),
        ),
      })
      ->ignore
      from := at + 1
    }
  })
  added
}

// Forgets every run and row, and the events from `end` on. Those of the chunks left follow
// again.
let startOver = (loop: t, ~end) => {
  loop->forgetRuns
  loop.events->setLength((end -. loop.front)->Float.toInt)
}

let batchEnd = (loop: t) =>
  switch loop.batch {
  | Some({end}) => end
  | None => loop.front
  }

let startOverWithChunks = (loop: t, ~isRolledBack=false) => {
  let end = loop->batchEnd
  loop->startOver(~end)
  let addedEvents = loop.chunks->Array.flatMap(({items}) => loop->addItems(items))
  loop->handOver(~startsOverAt=end, ~isRolledBack, ~addedEvents)
}

// The items of a batch of the chain to come, after those of the chunk `follows`
// names: what JavaScript was handed after that one is not to be run any more, nor
// is any of the chain where it names none.
let receiveChunk = (loop: t, ~chainId, ~number, ~follows, items) => {
  let left = loop.chunks->Array.filter(chunk =>
    chunk.chainId !== chainId ||
      switch follows {
      | Some(follows) => chunk.chunkNumber <= follows
      | None => false
      }
  )
  let isAnyDropped = left->Array.length < loop.chunks->Array.length
  loop.chunks = left
  loop.chunks->Array.push({chunkNumber: number, chainId, items})->ignore
  if isAnyDropped {
    loop->startOverWithChunks
  } else {
    let addedEvents = loop->addItems(items)
    loop->handOver(~addedEvents)
  }
}

// Every item handed over may be of blocks a rollback took back.
let rollBack = (loop: t) => {
  loop.chunks = []
  loop->forgetCalls
  loop->startOverWithChunks(~isRolledBack=true)
}

// The items of the batch that starts, in order. Its events are the next, or all start over.
let takeBatch = (
  loop: t,
  ~chains: array<Runtime.chainItems>,
  ~startsOver,
  ~read: (~chainId: ChainId.t, ChainBuffer.builtItems) => array<Internal.item>,
) => {
  // What ran ahead may have left out what a block left.
  let isBlockLost =
    !loop.keepsBlocks &&
    loop.runtime.params.hostState->HostState.historyChainIds->Utils.Array.notEmpty
  loop.keepsBlocks = loop.keepsBlocks || isBlockLost
  let startsOver = startsOver || (isBlockLost && loop.nextFresh > loop.front)
  let before = loop.chunks
  let taken = chains->Array.map(ofChain =>
    switch ofChain {
    | InChunk({chainId, chunk: number}) =>
      loop.chunks =
        loop.chunks->Array.filter(chunk => chunk.chainId !== chainId || chunk.chunkNumber >= number)
      switch loop.chunks->Array.find(chunk => chunk.chunkNumber === number) {
      | Some(chunk) =>
        loop.chunks = loop.chunks->Array.filter(other => other !== chunk)
        chunk
      | None =>
        JsError.throwWithMessage(
          `Internal error: a batch of chain ${chainId->ChainId.toString} names chunk ${number->Int.toString} of its items, which JavaScript doesn't hold.`,
        )
      }
    | Built({chainId, items}) =>
      loop.chunks = loop.chunks->Array.filter(chunk => chunk.chainId !== chainId)
      {chunkNumber: -1, chainId, items: read(~chainId, items)}
    }
  )
  // The chunks it was handed, then items it wasn't.
  let areNext =
    taken->Array.everyWithIndex((chunk, at) =>
      before->Array.get(at)->Option.getOr(chunk) === chunk
    ) && loop.chunks->Array.length === Math.Int.max(0, before->Array.length - taken->Array.length)
  let items = taken->Array.flatMap(({items}) => items)
  let count = items->Array.filter(HandlerRuntime.hasHandler)->Array.length->Int.toFloat
  let batchEnd = loop.front +. count
  if areNext && !startsOver {
    let unknown = taken->Array.slice(~start=before->Array.length)->Array.flatMap(({items}) => items)
    let addedEvents = loop->addItems(unknown)
    loop->handOver(~addedEvents, ~batchEnd)
  } else {
    let {front} = loop
    loop->startOver(~end=front)
    let addedEvents =
      [items]
      ->Array.concat(loop.chunks->Array.map(({items}) => items))
      ->Array.flatMap(items => loop->addItems(items))
    loop->handOver(~startsOverAt=front, ~addedEvents, ~batchEnd)
  }
  (items, batchEnd)
}

// Resolves once the events of the batch are stored, with the seconds in which there was
// nothing to do but wait.
let whenStored = (loop: t, ~end) =>
  if end <= loop.front {
    Promise.resolve(0.)
  } else {
    loop.secondsWaited = 0.
    loop.idleSince = loop->clock->Clock.readTimeRef
    Promise.make((resolve, reject) => {
      loop.batch = Some({end, resolve: () => resolve(loop.secondsWaited), reject})
      if loop.isIdle {
        loop->watchForStuck
      }
    })
  }
