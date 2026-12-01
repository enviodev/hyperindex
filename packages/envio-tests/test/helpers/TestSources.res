// Real sources for tests that talk to a local HyperSync or RPC server.

let chainId = 1

let make = (config: ChainSources.config, ~chainBuffer, ~logger) =>
  ChainSources.fromConfig(
    config,
    ~chainId=chainId->ChainId.fromInt,
    ~chainBuffer,
    ~logger,
  )->Array.getUnsafe(0)

let hyperSync = (
  ~url,
  ~chainBuffer,
  ~ecosystem=Ecosystem.Evm,
  ~apiToken=Some(MockHyperSyncServer.apiToken),
  ~logger=Logger.makeInMemory(),
): Source.t =>
  make(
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
): Source.t =>
  make(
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

// A source's height feed on real time with its stream open and nobody waiting,
// so what it learns comes from the stream, bar the one request a connect makes
// to catch up.
let streamHeights = (source: Source.t) => {
  let feed = HeightFeed.make(
    ~source,
    ~logger=Logger.makeInMemory(),
    ~retry={initialMillis: 1_000, backoffMultiplicative: 2, maxMillis: 60_000},
    ~pollTimeoutMillis=60_000,
    ~clock=Clock.real,
  )
  feed->HeightFeed.enableStream
  feed
}

// Heights the feed's stream delivered that moved its height.
let pushedHeights = (feed: HeightFeed.t) =>
  feed
  ->HeightFeed.takeRequestTotals
  ->Array.find(({method}) => method === "heightPush")
  ->Option.mapOr(0, ({count}) => count)
