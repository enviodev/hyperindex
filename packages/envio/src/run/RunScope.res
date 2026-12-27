// Which user code is running. Entered around every handler and contract
// register run, and every effect call, so a context finds the run it belongs
// to, work a run starts without awaiting still finds its own run however late
// it finishes, and `console` lines inside user code name what they're about.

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
  caller: HandlerRun.run,
  effectName: string,
  // The handler run's call it is of makes one attempt, and so do the calls the
  // effect makes.
  isForgiven: bool,
  // An effect this one called aborted during its attempt, so the attempt's
  // output is discarded even if the function caught the abort and returned.
  mutable sawAbort: bool,
  // Of the effects this one called.
  usedOutputs: array<EffectState.usedOutput>,
}

// A saved delivery's function, run by the delivery loop after its block
// committed. No handler is waiting on it.
type deliveryRun = {logger: Logger.t}

type t =
  | Handler(HandlerRun.run)
  | PlannedHandler(PlannedRun.run)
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

let contractRegisterLogger = (run: contractRegisterRun) =>
  run.item->Ecosystem.loggerForItem(~ecosystem=run.ecosystem, ~logger=run.chainLogger)

let effectLogger = (run: effectRun) =>
  run.caller->HandlerRun.handlerLogger->Logger.withFields({"effect": run.effectName})

// Runs user code inside `scope`. Code that throws before its first await throws
// here. `f` takes its arguments rather than closing over them, so a caller passes
// a function made once instead of one per run.
let enter = (scope, f: ('a, 'b) => 'r, a: 'a, b: 'b) => storage->runInStorage2(scope, f, a, b)

// Runs what is of no user code, though that may have led to it.
let outside: (unit => unit) => unit = f => storage->runInStorage(%raw(`undefined`), f)

let resolvedError = (~prop, ~runName) =>
  Utils.Error.make(
    `Impossible to access context.${prop} after the ${runName} is resolved. Make sure you didn't miss an await in the handler.`,
  )

let throwResolved = (~prop, ~runName, ~logger) =>
  resolvedError(~prop, ~runName)->ErrorHandling.mkLogAndRaise(~logger)

let throwOutside = (~prop) =>
  JsError.throwWithMessage(
    `Impossible to access context.${prop} outside of the handler it was passed to.`,
  )

let currentHandlerRun = () =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler(run)) => Some(run)
  | _ => None
  }

// The handler run a `context.${prop}` call belongs to. Work a run started without
// awaiting it is caught here once its handler has resolved.
let currentHandlerRunOrThrow = (~prop) =>
  switch currentHandlerRun() {
  | Some({status: Stored} as run) =>
    throwResolved(~prop, ~runName="handler", ~logger=run->HandlerRun.handlerLogger)
  // Only the run that counts says so.
  | Some({status: Done} as run) if !(run->HandlerRun.isNeverStored) =>
    let error = resolvedError(~prop, ~runName="handler")
    run->HandlerRun.onStored(() =>
      error->ErrorHandling.make(~logger=run->HandlerRun.handlerLogger)->ErrorHandling.log
    )
    throw(error)
  // Its event starts again. One that tries again until it works would never let the event
  // loop turn: at some point it only waits.
  | Some({status: Stopped(_) | Dropped} as run) if run.asksWithoutWait < HandlerRun.maxAborts =>
    run.asksWithoutWait = run.asksWithoutWait + 1
    throw(PreloadAbort.error)
  | Some(run) => run
  | None => throwOutside(~prop)
  }

let currentPlannedRun = () =>
  switch storage->getStore->Nullable.toOption {
  | Some(PlannedHandler(run)) => Some(run)
  | _ => None
  }

// The same for the runs Rust plans.
let currentPlannedRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(PlannedHandler(run)) =>
    switch run.status {
    | Running => run
    | Stored => throwResolved(~prop, ~runName="handler", ~logger=run->PlannedRun.logger)
    // Only the run that counts says so.
    | Over =>
      let error = resolvedError(~prop, ~runName="handler")
      run->PlannedRun.print(() =>
        error->ErrorHandling.make(~logger=run->PlannedRun.logger)->ErrorHandling.log
      )
      throw(error)
    | Aborted | Failed(_) | Dropped =>
      run.refusals = run.refusals + 1
      run.refusals > PlannedRun.maxRefusals ? run : throw(PreloadAbort.error)
    }
  | _ => throwOutside(~prop)
  }

let currentContractRegisterRunOrThrow = (~prop) =>
  switch storage->getStore->Nullable.toOption {
  | Some(ContractRegister(run)) =>
    if run.isResolved {
      throwResolved(~prop, ~runName="contract register", ~logger=run->contractRegisterLogger)
    }
    run
  | Some(Handler(_) | PlannedHandler(_) | Effect(_) | Delivery(_)) | None => throwOutside(~prop)
  }

// For a rejection nobody handled. Returns whether it is of a handler run that isn't
// stored. Of one that is, it ends the indexer: what the handler printed may tell why.
let absorbRejection = exn =>
  switch storage->getStore->Nullable.toOption {
  | Some(PlannedHandler(run)) => run->PlannedRun.absorbRejection(exn)
  | Some(Handler(run)) =>
    let isAbsorbed = run->HandlerRun.absorbRejection
    if !isAbsorbed {
      run->HandlerRun.printHeldLines
    }
    isAbsorbed
  | _ => false
  }

// The logger a `console` line goes through: the scope's, or `root` outside any. Work
// left behind by a run another one took the place of prints like any other code.
let loggerFor = (root: Logger.t) =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler({status: Dropped})) => root
  | Some(Handler(run)) => run->HandlerRun.handlerLogger
  | Some(PlannedHandler({status: Dropped})) => root
  | Some(PlannedHandler(run)) => run->PlannedRun.logger
  | Some(ContractRegister(run)) => run->contractRegisterLogger
  | Some(Effect(run)) => run->effectLogger
  | Some(Delivery({logger})) => logger
  | None => root
  }

// Prints a line, or makes a `console` call that moves a counter, a timer or the
// indentation: in a handler once its run is stored. An effect runs once for every run
// that calls it, so its lines print as they come.
let print = line =>
  switch storage->getStore->Nullable.toOption {
  | Some(Handler(run)) => run->HandlerRun.print(line)
  | Some(PlannedHandler(run)) => run->PlannedRun.print(line)
  | _ => line()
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
