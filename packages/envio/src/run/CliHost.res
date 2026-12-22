// What JavaScript does for a run the CLI starts (`indexer/host.rs`): it loads
// the handlers and runs them on the indexer Rust made, and type-checks them.
// Rust owns the rest: the config, the split, the indexer and the exit code.
//
// Every function here logs its own failure and reports it as `false`, so Rust
// only has to decide what the process exits with.

type t = {
  // The process's logger: Rust logs through the same one.
  logger: Logger.native,
  load: Core.runConfig => bool,
  typeCheck: unit => promise<bool>,
  startIndexer: Indexer.t => promise<bool>,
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
    let _: unit => unit =
      logger->Logger.routeConsole(
        ~loggerFor=RunScope.loggerFor,
        ~holdLine=RunScope.holdLine,
        ~holdCall=RunScope.holdCall,
      )
    // An unsupported Node fails here, before the database is touched.
    HandlerLoader.registerTsHooks()
  } {
  | () => true
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

// The handler files, found once: the type check and the run read the same.
let autoLoadFiles = ref(None)
let getAutoLoadFiles = (~config) =>
  switch autoLoadFiles.contents {
  | Some(files) => files
  | None =>
    let files = HandlerLoader.getAutoLoadFiles(~config)
    autoLoadFiles := Some(files)
    files
  }

let typeCheck = async (~logger) =>
  switch {
    let config = Config.load()
    let autoLoadFiles = await getAutoLoadFiles(~config)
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
let run = async (~logger, ~indexer) => {
  let config = Config.load()
  let storage = Storage.make(~client=indexer)
  // Before handler files load: they may read the indexer's chains at module
  // top level, which should show the database's state.
  Main.setGlobalIndexer(Some(indexer))

  // Loads user handler files, which register their calls into the global
  // `HandlerRegister` as a side effect; this returns them compiled into
  // per-chain registrations. `config` itself holds only event definitions.
  let autoLoadFiles = await getAutoLoadFiles(~config)
  let registrations = await HandlerLoader.registerAllHandlers(~config, ~logger, ~autoLoadFiles)
  // After the handler files loaded, which create the effects. A delivery is
  // saved under the id its effect is registered with.
  let registeredEffects = await DeliveryLoop.registerEffects(
    ~storage,
    ~effects=HandlerRegister.activeEffects(),
  )

  await Promise.make((resolve, _) => {
    NodeRuntime.startCollectors()
    let state = HostState.makeFromDbState(
      ~config,
      ~logger,
      ~storage,
      ~indexer,
      ~registrations,
      // The run's one fatal-error handler, invoked once.
      ~onError=errHandler => {
        errHandler->ErrorHandling.log
        resolve(false)
      },
      ~onExit=() => {
        logger->Logger.info("Exiting with success")
        resolve(true)
      },
      ~registeredEffects,
    )
    // Draws the run's progress display too, when this process is the one to.
    state->RuntimeHost.start
  })
}

let startIndexer = async (~logger, indexer) =>
  switch await run(~logger, ~indexer) {
  | finished => finished
  | exception exn =>
    logFailure(~logger, exn)
    false
  }

let make = (~logger: Logger.t): t => {
  logger: logger.output.native,
  load: native => load(~logger, native),
  typeCheck: () => typeCheck(~logger),
  startIndexer: indexer => startIndexer(~logger, indexer),
}

external toCore: t => Core.cliHost = "%identity"
