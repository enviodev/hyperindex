// Takes in the events to run, in chunks and batches, and what Rust tells of them.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RunLoop

// The events before `front` are stored. Returns what the last of them was for.
let storeUpTo = (loop: t, front) => {
  let count = (front -. loop.front)->Float.toInt
  let last = loop.events->Array.get(count - 1)->Option.map(({subject}) => subject)
  if count > 0 {
    loop->stopWatching
    for at in 0 to count - 1 {
      let {run, handler: {stat} as handler} as event = loop.events->Array.getUnsafe(at)
      switch run->Null.toOption {
      | Some(run) =>
        if event.isStartedEarly {
          let isKept = run.kind === Early && event.runs === 1
          handler.shareOfEarlyRunsKept =
            handler.shareOfEarlyRunsKept +.
            ((isKept ? 1. : 0.) -. handler.shareOfEarlyRunsKept) *. weightOfOneEarlyRun
        }
        run.status = Stored
        run->printHeldLines
        run->applyStored
      | None => ()
      }
      stat->Option.forEach(HostState.countHandled)
    }
    loop.events->Array.splice(~start=0, ~remove=count, ~insert=[])
    loop.front = front
    loop.nextEventInOrder = Math.max(loop.nextEventInOrder, front)
    loop.firstNeverStarted = Math.max(loop.firstNeverStarted, front)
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

// Goes on in order from the event at `position`, as Rust said after it heard of the hand-over
// `handOvers`. If some event from there on ran already, it runs once more.
//
// It can't if something ran since that may have left or read wrong rows. Rust hears of that, and says
// anew from where to go on. No new event starts until then.
let goInOrderFrom = (loop: t, {position, goesBack, wrongRows}: Runtime.goInOrder, ~handOvers) =>
  if loop->readsIsPreload || loop.stretch !== Null.null {
    // The runs that count go in order anyway.
    ()
  } else if (
    loop.lastHandOverOutOfOrder >= handOvers ||
      (loop.lastHandOverWithRuns >= handOvers && (goesBack || wrongRows->TypedArray.length > 0))
  ) {
    loop.lastHandOverThatHoldsBackNewEvents = loop.handOvers
  } else {
    wrongRows->TypedArray.forEach(number =>
      switch loop.cellsByNumber->Map.get(number) {
      | Some({isAtHand: true} as cell) =>
        loop->letGoOf(cell)
        loop->pushCell(LetsGoOf, cell)
      | _ => ()
      }
    )
    if goesBack {
      // A run that still waits for something, such as a timer, would change rows at hand later.
      for at in (position -. loop.front)->Float.toInt to loop.events->Array.length - 1 {
        switch loop.events->Array.getUnsafe(at) {
        | {run: Value({status: Running} as run)} =>
          loop->recordSeconds(run)
          run->drop
        | _ => ()
        }
      }
      // A row at hand may be right though a later event left it, which counts no more.
      loop.cellsByNumber->Map.forEach(cell =>
        if cell.leftAt >= position {
          cell.leftAt = 0.
        }
      )
      loop.nextEventInOrder = position
    } else {
      loop.nextEventInOrder = loop.firstNeverStarted
    }
    loop->startStretch(~from=loop.nextEventInOrder)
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
    ?goInOrder,
    front,
    isFrontWaiting,
    hasFailed,
    ?refusal,
    ?effects,
  } as message: Runtime.runHandlers,
) => {
  if !(loop.runtime.hostState->HostState.isStopped) {
    // This holds even if everything started over since Rust sent the message.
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
    // An aborted run has to hear of it before its event runs again.
    loop->abortNow
    // This ends the time the batch waited.
    loop->wake(~turn)
    loop.isFrontWaiting = isFrontWaiting
    loop.handOversRustHadTaken = handOvers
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
    loop.messages->Array.push({message, at: 0})->ignore
    loop.mayStartUntil = mayStartUntil
    loop.eventsPerProbe = eventsPerProbe
    goInOrder->Option.forEach(told => loop->goInOrderFrom(told, ~handOvers))
    if loop.usesFilters {
      // Runs that aren't started yet were planned before Rust heard of the latest rows, so those
      // are still to be compared with the filters the runs bring.
      let {message: {handOvers: knownUntil}} = loop.messages->Array.getUnsafe(0)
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
    shareOfEarlyRunsKept: 1.,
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
    runs: 0,
    isStartedEarly: false,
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
            // Rust only uses the block for the rows an event leaves, and this one leaves none.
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

// Forgets every run and row, and the events from `end` on. The caller adds the events of the chunks
// that are left once more.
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

// Takes the items of a later batch of the chain, which come after those of the chunk `follows`.
// Items of the chain that came after that chunk before are dropped. Without `follows`, all are.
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
    // The next batch starts over, because its `onRollback` handlers have to run first.
    ()
  } else if isAnyDropped {
    loop->startOverWithChunks
  } else {
    let addedEvents = loop->addItems(items)
    loop->handOver(~addedEvents)
  }
}

// Drops all items handed over ahead, because they may be of blocks that a rollback took back.
let rollBack = (loop: t) => {
  loop.chunks = []
  // Rust has to know which calls await others, to keep the same ones.
  loop->handOver
  loop->forgetCalls
  loop->startOverWithChunks(~isRolledBack=true)
}

// Starts a batch, and returns its items in order and the position after its last event. Its events
// are the next ones already, or else everything starts over.
let takeBatch = (
  loop: t,
  ~chains: array<Runtime.chainItems>,
  ~startsOver,
  // The events of the rollback that the batch carries. They come first.
  ~rollbackEvents: array<HandlerRun.subject>,
  ~read: (~chainId: ChainId.t, ChainBuffer.builtItems) => array<Internal.item>,
) => {
  // From this batch on rows keep history. Events that ran before may not have told what each block
  // left, so they have to run again.
  let isBlockLost =
    !loop.keepsBlocks && loop.runtime.hostState->HostState.historyChainIds->Utils.Array.notEmpty
  loop.keepsBlocks = loop.keepsBlocks || isBlockLost
  let startsOver =
    startsOver ||
    rollbackEvents->Utils.Array.notEmpty ||
    (isBlockLost && loop.firstNeverStarted > loop.front)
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
  // Whether the batch has the chunks that were handed over, in the same order, and then maybe more.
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

// Resolves once the events of the batch are stored, with the time in seconds that was only waited.
let whenStored = (loop: t, ~end) =>
  if end <= loop.front {
    Promise.resolve(0.)
  } else {
    loop.secondsWaited = 0.
    loop.idleSince = loop->clock->Clock.readTimeRef
    Promise.make((resolve, reject) => {
      loop.batch = Some({end, resolve: () => resolve(loop.secondsWaited), reject})
      if loop->readsIsPreload {
        // The runs that count may start now.
        loop->wake(~turn)
      } else if loop.isIdle {
        loop->watchForStuck
      }
    })
  }
