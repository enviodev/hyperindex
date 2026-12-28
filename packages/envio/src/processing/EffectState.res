// What JavaScript keeps of each effect within one chain scope: the outputs a batch is to store,
// and the counters metrics tell.

// The rate limit of a delivery's effect: Rust keeps those of the ones handlers wait for. A chain-scoped effect gets one of
// these per chain, so each chain's throughput is independent.
type effectRateLimitState = {
  callsPerDuration: int,
  durationMs: int,
  mutable availableCalls: int,
  mutable windowStartTime: float,
  mutable nextWindowPromise: option<promise<unit>>,
  // The run's clock: a test on virtual time opens the next window by advancing.
  clock: Clock.t,
}

// Per-(effect, scope) counters rendered into the envio_effect_* metrics. Live
// on past a rollback, keeping the prometheus counters monotonic.
type effectStats = {
  effectName: string,
  scope: Internal.chainScope,
  // Wall-clock time with at least one call in flight.
  mutable callSeconds: float,
  // Cumulative per-call time; exceeds callSeconds under parallel execution.
  mutable callSecondsTotal: float,
  mutable callCount: float,
  mutable activeCallsCount: int,
  mutable prevCallStartTimerRef: Clock.timeRef,
  clock: Clock.t,
  mutable queueCount: int,
  mutable queueWaitSeconds: float,
  mutable invalidationsCount: float,
  // Number of persisted cache rows; seeded from the db on restart. hasCache
  // marks that the effect persists at all, so an empty table still gets a
  // zero-valued gauge sample.
  mutable cacheCount: int,
  mutable hasCache: bool,
  // The rows the storage held when this process started. Every worker of a
  // split run starts from the same rows of a cross-chain cache.
  mutable cacheCountAtStart: int,
  // Failed attempts in a handler's run that were retried.
  mutable retryCount: float,
  // Attempts ended by the effect's timeout.
  mutable timeoutCount: float,
  // When the last failure warning was written, and how many retried failures
  // got no line since: one warning per effect and scope, at most once a minute.
  mutable lastFailureWarningAt: option<float>,
  mutable failedAttemptsNotLogged: int,
}

// Of an effect within one chain scope.
type effectOutputs = {
  effect: Internal.effect,
  scope: Internal.chainScope,
  // Where storage keeps them.
  table: Table.table,
  // Those the next batch stores.
  mutable itemsToStore: Map.t<string, Internal.effectCacheItem>,
  // Stored ones refused since the last batch, which the next replaces.
  mutable invalidationsCount: int,
  rateLimitState: option<effectRateLimitState>,
  stats: effectStats,
}

// An effect call is shared by the runs that asked for it, so it is told by the
// run that triggered it.
type effectRun = {
  // Of that run.
  makeLogger: unit => Logger.t,
  effectName: string,
  // An effect this one called aborted during its attempt, so the attempt's
  // output is discarded even if the function caught the abort and returned.
  mutable sawAbort: bool,
}

// Cache-row count loaded from the db on restart for an effect whose in-mem
// table hasn't been created yet this session, keyed by cache table name. Enough
// to render envio_effect_cache until the effect runs; consumed (and removed) at
// table creation so the table becomes the sole owner.
type unregisteredCacheCount = {
  effectName: string,
  scope: Internal.chainScope,
  count: int,
}

type t = {
  // By the table storage keeps them in.
  tables: dict<effectOutputs>,
  unregisteredCacheCounts: dict<unregisteredCacheCount>,
  clock: Clock.t,
}

let make = (~clock=Clock.real, ()): t => {
  tables: Dict.make(),
  unregisteredCacheCounts: Dict.make(),
  clock,
}

let setUnregisteredCacheCount = (self: t, ~effectName, ~scope, ~count) => {
  let tableName = Internal.EffectCache.toTableName(~effectName, ~scope)
  self.unregisteredCacheCounts->Dict.set(tableName, {effectName, scope, count})
}

// --- Metric mutations. The stats records are opaque outside this module, so
// every counter change goes through these. ---

