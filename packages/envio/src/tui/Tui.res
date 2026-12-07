type t

type info = {
  ecosystem: string,
  version: string,
  projectDir: string,
  startTime: float,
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

type chain = {
  chainId: string,
  poweredByHyperSync: bool,
  startBlock: int,
  endBlock: option<int>,
  firstEventBlockNumber: option<int>,
  progressBlockNumber: int,
  latestFetchedBlockNumber: int,
  knownHeight: int,
  sourceBlockNumber: int,
  timestampCaughtUpToHeadOrEndblock: option<float>,
  numEventsProcessed: float,
  rateLimitTimeMs: float,
  rateLimitResetInMs: option<float>,
  processedToEndblock: bool,
}

// The display logs what it can't load through `logger`.
@send external make: (Core.tuiCtor, info, Logger.native, array<string>) => t = "start"
@send external update: (t, array<chain>) => unit = "update"
@send external stop: t => unit = "stop"

// A supervisor asks the same question its workers would have, since it is the
// one drawing for the run.
let shouldUse = (~suppressed=false, ~config: Config.t) => !suppressed && config.env.tui

let toChain = (m: Metrics.chainMetrics): chain => {
  chainId: m.chainId->ChainId.toString,
  poweredByHyperSync: m.poweredByHyperSync,
  startBlock: m.startBlock,
  endBlock: m.endBlock,
  firstEventBlockNumber: m.firstEventBlockNumber,
  progressBlockNumber: m.progressBlockNumber,
  latestFetchedBlockNumber: m.latestFetchedBlockNumber,
  knownHeight: m.knownHeight,
  sourceBlockNumber: m.sourceBlockNumber,
  timestampCaughtUpToHeadOrEndblock: m.timestampCaughtUpToHeadOrEndblock->Option.map(Date.getTime),
  numEventsProcessed: m.numEventsProcessed,
  rateLimitTimeMs: m.rateLimitTimeMs,
  rateLimitResetInMs: m.rateLimitResetInMs,
  processedToEndblock: m->Metrics.hasProcessedToEndblock,
}

let drive = (tui: t, ~getMetrics: unit => Metrics.t) => {
  let update = () => tui->update(getMetrics().chains->Array.map(toChain))
  update()
  let interval = setInterval(update, 500)
  () => {
    clearInterval(interval)
    // The frame it stops on stays on screen, so it can't be a poll behind.
    update()
    tui->stop
  }
}

let start = (~config: Config.t, ~logger: Logger.t, ~getMetrics: unit => Metrics.t) => {
  let metrics = getMetrics()
  let (hyperSyncNetworks, rpcNetworks) = networksBySource(config)
  let info = {
    ecosystem: (config.ecosystem.name :> string),
    version: Utils.EnvioPackage.value.version,
    projectDir: NodeJs.Process.cwd(),
    startTime: metrics.startTime->Date.getTime,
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
  switch Core.getAddon().tui->make(info, logger.output.native, logger.boundFieldsJson) {
  | exception exn =>
    logger->Logger.warn(
      "Failed to start the TUI. Continuing without it.",
      ~params={"err": exn->Utils.prettifyExn},
    )
  | tui =>
    let finish = tui->drive(~getMetrics)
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
