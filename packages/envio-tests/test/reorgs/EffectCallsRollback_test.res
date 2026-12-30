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

      source.reorg(~fromBlock=102)
      source.resolveGetHeightOrThrow(301)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
          }),
        },
      ])
      await Scenario.waitUntil(() => indexer.isResolvingReorg(), ~message="the reorg to be found")
      landHeld()
      await Scenario.driveRollback(~indexer, ~source)
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({items: [set(~block=302, "replacing")], latestFetchedBlockNumber: 302}),
        },
      ])
      // The slot the call taken back used is still used.
      await indexer.advanceTime(999)
      let before = called()->Array.copy
      await indexer.advanceTime(1)
      await indexer.getBatchWritePromise()
      let priced: array<{"id": string}> = await indexer.query("Priced")
      t.expect((
        before,
        called(),
        priced->Array.map(row => row["id"])->Array.toSorted(String.compare),
      )).toEqual((["held"], ["held", "replacing"], ["replacing"]))
    },
  )
})

let twoChains = Scenario.make(
  ~configYaml=`
name: effect-calls-rollback-of-another-chain
rollback_on_reorg: true
contracts:
  - name: Registry
    events:
      - event: Set(string id)
chains:
${[1, 2]
    ->Array.map(chain =>
      `  - id: ${chain->Int.toString}
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"`
    )
    ->Array.join("\n")}
`,
  ~schema=`
type Known {
  id: ID!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

type State = { called: string[]; late: string[] };
const state: State = ((globalThis as unknown as { lateCalls: State }).lateCalls = { called: [], late: [] });
let landHeld = () => {};
(globalThis as unknown as { landHeldLate: () => void }).landHeldLate = () => landHeld();

const inner = createEffect(
  { name: "inner", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => {
    state.called.push("inner " + input);
    return "inner of " + input;
  }
);
const slow = createEffect(
  { name: "slow", input: S.string, output: S.string, rateLimit: { calls: 1, per: "minute" } },
  async ({ input, context }) => {
    state.called.push(input);
    if (input === "held") await new Promise<void>((resolve) => (landHeld = resolve));
    return await context.effect(inner, input);
  }
);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  const { id } = event.params;
  context.Known.set({ id });
  if (context.chain.id === 2) {
    context.effect(slow, "held").then((output) => state.late.push(output));
    context.effect(slow, "queued").then((output) => state.late.push(output));
  }
});
`,
)

type lateCalls = {called: array<string>, late: array<string>}
@val external lateCalls: lateCalls = "globalThis.lateCalls"
@val external landHeldLate: unit => unit = "globalThis.landHeldLate"

describe("A reorg of another chain", () => {
  let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]
  twoChains->Scenario.it(
    "leaves what a stored event does once its effects return",
    ~sources=[{chain: 1, methods}, {chain: 2, methods}],
    async (~t, ~indexer, ~source) => {
      // Each of the two runs of this test.
      [lateCalls.called, lateCalls.late]->Array.forEach(list => list->Array.removeInPlace(0))
      let (reorged, other) = (source(1), source(2))
      [reorged, other]->Array.forEach(source => source.resolveGetHeightOrThrow(300))
      await reorged.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await other.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({items: [set(~block=50, "of the other chain")]}),
        },
      ])
      await reorged.expectItemsQueries([
        {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await other.expectItemsQueries([
        {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await indexer.advanceTime(0)
      let calledBefore = lateCalls.called->Array.copy

      reorged.reorg(~fromBlock=102)
      reorged.resolveGetHeightOrThrow(301)
      await reorged.expectItemsQueries([
        {reply: Respond({items: [], latestFetchedBlockNumber: 301})},
      ])
      await Scenario.waitUntil(() => indexer.isResolvingReorg(), ~message="the reorg to be found")
      await Scenario.driveRollback(~indexer, ~source=reorged)
      landHeldLate()
      await indexer.advanceTime(0)
      let lateAtOnce = lateCalls.late->Array.copy
      await indexer.advanceTime(60_000)
      t.expect((calledBefore, lateAtOnce, lateCalls)).toEqual((
        ["held"],
        ["inner of held"],
        {
          called: ["held", "inner held", "queued", "inner queued"],
          late: ["inner of held", "inner of queued"],
        },
      ))
    },
  )
})
