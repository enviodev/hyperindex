open Vitest

// The simulate source has no backend to filter for it, so it has to reproduce
// the gates a real source applies natively while routing a response: the
// partition's own address set decides ownership, the store decides whether the
// address had started at the item's block, and a client-filtered contract —
// queried address-free, so absent from every set — falls back to the store
// alone.

let addr = i => Envio.TestHelpers.Addresses.mockAddresses[i]->Option.getOrThrow

let chainId = 1->ChainId.fromInt

let registration = (
  ~index,
  ~contractName,
  ~isWildcard=false,
  ~paramsMetadata=?,
  ~eventFilters=?,
) => {
  let base = (EventRegistration.evmOnEventRegistration(
    ~id=index->Int.toString,
    ~contractName,
    ~isWildcard,
    ~paramsMetadata?,
    ~eventFilters?,
  ) :> Internal.onEventRegistration)
  {...base, index}
}

let contract = (~address, ~contractName, ~registrationBlock=-1): Internal.indexingAddress => {
  address,
  contractName,
  registrationBlock,
}

let item = (
  ~registration: Internal.onEventRegistration,
  ~blockNumber,
  ~logIndex=0,
  ~srcAddress,
  ~params=?,
) => Internal.Event({
  chainId,
  blockNumber,
  logIndex,
  transactionIndex: 0,
  onEventRegistration: registration,
  payload: {"srcAddress": srcAddress, "params": params->Option.getOr(Dict.make())}->(
    Utils.magic: {"srcAddress": Address.t, "params": dict<Address.t>} => Internal.eventPayload
  ),
})

// What a query answers with, as (registration, block, emitter).
let matchingItems = (~items, ~store, ~addressSet, ~selection: FetchState.selection) =>
  items
  ->SimulateSource.eventItemsMatching(
    ~fromBlock=0,
    ~toBlock=1000,
    ~addressSet,
    ~selection,
    ~addressStore=store,
    ~ecosystem=Evm,
  )
  ->Array.map(item => {
    let eventItem = item->Internal.castUnsafeEventItem
    (
      eventItem.onEventRegistration.index,
      eventItem.blockNumber,
      eventItem.payload->Internal.getPayloadSrcAddress,
    )
  })

