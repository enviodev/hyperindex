let runWith = async (args, ~logger) => {
  // Crash on unhandled promise rejections with a readable error.
  // ReScript exceptions compile to plain objects, not Error instances, so Node.js prints "#<Object>".
  NodeJs.globalProcess->NodeJs.onUnhandledRejection(reason => {
    logger->Logger.errorWithExn("Unhandled promise rejection", reason)
    NodeJs.process->NodeJs.exitWithCode(Failure)
  })
  Worker.identify()
  switch Worker.config() {
  | Some(worker) =>
    Worker.bindToSupervisor(~logger)
    if !(await CliHost.runWorker(~logger, ~worker)) {
      NodeJs.process->NodeJs.exitWithCode(Failure)
    }
  | None =>
    switch await Core.runCli(args, ~host=CliHost.make(~logger)->CliHost.toCore) {
    // A command that finishes in Rust: nothing keeps the process up after it.
    | exitCode =>
      switch exitCode->Null.toOption {
      | None => ()
      | Some(0) => NodeJs.process->NodeJs.exitWithCode(Success)
      | Some(_) => NodeJs.process->NodeJs.exitWithCode(Failure)
      }
    | exception exn =>
      CliHost.logFailure(~logger, exn)
      NodeJs.process->NodeJs.exitWithCode(Failure)
    }
  }
}

let run = args =>
  // Every problem with the environment, as one block, before anything starts.
  switch Logger.fromEnvironment() {
  | exception JsExn(error) =>
    Console.error(error->JsExn.message->Option.getOr("Invalid environment"))
    NodeJs.process->NodeJs.exitWithCode(Failure)
    Promise.resolve()
  | logger => runWith(args, ~logger)
  }
