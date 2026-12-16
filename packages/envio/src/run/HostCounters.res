// What only JavaScript counts, each total cumulative since the process
// started: Rust's `HostCounters`, which renders them.

// Per contract and event, summed over every chain.
type handlerMetrics = {
  contract: string,
  event: string,
  processingSeconds: float,
  processingCount: float,
  // Wall-clock preload time: overlapping preloads of one handler count once.
  preloadSeconds: float,
  preloadCount: float,
  // Per call, so it exceeds `preloadSeconds` under parallel execution.
  preloadSecondsTotal: float,
}

type effectMetrics = {
  effect: string,
  scope: string,
  callSeconds: float,
  callSecondsTotal: float,
  callCount: float,
  activeCallsCount: int,
  queueCount: int,
  queueWaitSeconds: float,
  // `queueCount` is a delivery's backlog, reported at 0 as well.
  isDelivery: bool,
  invalidationsCount: float,
  // None for effects that don't persist their cache.
  cacheCount: option<int>,
  // How many of `cacheCount`'s rows the storage already held when the process
  // started, so siblings that read the same rows count them once.
  cacheCountAtStart: int,
  retryCount: float,
  timeoutCount: float,
}

type storageLoadMetrics = {
  operation: string,
  storage: string,
  // Wall-clock load time: overlapping loads of one operation count once.
  seconds: float,
  secondsTotal: float,
  count: float,
  whereSize: float,
  size: float,
}

type storageWriteMetrics = {
  storage: string,
  seconds: float,
  count: int,
}

type historyPruneMetrics = {
  entity: string,
  seconds: float,
  count: int,
}

type t = {
  preloadSeconds: float,
  processingSeconds: float,
  processingStalledOnStorageWriteSeconds: float,
  handlers: array<handlerMetrics>,
  effects: array<effectMetrics>,
  storageLoads: array<storageLoadMetrics>,
  storageWrites: array<storageWriteMetrics>,
  historyPrunes: array<historyPruneMetrics>,
}
