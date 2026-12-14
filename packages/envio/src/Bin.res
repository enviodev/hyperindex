@val external processChdir: string => unit = "process.chdir"
let setEnvVar: (string, string) => unit = %raw(`(k, v) => { process.env[k] = v; }`)

// Wire format mirrors the Rust `executor::Command` enum: a tagged JSON
// object with a `kind` discriminator.
type startCmd = {
  reset: bool,
  cwd: string,
  env: dict<JSON.t>,
  config: Core.loadConfigOptions,
}
type migrateCmd = {reset: bool, config: Core.loadConfigOptions}
type dropSchemaCmd = {config: Core.loadConfigOptions}

type command =
  | Start(startCmd)
  | Migrate(migrateCmd)
  | DropSchema(dropSchemaCmd)

let decodeCommand = (json: JSON.t): command => {
  let obj = switch json->JSON.Decode.object {
  | Some(o) => o
  | None => JsError.throwWithMessage("Invalid command payload: not an object")
  }
  let kind = switch obj->Dict.get("kind")->Option.flatMap(JSON.Decode.string) {
  | Some(k) => k
  | None => JsError.throwWithMessage("Invalid command payload: missing kind")
  }
  switch kind {
  | "start" => Start(json->(Utils.magic: JSON.t => startCmd))
  | "migrate" => Migrate(json->(Utils.magic: JSON.t => migrateCmd))
  | "drop-schema" => DropSchema(json->(Utils.magic: JSON.t => dropSchemaCmd))
  | other => JsError.throwWithMessage(`Unknown command kind: ${other}`)
  }
}

let applyEnv = (env: dict<JSON.t>) =>
  env->Dict.forEachWithKey((value, key) => {
    switch value->JSON.Decode.string {
    | Some(v) => setEnvVar(key, v)
    | None => ()
    }
  })

let runWith = async (args, ~env, ~logger) => {
  // Crash on unhandled promise rejections with a readable error.
  // ReScript exceptions compile to plain objects, not Error instances, so Node.js prints "#<Object>".
  NodeJs.globalProcess->NodeJs.onUnhandledRejection(reason => {
    logger->Logger.errorWithExn("Unhandled promise rejection", reason)
    NodeJs.process->NodeJs.exitWithCode(Failure)
  })
  try {
    Worker.identify(env)
    if Worker.isEnabled() {
      Worker.bindToSupervisor(~logger)
      // Its working directory, its environment and the chains it drives all came
      // with the fork, so a worker starts the same way every other process does.
      await Main.start(~logger)
    } else {
      switch (await Core.runCli(args))->Null.toOption {
      // Rust-only command (codegen / init / stop / docker / metrics / help /
      // version / scripts): nothing for JS to do, exit cleanly.
      | None => ()
      | Some(json) =>
        switch decodeCommand(json->JSON.parseOrThrow) {
        | Start({reset, cwd, env, config}) =>
          processChdir(cwd)
          // Before the config reads the environment: `envio dev` hands its
          // ClickHouse settings over here.
          applyEnv(env)
          Config.setSource(config)
          await Main.start(~logger, ~reset)
        | Migrate({reset, config}) =>
          Config.setSource(config)
          await Main.migrate(~logger, ~reset)
        | DropSchema({config}) =>
          Config.setSource(config)
          await Main.dropSchema(~logger)
        }
      }
    }
  } catch {
  | Main.FatalError(_) =>
    // Already logged with full context by Main.start's onError; just exit.
    NodeJs.process->NodeJs.exitWithCode(Failure)
  | exn =>
    // Log the exception's own message and the user code it came from, such as
    // the line of a handler file that threw while loading. Wrapping it in an
    // `err` field buries the real cause under a nested `err: { type, message,
    // stack, ... }` block.
    let message = switch exn->JsExn.anyToExnInternal {
    | JsExn(e) => e->UserStack.summarize->Option.getOr("Failed at initialization")
    | _ => "Failed at initialization"
    }
    logger->Logger.error(message)
    NodeJs.process->NodeJs.exitWithCode(Failure)
  }
}

let run = args =>
  // Every problem with the environment, as one block, before anything starts.
  switch IndexerEnv.read() {
  | exception JsExn(error) =>
    Console.error(error->JsExn.message->Option.getOr("Invalid environment"))
    NodeJs.process->NodeJs.exitWithCode(Failure)
    Promise.resolve()
  | {logger: {strategy, file, ?level, fileLevel}} as env =>
    runWith(
      args,
      ~env,
      ~logger=Logger.make({
        strategy,
        logFile: file,
        level: level->Option.getOr(#info),
        fileLevel,
      }),
    )
  }
