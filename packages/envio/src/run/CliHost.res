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

type runEnd = Finished | FailedAndLogged | HandlerExited(int)

// Runs `indexer` on worker threads, which load the user's handler files, as many
// as its chains and the machine are good for. Settles once the run ends: true
// once it has finished, false once it failed, which is logged with the chain it
// failed on.
let run = async (~logger, ~indexer) => {
  let config = Config.load()
  let autoLoadFiles = await getAutoLoadFiles(~config)
  let end = Promise.withResolvers()
  // The run's one fatal-error handler, invoked once.
  let onError = errHandler => {
    errHandler->ErrorHandling.log
    end.resolve(FailedAndLogged)
  }
  let onExit = () => {
    logger->Logger.info("Exiting with success")
    end.resolve(Finished)
  }
  let threads = HandlerThreads.make(~indexer, ~logger, ~config, ~autoLoadFiles, ~onThreadEnd=code =>
    end.resolve(HandlerExited(code))
  )
  switch await threads->HandlerThreads.start(~onError, ~onExit) {
  | Ok() => ()
  // What loads on no worker may still load here. Files that load nowhere fail
  // here as they would anywhere.
  | Error(reason) =>
    indexer->Indexer.refuseHandlerThread
    let loaded = await HandlerLoading.load(~logger, ~indexer, ~autoLoadFiles)
    logger->Logger.warn(
      `The handler files load on the main thread only, so the indexer handles one batch at a time and stops when the handlers run out of memory. On a worker thread they failed: ${reason}\nMake them loadable on a worker thread for faster indexing, and for the indexer to go on when handlers run out of memory.`,
    )
    loaded->HandlerLoading.start(~logger, ~indexer, ~isMainThread=true, ~onError, ~onExit)
  }
  let runEnd = await end.promise
  await threads->HandlerThreads.end
  switch runEnd {
  | Finished => true
  | FailedAndLogged => false
  | HandlerExited(code) => NodeJs.process->NodeJs.exitWithRawCode(code)
  }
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
