open Vitest

// Handlers start for many events before their turn, on what the events before them are
// about to leave. What such an early run asks for may make no sense, and it may wait for
// long: neither may fail the indexer, hold it up or show in what is stored.
let makeScenario = (~name, ~events, ~schema, ~handlers, ~fullBatchSize=5000) =>
  Scenario.make(
    ~configYaml=`
name: ${name}
full_batch_size: ${fullBatchSize->Int.toString}
rollback_on_reorg: false
contracts:
  - name: Pool
    events:
${events->Array.map(event => `      - event: ${event}(uint256 index)`)->Array.join("\n")}
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Pool
        address: "0x0000000000000000000000000000000000000001"
`,
    ~schema,
    ~handlers=`
import { indexer, createEffect, S } from "envio";
// Promises the test settles.
const waitFor = (name: string): Promise<void> => (globalThis as any).earlyRuns.waitFor(name);
const note = (name: string): void => (globalThis as any).earlyRuns.note(name);
${handlers}`,
  )

type control = {settle: string => unit, count: string => int}
let makeControl: unit => control = %raw(`() => {
  const waits = new Map();
  const of = (name) => {
    if (!waits.has(name)) waits.set(name, Promise.withResolvers());
    return waits.get(name);
  };
  const counts = {};
  globalThis.earlyRuns = {
    waitFor: (name) => of(name).promise,
    note: (name) => { counts[name] = (counts[name] ?? 0) + 1; },
  };
  return { settle: (name) => of(name).resolve(), count: (name) => counts[name] ?? 0 };
}`)

let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]},
]

let item = (~block, ~logIndex=0, ~index=0, event): ScriptedSource.itemMock => {
  event: `Pool.${event}`,
  blockNumber: block,
  logIndex,
  params: dict{"index": index->BigInt.fromInt->(Utils.magic: bigint => unknown)},
}

let respond = async (source: ScriptedSource.t, ~from, ~block, items) => {
  source.resolveGetHeightOrThrow(block)
  await source.expectItemsQueries([
    {fromBlock: from, reply: Respond({items, latestFetchedBlockNumber: block})},
  ])
}

let waitForBlock = (indexer: IndexerRunner.t, block) =>
  Scenario.waitUntilAsync(
    async () => (await indexer.queryChains())->Array.every(chain => chain.progressBlock === block),
    ~message=`block ${block->Int.toString} to be stored`,
  )

type seen = {id: string, value: int}

let seenSchema = `
type Seen {
  id: ID!
  value: Int!
}
`

let slowEffect = (~guard) =>
  `
const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false, cache: false },
  async () => {
    await waitFor("price");
    return 7;
  }
);
indexer.onEvent({ contract: "Pool", event: "First" }, async ({ context }) => {
  await waitFor("first");
  context.Seen.set({ id: "first", value: 1 });
});
indexer.onEvent({ contract: "Pool", event: "Asks" }, async ({ context }) => {
  ${guard}
  context.Seen.set({ id: "asks", value: await context.effect(price, "a") });
});
`

describe("An early run that waits for an effect past 5 seconds of its event's turn", () => {
  [
    (
      "in the branch for isPreload",
      `if (context.isPreload) { await context.effect(price, "a"); return; }`,
    ),
    (
      "before it reads isPreload",
      `await context.effect(price, "a");
  if (context.isPreload) return;`,
    ),
    ("in a handler that doesn't read isPreload", ""),
  ]->Array.forEach(((name, guard)) =>
    makeScenario(
      ~name="slow-effect",
      ~events=["First", "Asks"],
      ~schema=seenSchema,
      ~handlers=slowEffect(~guard),
    )->Scenario.it(
      `lets its event go on once the output is there: ${name}`,
      ~sources,
      async (~t, ~indexer, ~source) => {
        let control = makeControl()
        await source(1)->respond(
          ~from=1,
          ~block=1,
          [item(~block=1, "First"), item(~block=1, ~logIndex=1, "Asks")],
        )
        await indexer.advanceTime(0)
        control.settle("first")
        await indexer.advanceTime(7_000)
        control.settle("price")
        await indexer->waitForBlock(1)

        t.expect((await indexer.query("Seen"): array<seen>)).toEqual([
          {id: "first", value: 1},
          {id: "asks", value: 7},
        ])
      },
    )
  )
})

describe("A handler that goes on without an effect", () => {
  makeScenario(
    ~name="effect-lost-a-race",
    ~events=["Races"],
    ~schema=seenSchema,
    ~handlers=`
const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false, cache: false },
  async () => {
    await waitFor("price");
    return 7;
  }
);
indexer.onEvent({ contract: "Pool", event: "Races" }, async ({ context }) => {
  const givesUp = async () => {
    await waitFor("own");
    await new Promise<void>((resolve) => setImmediate(resolve));
    return -1;
  };
  const value = await Promise.race([context.effect(price, "a"), givesUp()]);
  const before = await context.Seen.get("races");
  context.Seen.set({ id: "races", value: (before?.value ?? 0) + value });
});
`,
  )->Scenario.it("doesn't wait for it when it reads a row", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let control = makeControl()
    await source(1)->respond(~from=1, ~block=1, [item(~block=1, "Races")])
    await indexer.advanceTime(0)
    control.settle("own")
    await indexer->waitForBlock(1)

    t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "races", value: -1}])
    control.settle("price")
  })
})

