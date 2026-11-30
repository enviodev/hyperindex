// Which of a chain's sources takes the next request: each source's role in the
// current mode and whether it is working, recovering, held or disabled. Kept in
// Rust and shared with the chain's query driver; a source is named by its index
// in the chain's list.
type t

@send
external makeRaw: (Core.sourcePoolCtor, array<Source.sourceFor>, array<string>, float, bool) => t =
  "make"
let make = (~sources: array<Source.sourceFor>, ~names, ~recoveryTimeout, ~isRealtime) =>
  Core.getAddon().sourcePool->makeRaw(sources, names, recoveryTimeout, isRealtime)

@get external active: t => int = "active"
@send external setActive: (t, int) => unit = "setActive"
@get external hasRealtime: t => bool = "hasRealtime"
@send external isDisabled: (t, int) => bool = "isDisabled"
@send external isHeld: (t, int) => bool = "isHeld"
@send external takesPart: (t, int, ~isRealtime: bool) => bool = "takesPart"
@send
external nextSources: (t, ~isRealtime: bool, ~now: float, ~excluded: array<int>) => array<int> =
  "nextSources"
@send external hold: (t, int) => bool = "hold"
@send external release: (t, int) => unit = "release"
@send external isRateLimited: (t, ~isRealtime: bool, ~now: float) => bool = "isRateLimited"
