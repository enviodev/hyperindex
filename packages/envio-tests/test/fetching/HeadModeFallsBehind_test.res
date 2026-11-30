open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: head-mode-falls-behind
rollback_on_reorg: false
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
)

type gravatarOps = {add: Address.t => unit}
type registerContext = {chain: {"Gravatar": gravatarOps}}

let configAddress = "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
let first = "0x1111111111111111111111111111111111111111"
let second = "0x2222222222222222222222222222222222222222"

let register = (addresses): MockSource.mockSourceContractRegister =>
  async args => {
    let context = args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
    addresses->Array.forEach(address =>
      context.chain["Gravatar"].add(address->Address.unsafeFromString)
    )
  }

type queryShape = {
  fromBlock: int,
  addresses: array<string>,
}

let shapes = (sync: MockSource.t) =>
  sync.pendingItemsQueries->Array.map(query => {
    fromBlock: query.fromBlock,
    addresses: query->MockSource.addresses->Array.map(Address.toString),
  })

describe("A chain at the head that falls far behind", () => {
  scenario->Scenario.it(
    "asks for its dynamic contracts by address again, a group per request",
    ~sources=[{chain: 1337}],
    ~maxAddressesPerGroup=1,
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(300)
      await sync.expectItemsQueries([
        {
          fromBlock: 1,
          address: configAddress,
          reply: Respond({
            items: [{blockNumber: 10, logIndex: 0, contractRegister: register([first, second])}],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await sync.expectItemsQueries([
        {fromBlock: 10, address: first, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
        {
          fromBlock: 10,
          address: second,
          reply: Respond({items: [], latestFetchedBlockNumber: 300}),
        },
      ])
      sync.resolveGetHeightOrThrow(301)
      await sync.expectItemsQueries([
        {
          fromBlock: 301,
          reply: Respond({items: [], latestFetchedBlockNumber: 301, knownHeight: 100_000}),
        },
      ])
      await indexer.waitUntilIdle()
      await sync.expectItemsQueries([{reply: LeavePending}])
      t.expect(
        sync
        ->shapes
        ->Array.toSorted(
          (a, b) => String.compare(a.addresses->Array.join(","), b.addresses->Array.join(",")),
        ),
      ).toEqual([
        {fromBlock: 302, addresses: [first]},
        {fromBlock: 302, addresses: [second]},
        {fromBlock: 302, addresses: [configAddress]},
      ])
    },
  )
})
