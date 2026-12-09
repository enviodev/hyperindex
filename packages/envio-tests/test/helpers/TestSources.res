// Real sources for tests that talk to a local HyperSync or RPC server. The
// indexer builds these inside `SourceManager.make`; a test here asks one
// directly.

let chainId = 1

@tag("kind")
type heightAnswer =
  | Height({height: int, requestStats: array<Source.requestStat>})
  | Failed({failure: Source.failure, requestStats: array<Source.requestStat>})

type addonSource = {
  name: string,
  getHeight: unit => promise<heightAnswer>,
}

type t = {
  name: string,
  getHeight: unit => promise<Source.outcome<int>>,
}

@send
external makeAddonSources: (
  Core.sourceCtor,
  ChainSources.config,
  BufferPage.buffer,
  Logger.native,
  array<string>,
) => array<addonSource> = "makeChainSources"

// The first source the config names.
let fromConfig = (config: ChainSources.config, ~chainBuffer, ~logger: Logger.t): t => {
  let addonSource =
    Core.getAddon().source
    ->makeAddonSources(config, chainBuffer, logger.output.native, logger.boundFieldsJson)
    ->Array.getUnsafe(0)
  {
    name: addonSource.name,
    getHeight: async () =>
      switch await addonSource.getHeight() {
      | Height({height, requestStats}) => {result: Ok(height), requestStats}
      | Failed({failure, requestStats}) => {result: Error(failure), requestStats}
      },
  }
}

let failureMessage = (failure: Source.failure) =>
  switch failure {
  | RateLimited({resetMs}) => `Rate limited for ${resetMs->Int.toString}ms`
  | BehindHead({blockNumber}) => `Hasn't reached block ${blockNumber->Int.toString} yet`
  | NarrowRange({toBlock}) => `Asked for a range ending at block ${toBlock->Int.toString} instead`
  | Backoff({message}) | WrongSourceForQuery({message}) | Unusable({message}) => message
  }

let hyperSync = (
  ~url,
  ~chainBuffer,
  ~ecosystem=Ecosystem.Evm,
  ~apiToken=Some(MockHyperSyncServer.apiToken),
  ~logger=Logger.makeInMemory(),
): t =>
  fromConfig(
    {
      chainId,
      ecosystem,
      hyperSync: {
        url,
        apiToken,
        httpReqTimeoutMillis: 10_000,
        serializationFormat: Json,
        enableQueryCaching: false,
        logFilter: "error",
      },
      rpcs: [],
      maxAddressesPerRequest: 5_000,
      userAgent: ChainSources.userAgent,
    },
    ~chainBuffer,
    ~logger,
  )

let rpc = (
  ~url,
  ~chainBuffer,
  ~syncConfig: Config.sourceSyncOptions={},
  ~headers=?,
  ~ws=?,
  ~maxAddressesPerRequest=5_000,
  ~logger=Logger.makeInMemory(),
): t =>
  fromConfig(
    {
      chainId,
      ecosystem: Evm,
      rpcs: [{url, sourceFor: Sync, ?headers, ?ws, syncConfig}],
      maxAddressesPerRequest,
      userAgent: ChainSources.userAgent,
    },
    ~chainBuffer,
    ~logger,
  )
