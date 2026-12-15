type t

// The display draws the indexer's chains and what the config says of the
// project, read straight from Rust, and logs what it can't load through
// `logger`.
@send
external make: (Core.tuiCtor, Core.projectConfig, Indexer.t, Logger.native, array<string>) => t =
  "start"
@send external stop: t => unit = "stop"

// A supervisor asks the same question its workers would have, since it is the
// one drawing for the run.
let shouldUse = (~suppressed=false, ~config: Config.t) => !suppressed && config.env.tui

// Draws a started indexer: a supervisor's once it has made it, an indexer's
// once it runs.
let start = (~config: Config.t, ~logger: Logger.t, ~indexer: Indexer.t) => {
  switch Core.getAddon().tui->make(
    config.native,
    indexer,
    logger.output.native,
    logger.boundFieldsJson,
  ) {
  | exception exn =>
    logger->Logger.warn(
      "Failed to start the TUI. Continuing without it.",
      ~params={"err": exn->Utils.prettifyExn},
    )
  | tui =>
    let finish = () => tui->stop
    NodeJs.Process.onExit(finish)
    // A signal nothing else listens for ends the process without an `exit`
    // event, so the display finishes first and the signal is raised again
    // once its default action is back.
    ["SIGINT", "SIGTERM", "SIGHUP"]->Array.forEach(signal => {
      let rec onSignal = () =>
        if NodeJs.Process.listenerCount(signal) === 1 {
          finish()
          NodeJs.Process.offSignal(signal, onSignal)
          NodeJs.Process.kill(NodeJs.Process.pid, signal)->ignore
        }
      NodeJs.Process.onSignal(signal, onSignal)
    })
  }
}
