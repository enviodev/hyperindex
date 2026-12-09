// A chain's sources run in Rust (`cli/src/fetching/source_manager.rs`): which
// source each request goes to, retries and failover, and waits for new blocks.
// The fetch loop calls it there directly; this binds what runs outside the loop:
// a `latest` start block's height, a rollback's block hashes, and the metrics.

type native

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

let toNativeTiming = (timing: timing): nativeTiming => {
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
}

@send
external makeNative: (
  Core.sourceManagerCtor,
  Nullable.t<ChainSources.config>,
  ChainBuffer.t,
  array<JsSource.native>,
  Logger.native,
  array<string>,
  bool,
  Clock.native,
  nativeTiming,
) => native = "make"

type t = native

// Production sources are built in Rust over `chainBuffer`, which they read to
// know the blocks and transactions it already holds.
let make = (
  ~sources: ChainSources.t,
  ~chainBuffer: ChainBuffer.t,
  ~logger: Logger.t,
  ~isRealtime,
  ~timing: timing={},
  // How the queries a JavaScript source receives name their registrations.
  ~resolveSelection=JsSource.unresolvable,
): t => {
  let clock = timing.clock->Option.getOr(Clock.real)
  Core.getAddon().sourceManager->makeNative(
    sources.production->Nullable.fromOption,
    chainBuffer,
    sources.js->Array.map(source => source->JsSource.make(~clock, ~resolveSelection)),
    logger.output.native,
    logger.boundFieldsJson,
    isRealtime,
    clock.native(),
    timing->toNativeTiming,
  )
}

// How long to keep asking a chain that won't answer: the indexer keeps asking
// until it answers, `envio local db-migrate` asks each source once.
type headRetry = UntilItAnswers | Once

type latestStartBlockChain = {chainId: string, endBlock: option<int>, retry: headRetry}

@send
external resolveLatestStartBlockNative: (
  Core.sourceManagerCtor,
  latestStartBlockChain,
  Nullable.t<ChainSources.config>,
  array<JsSource.native>,
  Logger.native,
  array<string>,
  Clock.native,
  nativeTiming,
) => promise<int> = "resolveLatestStartBlock"

// The head a chain's `start_block: latest` resolves to, from sources built
// only to read it. No registrations exist yet at this point in startup, and
// none are needed to ask a backend how far it has got.
let resolveLatestStartBlock = (
  chainConfig: Config.chain,
  ~logger: Logger.t,
  ~retry,
  ~timing: timing={},
): promise<int> => {
  let clock = timing.clock->Option.getOr(Clock.real)
  let sources = ChainSources.make(
    ~chainConfig,
    ~addressStore=AddressStore.make(~ecosystem=chainConfig.ecosystem, ~contracts=[]),
    // Only the height is read, never an address-filtered range.
    ~maxAddressesPerRequest=1,
  )
  Core.getAddon().sourceManager->resolveLatestStartBlockNative(
    {chainId: chainConfig.id->ChainId.toString, endBlock: chainConfig.endBlock, retry},
    sources.production->Nullable.fromOption,
    sources.js->Array.map(source =>
      source->JsSource.make(~clock, ~resolveSelection=JsSource.unresolvable)
    ),
    logger.output.native,
    logger.boundFieldsJson,
    clock.native(),
    timing->toNativeTiming,
  )
}

@send external poweredByHyperSync: t => bool = "poweredByHyperSync"

// Resolves at the first height above `knownHeight` that any eligible source
// reports. Never gives up.
@send
external waitForNewBlock: (
  t,
  ~knownHeight: int,
  ~isRealtime: bool,
  ~reducedPolling: bool,
) => promise<int> = "waitForNewBlock"

// Flattened (source, method) aggregates for envio_source_request_*.
type requestStatSample = {
  sourceName: string,
  method: string,
  count: int,
  seconds: float,
  responseBlocks?: int,
  emptyResponseCount: int,
}
@send external requestStatSamples: t => array<requestStatSample> = "requestStatSamples"

// Per-source known heights for envio_source_known_height. Sources with no
// observed height yet are skipped.
type sourceHeightSample = {sourceName: string, height: int}
@send external sourceHeightSamples: t => array<sourceHeightSample> = "sourceHeightSamples"

// Per-source height subscription health for envio_source_height_stream_*. Every
// source a wait has asked for a stream is reported, including one whose stream
// has never come up. A source never asked is skipped.
type streamDisconnects = {reason: string, count: int}
type heightStreamSample = {
  sourceName: string,
  connectCount: int,
  disconnects: array<streamDisconnects>,
}
@send external heightStreamSamples: t => array<heightStreamSample> = "heightStreamSamples"

// Each accessor adds the in-progress interval of the current status, so a
// scrape during a long idle/wait/query isn't stale until the next transition.
@send external idleSeconds: t => float = "idleSeconds"
@send external waitingForNewBlockSeconds: t => float = "waitingForNewBlockSeconds"
@send external queryingSeconds: t => float = "queryingSeconds"

// Partition queries currently in flight on this chain's sources.
@send external inFlightCount: t => int = "inFlightCount"

// Total time the indexer spent waiting on rate limits, including any
// currently-in-progress window.
@send external rateLimitTimeMs: t => float = "rateLimitTimeMs"

// Milliseconds remaining until the longest active rate-limit window resets, or
// None if not currently waiting.
@send @return(nullable)
external rateLimitResetInMs: t => option<float> = "rateLimitResetInMs"
