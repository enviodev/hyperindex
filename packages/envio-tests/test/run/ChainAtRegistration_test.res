open Vitest

// What a `where` predicate reads of a chain as handlers register, before the
// indexer runs: where it starts, whether it reached its head, and the addresses
// config.yaml gives it.

let configAddresses = [
  "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3",
  "0x6B175474E89094C44Da98b954EedeAC495271d0F",
]

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: chain-at-registration
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address:
          - "${configAddresses->Array.getUnsafe(0)}"
          - "${configAddresses->Array.getUnsafe(1)}"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Gravatar {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async () => {});
indexer.onBlock({
  name: "never",
  where: ({ chain }) => {
    (globalThis as unknown as { seen: unknown }).seen = {
      startBlock: chain.startBlock,
      isRealtime: chain.isRealtime,
      addresses: chain.Gravatar.addresses,
    };
    return false;
  },
}, async () => {});
`,
)

type seen = {startBlock: int, isRealtime: bool, addresses: array<string>}

let readSeen: unit => seen = %raw(`() => globalThis.seen`)

describe("A where predicate", () => {
  Async.it("reads the chain as it starts", async t => {
    await scenario->Scenario.run(
      ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow], autoHeight: 100}],
      async (~indexer, ~source) => {
        await source(1337).expectItemsQueries([
          {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
        ])
        await indexer.waitUntilReady()

        t.expect(readSeen()).toEqual({
          startBlock: 1,
          isRealtime: false,
          addresses: configAddresses,
        })
      },
    )
  })
})
