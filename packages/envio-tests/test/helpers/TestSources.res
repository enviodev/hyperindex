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

// A source on real time with its height stream open and nobody waiting, so
// what it learns comes from the stream, bar the one request a connect makes to
// catch up.
let streamHeights = (source: Source.t) => {
  let manager = SourceManager.make(
    ~sources=[source],
    ~logger=Logger.makeInMemory(),
    ~isRealtime=true,
  )
  manager->SourceManager.enableStreams
  manager
}

// The source's height, 0 until it has one.
let knownHeight = (manager: SourceManager.t) =>
  manager
  ->SourceManager.getSourceHeightSamples
  ->Array.get(0)
  ->Option.mapOr(0, ({height}) => height)

// Its stream's connects and disconnects, once a stream was asked for.
let streamSample = (manager: SourceManager.t) =>
  manager
  ->SourceManager.getHeightStreamSamples
  ->Array.get(0)
  ->Option.map(({stream}) => stream)

// The requests of `method` the source made so far.
let requestCount = (manager: SourceManager.t, method) =>
  manager
  ->SourceManager.getRequestStatSamples
  ->Array.find(sample => sample.method === method)
  ->Option.mapOr(0, ({count}) => count)

// Heights the stream delivered that moved the source's height.
let pushedHeights = (manager: SourceManager.t) => manager->requestCount("heightPush")
