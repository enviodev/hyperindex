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

// Resolves at the first height above `knownHeight` that any eligible source
// reports. Never gives up.
@send
external waitForNewBlock: (
  t,
  ~knownHeight: int,
  ~isRealtime: bool,
  ~reducedPolling: bool,
) => promise<int> = "waitForNewBlock"
