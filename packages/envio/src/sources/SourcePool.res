// Which of a chain's sources takes the next request: each source's role in the
// current mode and whether it is working, recovering, held or disabled. Kept in
// Rust; a source is named by its index in the chain's list.
type t

@send
external makeRaw: (Core.sourcePoolCtor, array<Source.sourceFor>, array<string>, float, bool) => t =
  "make"
let make = (~sources: array<Source.sourceFor>, ~names, ~recoveryTimeout, ~isRealtime) =>
  Core.getAddon().sourcePool->makeRaw(sources, names, recoveryTimeout, isRealtime)

type queryChoice = {source: int, previous?: int}

type attempt = {
  retry: int,
  toBlock?: int,
  excluded: array<int>,
}

type query = | @as("Items") Items | @as("BlockHashes") BlockHashes

type attemptLog = {
  level: Logger.level,
  message: string,
  params?: JSON.t,
  cause?: string,
}

type nextAttempt = {
  attempt: attempt,
  log?: attemptLog,
  disabledBecause?: string,
  tookHold: bool,
  refetchAfterReorg: bool,
  rateLimitMillis?: int,
  waitMillis?: int,
}

@get external hasRealtime: t => bool = "hasRealtime"
@send external isDisabled: (t, int) => bool = "isDisabled"
@send external isHeld: (t, int) => bool = "isHeld"
@send external takesPart: (t, int, ~isRealtime: bool) => bool = "takesPart"
@send
external nextSources: (t, ~isRealtime: bool, ~now: float, ~excluded: array<int>) => array<int> =
  "nextSources"
@send external markAnswered: (t, int) => unit = "markAnswered"
@send external hold: (t, int) => bool = "hold"
@send external release: (t, int) => unit = "release"
@send external disable: (t, int) => bool = "disable"
@send
external afterFailure: (
  t,
  ~source: int,
  ~query: query,
  ~attempt: attempt,
  ~failure: Source.failure,
  ~isRealtime: bool,
  ~now: float,
) => nextAttempt = "afterFailure"
@send
external afterInconsistentResponse: (
  t,
  ~source: int,
  ~attempt: attempt,
  ~inconsistency: 'inconsistency,
  ~isRealtime: bool,
  ~now: float,
) => nextAttempt = "afterInconsistentResponse"
@get external active: t => int = "active"
@send external setActive: (t, int) => unit = "setActive"
@send
external chooseForQuery: (
  t,
  ~isRealtime: bool,
  ~now: float,
  ~excluded: array<int>,
) => Null.t<queryChoice> = "chooseForQuery"
@send
external chooseForBlockHashes: (
  t,
  ~isRealtime: bool,
  ~now: float,
  ~excluded: array<int>,
) => Null.t<int> = "chooseForBlockHashes"
@send external isRateLimited: (t, ~isRealtime: bool, ~now: float) => bool = "isRateLimited"
@send external setBusyUntil: (t, int, float) => unit = "setBusyUntil"
