// What JavaScript does for a run the CLI starts (`indexer/host.rs`): it loads
// the handlers and runs them on the indexer Rust made, and type-checks them.
// Rust owns the rest: the config, the split, the indexer and the exit code.
//
// Every function here logs its own failure and reports it as `false`, so Rust
// only has to decide what the process exits with.

type startIndexerOptions = {holdRealtime: bool}

type superviseOptions = {
  workers: array<Supervisor.worker>,
  reset: bool,
  // Set over the supervisor's environment in every worker's.
  env: dict<string>,
}

type t = {
  // The process's logger: Rust logs through the same one.
  logger: Logger.native,
  load: Core.projectConfig => bool,
  typeCheck: unit => promise<bool>,
  startIndexer: (Indexer.t, startIndexerOptions) => promise<bool>,
  supervise: superviseOptions => promise<bool>,
}

// Logs the exception's own message and the user code it came from, such as the
// line of a handler file that threw while loading. Wrapping it in an `err`
// field buries the real cause under a nested `err: { type, message, stack,
// ... }` block.
let logFailure = (~logger, exn) => {
  let message = switch exn->JsExn.anyToExnInternal {
  | JsExn(e) => e->UserStack.summarize->Option.getOr("Failed at initialization")
  | _ => "Failed at initialization"
  }
  logger->Logger.error(message)
}

// Makes `native` the process's config, and gets the process ready to load
// handler files: they log through `console` as they load and run, so routed,
// their lines reach the run's log, its levels and the display like the
// indexer's, and nothing in the process writes the terminal behind the
// display's back.
let load = (~logger, native) =>
  switch {
    Config.setLoaded(native)
    // The getters read the config until an indexer is made.
    Main.setGlobalIndexer(None)
    let _: unit => unit = logger->Logger.routeConsole(~loggerFor=RunScope.loggerFor)
    // An unsupported Node fails here, before the database is touched.
    HandlerLoader.registerTsHooks()
  } {
  | () => true
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

let typeCheck = async (~logger) =>
  switch {
    let config = Config.load()
    let autoLoadFiles = await HandlerLoader.getAutoLoadFiles(~config)
    await HandlerLoader.typeCheck(~config, ~logger, ~autoLoadFiles)
  } {
  | () => true
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

// Loads the user's handler files and runs them on `indexer`. Settles once the
// run ends: true once it has finished, false once it failed, which is logged
// with the chain it failed on.
let run = async (~logger, ~indexer, ~holdRealtime, ~onExit) => {
  let config = Config.load()
  let storage = Storage.make(~client=indexer)
  // Before handler files load: they may read the indexer's chains at module
  // top level, which should show the database's state.
  Main.setGlobalIndexer(Some(indexer))

  // Loads user handler files, which register their calls into the global
  // `HandlerRegister` as a side effect; this returns them compiled into
  // per-chain registrations. `config` itself holds only event definitions.
  let autoLoadFiles = await HandlerLoader.getAutoLoadFiles(~config)
  let registrations = await HandlerLoader.registerAllHandlers(~config, ~logger, ~autoLoadFiles)

  await Promise.make((resolve, _) => {
    NodeRuntime.startCollectors()
    let stateRef = ref(None)
    let state = HostState.makeFromDbState(
      ~config,
      ~logger,
      ~storage,
      ~indexer,
      ~registrations,
      // Whether the indexer stays alive after all chains finish, and whether
      // the console API is exposed: `envio dev`.
      ~isDevelopmentMode=config.isDev,
      ~holdRealtime,
      // The run's one fatal-error handler, invoked once.
      ~onError=errHandler => {
        errHandler->ErrorHandling.log
        resolve(false)
      },
      // Only called once the run is going, so the state is there.
      ~onExit=() => onExit(~resolve, ~state=stateRef.contents->Option.getUnsafe),
    )
    stateRef := Some(state)
    Main.setHostState(state)
    // Draws the run's progress display too, when this process is the one to.
    state->RuntimeHost.start
    Worker.bindRun(
      ~report=() => state->HostState.workerReport,
      ~onReleaseRealtime=() => state->HostState.runtime->Runtime.releaseRealtime,
    )
  })
}

let startIndexer = async (~logger, indexer, {holdRealtime}) =>
  switch await run(~logger, ~indexer, ~holdRealtime, ~onExit=(~resolve, ~state as _) => {
    logger->Logger.info("Exiting with success")
    resolve(true)
  }) {
  | finished => finished
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

let supervise = async (~logger, {workers, reset, env}) =>
  switch await Supervisor.run(~config=Config.load(), ~logger, ~workers, ~reset, ~env) {
  | () => true
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

let make = (~logger: Logger.t): t => {
  logger: logger.output.native,
  load: native => load(~logger, native),
  typeCheck: () => typeCheck(~logger),
  startIndexer: (indexer, options) => startIndexer(~logger, indexer, options),
  supervise: options => supervise(~logger, options),
}

// A split run's worker: the process its supervisor forked to drive a subset
// of the chains. Its working directory, its environment and the chains it
// drives all came with the fork.
let runWorker = async (~logger, ~worker: Worker.config) =>
  switch {
    Config.setSource({command: {isolatedChains: worker.chainIds, isDev: worker.isDev}})
    let config = Config.load()
    let _: unit => unit = logger->Logger.routeConsole(~loggerFor=RunScope.loggerFor)
    HandlerLoader.registerTsHooks()
    // A worker reports through its supervisor, which owns the one server and
    // the one display the run has, and has checked the handlers already.
    let indexer = await Indexer.make(
      ~config,
      ~purpose=Index,
      ~reset=false,
      ~isDevelopmentMode=config.isDev,
      ~logger,
    )
    await run(~logger, ~indexer, ~holdRealtime=worker.holdRealtime, ~onExit=(~resolve as _, ~state) => {
      logger->Logger.info("Exiting with success")
      Worker.exitAfterReporting(~report=state->HostState.workerReport)
    })
  } {
  | finished => finished
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

external toCore: t => Core.cliHost = "%identity"
