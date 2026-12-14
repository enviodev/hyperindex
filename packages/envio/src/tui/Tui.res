type t

type info = {
  ecosystem: string,
  version: string,
  projectDir: string,
  graphqlUrl: string,
  graphqlPassword: option<string>,
  devConsoleUrl: option<string>,
  clickhouseUrl: option<string>,
  // Where the messages shown under the chains are asked for, and what with.
  envioAppUrl: string,
  envioApiToken: option<string>,
  hyperSyncNetworks: array<ChainId.t>,
  rpcNetworks: array<ChainId.t>,
}

// The chains config.yaml has on HyperSync, and the rest.
let networksBySource = (config: Config.t) => {
  let hyperSyncNetworks = []
  let rpcNetworks = []
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(({sourceConfig, id}) => {
    let usesHyperSync = switch sourceConfig {
    | Config.EvmSourceConfig({hypersync: Some(_)}) => true
    | Config.EvmSourceConfig({hypersync: None}) => false
    | Config.FuelSourceConfig(_) => true // Fuel always uses HyperFuel
    | Config.SvmSourceConfig(_) => false
    | Config.SimulateSourceConfig(_) => false
    | Config.CustomSources(sources) => sources->Array.some(s => s.poweredByHyperSync)
    }
    switch usesHyperSync {
    | true => hyperSyncNetworks
    | false => rpcNetworks
    }
    ->Array.push(id)
    ->ignore
  })
  (hyperSyncNetworks, rpcNetworks)
}

// The display draws the indexer's chains, read straight from Rust, and logs
// what it can't load through `logger`.
@send external make: (Core.tuiCtor, info, Indexer.t, Logger.native, array<string>) => t = "start"
@send external stop: t => unit = "stop"

// A supervisor asks the same question its workers would have, since it is the
// one drawing for the run.
let shouldUse = (~suppressed=false, ~config: Config.t) => !suppressed && config.env.tui

// Draws a started indexer: a supervisor's once it has made it, an indexer's
// once it runs.
let start = (~config: Config.t, ~logger: Logger.t, ~indexer: Indexer.t) => {
  let (hyperSyncNetworks, rpcNetworks) = networksBySource(config)
  let info = {
    ecosystem: (config.ecosystem.name :> string),
    version: Utils.EnvioPackage.value.version,
    projectDir: NodeJs.Process.cwd(),
    graphqlUrl: config.env.hasura.url,
    graphqlPassword: config.env.hasura.secret === "testing" ? Some("testing") : None,
    devConsoleUrl: config.isDev ? Some(`${config.env.envioAppUrl}/console`) : None,
    clickhouseUrl: switch (config.storage.clickhouse, config.env.clickHouse.host) {
    | (true, Some(host)) => Some(`${host}/play`)
    | _ => None
    },
    envioAppUrl: config.env.envioAppUrl,
    envioApiToken: config.env.envioApiToken,
    hyperSyncNetworks,
    rpcNetworks,
  }
  switch Core.getAddon().tui->make(info, indexer, logger.output.native, logger.boundFieldsJson) {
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