// Bump the active count and extend the wall-clock callSeconds, which counts
// overlapping calls once. Returns the call's start, for `endCall`.
let startCall = (stats: effectStats) => {
  let timerRef = stats.clock->Clock.readTimeRef
  let hadActiveCalls = stats.activeCallsCount > 0
  stats.activeCallsCount = stats.activeCallsCount + 1
  if hadActiveCalls {
    let elapsed = Clock.secondsBetween(~from=stats.prevCallStartTimerRef, ~to=timerRef)
    if elapsed > 0. {
      stats.callSeconds = stats.callSeconds +. elapsed
    }
  }
  stats.prevCallStartTimerRef = timerRef
  timerRef
}

// Finish a call started at startTimerRef: close the wall-clock interval and
// record the call's own cumulative duration.
let endCall = (stats: effectStats, ~startTimerRef) => {
  stats.activeCallsCount = stats.activeCallsCount - 1
  let endedAt = stats.clock->Clock.readTimeRef
  stats.callSeconds =
    stats.callSeconds +. Clock.secondsBetween(~from=stats.prevCallStartTimerRef, ~to=endedAt)
  stats.prevCallStartTimerRef = endedAt

  stats.callCount = stats.callCount +. 1.
  stats.callSecondsTotal = stats.callSecondsTotal +. stats.clock->Clock.secondsSince(startTimerRef)
}

let recordTimeout = (stats: effectStats) => stats.timeoutCount = stats.timeoutCount +. 1.

let failureWarningIntervalMs = 60000.

// Counts a failed attempt that is retried. Returns how many retried failures
// went unlogged before it when this one is due a warning: the first, then the
// first that comes a minute or more after the last warning. No timer is armed.
let recordRetriedFailure = (stats: effectStats) => {
  stats.retryCount = stats.retryCount +. 1.
  let now = stats.clock.now()
  switch stats.lastFailureWarningAt {
  | Some(lastAt) if now -. lastAt < failureWarningIntervalMs =>
    stats.failedAttemptsNotLogged = stats.failedAttemptsNotLogged + 1
    None
  | _ =>
    let notLogged = stats.failedAttemptsNotLogged
    stats.lastFailureWarningAt = Some(now)
    stats.failedAttemptsNotLogged = 0
    Some(notLogged)
  }
}

let queueChanged = (stats: effectStats, ~by) => stats.queueCount = stats.queueCount + by

// Rust decides who waits for the rate limit of effects whose calls it plans.
let setQueue = (stats: effectStats, ~count, ~waitSeconds) => {
  stats.queueCount = count
  stats.queueWaitSeconds = waitSeconds
}

// Bumps both the per-write invalidation count (consumed by the cache
// persistence math) and the monotonic metric counter.
let recordInvalidation = (inMemTable: effectOutputs) => {
  inMemTable.invalidationsCount = inMemTable.invalidationsCount + 1
  inMemTable.stats.invalidationsCount = inMemTable.stats.invalidationsCount +. 1.
}

let commitCacheCount = (inMemTable: effectOutputs, ~count) => {
  inMemTable.stats.cacheCount = count
  inMemTable.stats.hasCache = true
}

let statsToMetrics = (stats: effectStats): HostCounters.effectMetrics => {
  HostCounters.effect: stats.effectName,
  scope: stats.scope->Internal.chainScopeToString,
  callSeconds: stats.callSeconds,
  callSecondsTotal: stats.callSecondsTotal,
  callCount: stats.callCount,
  activeCallsCount: stats.activeCallsCount,
  queueCount: stats.queueCount,
  queueWaitSeconds: stats.queueWaitSeconds,
  invalidationsCount: stats.invalidationsCount,
  cacheCount: stats.hasCache ? Some(stats.cacheCount) : None,
  cacheCountAtStart: stats.cacheCountAtStart,
  retryCount: stats.retryCount,
  timeoutCount: stats.timeoutCount,
}

// Full per-effect metrics for every live table, plus a cache-only entry for
// each effect that hasn't run this session (envio_effect_cache only). Such an
// entry is removed once its table is created, so the two never double-count the
// same effect.
let toMetrics = (self: t): array<HostCounters.effectMetrics> => {
  let metrics = self.tables->Utils.Dict.mapValuesToArray(t => t.stats->statsToMetrics)
  self.unregisteredCacheCounts->Utils.Dict.forEach(({effectName, scope, count}) => {
    metrics
    ->Array.push({
      HostCounters.effect: effectName,
      scope: scope->Internal.chainScopeToString,
      callSeconds: 0.,
      callSecondsTotal: 0.,
      callCount: 0.,
      activeCallsCount: 0,
      queueCount: 0,
      queueWaitSeconds: 0.,
      invalidationsCount: 0.,
      cacheCount: Some(count),
      cacheCountAtStart: count,
      retryCount: 0.,
      timeoutCount: 0.,
    })
    ->ignore
  })
  metrics
}

