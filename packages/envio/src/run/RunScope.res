// Which user code is running. Entered around every handler and contract
// register run, and every effect call, so a context finds the run it belongs
// to, work a run starts without awaiting still finds its own run however late
// it finishes, and `console` lines inside user code name what they're about.

type handlerSubject = HandlerEvent.subject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t, handler: Internal.onRollbackHandler, rollback: Internal.rollback})

type handlerRun = {
  mutable subject: handlerSubject,
  // What the run read and would change, held until its batch keeps it.
  attempt: HandlerAttempt.t,
  mutable isResolved: bool,
  hostState: HostState.t,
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
  // The handler run's call it is of makes one attempt, and so do the calls the
  // effect makes.
  isForgiven: bool,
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

// A run to go on with once the slice it started in is over (HandlerAttempt.ahead).
let outlivingSlice = ({attempt} as run: handlerRun) =>
  switch attempt.kind {
  | Ahead({isShared: true} as ahead) => {
      ...run,
      attempt: {...attempt, kind: Ahead({...ahead, isShared: false})},
    }
  | Ahead(_) | Front(_) => run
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
  | Item(item) => run.hostState->HostState.loggerForItem(item)
  | Rollback({chainId}) =>
    (run.hostState->HostState.getChain(~chainId)).logger->Logger.withFields({
      "handler": "onRollback",
    })
  }

let contractRegisterLogger = (run: contractRegisterRun) =>
  run.item->Ecosystem.loggerForItem(~ecosystem=run.ecosystem, ~logger=run.chainLogger)

let effectLogger = (run: effectRun) =>
  run.caller->handlerLogger->Logger.withFields({"effect": run.effectName})

// Runs user code inside `scope`. The caller awaits it and sets its run's
// `isResolved` once it settles either way, rather than this wrapping it in another promise per
// run; code that throws before its first await throws here, so the await must
// enclose the call. `f` takes its arguments rather than closing over them, so a
// caller passes a function made once instead of one per run.
let enter = (scope, f: ('a, 'b) => 'r, a: 'a, b: 'b) => storage->runInStorage2(scope, f, a, b)

let throwResolved = (~prop, ~runName, ~logger) =>
  Utils.Error.make(
    `Impossible to access context.${prop} after the ${runName} is resolved. Make sure you didn't miss an await in the handler.`,
  )->ErrorHandling.mkLogAndRaise(~logger)

let throwOutside = (~prop) =>
  JsError.throwWithMessage(
    `Impossible to access context.${prop} outside of the handler it was passed to.`,
  )

let inAskedOrder = ({attempt, hostState}: handlerRun, ~asked, call) =>
  attempt->HandlerAttempt.inAskedOrder(~asked, ~clock=hostState->HostState.clock, call)

// Answers what a run that stopped had asked for, to the run that waits for it now: with
// what `read` gives that run, unless it is over as well.
let answerCutRead = (read: handlerRun => promise<'a>) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({attempt} as run)) if !(attempt->HandlerAttempt.isStopped) =>
    run->inAskedOrder(~asked=Rows, read(run))
  | _ => PreloadAbort.rejected
  }

// The handler run a `context.${prop}` call belongs to. Work a run started
// without awaiting it is caught here once the run has resolved, unless it isn't
// kept: the one that is says so.
let currentHandlerRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({attempt} as run)) =>
    if attempt->HandlerAttempt.isOver {
      throw(PreloadAbort.error)
    }
    if run.isResolved && (attempt.isKept || attempt->HandlerAttempt.mayCount) {
      throwResolved(~prop, ~runName="handler", ~logger=run->handlerLogger)
    }
    run
  | Some(ContractRegister(_) | Effect(_) | Delivery(_)) | None => throwOutside(~prop)
  }

let currentContractRegisterRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(ContractRegister(run)) =>
    if run.isResolved {
      throwResolved(~prop, ~runName="contract register", ~logger=run->contractRegisterLogger)
    }
    run
  | Some(Handler(_) | Effect(_) | Delivery(_)) | None => throwOutside(~prop)
  }

// Whether what goes on is of a handler run that isn't kept.
let isInRunNotKept = () =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({attempt})) => !attempt.isKept && !(attempt->HandlerAttempt.mayCount)
  | _ => false
  }

// The logger a `console` line goes through: the scope's, or `root` outside any.
// `None` drops the line. Work a run set aside started prints like any other
// code once it finishes later.
let loggerFor = (root: Logger.t) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({attempt: {isSetAside: true}})) => Some(root)
  | Some(Handler(run)) => Some(run->handlerLogger)
  | Some(ContractRegister(run)) => Some(run->contractRegisterLogger)
  | Some(Effect(run)) => Some(run->effectLogger)
  | Some(Delivery({logger})) => Some(logger)
  | None => Some(root)
  }

// Whether a line a handler run writes, or a `console` call that moves a counter,
// a timer or the indentation, is not to be made: another run of its event makes
// it. Never outside a handler run, nor in an effect, which runs once for every
// run that calls it.
let dropsLine = () =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({attempt})) => attempt->HandlerAttempt.dropsLine
  | _ => false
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
