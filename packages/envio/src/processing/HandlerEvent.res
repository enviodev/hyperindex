// One event for a handler to handle, with what its runs leave for the next.

// What a handler run handles: an item of the batch, or the rollback of a chain
// for `indexer.onRollback`.
type subject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t, handler: Internal.onRollbackHandler, rollback: Internal.rollback})

type askedFilter = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  filter: EntityFilter.t,
}

// `'run` is HandlerAttempt.t.
type t<'run> = {
  subject: subject,
  // What earlier events showed of its handler. None for an onRollback.
  depth: option<RunDepth.t>,
  // Its place among all the events JavaScript was handed. Events nearer the
  // front have lower ones, but for those of chains whose batches overtook.
  position: float,
  mutable hasRun: bool,
  // Some run of it is over.
  mutable hasFinishedRun: bool,
  // Its run ahead of the front until the front gets to it, unless that was to stop
  // on the way.
  mutable run: Null.t<'run>,
  // The same, settled once it is over.
  mutable ahead: Null.t<promise<unit>>,
  // What effect calls of its handler failed with, by effect and input, but for
  // failures that were forgiven. A run told so waits for nothing.
  mutable failedCalls: Null.t<Map.t<string, exn>>,
  // What it filtered on before its batch ran: read for it as the batch starts.
  mutable askedFilters: Null.t<array<askedFilter>>,
  // How many of its log lines are printed: its next run starts with the same.
  mutable printedLines: int,
}

let make = (~subject, ~depth, ~position): t<'run> => {
  subject,
  depth,
  position,
  hasRun: false,
  hasFinishedRun: false,
  run: Null.null,
  ahead: Null.null,
  failedCalls: Null.null,
  askedFilters: Null.null,
  printedLines: 0,
}

let failedCall = (event: t<'run>, key) =>
  switch event.failedCalls->Null.toOption {
  | Some(calls) => calls->Map.get(key)
  | None => None
  }

let noteFailedCall = (event: t<'run>, key, exn) => {
  let calls = switch event.failedCalls->Null.toOption {
  | Some(calls) => calls
  | None =>
    let calls = Map.make()
    event.failedCalls = calls->Null.make
    calls
  }
  calls->Map.set(key, exn)
}
