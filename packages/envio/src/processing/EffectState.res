// Owns all per-(effect, scope) runtime state and its lifecycle. A single store
// of tables holds the cache alongside the counters that must outlive a
// rollback; `forgetChains` clears only the cache in place so that survival is
// structural rather than remembered.

// An effect's rate limit in one scope. Rust counts the calls, so every handler
// thread takes them from the same window. A chain-scoped effect gets a window
// per chain, so each chain's throughput is independent.
type effectRateLimit = {
  callsPerDuration: int,
  durationMs: int,
  // How long the current window stayed open when slots were last taken.
  mutable windowEndsInMs: float,
  mutable nextWindowPromise: option<promise<unit>>,
  // The run's clock: a test on virtual time opens the next window by advancing.
  clock: Clock.t,
  runtime: Runtime.t,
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
  // The rows the storage held when this process started. Every handler
  // thread starts from the same rows of a cross-chain cache.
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
type cacheEntry = {
  output: Internal.effectOutput,
  chainId: ChainId.t,
  block: ChangeBlock.t,
}

type effectCacheInMemTable = {
  // Cache keys whose handler output is persisted on the next write. Drained
  // each write; eviction is driven by the per-entry block instead.
  mutable idsToStore: array<string>,
  mutable invalidationsCount: int,
  // Written entries are dropped once persisted or re-derivable, mirroring
  // entity changes; a db read is stamped LoadedFromDb.
  mutable dict: dict<cacheEntry>,
  mutable changesCount: float,
  effect: Internal.effect,
  // The scope this cache is for and its resolved db table (the address). The
  // in-mem table is keyed by `table.tableName`, so a cross-chain and a
  // chain-scoped cache for the same effect stay isolated.
  scope: Internal.chainScope,
  table: Table.table,
  rateLimit: option<effectRateLimit>,
  stats: effectStats,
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
  // rollback; stats survive because the table does.
  tables: dict<effectCacheInMemTable>,
  unregisteredCacheCounts: dict<unregisteredCacheCount>,
  clock: Clock.t,
  runtime: Runtime.t,
}

let make = (~clock=Clock.real, ~runtime): t => {
  tables: Dict.make(),
  unregisteredCacheCounts: Dict.make(),
  clock,
  runtime,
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

let addQueueWaitSeconds = (stats: effectStats, ~seconds) =>
  stats.queueWaitSeconds = stats.queueWaitSeconds +. seconds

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
    let rateLimit = switch effect.rateLimit {
    | None => None
    | Some({callsPerDuration, durationMs}) =>
      Some({
        callsPerDuration,
        durationMs,
        windowEndsInMs: 0.,
        nextWindowPromise: None,
        clock: self.clock,
        runtime: self.runtime,
      })
    }
    let inMemTable: effectCacheInMemTable = {
      idsToStore: [],
      dict: Dict.make(),
      changesCount: 0.,
      invalidationsCount: 0,
      effect,
      scope,
      table: Internal.makeCacheTable(~effectName=effect.name, ~scope),
      rateLimit,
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
  switch inMemTable.rateLimit {
  | None => wanted
  | Some(rateLimit) =>
    let {granted, windowEndsInMs} =
      rateLimit.runtime->Runtime.takeRateLimitSlots(
        rateLimit.clock.native(),
        ~limit=inMemTable.table.tableName,
        ~callsPerDuration=rateLimit.callsPerDuration,
        ~durationMs=rateLimit.durationMs,
        ~wanted,
      )
    rateLimit.windowEndsInMs = windowEndsInMs
    granted
  }

// Resolves when the rate limit's next window opens: one timer per window,
// whoever waits on it. Its wait counts once toward the queue-wait metric. Asked
// right after `takeRateLimitSlots` left calls without a slot.
let nextRateLimitWindow = (inMemTable: effectCacheInMemTable) =>
  switch inMemTable.rateLimit {
  | None => Promise.resolve()
  | Some(rateLimit) =>
    switch rateLimit.nextWindowPromise {
    | Some(nextWindow) => nextWindow
    | None =>
      let waitMs = rateLimit.windowEndsInMs->Math.ceil->Float.toInt
      let nextWindow =
        rateLimit.clock
        ->Clock.delay(~label="effect rate limit window", waitMs)
        ->Promise.thenResolve(() => {
          rateLimit.nextWindowPromise = None
          inMemTable.stats->addQueueWaitSeconds(~seconds=waitMs->Int.toFloat /. 1000.)
        })
      rateLimit.nextWindowPromise = Some(nextWindow)
      nextWindow
    }
  }

let forEach = (self: t, fn) => self.tables->Utils.Dict.forEach(fn)

// Another handler thread runs the chain from now on. What only its handlers
// ask for goes. A cross-chain output stays until the next batch may free it: a
// handler of another chain can be about to read it.
let handOverChain = (self: t, ~chainId) =>
  self.tables->Utils.Dict.forEach(t =>
    switch t.scope {
    | Chain(ownChainId) =>
      if ownChainId === chainId {
        t.dict = Dict.make()
        t.changesCount = 0.
      }
    | CrossChain =>
      t.dict->Utils.Dict.forEachWithKey((entry, key) =>
        if entry.chainId === chainId {
          t.dict->Dict.set(key, {...entry, block: LoadedFromDb})
        }
      )
    }
  )

// Drops the outputs the chains' handlers asked for, in place. They are
// re-derivable from the db, but stats must survive a reorg, so the table object
// (their owner) is kept. Nothing of theirs waits to be staged: a rollback runs
// between batches.
let forgetChains = (self: t, ~chainIds) =>
  self.tables->Utils.Dict.forEach(t => {
    let forgotten = []
    t.dict->Utils.Dict.forEachWithKey(({chainId}, key) =>
      if chainIds->Array.includes(chainId) {
        forgotten->Array.push(key)->ignore
      }
    )
    forgotten->Array.forEach(key => t.dict->Utils.Dict.deleteInPlace(key))
    t.idsToStore =
      t.idsToStore->Array.filter(key =>
        t.dict->Utils.Dict.dangerouslyGetNonOption(key)->Option.isSome
      )
    t.changesCount = t.changesCount -. forgotten->Array.length->Int.toFloat
  })
