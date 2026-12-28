let loadEffect: (
  ~effect: Internal.effect,
  ~effectArgs: Internal.effectArgs,
  ~scope: Internal.chainScope,
  ~hostState: HostState.t,
  ~canWait: bool,
  ~onNew: unit => unit,
) => promise<Internal.effectOutput>

// One run of an effect's function, ended by its timeout when it has one. Also
// what the delivery loop sends with.
let runWithTimeout: (
  ~effect: Internal.effect,
  ~timeoutMs: option<int>,
  ~stats: EffectState.effectStats,
  ~clock: Clock.t,
  unit => promise<'output>,
) => promise<result<'output, exn>>

let timeoutError: (~effect: Internal.effect, ~timeoutMs: int) => exn

// Reads the outputs storage has for those inputs. The effect is called for the others, and for
// those whose output its schema refuses by now.
let readStored: (
  HostState.t,
  EffectState.effectCacheInMemTable,
  array<string>,
  ~onOutput: (string, Internal.effectOutput) => unit,
) => promise<unit>

let warnFailure: (
  ~effect: Internal.effect,
  ~input: Internal.effectInput,
  ~cacheKey: string,
  ~exn: exn,
  ~effectRun: RunScope.effectRun,
  ~attempt: int,
  ~failingForMs: float,
  ~retryInMillis: int,
  ~failedAttemptsNotLogged: int,
) => unit

// The wait after the n-th failed attempt: min(initial * factor^(n-1), max).
let backoffMs: (Internal.effectBackoff, ~failures: int) => int

let cutText: (string, ~limit: int) => string