describe("An early run whose own write memory let go of", () => {
  makeScenario(
    ~name="own-write",
    ~events=["Seed", "Hold", "Fill", "Own", "Fails"],
    // A batch for each block, for memory to let go of what one stored soon after.
    ~fullBatchSize=1,
    ~schema=`${seenSchema}
type Counter {
  id: ID!
  value: Int!
}
type Condition {
  id: ID!
}
type Filler {
  id: ID!
  text: String!
}
`,
    ~handlers=`
indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  await context.Counter.get("counter");
  context.Counter.set({ id: "counter", value: 0 });
});
indexer.onEvent({ contract: "Pool", event: "Hold" }, async () => {
  await waitFor("hold");
});
// More than memory keeps.
indexer.onEvent({ contract: "Pool", event: "Fill" }, async ({ event, context }) => {
  context.Counter.set({ id: "counter", value: 0 });
  await waitFor("fill");
  context.Filler.set({ id: event.params.index.toString(), text: "x".repeat(20_000) });
});
// Waits between a write and the read of it.
indexer.onEvent({ contract: "Pool", event: "Own" }, async ({ context }) => {
  context.Counter.set({ id: "counter", value: 1 });
  note("own");
  await waitFor("own");
  const counter = await context.Counter.getOrThrow("counter");
  context.Seen.set({ id: "own", value: counter.value });
  context.Condition.set({ id: "met" });
});
// Writes the same row, and its early run is of no use.
indexer.onEvent({ contract: "Pool", event: "Fails" }, async ({ context }) => {
  context.Counter.set({ id: "counter", value: 2 });
  note("fails");
  await context.Condition.getOrThrow("met");
});
`,
  )->Scenario.it(
    "is not stored with the row as it was before",
    ~sources,
    // About room for the rows of one block.
    ~inMemoryObjectsTarget=100,
    async (~t, ~indexer, ~source) => {
      let control = makeControl()
      await source(1)->respond(~from=1, ~block=1, [item(~block=1, "Seed")])
      await indexer->waitForBlock(1)
      await source(1)->respond(
        ~from=2,
        ~block=6,
        [
          item(~block=2, "Hold"),
          item(~block=3, ~index=1, "Fill"),
          item(~block=4, ~index=2, "Fill"),
          item(~block=5, "Own"),
          item(~block=6, "Fails"),
        ],
      )
      await indexer.advanceTime(0)
      control.settle("hold")
      await Scenario.waitUntil(
        () => control.count("own") > 0 && control.count("fails") > 0,
        ~message="the last events to start early",
      )
      await indexer.advanceTime(0)
      control.settle("fill")
      await indexer->waitForBlock(4)
      control.settle("own")
      await indexer->waitForBlock(6)

      t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "own", value: 1}])
    },
  )
})

describe("What an early run asks for that makes no sense yet", () => {
  // Handled in order, the pool is always there, and names token 5.
  let schema = `${seenSchema}
type Pool {
  id: ID!
  token: Int
}
type Token {
  id: Int!
  at: Timestamp! @index
}
`
  let handlers = (~read) =>
    `
indexer.onEvent({ contract: "Pool", event: "Warm" }, async ({ context }) => {});
// None of these rows is there: runs learn that it is rarely worth it to ask for one.
indexer.onEvent({ contract: "Pool", event: "Misses" }, async ({ event, context }) => {
  await context.Token.get(1000 + Number(event.params.index));
});
indexer.onEvent({ contract: "Pool", event: "Create" }, async ({ context }) => {
  await waitFor("create");
  context.Pool.set({ id: "pool", token: 5 });
});
indexer.onEvent({ contract: "Pool", event: "Use" }, async ({ event, context }) => {
  const pool = await context.Pool.get("pool");
  note("use");
  const value = await (async () => ${read})();
  context.Seen.set({ id: event.params.index.toString(), value });
});
`
  [
    ("an id that is no number", `(await context.Token.get(Number(pool?.token)))?.id ?? 0`),
    (
      "a filter by an invalid date",
      `(await context.Token.getWhere({ at: { _eq: new Date(pool?.token as any) } })).length`,
    ),
  ]->Array.forEach(((name, read)) =>
    makeScenario(
      ~name="no-sense",
      ~events=["Warm", "Misses", "Create", "Use"],
      ~schema,
      ~handlers=handlers(~read),
    )->Scenario.it(
      `is no error of the indexer: ${name}`,
      ~sources,
      async (~t, ~indexer, ~source) => {
        let control = makeControl()
        await source(1)->respond(~from=1, ~block=1, [item(~block=1, "Warm")])
        await indexer->waitForBlock(1)
        await indexer.getBatchWritePromise()
        // For storage alone to know which rows there are.
        let indexer = await indexer.restart()
        await source(1)->respond(
          ~from=2,
          ~block=2,
          Array.fromInitializer(
            ~length=400,
            index => item(~block=2, ~logIndex=index, ~index, "Misses"),
          ),
        )
        await indexer->waitForBlock(2)
        await source(1)->respond(
          ~from=3,
          ~block=3,
          [
            item(~block=3, "Create"),
            ...Array.fromInitializer(
              ~length=30,
              index => item(~block=3, ~logIndex=index + 1, ~index, "Use"),
            ),
          ],
        )
        await Scenario.waitUntil(() => control.count("use") > 0, ~message="an early run")
        await indexer.advanceTime(0)
        control.settle("create")
        await indexer->waitForBlock(3)

        let seen: array<seen> = await indexer.query("Seen")
        t.expect(seen->Array.length).toBe(30)
      },
    )
  )
})
