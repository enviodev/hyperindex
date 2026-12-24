// What JavaScript does for a run the CLI starts (`indexer/host.rs`): it loads
// the handlers and runs them on the indexer Rust made, and type-checks them.
// Rust owns the rest: the config, the indexer and the exit code.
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

let logFailure = (~logger, exn) => logger->Logger.error(exn->HandlerLoader.failureMessage)

let load = (~logger, native) =>
  switch HandlerLoading.prepare(~logger, native) {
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

// Loads the user's handler files and runs them on `indexer`, on as many threads
// as its chains and the machine are good for. Settles once the run ends: true
// once it has finished, false once it failed, which is logged with the chain it
// failed on.
let run = async (~logger, ~indexer) => {
  let config = Config.load()
  let autoLoadFiles = await getAutoLoadFiles(~config)
  let loadStartedAt = Clock.real->Clock.readTimeRef
  let loaded = await HandlerLoading.load(~logger, ~indexer, ~autoLoadFiles)
  let loadedInMs = Clock.real->Clock.secondsSince(loadStartedAt) *. 1000.
  let end = Promise.withResolvers()
  let threads = await HandlerThreads.make(
    ~indexer,
    ~logger,
    ~config,
    ~autoLoadFiles,
    ~loadedInMs,
    ~onThreadEnd=code =>
      code === 1 ? end.resolve(false) : NodeJs.process->NodeJs.exitWithRawCode(code),
  )
  // Draws the run's progress display too, when this process is the one to.
  loaded->HandlerLoading.start(
    ~logger,
    ~indexer,
    ~startHandlerThread=(~threadIndex) =>
      threads->HandlerThreads.start(~threadIndex)->Promise.ignore,
    ~isMainThread=true,
    // The run's one fatal-error handler, invoked once.
    ~onError=errHandler => {
      errHandler->ErrorHandling.log
      end.resolve(false)
    },
    ~onExit=() => {
      logger->Logger.info("Exiting with success")
      end.resolve(true)
    },
  )
  await end.promise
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
