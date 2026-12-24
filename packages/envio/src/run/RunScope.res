// Which user code is running. Entered around every handler and contract
// register run, and every effect call, so a context finds the run it belongs
// to, work a run starts without awaiting still finds its own run however late
// it finishes, and `console` lines inside user code name what they're about.

// What a handler run handles: an item of the batch, or the rollback of a chain
// for `indexer.onRollback`.
type handlerSubject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t})

type handlerRun = {
  subject: handlerSubject,
  // A preload run is silent until it resolves, and its writes are no-ops, so
  // its context stays usable after it resolves.
  isPreload: bool,
  mutable isResolved: bool,
  // Set when a preload run is ended early: an effect it called failed. Every
  // later `context` access of the run throws `PreloadAbort.error`, so a handler
  // that catches the error can't go on with entity reads, writes or effects.
  mutable isAborted: bool,
  chainLogger: Logger.t,
  ecosystem: Ecosystem.t,
}

// Runs at fetch time, before its item's handlers. The addresses it adds go
// into the fetch response's registrations.
type contractRegisterRun = {
  item: Internal.item,
  mutable isResolved: bool,
  chainLogger: Logger.t,
  ecosystem: Ecosystem.t,
  registrations: array<AddressStore.registration>,
}

// An effect call is shared by the runs that asked for it, so it is told by the
// run that triggered it.
type effectRun = {
  caller: handlerRun,
  effectName: string,
  // An effect this one called aborted during its attempt, so the attempt's
  // output is discarded even if the function caught the abort and returned.
  mutable sawAbort: bool,
}

// A saved delivery's function, run by the delivery loop after its block
// committed. No handler is waiting on it.
type deliveryRun = {logger: Logger.t}

type t =
  | Handler(handlerRun)
  | ContractRegister(contractRegisterRun)
  | Effect(effectRun)
  | Delivery(deliveryRun)