describe("SimulateSource routing", () => {
  it("keeps each partition to the addresses it holds", t => {
    let regA = registration(~index=0, ~contractName="A")
    let store = TestAddresses.makeStore(
      ~onEventRegistrations=[regA],
      ~addresses=[
        contract(~address=addr(0), ~contractName="A"),
        contract(~address=addr(1), ~contractName="A"),
      ],
    )
    let selection: FetchState.selection = {
      onEventRegistrations: [regA],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
    }
    let items = [
      item(~registration=regA, ~blockNumber=10, ~srcAddress=addr(0)),
      item(~registration=regA, ~blockNumber=10, ~srcAddress=addr(1)),
    ]

    let first = matchingItems(
      ~items,
      ~store,
      ~addressSet=store->TestAddresses.setOf(~contractName="A", addr(0)),
      ~selection,
    )
    let second = matchingItems(
      ~items,
      ~store,
      ~addressSet=store->TestAddresses.setOf(~contractName="A", addr(1)),
      ~selection,
    )

    t.expect({"first": first, "second": second}).toEqual({
      "first": [(0, 10, addr(0))],
      "second": [(0, 10, addr(1))],
    })
  })

  it("drops an address the partition holds but that hasn't started yet", t => {
    let regA = registration(~index=0, ~contractName="A")
    let store = TestAddresses.makeStore(
      ~onEventRegistrations=[regA],
      ~addresses=[contract(~address=addr(0), ~contractName="A", ~registrationBlock=50)],
    )
    let selection: FetchState.selection = {
      onEventRegistrations: [regA],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
    }

    let routed = matchingItems(
      ~store,
      ~items=[
        item(~registration=regA, ~blockNumber=49, ~srcAddress=addr(0)),
        item(~registration=regA, ~blockNumber=50, ~srcAddress=addr(0)),
      ],
      ~addressSet=store->TestAddresses.setOf(~contractName="A", addr(0)),
      ~selection,
    )

    t.expect(routed).toEqual([(0, 50, addr(0))])
  })

  it("routes a client-filtered contract on the store alone", t => {
    let regA = registration(~index=0, ~contractName="A")
    let store = TestAddresses.makeStore(
      ~onEventRegistrations=[regA],
      ~addresses=[contract(~address=addr(0), ~contractName="A", ~registrationBlock=50)],
    )
    // The query carries none of A's addresses, which is what makes the
    // partition's set unable to answer ownership for it.
    let addressSet = store->TestAddresses.emptySet
    let items = [
      item(~registration=regA, ~blockNumber=49, ~srcAddress=addr(0)),
      item(~registration=regA, ~blockNumber=50, ~srcAddress=addr(0)),
      item(~registration=regA, ~blockNumber=50, ~srcAddress=addr(9)),
    ]

    let clientFiltered = matchingItems(
      ~items,
      ~store,
      ~addressSet,
      ~selection={
        onEventRegistrations: [regA],
        onBlockRegistrations: [],
        onTransactionRegistrations: [],
        clientFilteredContracts: ["A"],
      },
    )
    // Without the client-filter marker the same query is a normal partition
    // that simply holds no addresses, so it routes nothing.
    let normal = matchingItems(
      ~items,
      ~store,
      ~addressSet,
      ~selection={
        onBlockRegistrations: [],
        onTransactionRegistrations: [],
        onEventRegistrations: [regA],
      },
    )

    t.expect({"clientFiltered": clientFiltered, "normal": normal}).toEqual({
      "clientFiltered": [(0, 50, addr(0))],
      "normal": [],
    })
  })

  it("applies the same rule to address-valued params", t => {
    let regWildcard = registration(
      ~index=0,
      ~contractName="A",
      ~isWildcard=true,
      ~paramsMetadata=[{name: "to", abiType: "address", indexed: true}],
      ~eventFilters=[
        {
          topic0: Values(["0"->EvmTypes.Hex.fromStringUnsafe]),
          topic1: ContractAddresses({contractName: "A"}),
          topic2: Any,
          topic3: Any,
        },
      ],
    )
    let store = TestAddresses.makeStore(
      ~onEventRegistrations=[regWildcard],
      ~addresses=[
        contract(~address=addr(0), ~contractName="A"),
        contract(~address=addr(1), ~contractName="A"),
      ],
    )
    let selection: FetchState.selection = {
      onEventRegistrations: [regWildcard],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
    }
    let items = [
      item(
        ~registration=regWildcard,
        ~blockNumber=10,
        ~srcAddress=addr(9),
        ~params=dict{"to": addr(0)},
      ),
      item(
        ~registration=regWildcard,
        ~blockNumber=10,
        // A second log: one log routed to one registration twice is a
        // duplicate the buffer keeps once.
        ~logIndex=1,
        ~srcAddress=addr(9),
        ~params=dict{"to": addr(1)},
      ),
    ]

    let partitionScoped = matchingItems(
      ~items,
      ~store,
      ~addressSet=store->TestAddresses.setOf(~contractName="A", addr(0)),
      ~selection,
    )
    let clientFiltered = matchingItems(
      ~items,
      ~store,
      ~addressSet=store->TestAddresses.setOf(~contractName="A", addr(0)),
      ~selection={...selection, clientFilteredContracts: ["A"]},
    )

    t.expect({"partitionScoped": partitionScoped, "clientFiltered": clientFiltered}).toEqual({
      "partitionScoped": [(0, 10, addr(9))],
      // Chain-wide, so addr(1) passes too even though the set lacks it.
      "clientFiltered": [(0, 10, addr(9)), (0, 10, addr(9))],
    })
  })

  it("keeps registrations of the same event in their own partitions", t => {
    // Same event id, two registrations — matching a selection on the event id
    // would hand each partition both registrations' items.
    let regFirst = registration(~index=0, ~contractName="A")
    let regSecond = {...regFirst, index: 1}
    let store = TestAddresses.makeStore(
      ~onEventRegistrations=[regFirst, regSecond],
      ~addresses=[contract(~address=addr(0), ~contractName="A")],
    )
    let addressSet = store->TestAddresses.setOf(~contractName="A", addr(0))
    let items = [
      item(~registration=regFirst, ~blockNumber=10, ~srcAddress=addr(0)),
      item(~registration=regSecond, ~blockNumber=10, ~srcAddress=addr(0)),
    ]

    let first = matchingItems(
      ~items,
      ~store,
      ~addressSet,
      ~selection={
        onBlockRegistrations: [],
        onTransactionRegistrations: [],
        onEventRegistrations: [regFirst],
      },
    )
    let both = matchingItems(
      ~items,
      ~store,
      ~addressSet,
      ~selection={
        onBlockRegistrations: [],
        onTransactionRegistrations: [],
        onEventRegistrations: [regFirst, regSecond],
      },
    )

    t.expect({"first": first, "both": both}).toEqual({
      "first": [(0, 10, addr(0))],
      "both": [(0, 10, addr(0)), (1, 10, addr(0))],
    })
  })
})
