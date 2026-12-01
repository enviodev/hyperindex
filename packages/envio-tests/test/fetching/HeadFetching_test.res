open Vitest

// Near the head a chain asks about each new block in one query: the dynamic
// contracts address-free, and the contracts listed in config.yaml by their
// addresses, in the same query. Contracts a factory registers in one block
// are caught up in one query, whatever their contracts.
let scenario = Scenario.make(
  ~configYaml=`
name: head-fetching
rollback_on_reorg: false
contracts:
  - name: Factory
    events:
      - event: "Created()"
  - name: Pair
    events:
      - event: "Swap()"
  - name: Token
    events:
      - event: "Minted()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Factory
        address: "0x00000000000000000000000000000000000000ff"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  // The factory's registrations come from the mock source's items.
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Pair", event: "Swap" }, async () => {});
indexer.onEvent({ contract: "Token", event: "Minted" }, async () => {});
`,
)

let factory = "0x00000000000000000000000000000000000000ff"
let address = n => `0x${n->Int.toString->String.padStart(40, "0")}`

type registerOps = {add: Address.t => unit}
type registerContext = {chain: {"Pair": registerOps, "Token": registerOps}}

// The factory creates a pair and its token in `blockNumber`.
let createdAt = (blockNumber, ~pair, ~token): MockSource.itemMock => {
  blockNumber,
  logIndex: 0,
  contractRegister: async args => {
    let context = args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
    context.chain["Pair"].add(pair->Address.unsafeFromString)
    context.chain["Token"].add(token->Address.unsafeFromString)
  },
}

let upTo = (~items=[], ~knownHeight=?, block) => MockSource.Respond({
  items,
  latestFetchedBlockNumber: block,
  ?knownHeight,
})

// Each query a step answers, as (fromBlock, toBlock, addresses, contracts
// fetched address-free), sorted so the order a partition lists them in
// doesn't matter.
let record = (asked: array<_>) =>
  (query: MockSource.pendingItemsQuery) => {
    asked
    ->Array.push((
      query.fromBlock,
      query.toBlock,
      query->MockSource.addresses->Array.map(Address.toString)->Array.toSorted(String.compare),
      (query->MockSource.selection).clientFilteredContracts->Option.map(names =>
        names->Array.toSorted(String.compare)
      ),
    ))
    ->ignore
    true
  }

describe("Fetching at the head", () => {
  scenario->Scenario.it(
    "asks about a new block in one query, and catches up one block's registrations in one query",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      sourceMock.resolveGetHeightOrThrow(300)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: upTo(~items=[createdAt(10, ~pair=address(1), ~token=address(2))], 300),
        },
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 10, address: address(1), reply: upTo(300)},
        {fromBlock: 10, address: address(2), reply: upTo(300)},
      ])

      let asked = []
      sourceMock.resolveGetHeightOrThrow(301)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 301,
          where: record(asked),
          reply: upTo(
            ~items=[createdAt(301, ~pair=address(3), ~token=address(4))],
            ~knownHeight=301,
            301,
          ),
        },
      ])
      await sourceMock.expectItemsQueries([
        {fromBlock: 301, toBlock: Bounded(301), where: record(asked), reply: upTo(301)},
      ])
      await indexer.getBatchWritePromise()

      sourceMock.resolveGetHeightOrThrow(302)
      await sourceMock.expectItemsQueries([
        {fromBlock: 302, where: record(asked), reply: upTo(~knownHeight=302, 302)},
      ])

      t.expect(
        (asked, sourceMock.pendingItemsQueries->Array.length),
        ~message="each head block is one query carrying the factory's address and fetching Pair and Token address-free; block 301's registrations are caught up in one query; nothing else is asked",
      ).toEqual((
        [
          (301, MockSource.Unbounded, [factory], Some(["Pair", "Token"])),
          (301, MockSource.Bounded(301), [address(3), address(4)], None),
          (302, MockSource.Unbounded, [factory], Some(["Pair", "Token"])),
        ],
        0,
      ))
    },
  )
})
