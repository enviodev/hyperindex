open Vitest

// Handlers run ahead of the event being handled, so the calls of a rate-limited read
// effect queue up for events a reorg then takes back.
let scenario = Scenario.make(
  ~configYaml=`
name: effect-calls-rollback
rollback_on_reorg: true
full_batch_size: 1
contracts:
  - name: Registry
    events:
      - event: Set(string id)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Priced {
  id: ID!
  price: Int!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

type State = { called: string[]; landHeld: () => void };
const state: State = { called: [], landHeld: () => {} };
(globalThis as unknown as { effectCallsRollback: State }).effectCallsRollback = state;

const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: { calls: 1, per: "second" }, cache: false },
  async ({ input }) => {
    state.called.push(input);
    if (input === "held") await new Promise<void>((resolve) => (state.landHeld = resolve));
    return input.length;
  }
);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  const { id } = event.params;
  context.Priced.set({ id, price: await context.effect(price, id) });
});
`,
)

let called: unit => array<string> = %raw(`() => globalThis.effectCallsRollback.called`)
let landHeld: unit => unit = %raw(`() => globalThis.effectCallsRollback.landHeld()`)

let set = (~block, id): ScriptedSource.itemMock => {
  event: "Registry.Set",
  blockNumber: block,
  logIndex: 0,
  params: dict{"id": id->(Utils.magic: string => unknown)},
}

describe("A reorg", () => {
  scenario->Scenario.it(
    "leaves the rate limit to the calls of the blocks that replace those it took back",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: ["held", "removed 1", "removed 2", "removed 3"]->Array.mapWithIndex(
              (id, index) => set(~block=200 + index, id),
            ),
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      // The calls of the runs ahead wait for a slot by then.
      await Scenario.waitUntilAsync(
        async () =>
          called() == ["held"] &&
            (await indexer.metric("envio_effect_queue"))->Array.some(({value}) => value !== "0"),
        ~message="the calls of the events ahead to queue",
      )

      source.resolveGetHeightOrThrow(301)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
            prevRangeLastBlock: {blockNumber: 300, blockHash: "0x300a"},
          }),
        },
      ])
      await Scenario.waitUntil(() => indexer.isResolvingReorg(), ~message="the reorg to be found")
      landHeld()
      await Scenario.driveRollback(~indexer, ~source, ~validUpTo=101)
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({items: [set(~block=302, "replacing")], latestFetchedBlockNumber: 302}),
        },
      ])
      await indexer.advanceTime(0)
      await indexer.advanceTime(1_000)
      let priced: array<{"id": string}> = await indexer.query("Priced")
      t.expect((
        called(),
        priced->Array.map(row => row["id"])->Array.toSorted(String.compare),
      )).toEqual((["held", "replacing"], ["replacing"]))
    },
  )
})
