let runWith = async (args, ~logger) => {
  // Crash on unhandled promise rejections with a readable error.
  // ReScript exceptions compile to plain objects, not Error instances, so Node.js prints "#<Object>".
  NodeJs.globalProcess->NodeJs.onUnhandledRejection(reason => {
    // A run that counts for nothing may leave a promise of its own that nobody awaits
    // yet. The run that counts for its event does the same, if it has to.
    if !(reason->PreloadAbort.is || RunScope.isInRunNotKept()) {
      logger->Logger.errorWithExn("Unhandled promise rejection", reason)
      NodeJs.process->NodeJs.exitWithCode(Failure)
    }
  })
  switch (await Core.runCli(args, ~host=CliHost.make(~logger)->CliHost.toCore))->Null.toOption {
  // A command that finishes in Rust: nothing keeps the process up after it.
  | None => ()
  | Some(0) => NodeJs.process->NodeJs.exitWithCode(Success)
  | Some(_) => NodeJs.process->NodeJs.exitWithCode(Failure)
  | exception exn =>
    CliHost.logFailure(~logger, exn)
    NodeJs.process->NodeJs.exitWithCode(Failure)
  }
}

let run = args => {
  Core.getAddon().loadProjectDotenv(args)
  // Every problem with the environment, as one block, before anything starts.
  switch Logger.fromEnvironment() {
  | exception JsExn(error) =>
    Console.error(error->JsExn.message->Option.getOr("Invalid environment"))
    NodeJs.process->NodeJs.exitWithCode(Failure)
    Promise.resolve()
  | logger => runWith(args, ~logger)
  }
}
