let chainId = 1->ChainId.fromInt
let chainConfig = {
  ...TestConfig.default.chainMap->ChainMap.values->Utils.Array.firstUnsafe,
  id: chainId,
}

let registrationsByChainId: HandlerRegister.registrationsByChainId = {
  let d = Dict.make()
  d->Dict.set(
    chainId->ChainId.toString,
    (
      {
        onEventRegistrations: [],
        // The fetch state needs something to index; an onBlock registration is the
        // cheapest thing that doesn't require real event configs.
        onBlockRegistrations: [
          {
            Internal.index: 0,
            name: "test-chain-metrics",
            chainId,
            startBlock: None,
            endBlock: None,
            interval: 1,
            blockFieldMask: None,
            handler: "mock onBlock handler"->(
              Utils.magic: string => Internal.onBlockArgs => promise<unit>
            ),
          },
        ],
        onTransactionRegistrations: [],
        onRollbackHandlers: [],
      }: HandlerRegister.chainRegistrations
    ),
  )
  d
}

let makeChain = (
  ~endBlock=None,
  ~progressBlockNumber,
  ~firstEventBlockNumber,
  ~timestampCaughtUpToHeadOrEndblock=None,
  ~sourceBlockNumber=1000,
  ~isInReorgThreshold=false,
  ~maxReorgDepth=200,
  ~config=TestConfig.default,
) =>
  HostState.makeChainFromDbState(
    ~logger=Logger.makeInMemory(),
    chainConfig,
    ~resumedChainState={
      id: chainId,
      startBlock: 100,
      endBlock,
      maxReorgDepth,
      progressBlockNumber,
      progressBlockTime: None,
      numEventsProcessed: 7.,
      firstEventBlockNumber,
      timestampCaughtUpToHeadOrEndblock,
      addressRows: AddressRows.emptySeedRows(),
      sourceBlockNumber,
    },
    ~reorgCheckpoints=[],
    ~isInReorgThreshold,
    ~isRealtime=false,
    ~config,
    ~contractMapping=TestConfig.default.contractMapping,
    ~registrationsByChainId,
  )

let make = (
  ~endBlock=None,
  ~progressBlockNumber,
  ~firstEventBlockNumber,
  ~timestampCaughtUpToHeadOrEndblock=None,
  ~sourceBlockNumber=1000,
): Metrics.chainMetrics => {
  let metrics =
    HostState.make(
      ~logger=Logger.makeInMemory(),
      ~config=TestConfig.default,
      ~storage=TestHostState.defaultStorage(),
      ~chains=[
        makeChain(
          ~endBlock,
          ~progressBlockNumber,
          ~firstEventBlockNumber,
          ~timestampCaughtUpToHeadOrEndblock,
          ~sourceBlockNumber,
        ),
      ],
      ~isRealtime=false,
      ~onError=errHandler => errHandler->ErrorHandling.toExn->throw,
    )->HostState.toMetrics
  metrics.chains->Utils.Array.firstUnsafe
}

// The snapshot a run reports when nothing has happened yet. Tests spread this
// and name only the chains they assert on.
let emptySnapshot: Metrics.t = {
  startTime: Date.fromTime(0.),
  metricTime: Date.fromTime(0.),
  elapsedSeconds: 0.,
  targetBufferSize: 0,
  isInReorgThreshold: false,
  hasArrivedAtHead: false,
  rollbackEnabled: false,
  maxBatchSize: 0,
  preloadSeconds: 0.,
  processingSeconds: 0.,
  processingStalledOnFetchSeconds: 0.,
  processingStalledOnStorageWriteSeconds: 0.,
  rollbackSeconds: 0.,
  rollbackCount: 0,
  rollbackEventsCount: 0.,
  chains: [],
  handlers: [],
  effects: [],
  storageLoads: [],
  storageWrites: [],
  historyPrunes: [],
  sourceRequests: [],
  sourceHeights: [],
  sourceHeightStreams: [],
}
