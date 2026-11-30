open Vitest

let factory = "0xf000000000000000000000000000000000000001"
let pairAddress = n => `0x10${n->Int.toString->String.padStart(38, "0")}`
let laidOut = Array.fromInitializer(~length=205, n => pairAddress(n + 1))
let joining = pairAddress(206)

let scenario = Scenario.make(
  ~configYaml=`
name: plan-resume-join
contracts:
  - name: Factory
    events:
      - event: "Created(address[] created)"
  - name: Pair
    events:
      - event: "Created(address[] created)"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Factory
        address: "${factory}"
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Pair", event: "Created" }, async () => {});

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  for (const address of event.params.created) context.chain.Pair.add(address);
});
indexer.contractRegister({ contract: "Pair", event: "Created" }, async ({ event, context }) => {
  for (const address of event.params.created) context.chain.Pair.add(address);
});
`,
)

let created = (
  ~contract,
  ~blockNumber,
  ~srcAddress,
  addresses: array<string>,
): MockSource.itemMock => {
  event: `${contract}.Created`,
  blockNumber,
  logIndex: 0,
  srcAddress,
  params: dict{"created": addresses->(Utils.magic: array<string> => unknown)},
}

type queryShape = {
  fromBlock: int,
  toBlock: MockSource.toBlock,
  addresses: array<string>,
}

let shapeOf = (query: MockSource.pendingItemsQuery) => {
  fromBlock: query.fromBlock,
  toBlock: query.toBlock,
  addresses: query->MockSource.addresses->Array.map(Address.toString),
}

// Laid out again on restart, 205 addresses make 103 groups of two, the last
// open. The chain's cap on requests in flight leaves the last two waiting for
// their first request when an address joins the open one.
describe("A resumed chain", () => {
  scenario->Scenario.it(
    "keeps a group's progress when an address joins it before its first request",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~maxAddressesPerGroup=2,
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100_000)
      await sync.respondUpTo(
        500,
        ~items=[created(~contract="Factory", ~blockNumber=10, ~srcAddress=factory, laidOut)],
      )
      let restarted = await indexer.restart()
      sync.setAutoHeight(100_000)
      await sync.expectItemsQueries([
        {
          address: pairAddress(1),
          reply: Respond({
            items: [
              created(~contract="Pair", ~blockNumber=510, ~srcAddress=pairAddress(1), [joining]),
            ],
            latestFetchedBlockNumber: 520,
          }),
        },
        {reply: LeavePending},
      ])
      await restarted.waitUntilIdle()
      sync.drainPendingItemsQueries(~latestFetchedBlockNumber=530)
      await restarted.waitUntilIdle()
      await sync.expectItemsQueries([
        {address: joining, reply: LeavePending},
        {reply: LeavePending},
      ])
      t.expect(
        sync.pendingItemsQueries
        ->Array.filter(
          query => query->MockSource.addresses->Array.includes(joining->Address.unsafeFromString),
        )
        ->Array.map(shapeOf),
      ).toEqual([{fromBlock: 501, toBlock: Bounded(99800), addresses: [pairAddress(205), joining]}])
    },
  )
})
