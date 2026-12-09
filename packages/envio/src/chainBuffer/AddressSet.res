type t

@send external containsAt: (t, Address.t, string, int) => bool = "containsAt"

// The set's addresses in set order, spelled canonically: what a query built
// from the set asks for.
@send external addresses: t => array<Address.t> = "addresses"