// Made once first reached, with the count of what storage has that was told before.
let getTable = (self: t, ~effect: Internal.effect, ~scope: Internal.chainScope) => {
  let tableName = Internal.EffectCache.toTableName(~effectName=effect.name, ~scope)
  switch self.tables->Utils.Dict.dangerouslyGetNonOption(tableName) {
  | Some(inMemTable) => inMemTable
  | None =>
    let stats: effectStats = {
      effectName: effect.name,
      scope,
      callSeconds: 0.,
      callSecondsTotal: 0.,
      callCount: 0.,
      activeCallsCount: 0,
      prevCallStartTimerRef: %raw(`null`),
      clock: self.clock,
      queueCount: 0,
      queueWaitSeconds: 0.,
      invalidationsCount: 0.,
      cacheCount: 0,
      hasCache: false,
      cacheCountAtStart: 0,
      retryCount: 0.,
      timeoutCount: 0.,
      lastFailureWarningAt: None,
      failedAttemptsNotLogged: 0,
    }
    switch self.unregisteredCacheCounts->Utils.Dict.dangerouslyGetNonOption(tableName) {
    | Some({count}) =>
      stats.cacheCount = count
      stats.cacheCountAtStart = count
      stats.hasCache = true
      self.unregisteredCacheCounts->Utils.Dict.deleteInPlace(tableName)
    | None => ()
    }
    let rateLimitState = switch effect.rateLimit {
    | None => None
    | Some({callsPerDuration, durationMs}) =>
      Some({
        callsPerDuration,
        durationMs,
        availableCalls: callsPerDuration,
        windowStartTime: self.clock.now(),
        nextWindowPromise: None,
        clock: self.clock,
      })
    }
    let inMemTable: effectOutputs = {
      itemsToStore: Map.make(),
      invalidationsCount: 0,
      rateLimitState,
      effect,
      scope,
      table: Internal.makeCacheTable(~effectName=effect.name, ~scope),
      stats,
    }
    self.tables->Dict.set(tableName, inMemTable)
    inMemTable
  }
}

// Takes up to `wanted` calls from the rate limit's current window, opening a
// new window once the last one ended. Returns how many it took: all of them
// without a rate limit.
let takeRateLimitSlots = (inMemTable: effectOutputs, ~wanted) =>
  switch inMemTable.rateLimitState {
  | None => wanted
  | Some(state) =>
    let now = state.clock.now()
    if now >= state.windowStartTime +. state.durationMs->Int.toFloat {
      state.availableCalls = state.callsPerDuration
      state.windowStartTime = now
      state.nextWindowPromise = None
    }
    let granted = Math.Int.min(state.availableCalls, wanted)
    state.availableCalls = state.availableCalls - granted
    granted
  }

// Resolves when the rate limit's next window opens: one timer per window,
// whoever waits on it. Its wait counts once toward the queue-wait metric.
let nextRateLimitWindow = (inMemTable: effectOutputs) =>
  switch inMemTable.rateLimitState {
  | None => Promise.resolve()
  | Some(state) =>
    switch state.nextWindowPromise {
    | Some(nextWindow) => nextWindow
    | None =>
      let millisUntilReset =
        (state.windowStartTime +. state.durationMs->Int.toFloat -. state.clock.now())->Float.toInt
      let nextWindow =
        state.clock
        ->Clock.delay(~label="effect rate limit window", millisUntilReset)
        ->Promise.thenResolve(() =>
          if millisUntilReset > 0 {
            let {stats} = inMemTable
            stats.queueWaitSeconds =
              stats.queueWaitSeconds +. millisUntilReset->Int.toFloat /. 1000.
          }
        )
      state.nextWindowPromise = Some(nextWindow)
      nextWindow
    }
  }

let forEach = (self: t, fn) => self.tables->Utils.Dict.forEach(fn)

// What effects returned may be of blocks taken back. The counters stay.
let resetForRollback = (self: t) =>
  self.tables->Utils.Dict.forEach(t => {
    t.itemsToStore = Map.make()
    t.invalidationsCount = 0
  })