type storage
@module("node:async_hooks") @new external makeStorage: unit => storage = "AsyncLocalStorage"
@send external runInStorage: (storage, t, unit => 'r) => 'r = "run"
@send external runInStorage2: (storage, t, ('a, 'b) => 'r, 'a, 'b) => 'r = "run"
@send external getStore: storage => Nullable.t<t> = "getStore"

// Cheap where Node keeps async context in frames, the default from Node 24.
// Before that, using it at all makes every `await` in the process slower.
let storage = makeStorage()

// 1 once the main thread's handlers ran out of memory and the run gave their
// blocks to another thread, which Rust writes. No handler starts from then on,
// and one that runs ends at its next use of `context`, which frees what it holds.
let abandonedFlag = Int32Array.fromLength(1)
let areHandlersAbandoned = () => abandonedFlag->TypedArray.get(0) === Some(1)
let abandonedMessage = "Not a real error. The indexer ran out of memory, so Envio ended this handler's run, and runs the handler again on another thread. Do not rely on catching this: `context` no longer works in the ended run."
let throwIfAbandoned = () =>
  if areHandlersAbandoned() {
    JsError.throwWithMessage(abandonedMessage)
  }
// A handler that starts several calls and awaits them one by one leaves the
// others rejected with nobody to catch them.
let isAbandonedError = (thrown: 'thrown) =>
  switch thrown->JsExn.anyToExnInternal {
  | JsExn(error) => error->JsExn.message === Some(abandonedMessage)
  | _ => false
  }

let handlerChainId = (run: handlerRun) =>
  switch run.subject {
  | Item(item) => item->Internal.getItemChainId
  | Rollback({chainId}) => chainId
  }

// What the run changes belongs to: its item's block, or for onRollback the
// rollback's diff, which the same write commits.
let handlerChangeBlock = (run: handlerRun): ChangeBlock.t =>
  switch run.subject {
  | Item(item) => Block(item->Internal.getItemBlockNumber)
  | Rollback(_) => RollbackDiff
  }

let handlerLogger = (run: handlerRun) =>
  switch run.subject {
  | Item(item) => item->Ecosystem.loggerForItem(~ecosystem=run.ecosystem, ~logger=run.chainLogger)
  | Rollback(_) => run.chainLogger->Logger.withFields({"handler": "onRollback"})
  }

let contractRegisterLogger = (run: contractRegisterRun) =>
  run.item->Ecosystem.loggerForItem(~ecosystem=run.ecosystem, ~logger=run.chainLogger)

let effectLogger = (run: effectRun) =>
  run.caller->handlerLogger->Logger.withFields({"effect": run.effectName})

let resolve = scope =>
  switch scope {
  | Handler(run) => run.isResolved = true
  | ContractRegister(run) => run.isResolved = true
  | Effect(_) | Delivery(_) => ()
  }

// Runs user code inside `scope`. The caller awaits it and calls `resolve` once
// it settles either way, rather than this wrapping it in another promise per
// run; code that throws before its first await throws here, so the await must
// enclose the call. `f` takes its arguments rather than closing over them, so a
// caller passes a function made once instead of one per run.
let enter = (scope, f: ('a, 'b) => promise<'r>, a: 'a, b: 'b) => {
  throwIfAbandoned()
  storage->runInStorage2(scope, f, a, b)
}

let throwResolved = (~prop, ~runName, ~logger) =>
  Utils.Error.make(
    `Impossible to access context.${prop} after the ${runName} is resolved. Make sure you didn't miss an await in the handler.`,
  )->ErrorHandling.mkLogAndRaise(~logger)

let throwOutside = (~prop) =>
  JsError.throwWithMessage(
    `Impossible to access context.${prop} outside of the handler it was passed to.`,
  )

// The handler run a `context.${prop}` call belongs to. Work a run started
// without awaiting it is caught here once the run has resolved; a preload
// run's context stays usable, since its writes are no-ops anyway.
let currentHandlerRunOrThrow = (~prop) => {
  throwIfAbandoned()
  switch storage->getStore->Nullable.toOption {
  | Some(Handler(run)) =>
    if run.isAborted {
      throw(PreloadAbort.error)
    }
    if run.isResolved && !run.isPreload {
      throwResolved(~prop, ~runName="handler", ~logger=run->handlerLogger)
    }
    run
  | Some(ContractRegister(_) | Effect(_) | Delivery(_)) | None => throwOutside(~prop)
  }
}

let currentContractRegisterRunOrThrow = (~prop) => {
  throwIfAbandoned()
  switch storage->getStore->Nullable.toOption {
  | Some(ContractRegister(run)) =>
    if run.isResolved {
      throwResolved(~prop, ~runName="contract register", ~logger=run->contractRegisterLogger)
    }
    run
  | Some(Handler(_) | Effect(_) | Delivery(_)) | None => throwOutside(~prop)
  }
}

// The logger a `console` line goes through: the scope's, or `root` outside any.
// `None` drops the line. A preload run is silent only until it resolves: work
// it started that finishes later prints like any other code.
let loggerFor = (root: Logger.t) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({isPreload: true, isResolved: false})) => None
  | Some(Handler({isPreload: true, isResolved: true})) => Some(root)
  | Some(Handler(run)) => Some(run->handlerLogger)
  | Some(ContractRegister(run)) => Some(run->contractRegisterLogger)
  | Some(Effect(run)) => Some(run->effectLogger)
  | Some(Delivery({logger})) => Some(logger)
  | None => Some(root)
  }

// An effect context carries its effect run under a symbol, so it stays out of
// what user code sees when it inspects the context.
let effectRunKey: Symbol.t = %raw(`Symbol("envio.effectRun")`)
@set_index external setEffectRun: (Internal.effectContext, Symbol.t, effectRun) => unit = ""
@get_index external getEffectRun: (Internal.effectContext, Symbol.t) => effectRun = ""

let attachEffectRun = (context, run) => context->setEffectRun(effectRunKey, run)
let effectRunOf = context => context->getEffectRun(effectRunKey)

let enterEffect = (context, f) => storage->runInStorage(Effect(context->effectRunOf), f)

let enterDelivery = (run: deliveryRun, f) => storage->runInStorage(Delivery(run), f)
