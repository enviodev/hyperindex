type effectRateLimitState = {
  callsPerDuration: int,
  durationMs: int,
  mutable availableCalls: int,
  mutable windowStartTime: float,
  mutable nextWindowPromise: option<promise<unit>>,
  // The run's clock: a test on virtual time opens the next window by advancing.
  clock: Clock.t,
}

// Per-(effect, scope) metric counters. Survive rollback so they stay monotonic.
// Opaque: mutation goes through the metric operations below, reads through
// toMetrics.
type effectStats

type rec cacheEntry = {
  output: Internal.effectOutput,
  chainId: ChainId.t,
  block: ChangeBlock.t,
  isReadFromDb: bool,
  mutable isToBeStored: bool,
  mutable usedOutputs: array<usedOutput>,
}

and usedOutput = {outputs: effectCacheInMemTable, cacheKey: string, mutable isStored: bool}

and effectCacheInMemTable = {
  mutable itemsToStore: Map.t<string, Internal.effectCacheItem>,
  mutable invalidationsCount: int,
  mutable entries: Map.t<string, cacheEntry>,
  effect: Internal.effect,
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

// Opaque store of all per-(effect, scope) runtime state.
type t

let make: (~clock: Clock.t=?, unit) => t
// Get, or lazily create, the in-mem table for an (effect, scope). Reuses the
// surviving rate-limit window when the table is recreated after a rollback.
let getTable: (t, ~effect: Internal.effect, ~scope: Internal.chainScope) => effectCacheInMemTable
let forEach: (t, effectCacheInMemTable => unit) => unit
// Takes up to `wanted` calls from the rate limit's current window. Returns how
// many it took: all of them without a rate limit.
let takeRateLimitSlots: (effectCacheInMemTable, ~wanted: int) => int
// Resolves when the rate limit's next window opens: one timer per window,
// whoever waits on it.
let nextRateLimitWindow: effectCacheInMemTable => promise<unit>
// Drop the cache tables but keep the rate-limit windows across a rollback.
let resetForRollback: t => unit

let startCall: effectStats => Clock.timeRef
let endCall: (effectStats, ~startTimerRef: Clock.timeRef) => unit
let recordTimeout: effectStats => unit
// Counts a failed attempt that is retried. Some(the retried failures that got
// no line since the last warning) when this one is due a warning: at most one
// a minute per effect and scope.
let recordRetriedFailure: effectStats => option<int>
let queueEnqueued: (effectStats, ~count: int) => unit
let queueDequeued: (effectStats, ~count: int) => unit
// Rust decides who waits for the rate limit of effects whose calls it plans.
let setQueue: (effectStats, ~count: int, ~waitSeconds: float) => unit
// Bumps both the per-write invalidation count (consumed by the cache
// persistence math) and the monotonic metric counter.
let recordInvalidation: effectCacheInMemTable => unit
let commitCacheCount: (effectCacheInMemTable, ~count: int) => unit
// Record the db cache-row count for an effect not yet created in memory this
// session (loaded on restart). Consumed when the effect's table is created.
let setUnregisteredCacheCount: (
  t,
  ~effectName: string,
  ~scope: Internal.chainScope,
  ~count: int,
) => unit

let toMetrics: t => array<HostCounters.effectMetrics>
