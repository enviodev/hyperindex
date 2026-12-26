open Vitest

// A run ahead of the front that waits for a slow effect may go on once its event is
// handled, and the batch after it too. What it reads then is nothing to the events
// being handled.
let positions = 5

let scenario = Scenario.make(
  ~configYaml=`
name: run-outlives-batch
rollback_on_reorg: false
contracts:
  - name: Pool
    events:
      - event: Seed(string pool)
      - event: Price(string token, string pool)
      - event: Create(string token)
      - event: Land(string pool)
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
  ~schema=`
type Token {
  id: ID!
  price: Int!
}

type Position {
  id: ID!
  pool: String! @index
}

type Seen {
  id: ID!
  positions: Int!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

let landHeld = () => {};
let noteAsked = () => {};
const heldIsAsked = new Promise<void>((resolve) => (noteAsked = resolve));

const getPrice = createEffect(
  { name: "getPrice", input: S.string, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    if (input === "held") {
      noteAsked();
      await new Promise<void>((resolve) => (landHeld = resolve));
    }
    return 1;
  }
);

indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ event, context }) => {
  for (let index = 0; index < ${positions->Int.toString}; index++) {
    context.Position.set({ id: event.params.pool + index, pool: event.params.pool });
  }
});

indexer.onEvent({ contract: "Pool", event: "Price" }, async ({ event, context }) => {
  const { token, pool } = event.params;
  if ((await context.Token.get(token)) === undefined) await context.effect(getPrice, token);
  const positions = await context.Position.getWhere({ pool: { _eq: pool } });
  context.Seen.set({ id: "priced " + token, positions: positions.length });
});

// Creates the token once the event after it, which runs ahead, found none.
indexer.onEvent({ contract: "Pool", event: "Create" }, async ({ event, context }) => {
  await heldIsAsked;
  context.Token.set({ id: event.params.token, price: 1 });
});

// Lets that run go on, to the read this one makes too, and asks while it is under way.
indexer.onEvent({ contract: "Pool", event: "Land" }, async ({ event, context }) => {
  if (context.isPreload) return;
  landHeld();
  for (let turn = 0; turn < 5; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
  const positions = await context.Position.getWhere({ pool: { _eq: event.params.pool } });
  context.Seen.set({ id: "landed", positions: positions.length });
});
`,
)

let item = (~event, ~block, ~logIndex=0, params): ScriptedSource.itemMock => {
  event: `Pool.${event}`,
  blockNumber: block,
  logIndex,
  params: params
  ->Array.map(((name, value)) => (name, value->(Utils.magic: string => unknown)))
  ->Dict.fromArray,
}

type seen = {id: string, positions: int}

describe("A run ahead of the front that outlives its batch", () => {
  scenario->Scenario.it(
    "leaves the rows a later batch filters alone",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the read of the run and that of the event being handled overlap.
    ~virtualTime=false,
    ~interceptStorage=async _ =>
      await Promise.make((resolve, _) => setTimeout(() => resolve(), 50)->ignore),
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      // A block a batch: the head is at the last one each time.
      let batch = async (~block, items) => {
        source.resolveGetHeightOrThrow(block)
        await source.expectItemsQueries([
          {fromBlock: block, reply: Respond({items, latestFetchedBlockNumber: block})},
        ])
        await indexer.getBatchWritePromise()
      }
      await batch(~block=1, [item(~event="Seed", ~block=1, [("pool", "hot")])])
      // Enough for the runs ahead to know they needn't go past the filter.
      await batch(
        ~block=2,
        Array.fromInitializer(~length=200, index =>
          item(
            ~event="Price",
            ~block=2,
            ~logIndex=index,
            [("token", `t${index->Int.toString}`), ("pool", `p${index->Int.toString}`)],
          )
        ),
      )
      await batch(
        ~block=3,
        [
          item(~event="Create", ~block=3, [("token", "held")]),
          item(~event="Price", ~block=3, ~logIndex=1, [("token", "held"), ("pool", "hot")]),
        ],
      )
      await batch(~block=4, [item(~event="Land", ~block=4, [("pool", "hot")])])

      let seen: array<seen> = await indexer.query("Seen")
      t.expect(
        seen
        ->Array.filter(({id}) => id === "landed" || id === "priced held")
        ->Array.toSorted((a, b) => String.compare(a.id, b.id)),
      ).toEqual([{id: "landed", positions}, {id: "priced held", positions}])
    },
  )
})

let sharingScenario = Scenario.make(
  ~configYaml=`
name: shared-promise
contracts:
  - name: Pool
    events:
      - event: Seed()
      - event: Count()
      - event: Read()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Pool
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  value: Int!
}

type Seen {
  id: ID!
  counted: Int!
  isFound: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

let noteReadStarted = () => {};
const readStarted = new Promise<void>((resolve) => (noteReadStarted = resolve));
let other: Promise<unknown> | undefined;

indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  context.Counter.set({ id: "counter", value: 1 });
});

indexer.onEvent({ contract: "Pool", event: "Count" }, async ({ context }) => {
  await readStarted;
  context.Counter.set({ id: "counter", value: 2 });
});

// The early run asks for the other counter once the run after it took its place.
indexer.onEvent({ contract: "Pool", event: "Read" }, async ({ context }) => {
  const counted = (await context.Counter.getOrThrow("counter")).value;
  noteReadStarted();
  await new Promise((resolve) => setTimeout(resolve, counted === 1 ? 20 : 60));
  const found = await (other ??= context.Counter.get("other"));
  context.Seen.set({ id: "read", counted, isFound: found !== undefined });
});
`,
)

type seenCounter = {id: string, counted: int, isFound: bool}

describe("What an early run asks for once another took its place", () => {
  sharingScenario->Scenario.it(
    "still answers a run that awaits it",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the runs wait for timers of their own.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(1)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({items: [item(~event="Seed", ~block=1, [])], latestFetchedBlockNumber: 1}),
        },
      ])
      await indexer.getBatchWritePromise()
      // For storage alone to know whether there is another counter.
      let indexer = await indexer.restart()
      source.resolveGetHeightOrThrow(2)
      await source.expectItemsQueries([
        {
          fromBlock: 2,
          reply: Respond({
            items: [
              item(~event="Count", ~block=2, []),
              item(~event="Read", ~block=2, ~logIndex=1, []),
            ],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      let seen: array<seenCounter> = await indexer.query("Seen")
      t.expect(seen).toEqual([{id: "read", counted: 2, isFound: false}])
    },
  )
})
