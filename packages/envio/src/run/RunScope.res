// Which user code is running. Entered around every handler and contract
// register run, and every effect call, so a context finds the run it belongs
// to, work a run starts without awaiting still finds its own run however late
// it finishes, and `console` lines inside user code name what they're about.

// What a handler run handles: an item of the batch, or the rollback of a chain
// for `indexer.onRollback`.
type handlerSubject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t})

// A first run is either kind of run with `context.isPreload` true. Its loads go
// out grouped with the rest of its batch's.
@unboxed
type mode =
  // A first run that may be kept: its reads are recorded and its writes held
  // until the batch reaches its event.
  | Speculative(Speculation.t)
  // A first run that only warms the store for the final run: its writes are
  // dropped. For a handler whose first runs are rarely kept, and for
  // onRollback, which only reads.
  | Preload
  // Its writes go straight to the store: a run of an event whose first run
  // wasn't kept, or a first run the batch kept, so context use after that is
  // refused like any resolved run's.
  | Final

type handlerRun = {
  subject: handlerSubject,
  mutable mode: mode,
  mutable isResolved: bool,
  // Set when a first run is ended early: an effect it called failed. Every
  // later `context` access of the run throws `PreloadAbort.error`, so a handler
  // that catches the error can't go on with entity reads, writes or effects.
  mutable isAborted: bool,
  chainLogger: Logger.t,
  ecosystem: Ecosystem.t,
}

// The run's mode as a context call finds it. A speculative run called once it
// resolved is running work its handler didn't await, so the event runs again
// and its final run refuses the call.
let modeOf = (run: handlerRun) => {
  switch run.mode {
  | Speculative(speculation) if run.isResolved => speculation.mustRunAgain = true
  | Speculative(_) | Preload | Final => ()
  }
  run.mode
}

let isFirstRun = (mode: mode) => mode !== Final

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

type t =
  | Handler(handlerRun)
  | ContractRegister(contractRegisterRun)
  | Effect(effectRun)

type storage
@module("node:async_hooks") @new external makeStorage: unit => storage = "AsyncLocalStorage"
@send external runInStorage: (storage, t, unit => 'r) => 'r = "run"
@send external runInStorage2: (storage, t, ('a, 'b) => 'r, 'a, 'b) => 'r = "run"
@send external getStore: storage => Nullable.t<t> = "getStore"

// Cheap where Node keeps async context in frames, the default from Node 24.
// Before that, using it at all makes every `await` in the process slower.
let storage = makeStorage()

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
  | Effect(_) => ()
  }

// Runs user code inside `scope`. The caller awaits it and calls `resolve` once
// it settles either way, rather than this wrapping it in another promise per
// run; code that throws before its first await throws here, so the await must
// enclose the call. `f` takes its arguments rather than closing over them, so a
// caller passes a function made once instead of one per run.
let enter = (scope, f: ('a, 'b) => promise<'r>, a: 'a, b: 'b) =>
  storage->runInStorage2(scope, f, a, b)

let throwResolved = (~prop, ~runName, ~logger) =>
  Utils.Error.make(
    `Impossible to access context.${prop} after the ${runName} is resolved. Make sure you didn't miss an await in the handler.`,
  )->ErrorHandling.mkLogAndRaise(~logger)

let throwOutside = (~prop) =>
  JsError.throwWithMessage(
    `Impossible to access context.${prop} outside of the handler it was passed to.`,
  )

// The handler run a `context.${prop}` call belongs to. Work a run started
// without awaiting it is caught here once the run has resolved; a first run's
// context stays usable until the batch keeps it, and what it does once resolved
// makes it run again, where the final run catches it.
let currentHandlerRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler(run)) =>
    if run.isAborted {
      throw(PreloadAbort.error)
    }
    if run.isResolved && run.mode === Final {
      throwResolved(~prop, ~runName="handler", ~logger=run->handlerLogger)
    }
    run
  | Some(ContractRegister(_) | Effect(_)) | None => throwOutside(~prop)
  }

let currentContractRegisterRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(ContractRegister(run)) =>
    if run.isResolved {
      throwResolved(~prop, ~runName="contract register", ~logger=run->contractRegisterLogger)
    }
    run
  | Some(Handler(_) | Effect(_)) | None => throwOutside(~prop)
  }

// The logger a `console` line goes through: the scope's, or `root` outside any.
// `None` drops the line. A first run that logs runs again, so its lines come
// from the run that is kept. It is silent only until it resolves: work it
// started that finishes later prints like any other code.
let loggerFor = (root: Logger.t) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({mode: Speculative(speculation), isResolved: false})) =>
    speculation.mustRunAgain = true
    None
  | Some(Handler({mode: Preload, isResolved: false})) => None
  | Some(Handler({mode: Speculative(_) | Preload, isResolved: true})) => Some(root)
  | Some(Handler(run)) => Some(run->handlerLogger)
  | Some(ContractRegister(run)) => Some(run->contractRegisterLogger)
  | Some(Effect(run)) => Some(run->effectLogger)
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
