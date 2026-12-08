// Real sources for tests that talk to a local HyperSync or RPC server.

let chainId = 1

// The calls a JavaScript source answers itself, for a test asking it directly.
let js = (source: Source.t) =>
  switch source.implementation {
  | Js(js) => js
  | Native(_) => JsError.throwWithMessage("Expected a source implemented in JavaScript")
  }

let make = (config: ChainSources.config, ~chainBuffer, ~logger) =>
  ChainSources.fromConfig(config, ~chainBuffer, ~logger)->Array.getUnsafe(0)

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
