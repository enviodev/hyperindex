open Vitest

let factory = "0xf000000000000000000000000000000000000001"
let pairAddress = n => `0x10${n->Int.toString->String.padStart(38, "0")}`

let scenario = Scenario.make(
  ~configYaml=`
name: rollback-split-join
rollback_on_reorg: true
contracts:
  - name: Factory
    events:
      - event: "Created(address[] created)"
  - name: Pair
    events:
      - event: "Ping()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 90001
    max_reorg_depth: 5000
    contracts:
      - name: Factory
        address: "${factory}"
      - name: Pair
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Pair", event: "Ping" }, async ({ event, context }) => {
  context.Seen.set({ id: event.srcAddress.toLowerCase() + "-" + event.block.number });
});

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  for (const address of event.params.created) context.chain.Pair.add(address);
});
`,
)

let created = (~blockNumber, addresses: array<string>): MockSource.itemMock => {
  event: "Factory.Created",
  blockNumber,
  logIndex: 0,
  srcAddress: factory,
  params: dict{"created": addresses->(Utils.magic: array<string> => unknown)},
}

type queryShape = {
  fromBlock: int,
  toBlock: MockSource.toBlock,
  addresses: array<string>,
}

let shapes = (sync: MockSource.t) =>
  sync.pendingItemsQueries->Array.map(query => {
    fromBlock: query.fromBlock,
    toBlock: query.toBlock,
    addresses: query->MockSource.addresses->Array.map(Address.toString),
  })

type seen = {id: string}

describe("A rollback after a batch split across two groups", () => {
  scenario->Scenario.it(
    "asks again for every block it rolled back of every address in the batch",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~maxAddressesPerGroup=3,
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100_000)
      await sync.expectItemsQueries([
        {fromBlock: 90001, toBlock: Bounded(94999), reply: Respond({items: []})},
      ])
      await indexer.getBatchWritePromise()
      await sync.expectItemsQueries([
        {
          fromBlock: 95000,
          reply: Respond({
            items: [created(~blockNumber=95050, [])],
            latestFetchedBlockNumber: 95100,
          }),
        },
      ])
      await sync.expectItemsQueries([
        {
          fromBlock: 95101,
          reply: Respond({
            items: [created(~blockNumber=95150, [])],
            latestFetchedBlockNumber: 95200,
          }),
        },
      ])
      await indexer.waitUntilIdle()
      // The second chunk lands first and registers a Pair, which gets a group
      // of its own with an open-ended first request.
      await sync.expectItemsQueries([
        {
          fromBlock: 95381,
          reply: Respond({items: [created(~blockNumber=95400, [pairAddress(0)])]}),
        },
        {reply: LeavePending},
      ])
      await indexer.waitUntilIdle()
      // The first chunk registers three Pairs at an earlier block while the
      // group's open-ended first request is out, so they wait to join it.
      await sync.expectItemsQueries([
        {
          fromBlock: 95201,
          reply: Respond({
            items: [created(~blockNumber=95210, [pairAddress(1), pairAddress(2), pairAddress(3)])],
          }),
        },
        {reply: LeavePending},
      ])
      await indexer.waitUntilIdle()
      // The group's request lands at 96000: two of the three join it there and
      // the third starts a group of its own; their shared catch-up ends there.
      await sync.expectItemsQueries([
        {address: pairAddress(0), reply: Respond({items: [], latestFetchedBlockNumber: 96000})},
        {reply: LeavePending},
      ])
      await indexer.waitUntilIdle()
      // A reorg reaches below the first group's start.
      await sync.expectItemsQueries([
        {
          fromBlock: 95561,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 95560, blockHash: "0x95560a"},
          }),
        },
        {reply: LeavePending},
      ])
      let pings = [1, 2]->Array.map(
        (n): MockSource.itemMock => {
          event: "Pair.Ping",
          blockNumber: 95350,
          logIndex: n,
          srcAddress: pairAddress(n),
        },
      )
      await Scenario.driveRollback(
        ~indexer,
        ~source=sync,
        ~validUpTo=95300,
        ~head=96000,
        ~refetched=pings,
      )
      let rows: array<seen> = await indexer.query("Seen")
      t.expect(rows->Array.map(row => row.id)->Array.toSorted(String.compare)).toEqual([
        `${pairAddress(1)}-95350`,
        `${pairAddress(2)}-95350`,
      ])
    },
  )
})
