type t

type startBlockGroup = {startBlock: int, count: int}

@send external size: t => int = "size"

@send external containsAt: (t, Address.t, string, int) => bool = "containsAt"

@send external startBlockGroups: t => array<startBlockGroup> = "startBlockGroups"

@send external slice: (t, ~offset: int, ~limit: option<int>) => t = "slice"

@send external filterByRegistrationBlock: (t, int) => t = "filterByRegistrationBlock"

@send external merge: (t, t) => t = "merge"

// The set's addresses in set order, spelled canonically: what a query built
// from the set asks for.
@send external addresses: t => array<Address.t> = "addresses"
