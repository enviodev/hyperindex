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

type t = native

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
    switch source.implementation {
    | Native(native) => Core.getAddon().chainSource->ofAddon(native)
    | Js(js) =>
      Core.getAddon().chainSource->ofJs(source->JsSource.make(~js, ~clock, ~resolveSelection))
    }
  )
  Core.getAddon().sourceManager->makeNative(
    chainSources,
    logger.output.native,
    logger.boundFieldsJson,
    isRealtime,
    clock.native(),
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
