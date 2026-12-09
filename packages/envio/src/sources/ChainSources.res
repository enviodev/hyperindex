// The sources a chain's config names. Production sources (HyperSync for EVM,
// Fuel and SVM, and RPC for EVM) are built in Rust from `production`, inside
// `SourceManager.make`; only sources written in JavaScript are made here.

type rpcConfig = {
  url: string,
  sourceFor: Source.sourceFor,
  ws?: string,
  headers?: dict<string>,
  // Rust fills in the defaults of what config.yaml leaves out.
  syncConfig: Config.sourceSyncOptions,
}

// Rust's `ChainSourcesConfig`.
type config = {
  chainId: int,
  ecosystem: Ecosystem.name,
  // A missing API token fails in Rust, with how to get one.
  hyperSync?: Config.hyperSync,
  rpcs: array<rpcConfig>,
  maxAddressesPerRequest: int,
  userAgent: string,
}

type t = {
  production: option<config>,
  js: array<Source.t>,
}

let userAgent = `hyperindex/${Utils.EnvioPackage.value.version}`

let make = (
  ~chainConfig: Config.chain,
  ~addressStore: AddressStore.t,
  ~maxAddressesPerRequest: int,
): t => {
  let production = (~hyperSync=?, ~rpcs=[]) => {
    production: Some({
      chainId: chainConfig.id->ChainId.toInt,
      ecosystem: chainConfig.ecosystem,
      ?hyperSync,
      rpcs,
      maxAddressesPerRequest,
      userAgent,
    }),
    js: [],
  }
  switch chainConfig.sourceConfig {
  | Config.EvmSourceConfig({hypersync, rpcs}) =>
    production(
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
    production(~hyperSync=hypersync)
  | Config.SimulateSourceConfig({items, getBlock, endBlock, ?page}) => {
      production: None,
      js: [
        SimulateSource.make(
          ~items,
          ~getBlock,
          ~endBlock,
          ~addressStore,
          ~ecosystem=chainConfig.ecosystem,
          ~page,
        ),
      ],
    }
  // For tests: use ready-to-use sources directly
  | Config.CustomSources(sources) => {production: None, js: sources}
  }
}
