// Which of a chain's sources takes the next request: each source's role in the
// current mode and whether it is working, recovering, held or disabled. Kept in
// Rust; a source is named by its index in the chain's list.
type t

@send external makeRaw: (Core.sourcePoolCtor, array<Source.sourceFor>, float) => t = "make"
let make = (~sources: array<Source.sourceFor>, ~recoveryTimeout) =>
  Core.getAddon().sourcePool->makeRaw(sources, recoveryTimeout)

@get external hasRealtime: t => bool = "hasRealtime"
@send external isDisabled: (t, int) => bool = "isDisabled"
@send external isHeld: (t, int) => bool = "isHeld"
@send external takesPart: (t, int, ~isRealtime: bool) => bool = "takesPart"
@send external isWorking: (t, int, ~now: float) => bool = "isWorking"
@send
external nextSources: (t, ~isRealtime: bool, ~now: float, ~excluded: array<int>) => array<int> =
  "nextSources"
@send
external nextSource: (
  t,
  ~active: int,
  ~isRealtime: bool,
  ~now: float,
  ~excluded: array<int>,
) => Null.t<int> = "nextSource"
@send external markAnswered: (t, int) => unit = "markAnswered"
@send external markFailed: (t, int, ~now: float) => unit = "markFailed"
@send external hold: (t, int) => bool = "hold"
@send external release: (t, int) => unit = "release"
@send external disable: (t, int) => bool = "disable"
