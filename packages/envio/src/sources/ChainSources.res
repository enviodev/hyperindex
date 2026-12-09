// Every production source is one Rust `Source` from the addon: HyperSync for
// EVM, Fuel and SVM, and RPC for EVM. Its answers cross napi as tagged objects
// whose shape is the ReScript type, so nothing here decodes them.
//
// Sits below `ChainState`/`Persistence` in the module graph so that
// `StartBlockResolver` (called from `Persistence.prepare`) can build a chain's
// sources without a dependency cycle.

type rpcConfig = {
  url: string,
  sourceFor: Source.sourceFor,
  ws?: string,
  headers?: dict<string>,
  // Rust fills in the defaults of what config.yaml leaves out.
  syncConfig: Config.sourceSyncOptions,
}

type config = {
  chainId: int,
  ecosystem: Ecosystem.name,
  // A missing API token fails here, with how to get one.
  hyperSync?: Config.hyperSync,
  rpcs: array<rpcConfig>,
  maxAddressesPerRequest: int,
  userAgent: string,
}

let userAgent = `hyperindex/${Utils.EnvioPackage.value.version}`

@tag("kind")
type heightAnswer =
  | Height({height: int, requestStats: array<Source.requestStat>})
  | Failed({failure: Source.failure, requestStats: array<Source.requestStat>})

type addonSource = {
  name: string,
  sourceFor: Source.sourceFor,
  pollingInterval: int,
  poweredByHyperSync: bool,
  getHeight: unit => promise<heightAnswer>,
}

@send
external makeAddonSources: (
  Core.sourceCtor,
  config,
  BufferPage.buffer,
  Logger.native,
  array<string>,
) => array<addonSource> = "makeChainSources"

let fromAddonSource = (addonSource: addonSource): Source.t => {
  name: addonSource.name,
  sourceFor: addonSource.sourceFor,
  poweredByHyperSync: addonSource.poweredByHyperSync,
  pollingInterval: addonSource.pollingInterval,
  getHeight: async () =>
    switch await addonSource.getHeight() {
    | Height({height, requestStats}) => {result: Ok(height), requestStats}
    | Failed({failure, requestStats}) => {result: Error(failure), requestStats}
    },
  implementation: Native(addonSource->(Utils.magic: addonSource => Source.native)),
}

let fromConfig = (config: config, ~chainBuffer: BufferPage.buffer, ~logger: Logger.t): array<
  Source.t,
> =>
  Core.getAddon().source
  ->makeAddonSources(config, chainBuffer, logger.output.native, logger.boundFieldsJson)
  ->Array.map(fromAddonSource)

let make = (
  ~chainConfig: Config.chain,
  // As storage resolved it, which config.yaml's may not say.
  ~chainStartBlock: int,
  ~addressStore: AddressStore.t,
  ~chainBuffer: ChainBuffer.t,
  ~logger: Logger.t,
  ~maxAddressesPerRequest: int,
): array<Source.t> => {
  let chainId = chainConfig.id
  let fromChainConfig = (~hyperSync=?, ~rpcs=[]) =>
    fromConfig(
      {
        chainId: chainId->ChainId.toInt,
        ecosystem: chainConfig.ecosystem,
        ?hyperSync,
        rpcs,
        maxAddressesPerRequest,
        userAgent,
      },
      ~chainBuffer,
      ~logger,
    )
  switch chainConfig.sourceConfig {
  | Config.EvmSourceConfig({hypersync, rpcs}) =>
    fromChainConfig(
      ~hyperSync=?hypersync,
      ~rpcs=rpcs->Array.map((rpc): rpcConfig => {
        url: rpc.url,
        sourceFor: rpc.sourceFor,
        ws: ?rpc.ws,
        headers: ?rpc.headers,
        syncConfig: rpc.syncConfig,
      }),
    )
  | Config.FuelSourceConfig({hypersync})
  | Config.SvmSourceConfig({hypersync}) =>
    fromChainConfig(~hyperSync=hypersync)
  | Config.SimulateSourceConfig({items, getBlock, endBlock, ?page}) => [
      SimulateSource.make(
        ~items,
        ~getBlock,
        ~endBlock,
        ~chainStartBlock,
        ~addressStore,
        ~ecosystem=chainConfig.ecosystem,
        ~page,
      ),
    ]
  // For tests: use ready-to-use sources directly
  | Config.CustomSources(sources) => sources
  }
}
