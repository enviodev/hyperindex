// What JavaScript does for a run the CLI starts (`indexer/host.rs`): it loads
// the handlers and runs them on the indexer Rust made, and type-checks them.
// Rust owns the rest: the config, the split, the indexer and the exit code.
//
// Every function here logs its own failure and reports it as `false`, so Rust
// only has to decide what the process exits with.

type startIndexerOptions = {holdRealtime: bool}

type t = {
  // The process's logger: Rust logs through the same one.
  logger: Logger.native,
  load: Core.projectConfig => bool,
  typeCheck: unit => promise<bool>,
  startIndexer: (Indexer.t, startIndexerOptions) => promise<bool>,
  // What a split run's worker reports to its supervisor: null until the run
  // has started.
  workerReport: unit => Null.t<HostState.workerReport>,
  // The supervisor's go-ahead: every chain of the run reached the head.
  releaseRealtime: unit => unit,
}

// The run this process is running, once it has started.
%%private(let running: ref<option<HostState.t>> = ref(None))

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
    running := Some(state)
    Main.setHostState(state)
    // Draws the run's progress display too, when this process is the one to.
    state->RuntimeHost.start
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

let make = (~logger: Logger.t): t => {
  logger: logger.output.native,
  load: native => load(~logger, native),
  typeCheck: () => typeCheck(~logger),
  startIndexer: (indexer, options) => startIndexer(~logger, indexer, options),
  workerReport: () => running.contents->Option.map(HostState.workerReport)->Null.fromOption,
  releaseRealtime: () =>
    running.contents->Option.forEach(state => state->HostState.runtime->Runtime.releaseRealtime),
}

external toCore: t => Core.cliHost = "%identity"
