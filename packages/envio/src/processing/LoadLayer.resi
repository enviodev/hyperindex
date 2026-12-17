let loadById: (
  ~loadManager: LoadManager.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~hostState: HostState.t,
  ~shouldGroup: bool,
  ~entityId: string,
) => promise<option<Internal.entity>>

let loadByFilter: (
  ~loadManager: LoadManager.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~hostState: HostState.t,
  ~shouldGroup: bool,
  ~filter: dict<dict<unknown>>,
) => promise<array<Internal.entity>>

let loadEffect: (
  ~loadManager: LoadManager.t,
  ~effect: Internal.effect,
  ~effectArgs: Internal.effectArgs,
  ~scope: Internal.chainScope,
  ~hostState: HostState.t,
  ~shouldGroup: bool,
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

// The wait after the n-th failed attempt: min(initial * factor^(n-1), max).
let backoffMs: (Internal.effectBackoff, ~failures: int) => int

let cutText: (string, ~limit: int) => string
