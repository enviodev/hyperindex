// A chain's sources run in Rust (`cli/src/fetching/source_manager.rs`): which
// source each request goes to, retries and failover, and waits for new blocks.
// The fetch loop calls it there directly; this binds what runs outside the loop:
// a `latest` start block's height, a rollback's block hashes, and the metrics.

type native

type sourceRole = Primary | Secondary

// Determines whether a source is Primary or Secondary given the current mode.
// isRealtime=false (backfill): Sync=Primary, Fallback=Secondary, Realtime=ignored (None).
// isRealtime=true with hasRealtime: Realtime=Primary, Sync+Fallback=Secondary.
// isRealtime=true without hasRealtime: Sync=Primary, Fallback=Secondary.
let getSourceRole = (~sourceFor: Source.sourceFor, ~isRealtime, ~hasRealtime) =>
  switch (isRealtime, sourceFor) {
  | (false, Sync) => Some(Primary)
  | (false, Fallback) => Some(Secondary)
  | (false, Realtime) => None
  | (true, Realtime) => Some(Primary)
  | (true, Sync) => hasRealtime ? Some(Secondary) : Some(Primary)
  | (true, Fallback) => Some(Secondary)
  }

// The wait a failing height poll earns: the first retry waits `initialMillis`,
// the n-th `initialMillis * n * backoffMultiplicative`, never past `maxMillis`.
type retrySchedule = {initialMillis: int, backoffMultiplicative: int, maxMillis: int}

// Every field defaults to the production value. Only tests set them, to reach a
// stall, a recovery or a retry schedule without waiting out the real window.
type timing = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  heightRetry?: retrySchedule,
  heightPollTimeout?: int,
  // Every timer the manager and its height feeds arm, and every time they read.
  clock?: Clock.t,
}

type nativeTiming = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  heightRetryInitialMillis?: int,
  heightRetryBackoffMultiplicative?: int,
  heightRetryMaxMillis?: int,
  heightPollTimeout?: int,
}

type chainSource

@send external ofAddon: (Core.chainSourceCtor, Source.native) => chainSource = "ofAddon"
@send external ofJs: (Core.chainSourceCtor, JsSource.native) => chainSource = "ofJs"

@send
external makeNative: (
  Core.sourceManagerCtor,
  array<chainSource>,
  Logger.native,
  array<string>,
  bool,
  Clock.native,
  nativeTiming,
) => native = "make"

type t = {native: native, chainId: ChainId.t}

let make = (
  ~sources: array<Source.t>,
  ~logger: Logger.t,
  ~isRealtime,
  ~timing: timing={},
  // How the queries a JavaScript source receives name their registrations.
  ~resolveSelection=JsSource.unresolvable,
): t => {
  let clock = timing.clock->Option.getOr(Clock.real)
  let chainSources = sources->Array.map(source =>
    switch source.native {
    | Some(native) => Core.getAddon().chainSource->ofAddon(native)
    | None => Core.getAddon().chainSource->ofJs(source->JsSource.make(~clock, ~resolveSelection))
    }
  )
  {
    native: Core.getAddon().sourceManager->makeNative(
      chainSources,
      logger.output.native,
      logger.boundFieldsJson,
      isRealtime,
      clock->Clock.native,
      {
        newBlockStallTimeout: ?timing.newBlockStallTimeout,
        newBlockStallTimeoutRealtime: ?timing.newBlockStallTimeoutRealtime,
        stalledPollingInterval: ?timing.stalledPollingInterval,
        reducedPollingInterval: ?timing.reducedPollingInterval,
        recoveryTimeout: ?timing.recoveryTimeout,
        heightRetryInitialMillis: ?(timing.heightRetry->Option.map(retry => retry.initialMillis)),
        heightRetryBackoffMultiplicative: ?(
          timing.heightRetry->Option.map(retry => retry.backoffMultiplicative)
        ),
        heightRetryMaxMillis: ?(timing.heightRetry->Option.map(retry => retry.maxMillis)),
        heightPollTimeout: ?timing.heightPollTimeout,
      },
    ),
    chainId: switch sources->Array.get(0) {
    | Some(source) => source.chainId
    | None => ChainId.fromInt(0)
    },
  }
}

@send external nativePoweredByHyperSync: native => bool = "poweredByHyperSync"
@send external nativeOnReorg: native => unit = "onReorg"
@send external nativeStop: native => unit = "stop"
@send
external nativeWaitForNewBlock: (native, int, bool, bool) => promise<int> = "waitForNewBlock"
@send
external nativeGetBlockHashes: (native, array<int>, bool) => promise<BufferPage.t> =
  "getBlockHashes"

type nativeRequestStatSample = {
  sourceName: string,
  method: string,
  count: int,
  seconds: float,
  responseBlocks?: int,
  emptyResponseCount: int,
}
@send
external nativeRequestStatSamples: native => array<nativeRequestStatSample> = "requestStatSamples"

