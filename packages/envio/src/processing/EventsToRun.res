// The events the runs are for, in chunks and batches, and what Rust tells of them.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RunLoop

// Returns what the last event stored so is of.
let storeUpTo = (loop: t, front) => {
  let count = (front -. loop.front)->Float.toInt
  let last = loop.events->Array.get(count - 1)->Option.map(({subject}) => subject)
  if count > 0 {
    loop->stopWatching
    for at in 0 to count - 1 {
      let {run, handler: {stat}} = loop.events->Array.getUnsafe(at)
      switch run->Null.toOption {
      | Some(run) =>
        run.status = Stored
        run->printHeldLines
        run->applyStored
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

exception HandlerError({message: string, exn: exn, logger: Logger.t})

let handlerError = (loop: t, subject: HandlerRun.subject, exn) => {
  let {hostState} = loop.runtime
  let (handler, logger) = switch subject {
  | Item(item) => (
      switch item {
      | Block(_) => "block handler"
      | Event(_) => "event handler"
      | Transaction({name}) => `"${name}" transaction handler`
      },
      hostState->HostState.loggerForItem(item),
    )
  | Rollback({chainId}) => (
      `onRollback handler for chain ${chainId->ChainId.toString}`,
      (hostState->HostState.getChain(~chainId)).logger,
    )
  }
  HandlerError({
    message: `Unexpected error in the ${handler}. Please handle the error to keep the indexer running smoothly.`,
    exn,
    logger,
  })
}

// Every run up to a hand-over counts. So do those since, if each was the next event's and
// found its rows, and those to come.
let goOnInOrder = (loop: t, {position, wrongRows}: Runtime.settled, ~handOvers) =>
  if loop->readsIsPreload {
    // They run in order anyway.
    ()
  } else if wrongRows->TypedArray.length === 0 {
    if !loop.checksRows && loop.irregularIn < handOvers && loop.stretch === Null.null {
      loop->startStretch(~from=loop.nextFresh)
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
    isFrontWaiting,
    hasFailed,
    ?refusal,
    ?effects,
  } as message: Runtime.runHandlers,
) => {
  if !(loop.runtime.hostState->HostState.isStopped) {
    // Whatever it started over since, these events are stored.
    let lastStored = loop->storeUpTo(front)
    effects->Option.forEach(effects =>
      loop->EffectsFromRust.receive(effects, ~lastStored, ~isCurrent=epoch === loop.epoch)
    )
    switch loop.batch {
    | Some({end, resolve}) if front >= end =>
      loop.batch = None
      resolve()
    | _ => ()
    }
  }
  if epoch === loop.epoch && !(loop.runtime.hostState->HostState.isStopped) {
    // The next run of an event starts once the one before heard that it was aborted.
    loop->abortNow
    // It ends what was waited for so far.
    loop->wake(~turn)
    loop.isFrontWaiting = isFrontWaiting
    loop.heardOf = handOvers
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
    | (None, Some({subject, run})) if hasFailed =>
      switch run->Null.toOption {
      | Some({status: Failed((RefusedRows(_) | Persistence.StorageError(_)) as exn)}) =>
        loop->failBatch(exn)
      | Some({status: Failed(exn)}) => loop->failBatch(loop->handlerError(subject, exn))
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

let handlerUseOf = (loop: t, subject: HandlerRun.subject) => {
  let key = switch subject {
  | Item(Event({eventConfig})) => eventConfig->(Utils.magic: Internal.eventConfig => unknown)
  | Item(Block({handler})) => handler->Obj.magic
  | Item(Transaction({handler})) => handler->Obj.magic
  | Rollback({handler}) => handler->Obj.magic
  }
  loop.handlers->Utils.Map.getOrAdd(key, () => {
    stat: switch subject {
    | Item(Event({eventConfig})) =>
      Some(loop.runtime.hostState->HostState.handlerStatFor(eventConfig))
    | Item(Block(_) | Transaction(_)) | Rollback(_) => None
    },
    eventsSinceMiss: 0,
  })
}

let eventsOf = (loop: t, subjects: array<HandlerRun.subject>) => {
  let first = loop.front +. loop.events->Array.length->Int.toFloat
  subjects->Array.mapWithIndex((subject, at) => {
    subject,
    handler: loop->handlerUseOf(subject),
    position: first +. at->Int.toFloat,
    isLastOfChunk: at === subjects->Array.length - 1,
    run: Null.null,
    hadPreload: false,
    repeatedRuns: 0,
    isStuck: false,
    linesPrinted: 0,
    failedCalls: Null.null,
  })
}

// Puts the events after all others.
let addEvents = (loop: t, subjects): array<Runtime.addedEvents> => {
  let events = loop->eventsOf(subjects)
  loop.events->Array.pushMany(events)
  // It may start them already.
  loop->wake(~turn)
  let added = []
  let from = ref(0)
  subjects->Array.forEachWithIndex((subject, at) => {
    let chainId = subject->chainIdOf
    let isLast = switch subjects->Array.get(at + 1) {
    | Some(next) => next->chainIdOf !== chainId
    | None => true
    }
    if isLast {
      added
      ->Array.push({
        Runtime.chainId,
        blockNumbers: Uint32Array.fromArray(
          subjects
          ->Array.slice(~start=from.contents, ~end=at + 1)
          ->Array.map(subject =>
            switch subject {
            | Item(item) => item->Internal.getItemBlockNumber
            // It changes no row.
            | Rollback(_) => 0
            }
          ),
        ),
      })
      ->ignore
      from := at + 1
    }
  })
  added
}

let handledItems = (items): array<HandlerRun.subject> =>
  items->Array.filter(HandlerRuntime.hasHandler)->Array.map(item => HandlerRun.Item(item))

let addItems = (loop: t, items) => loop->addEvents(items->handledItems)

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
  if loop.runtime.hostState->HostState.hasRollbackToReport {
    // The onRollback handlers go first, once the next batch starts over with them.
    ()
  } else if isAnyDropped {
    loop->startOverWithChunks
  } else {
    let addedEvents = loop->addItems(items)
    loop->handOver(~addedEvents)
  }
}

// Every item handed over may be of blocks a rollback took back.
let rollBack = (loop: t) => {
  loop.chunks = []
  // Rust is to know what calls that go on await.
  loop->handOver
  loop->forgetCalls
  loop->startOverWithChunks(~isRolledBack=true)
}

// The items of the batch that starts, in order. Its events are the next, or all start over.
let takeBatch = (
  loop: t,
  ~chains: array<Runtime.chainItems>,
  ~startsOver,
  // Of the rollback the batch carries, which come first.
  ~rollbackEvents: array<HandlerRun.subject>,
  ~read: (~chainId: ChainId.t, ChainBuffer.builtItems) => array<Internal.item>,
) => {
  // What ran ahead may have left out what a block left.
  let isBlockLost =
    !loop.keepsBlocks && loop.runtime.hostState->HostState.historyChainIds->Utils.Array.notEmpty
  loop.keepsBlocks = loop.keepsBlocks || isBlockLost
  let startsOver =
    startsOver ||
    rollbackEvents->Utils.Array.notEmpty ||
    (isBlockLost && loop.nextFresh > loop.front)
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
  let events = rollbackEvents->Array.concat(items->handledItems)
  let batchEnd = loop.front +. events->Array.length->Int.toFloat
  if areNext && !startsOver {
    let unknown = taken->Array.slice(~start=before->Array.length)->Array.flatMap(({items}) => items)
    let addedEvents = loop->addItems(unknown)
    loop->handOver(~addedEvents, ~batchEnd)
  } else {
    let {front} = loop
    loop->startOver(~end=front)
    let addedEvents =
      [events]
      ->Array.concat(loop.chunks->Array.map(({items}) => items->handledItems))
      ->Array.flatMap(events => loop->addEvents(events))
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
      if loop->readsIsPreload {
        // The runs that count waited for it.
        loop->wake(~turn)
      } else if loop.isIdle {
        loop->watchForStuck
      }
    })
  }
