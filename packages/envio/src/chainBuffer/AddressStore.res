type t

type contract = {name: string, startBlock: option<int>, dependsOnAddresses: bool}

type registration = {
  address: Address.t,
  contractName: string,
  // -1 for a config address.
  registrationBlock: int,
}

type makeSetOptions = {
  minId?: int,
  fromStartBlock?: int,
  toStartBlock?: int,
  offset?: int,
  limit?: int,
}

@send external newEvm: (Core.addressStoreCtor, array<contract>) => t = "newEvm"
@send external newSvm: (Core.addressStoreCtor, array<contract>) => t = "newSvm"
@send external newFuel: (Core.addressStoreCtor, array<contract>) => t = "newFuel"

let make = (~ecosystem: Ecosystem.name, ~contracts: array<contract>): t => {
  let ctor = Core.getAddon().addressStore
  switch ecosystem {
  | Evm => ctor->newEvm(contracts)
  | Svm => ctor->newSvm(contracts)
  | Fuel => ctor->newFuel(contracts)
  }
}

@send external makeSetRaw: (t, string, makeSetOptions) => AddressSet.t = "makeSet"

@send external isIndexedAt: (t, Address.t, string, int) => bool = "isIndexedAt"

// The one place the store spells an address the way the chain shows it: the
// setting comes from the caller, since the store keeps keys, not spellings.
@send
external contractAddresses: (t, string, ~shouldChecksum: bool) => array<Address.t> =
  "contractAddresses"

let makeSet = (store: t, ~contractName, ~options={}: makeSetOptions) =>
  store->makeSetRaw(contractName, options)