type nativeSourceHeightSample = {sourceName: string, height: int}
@send
external nativeSourceHeightSamples: native => array<nativeSourceHeightSample> =
  "sourceHeightSamples"

type nativeStreamDisconnects = {reason: string, count: int}
type nativeHeightStreamSample = {
  sourceName: string,
  connectCount: int,
  disconnects: array<nativeStreamDisconnects>,
}
@send
external nativeHeightStreamSamples: native => array<nativeHeightStreamSample> =
  "heightStreamSamples"

@send external nativeIdleSeconds: native => float = "idleSeconds"
@send external nativeWaitingForNewBlockSeconds: native => float = "waitingForNewBlockSeconds"
@send external nativeQueryingSeconds: native => float = "queryingSeconds"
@send external nativeInFlightCount: native => int = "inFlightCount"
@send external nativeRateLimitTimeMs: native => float = "rateLimitTimeMs"
@send external nativeRateLimitResetInMs: native => Nullable.t<float> = "rateLimitResetInMs"

let poweredByHyperSync = (sourceManager: t) => sourceManager.native->nativePoweredByHyperSync

let onReorg = (sourceManager: t) => sourceManager.native->nativeOnReorg

// Closes every source's height stream, for a test that is done with them.
let stop = (sourceManager: t) => sourceManager.native->nativeStop

// Resolves at the first height above `knownHeight` that any eligible source
// reports. Never gives up.
let waitForNewBlock = (sourceManager: t, ~knownHeight, ~isRealtime, ~reducedPolling) =>
  sourceManager.native->nativeWaitForNewBlock(knownHeight, isRealtime, reducedPolling)

// Rejects only on a failure no source can retry, which it has logged.
let getBlockHashes = (sourceManager: t, ~blockNumbers, ~isRealtime) =>
  sourceManager.native->nativeGetBlockHashes(blockNumbers, isRealtime)

// Flattened (source, method) aggregates for Metrics.renderSourceRequests to
// inline into the /metrics response.
type requestStatSample = {
  sourceName: string,
  chainId: ChainId.t,
  method: string,
  count: int,
  seconds: float,
  responseBlocks: option<int>,
  emptyResponseCount: int,
}

let getRequestStatSamples = (sourceManager: t): array<requestStatSample> =>
  sourceManager.native
  ->nativeRequestStatSamples
  ->Array.map(({sourceName, method, count, seconds, ?responseBlocks, emptyResponseCount}) => {
    sourceName,
    chainId: sourceManager.chainId,
    method,
    count,
    seconds,
    responseBlocks,
    emptyResponseCount,
  })

// Per-source known heights for envio_source_known_height. Sources with no
// observed height yet are skipped.
type sourceHeightSample = {
  sourceName: string,
  chainId: ChainId.t,
  height: int,
}

let getSourceHeightSamples = (sourceManager: t): array<sourceHeightSample> =>
  sourceManager.native
  ->nativeSourceHeightSamples
  ->Array.map(({sourceName, height}) => {sourceName, chainId: sourceManager.chainId, height})

type streamSample = {connectCount: int, disconnectsByReason: array<(string, int)>}

// Per-source height subscription health for envio_source_height_stream_*. Every
// source a wait has asked for a stream is reported, including one whose stream
// has never come up. A source never asked is skipped.
type heightStreamSample = {
  sourceName: string,
  chainId: ChainId.t,
  stream: streamSample,
}

let getHeightStreamSamples = (sourceManager: t): array<heightStreamSample> =>
  sourceManager.native
  ->nativeHeightStreamSamples
  ->Array.map(({sourceName, connectCount, disconnects}) => {
    sourceName,
    chainId: sourceManager.chainId,
    stream: {
      connectCount,
      disconnectsByReason: disconnects->Array.map(({reason, count}) => (reason, count)),
    },
  })

// Each accessor adds the in-progress interval of the current status, so a
// scrape during a long idle/wait/query isn't stale until the next transition.
let idleSeconds = (sourceManager: t) => sourceManager.native->nativeIdleSeconds
let waitingForNewBlockSeconds = (sourceManager: t) =>
  sourceManager.native->nativeWaitingForNewBlockSeconds
let queryingSeconds = (sourceManager: t) => sourceManager.native->nativeQueryingSeconds

// Partition queries currently in flight on this chain's sources.
let inFlightCount = (sourceManager: t) => sourceManager.native->nativeInFlightCount

// Total time the indexer spent waiting on rate limits, including any
// currently-in-progress window.
let getRateLimitTimeMs = (sourceManager: t) => sourceManager.native->nativeRateLimitTimeMs

// Milliseconds remaining until the longest active rate-limit window resets, or
// None if not currently waiting.
let getRateLimitResetInMs = (sourceManager: t) =>
  sourceManager.native->nativeRateLimitResetInMs->Nullable.toOption

@send external nativeEnableStreams: native => unit = "enableStreams"

// Opens every source's height stream with nobody waiting, for a test or tool
// reading what the streams deliver on their own.
let enableStreams = (sourceManager: t) => sourceManager.native->nativeEnableStreams
