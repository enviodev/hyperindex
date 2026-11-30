open Vitest

// https://github.com/enviodev/hyperindex/issues/1786
// In backfill, the needs of several dynamic contract types that start at the
// same block share one request per range instead of one per type.

let factory = "0xf000000000000000000000000000000000000001"
let poolA = "0xa000000000000000000000000000000000000001"
let poolB = "0xb000000000000000000000000000000000000001"

let scenario = Scenario.make(
  ~configYaml=`
name: shared-backfill-scans
contracts:
  - name: Factory
    events:
      - event: "Created(address a, address b)"
  - name: PoolA
    events:
      - event: "Swap()"
  - name: PoolB
    events:
      - event: "Sync()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Factory
        address: "${factory}"
      - name: PoolA
      - name: PoolB
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "PoolA", event: "Swap" }, async () => {});
indexer.onEvent({ contract: "PoolB", event: "Sync" }, async () => {});

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.PoolA.add(event.params.a);
  context.chain.PoolB.add(event.params.b);
});
`,
)

type queryShape = {
  fromBlock: int,
  addresses: array<string>,
}

describe("Backfill of several dynamic contract types", () => {
  scenario->Scenario.it(
    "asks for the types registered at the same block in one request per range",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100_000)
      await sync.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                event: "Factory.Created",
                blockNumber: 10,
                logIndex: 0,
                srcAddress: factory,
                params: dict{
                  "a": poolA->(Utils.magic: string => unknown),
                  "b": poolB->(Utils.magic: string => unknown),
                },
              },
            ],
            latestFetchedBlockNumber: 50,
          }),
        },
      ])
      await indexer.waitUntilIdle()
      await sync.expectItemsQueries([{reply: LeavePending}])
      t.expect(
        sync.pendingItemsQueries
        ->Array.map(
          query => {
            fromBlock: query.fromBlock,
            addresses: query
            ->MockSource.addresses
            ->Array.map(Address.toString)
            ->Array.toSorted(String.compare),
          },
        )
        ->Array.filter(query => query.fromBlock == 10),
      ).toEqual([{fromBlock: 10, addresses: [poolA, poolB]}])
    },
  )
})
