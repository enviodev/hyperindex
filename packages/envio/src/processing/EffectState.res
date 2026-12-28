// Owns all per-(effect, scope) runtime state and its lifecycle. A single store
// of tables holds the cache alongside the counters and rate-limit window that
// must outlive a rollback; `resetForRollback` clears only the cache in place so
// that survival is structural rather than remembered.

// Per-scope rate-limit window and queue. A chain-scoped effect gets one of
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
// on the cache table and survive a rollback because the table does, keeping the
// prometheus counters monotonic across a reorg.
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

// A handler output, stamped with the block whose handler produced it. A
// cross-chain effect's entries come from several chains, each written as far
// as its own chain is.
type rec cacheEntry = {
  output: Internal.effectOutput,
  chainId: ChainId.t,
  block: ChangeBlock.t,
  // Dropped after the outputs that have to be computed again.
  isReadFromDb: bool,
  // Its effect caches it, and no event that used it is stored yet.
  mutable isToBeStored: bool,
  // Those of the effects its effect called, to be stored along with it.
  mutable usedOutputs: array<usedOutput>,
}

and usedOutput = {
  outputs: effectCacheInMemTable,
  cacheKey: string,
  // An event that used it is stored, maybe before the output came.
  mutable isStored: bool,
}

and effectCacheInMemTable = {
  // Handler outputs the next write persists. Drained each write; what stays in
  // `entries` is driven by the per-entry block instead.
  mutable itemsToStore: Map.t<string, Internal.effectCacheItem>,
  mutable invalidationsCount: int,
  // Written entries are dropped once persisted or re-derivable, mirroring
  // entity changes; a db read is stamped LoadedFromDb.
  mutable entries: Map.t<string, cacheEntry>,
  effect: Internal.effect,
  // The scope this cache is for and its resolved db table (the address). The
  // in-mem table is keyed by `table.tableName`, so a cross-chain and a
  // chain-scoped cache for the same effect stay isolated.
  scope: Internal.chainScope,
  table: Table.table,
  rateLimitState: option<effectRateLimitState>,
  stats: effectStats,
}

// An effect call is shared by the runs that asked for it, so it is told by the
// run that triggered it.
type effectRun = {
  // Of that run.
  makeLogger: unit => Logger.t,
  effectName: string,
  // The handler run's call it is of makes one attempt, and so do the calls the
  // effect makes.
  isForgiven: bool,
  // An effect this one called aborted during its attempt, so the attempt's
  // output is discarded even if the function caught the abort and returned.
  mutable sawAbort: bool,
  // Of the effects this one called.
  usedOutputs: array<usedOutput>,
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
  // The single per-(effect, scope) store. Cache-derived fields are cleared on
  // rollback; stats and the rate-limit window survive because the table does.
  tables: dict<effectCacheInMemTable>,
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

let queueEnqueued = (stats: effectStats, ~count) => stats.queueCount = stats.queueCount + count

let queueDequeued = (stats: effectStats, ~count) => stats.queueCount = stats.queueCount - count

// Rust decides who waits for the rate limit of effects whose calls it plans.
let setQueue = (stats: effectStats, ~count, ~waitSeconds) => {
  stats.queueCount = count
  stats.queueWaitSeconds = waitSeconds
}

// Bumps both the per-write invalidation count (consumed by the cache
// persistence math) and the monotonic metric counter.
let recordInvalidation = (inMemTable: effectCacheInMemTable) => {
  inMemTable.invalidationsCount = inMemTable.invalidationsCount + 1
  inMemTable.stats.invalidationsCount = inMemTable.stats.invalidationsCount +. 1.
}

let commitCacheCount = (inMemTable: effectCacheInMemTable, ~count) => {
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

// Get, or lazily create, the in-mem table for an (effect, scope). On first
// creation the rate-limit window is built from the effect config and any
// matching unregistered cache count is consumed. A table recreated after a
// rollback keeps its surviving stats and rate-limit window because the table
// object itself survives: only its cache is cleared.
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
    let inMemTable: effectCacheInMemTable = {
      itemsToStore: Map.make(),
      entries: Map.make(),
      invalidationsCount: 0,
      effect,
      scope,
      table: Internal.makeCacheTable(~effectName=effect.name, ~scope),
      rateLimitState,
      stats,
    }
    self.tables->Dict.set(tableName, inMemTable)
    inMemTable
  }
}

// Takes up to `wanted` calls from the rate limit's current window, opening a
// new window once the last one ended. Returns how many it took: all of them
// without a rate limit.
let takeRateLimitSlots = (inMemTable: effectCacheInMemTable, ~wanted) =>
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
let nextRateLimitWindow = (inMemTable: effectCacheInMemTable) =>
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

// Clear the cache-derived fields on every table in place. The cache is
// re-derivable from the db, but stats and the rate-limit window must survive a
// reorg, so the table object (their owner) is kept and only its cache reset.
let resetForRollback = (self: t) =>
  self.tables->Utils.Dict.forEach(t => {
    t.entries = Map.make()
    t.itemsToStore = Map.make()
    t.invalidationsCount = 0
  })
