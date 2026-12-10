// Address-store scaffolding for the source tests. `makeStore` mirrors what
// `indexer.start` does in production (`address_store_contracts` in
// `cli/src/indexer/runtime.rs`): one store per chain, built from that chain's
// registrations, holding every address the chain indexes.

// The contract mapping a chain's store is built from — every contract the
// config declares, under the ids their names canonicalize to.
let contractMapping = (
  ~onEventRegistrations: array<Internal.onEventRegistration>=[],
  // Config contracts the chain has no events for. Registering an address for a
  // name outside the store's contracts throws, so a test exercising the
  // no-events path declares it here.
  ~configContractNames: array<string>=[],
) =>
  ContractMapping.make(
    ~names=onEventRegistrations
    ->Array.map(reg => reg.eventConfig.contractName)
    ->Array.concat(configContractNames),
  )

// Registrations in the columnar form the store seeds from: keys encoded by the
// Rust codec, contract ids resolved by `contractId`.
let rowsOf = (
  ~addresses: array<Internal.indexingAddress>,
  ~contractId: string => int,
  ~ecosystem: Ecosystem.name,
): AddressRows.seedRows => {
  let keys = Core.getAddon().encodeAddresses(
    ~ecosystem=(ecosystem :> string),
    ~addresses=addresses->Array.map(a => a.address),
  )
  addresses
  ->Array.mapWithIndex((a, idx): AddressRows.row => {
    // The seed form is per-chain, so any chain id serves — `seedRowsOf` drops it.
    chainId: ChainId.fromInt(0),
    address: keys->Array.getUnsafe(idx),
    contractId: contractId(a.contractName),
    registrationBlock: a.registrationBlock,
  })
  ->AddressRows.seedRowsOf
}

// A store over `contracts` holding `addresses` as config addresses, seeded
// through `seedRows` - the only way in the store has for an address the
// database already holds.
let storeOf = (
  ~contracts: array<AddressStore.contract>,
  ~addresses: array<Internal.indexingAddress>=[],
  ~ecosystem: Ecosystem.name=Evm,
) => {
  let store = AddressStore.make(~ecosystem, ~contracts)
  let _ = store->AddressStore.seedRows(
    rowsOf(
      ~addresses,
      // A row's contract id is its contract's position in the store's own list.
      ~contractId=name =>
        switch contracts->Array.findIndex(c => c.name === name) {
        | -1 =>
          JsError.throwWithMessage(`Contract "${name}" isn't among the test store's contracts`)
        | idx => idx
        },
      ~ecosystem,
    ),
  )
  store
}

// Each contract's earliest registration start block, None when any of its
// registrations has none.
let contractsOf = (
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~contractMapping: ContractMapping.t,
): array<AddressStore.contract> =>
  contractMapping
  ->ContractMapping.names
  ->Array.map((name): AddressStore.contract => {
    let registrations =
      onEventRegistrations->Array.filter(reg => reg.eventConfig.contractName === name)
    {
      name,
      startBlock: registrations->Array.some(reg => reg.startBlock->Option.isNone)
        ? None
        : registrations
          ->Array.filterMap(reg => reg.startBlock)
          ->Array.reduce(None, (earliest, startBlock) => Some(
            earliest->Option.mapOr(startBlock, earliest => Pervasives.min(earliest, startBlock)),
          )),
      dependsOnAddresses: registrations->Array.some(reg => reg.dependsOnAddresses),
    }
  })

// A store built from a chain's registrations, the way `indexer.start` does.
let makeStore = (
  ~onEventRegistrations: array<Internal.onEventRegistration>=[],
  ~addresses: array<Internal.indexingAddress>=[],
  ~ecosystem: Ecosystem.name=Evm,
  ~configContractNames: array<string>=[],
) =>
  storeOf(
    ~contracts=contractsOf(
      ~onEventRegistrations,
      ~contractMapping=contractMapping(~onEventRegistrations, ~configContractNames),
    ),
    ~addresses,
    ~ecosystem,
  )

// A set holding none of the store's addresses: what a wildcard partition
// carries. `limit: 0` selects nothing whatever the store holds.
let emptySet = (store: AddressStore.t) =>
  store->AddressStore.makeSet(~contractName="", ~options={limit: 0})

// A real set holding one of a contract's addresses: the one-address window of
// the contract's set that a partition would hold.
let setOf = (store: AddressStore.t, ~contractName, address: Address.t) => {
  let canonical = address->Address.toString->String.toLowerCase->Address.unsafeFromString
  switch store
  ->AddressStore.makeSet(~contractName)
  ->AddressSet.addresses
  ->Array.findIndex(held => held === canonical) {
  | -1 =>
    JsError.throwWithMessage(
      `The test store holds no ${contractName} address ${address->Address.toString}`,
    )
  | offset => store->AddressStore.makeSet(~contractName, ~options={offset, limit: 1})
  }
}
