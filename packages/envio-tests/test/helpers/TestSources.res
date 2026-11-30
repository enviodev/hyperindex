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

// A request built without a plan, for a source driven on its own: the
// addresses the store holds for `contractNames`, or only `addresses` of them.
let request = (
  ~fromBlock,
  ~toBlock=?,
  ~addressStore,
  ~contractNames=[],
  ~addresses=?,
  ~onEventRegistrations: array<Internal.onEventRegistration>=[],
  ~onBlockRegistrations: array<Internal.onBlockRegistration>=[],
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>=[],
  ~addressFreeContracts=[],
) =>
  IndexingPlan.Request.standalone(
    {
      fromBlock,
      ?toBlock,
      onEventRegistrationIndexes: onEventRegistrations->Array.map(registration =>
        registration.index
      ),
      onBlockRegistrationIndexes: onBlockRegistrations->Array.map(registration =>
        registration.index
      ),
      onTransactionRegistrationIndexes: onTransactionRegistrations->Array.map(registration =>
        registration.index
      ),
      addressFreeContracts,
      ?addresses,
    },
    ~addressStore,
    ~contractNames,
  )

// Reads the request's range, then the blocks and transactions its page left
// for a lookup, the way the indexing plan follows a range read of an RPC
// source. The lookup's rows join the range's page.
let getItemsAndLookups = async (
  source: Source.t,
  ~request,
  ~toBlock,
  ~retry,
  ~reorgableFrom,
  ~knownHeight,
  ~addressStore,
): Source.outcome<Source.itemsPage> => {
  let scan = await source.getItems(~request, ~toBlock, ~retry, ~reorgableFrom, ~knownHeight)
  switch scan.result {
  | Ok({page} as answer) =>
    let lookup = page->IndexingPlan.Request.lookupOfPage(~addressStore)
    if lookup->IndexingPlan.Request.isLookup {
      let looked = await source.getItems(
        ~request=lookup,
        ~toBlock=lookup->IndexingPlan.Request.toBlock,
        ~retry,
        ~reorgableFrom,
        ~knownHeight,
      )
      let requestStats = scan.requestStats->Array.concat(looked.requestStats)
      switch looked.result {
      | Ok({page: lookupPage}) =>
        page->BufferPage.append(lookupPage)
        {result: Ok(answer), requestStats}
      | Error(failure) => {result: Error(failure), requestStats}
      }
    } else {
      scan
    }
  | Error(_) => scan
  }
}
