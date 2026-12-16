open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: exit-once
rollback_on_reorg: false
chains:
  - id: 1
    rpc:
      url: https://rpc1.example.test
      for: sync
    start_block: 0
    end_block: 0
    contracts:
      - name: Gravatar
        address: "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
        events:
          - event: "TestEvent()"
  - id: 137
    rpc:
      url: https://rpc137.example.test
      for: sync
    start_block: 0
    end_block: 0
    contracts:
      - name: Gravatar
        address: "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.chainId}\` });
});
`,
)

let event = (~blockNumber): ScriptedSource.itemMock => {
  event: "Gravatar.TestEvent",
  blockNumber,
  logIndex: 0,
  params: dict{},
}

describe("A run whose chains all reach their end blocks", () => {
  // https://github.com/enviodev/hyperindex/pull/1988
  // The run's end is "Exiting with success" in its log, once: each chain's
  // last batch used to end it again.
  let exits = ref(0)
  scenario->Scenario.it(
    "Exits once",
    ~sources=[{chain: 1}, {chain: 137}],
    ~onExit=() => exits := exits.contents + 1,
    async (~t, ~indexer, ~source) => {
      // Both runs of the case count into the one ref.
      let exitsBefore = exits.contents
      [1, 137]->Array.forEach(chain => source(chain).resolveGetHeightOrThrow(10))
      await source(1).expectItemsQueries([
        {fromBlock: 0, toBlock: Bounded(0), reply: Respond({items: [event(~blockNumber=0)]})},
      ])
      await source(137).expectItemsQueries([
        {fromBlock: 0, toBlock: Bounded(0), reply: Respond({items: [event(~blockNumber=0)]})},
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(10_000)
      t.expect(exits.contents - exitsBefore).toBe(1)
    },
  )
})
