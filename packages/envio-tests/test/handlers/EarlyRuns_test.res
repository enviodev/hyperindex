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
const settle = (name: string): void => (globalThis as any).earlyRuns.settle(name);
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
    settle: (name) => of(name).resolve(),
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
        await indexer->Scenario.waitForProgress(~block=1)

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
    await indexer->Scenario.waitForProgress(~block=1)

    t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "races", value: -1}])
    control.settle("price")
  })
})

describe("An early run whose own write memory let go of", () => {
  makeScenario(
    ~name="own-write",
    ~events=["Seed", "Hold", "Fill", "Own", "Fails"],
    // Each block is a batch, so memory soon lets go of what an earlier one stored.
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
// Writes the same row. Its early run never counts.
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
      await indexer->Scenario.waitForProgress(~block=1)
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
      await indexer->Scenario.waitForProgress(~block=4)
      control.settle("own")
      await indexer->Scenario.waitForProgress(~block=6)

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
indexer.onEvent({ contract: "Pool", event: "Warm" }, async ({ context }) => {
  context.Token.set({ id: 5, at: new Date(5) });
});
// None of these rows is there, so runs learn that asking memory for a row is rarely worth it.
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
    ("an id that is no number", `(await context.Token.get(Number(pool?.token)))?.id ?? 0`, 5),
    (
      "a filter by an invalid date",
      `(await context.Token.getWhere({ at: { _eq: new Date(pool?.token as any) } })).length`,
      1,
    ),
  ]->Array.forEach(((name, read, value)) =>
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
        await indexer->Scenario.waitForProgress(~block=1)
        await indexer.getBatchWritePromise()
        // After the restart only storage has the rows.
        let indexer = await indexer.restart()
        await source(1)->respond(
          ~from=2,
          ~block=2,
          Array.fromInitializer(
            ~length=400,
            index => item(~block=2, ~logIndex=index, ~index, "Misses"),
          ),
        )
        await indexer->Scenario.waitForProgress(~block=2)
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
        await indexer->Scenario.waitForProgress(~block=3)

        t.expect(
          (await indexer.query("Seen"): array<seen>)->Array.toSorted(
            (a, b) =>
              Int.compare(
                a.id->Int.fromString->Option.getOrThrow,
                b.id->Int.fromString->Option.getOrThrow,
              ),
          ),
        ).toEqual(Array.fromInitializer(~length=30, index => {id: index->Int.toString, value}))
      },
    )
  )
})

let tokenSchema = `${seenSchema}
type Token {
  id: ID!
  decimals: Int!
}
`
let tokens = 20
let seedTokens = `
indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  for (let id = 0; id < ${tokens->Int.toString}; id++) context.Token.set({ id: String(id), decimals: id });
});
`

// Stores the tokens, and restarts, so that only storage has them.
let seedAndRestart = async (~indexer: IndexerRunner.t, source: ScriptedSource.t) => {
  await source->respond(~from=1, ~block=1, [item(~block=1, "Seed")])
  await indexer->Scenario.waitForProgress(~block=1)
  await indexer.getBatchWritePromise()
  await indexer.restart()
}

describe("What an early run leaves outside the handler", () => {
  let price = `
const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    // Real time: a request takes a while.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Number(input);
  }
);
const values = new Map<string, number>();
const promises = new Map<string, Promise<number>>();
const cached = (key: string, load: () => Promise<number>) => {
  let promise = promises.get(key);
  if (promise === undefined) promises.set(key, (promise = load()));
  return promise;
};
let last: Promise<unknown> = Promise.resolve();
const oneByOne = async (work: () => Promise<number>) => {
  const before = last;
  let release = () => {};
  last = new Promise<void>((resolve) => (release = resolve));
  await before;
  try {
    return await work();
  } finally {
    release();
  }
};
`
  let decimals = `(await context.Token.getOrThrow(id)).decimals`
  let output = `await context.effect(price, id)`
  [
    (
      "a value once it is there",
      `let value = values.get(id);
  if (value === undefined) {
    value = ${output};
    values.set(id, value);
  }`,
    ),
    ("a lock", `const value = await oneByOne(async () => ${decimals} + 0 * (${output}));`),
  ]->Array.forEach(((name, read)) =>
    makeScenario(
      ~name="left-outside",
      ~events=["Seed", "Use"],
      ~schema=tokenSchema,
      ~handlers=`${price}${seedTokens}
indexer.onEvent({ contract: "Pool", event: "Use" }, async ({ event, context }) => {
  const id = String(event.params.index % ${tokens->Int.toString}n);
  ${read}
  context.Seen.set({ id: event.params.index.toString(), value });
});
`,
    )->Scenario.it(
      `is right for the runs after it: ${name}`,
      ~sources,
      async (~t, ~indexer, ~source) => {
        let _ = makeControl()
        let indexer = await seedAndRestart(~indexer, source(1))
        let events = 100
        await source(1)->respond(
          ~from=2,
          ~block=2,
          Array.fromInitializer(
            ~length=events,
            index => item(~block=2, ~logIndex=index, ~index, "Use"),
          ),
        )
        await indexer->Scenario.waitForProgress(~block=2)

        t.expect(
          (await indexer.query("Seen"): array<seen>)->Array.toSorted(
            (a, b) =>
              Float.compare(
                a.id->Float.fromString->Option.getOrThrow,
                b.id->Float.fromString->Option.getOrThrow,
              ),
          ),
        ).toEqual(
          Array.fromInitializer(
            ~length=events,
            index => {
              id: index->Int.toString,
              value: mod(index, tokens),
            },
          ),
        )
      },
    )
  )
})

let keptErrors = []
describe("A promise a handler keeps outside itself", () => {
  // This is accepted behaviour. Envio aborts an early run that asks for something that isn't at
  // hand, and the promise it kept rejects. A handler that keeps a fallback value in its place
  // stores wrong rows.
  makeScenario(
    ~name="kept-promise",
    ~events=["Seed", "Use"],
    ~schema=tokenSchema,
    ~handlers=`${seedTokens}
const decimals = new Map<string, Promise<number>>();
indexer.onEvent({ contract: "Pool", event: "Use" }, async ({ event, context }) => {
  const id = String(event.params.index % ${tokens->Int.toString}n);
  let promise = decimals.get(id);
  if (promise === undefined) {
    promise = (async () => (await context.Token.getOrThrow(id)).decimals)();
    decimals.set(id, promise);
  }
  context.Seen.set({ id: event.params.index.toString(), value: await promise });
});
`,
  )->Scenario.it(
    "stops the indexer and is told to keep the value",
    ~sources,
    ~onError=error => keptErrors->Array.push(error)->ignore,
    async (~t, ~indexer, ~source) => {
      let _ = makeControl()
      let indexer = await seedAndRestart(~indexer, source(1))
      await source(1)->respond(
        ~from=2,
        ~block=2,
        Array.fromInitializer(~length=100, index => item(~block=2, ~logIndex=index, ~index, "Use")),
      )
      await Scenario.waitUntil(
        () => keptErrors->Utils.Array.notEmpty,
        ~message="the indexer to stop",
      )

      t.expect((
        keptErrors->Array.map(error => error.exn->Utils.prettifyExn->Utils.exnMessage),
        (await indexer.query("Seen"): array<seen>),
      )).toEqual(([Some(RunLoop.keptPromiseMessage)], []))
    },
  )
})

describe("A handler that calls an effect until it works", () => {
  [("always works", false), ("fails the first time", true)]->Array.forEach(((name, failsFirst)) =>
    makeScenario(
      ~name="retries",
      ~events=["Try"],
      ~schema=seenSchema,
      ~handlers=`
let calls = 0;
const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false, cache: false },
  async () => {
    // Real time: a request takes a while.
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (${failsFirst ? "calls++ === 0" : "false"}) throw new Error("not yet");
    return 7;
  }
);
let rounds = 0;
indexer.onEvent({ contract: "Pool", event: "Try" }, async ({ event, context }) => {
  let value: number | undefined;
  while (value === undefined) {
    // The test would hang otherwise, not fail.
    if (++rounds > 100_000) {
      note("endless");
      await waitFor("nothing");
    }
    try {
      value = await context.effect(price, event.params.index.toString());
    } catch {}
  }
  context.Seen.set({ id: event.params.index.toString(), value });
});
`,
    )->Scenario.it(
      `lets the indexer go on where it ${name}`,
      ~sources,
      async (~t, ~indexer, ~source) => {
        let control = makeControl()
        await source(1)->respond(
          ~from=1,
          ~block=1,
          Array.fromInitializer(~length=3, index => item(~block=1, ~logIndex=index, ~index, "Try")),
        )
        await Scenario.waitUntilAsync(
          async () =>
            control.count("endless") > 0 ||
              (await indexer.queryChains())->Array.every(chain => chain.progressBlock === 1),
          ~message="the block to be stored",
        )

        t.expect((
          control.count("endless"),
          (await indexer.query("Seen"): array<seen>)->Array.toSorted(
            (a, b) => String.compare(a.id, b.id),
          ),
        )).toEqual((0, [{id: "0", value: 7}, {id: "1", value: 7}, {id: "2", value: 7}]))
      },
    )
  )
})

type path = {id: string, nodes: string}

describe("An early run that sees rows as they never were together", () => {
  // Moves a node to the front of a doubly linked list, and walks along the list.
  makeScenario(
    ~name="linked-list",
    ~events=["Seed", "Warm", "Hold", "Move", "MoveLater", "Walk"],
    ~schema=`${tokenSchema}
type Node {
  id: ID!
  next: String
  previous: String
}
type Path {
  id: ID!
  nodes: String!
}
`,
    ~handlers=`
const names = ["a", "b", "c", "d"];
indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  for (let id = 0; id < 3; id++) context.Token.set({ id: String(id), decimals: id });
  names.forEach((id, at) => context.Node.set({ id, previous: names[at - 1], next: names[at + 1] }));
  context.Path.set({ id: "head", nodes: "a" });
});
// Puts the list at hand, but not the tokens.
indexer.onEvent({ contract: "Pool", event: "Warm" }, async ({ context }) => {
  await context.Path.get("head");
  for (const name of names) await context.Node.get(name);
});
indexer.onEvent({ contract: "Pool", event: "Hold" }, async () => {
  await waitFor("hold");
});
const move = async (id: string, context: any) => {
  const head = (await context.Path.getOrThrow("head")).nodes;
  const node = await context.Node.getOrThrow(id);
  const previous = await context.Node.getOrThrow(node.previous);
  context.Node.set({ ...previous, next: node.next });
  if (node.next) context.Node.set({ ...(await context.Node.getOrThrow(node.next)), previous: previous.id });
  context.Node.set({ ...(await context.Node.getOrThrow(head)), previous: id });
  context.Node.set({ id, previous: undefined, next: head });
  context.Path.set({ id: "head", nodes: id });
};
indexer.onEvent({ contract: "Pool", event: "MoveLater" }, async ({ context }) => {
  await context.Token.getOrThrow("1");
  await move("b", context);
});
indexer.onEvent({ contract: "Pool", event: "Move" }, async ({ context }) => {
  await move("d", context);
});
let steps = 0;
indexer.onEvent({ contract: "Pool", event: "Walk" }, async ({ context }) => {
  await context.Token.getOrThrow("2");
  note("walk");
  let nodes = "";
  let at: string | undefined = (await context.Path.getOrThrow("head")).nodes;
  while (at !== undefined) {
    // The test would hang otherwise, not fail.
    if (++steps > 1_000_000) {
      note("endless");
      await waitFor("nothing");
    }
    if (nodes.length < 10) nodes += at;
    at = (await context.Node.getOrThrow(at)).next;
  }
  context.Path.set({ id: "walked", nodes });
});
`,
  )->Scenario.it("lets the indexer go on", ~sources, async (~t, ~indexer, ~source) => {
    let control = makeControl()
    let indexer = await seedAndRestart(~indexer, source(1))
    await source(1)->respond(~from=2, ~block=2, [item(~block=2, "Warm")])
    await indexer->Scenario.waitForProgress(~block=2)
    await source(1)->respond(
      ~from=3,
      ~block=3,
      ["Hold", "MoveLater", "Move", "Walk"]->Array.mapWithIndex(
        (event, logIndex) => item(~block=3, ~logIndex, event),
      ),
    )
    await Scenario.waitUntil(() => control.count("walk") > 0, ~message="the list to be walked")
    await indexer.advanceTime(0)
    control.settle("hold")
    await Scenario.waitUntilAsync(
      async () =>
        control.count("endless") > 0 ||
          (await indexer.queryChains())->Array.every(chain => chain.progressBlock === 3),
      ~message="the block to be stored",
    )

    t.expect((
      control.count("endless"),
      (await indexer.query("Path"): array<path>)->Array.toSorted(
        (a, b) => String.compare(a.id, b.id),
      ),
    )).toEqual((0, [{id: "head", nodes: "d"}, {id: "walked", nodes: "dbac"}]))
  })
})

describe("Events that each have to wait for the one before", () => {
  makeScenario(
    ~name="event-loop",
    ~events=["Count"],
    ~schema=seenSchema,
    ~handlers=`
let isCounting = false;
let isOver = false;
let turns = 0;
let turnsSeen = 0;
const turn = () => {
  turns++;
  if (!isOver) setImmediate(turn);
};
indexer.onEvent({ contract: "Pool", event: "Count" }, async ({ context }) => {
  const count = await context.Seen.getOrCreate({ id: "count", value: 0 });
  if (!isCounting) {
    isCounting = true;
    waitFor("the end").then(() => (isOver = true));
    turn();
  }
  if (turns !== turnsSeen) {
    turnsSeen = turns;
    note("turn");
  }
  const until = performance.now() + 0.5;
  while (performance.now() < until) {}
  context.Seen.set({ ...count, value: count.value + 1 });
});
`,
  )->Scenario.it(
    "let the event loop turn",
    ~sources,
    // Real time: it is about how long the event loop doesn't turn.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      let control = makeControl()
      let events = 2000
      await source(1)->respond(
        ~from=1,
        ~block=1,
        Array.fromInitializer(
          ~length=events,
          index => item(~block=1, ~logIndex=index, ~index, "Count"),
        ),
      )
      await indexer->Scenario.waitForProgress(~block=1)
      let turns = control.count("turn")
      control.settle("the end")

      // A second of handlers.
      t.expect((
        turns > 50 ? "often" : `${turns->Int.toString} times`,
        await indexer.query("Seen"),
      )).toEqual(("often", [{id: "count", value: events}]))
    },
  )
})

// One branch reads from storage what names its next row, the other awaits code of its own. Which
// adds first depends on whether the rows are at hand: the run that counts has them all.
describe("Branches of a handler that add to one row", () => {
  makeScenario(
    ~name="branches-add",
    ~events=["Seed", "Add"],
    ~schema=`
type Link {
  id: ID!
  next: String!
}
type Total {
  id: ID!
  value: Int!
}
`,
    ~handlers=`
indexer.onEvent({ contract: "Pool", event: "Seed" }, async ({ context }) => {
  context.Link.set({ id: "a", next: "b" });
  context.Link.set({ id: "b", next: "c" });
  context.Link.set({ id: "c", next: "" });
});
const ownWork = async () => {};
indexer.onEvent({ contract: "Pool", event: "Add" }, async ({ context }) => {
  const add = async () => {
    const total = await context.Total.getOrCreate({ id: "total", value: 0 });
    context.Total.set({ ...total, value: total.value + 1 });
  };
  await Promise.all([
    (async () => {
      const a = await context.Link.getOrThrow("a");
      const b = await context.Link.getOrThrow(a.next);
      await context.Link.getOrThrow(b.next);
      await add();
    })(),
    (async () => {
      await ownWork();
      await ownWork();
      await add();
    })(),
  ]);
});
`,
  )->Scenario.it("add in the same order whether or not its rows were at hand", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1)
    await source->respond(~from=1, ~block=2, [item(~block=1, "Seed"), item(~block=2, "Add")])
    await indexer.getBatchWritePromise()
    let atHand: array<seen> = await indexer.query("Total")
    // After the restart only storage has the rows.
    let indexer = await indexer.restart()
    await source->respond(~from=3, ~block=3, [item(~block=3, "Add")])
    await indexer.getBatchWritePromise()

    t.expect((atHand, (await indexer.query("Total"): array<seen>))).toEqual((
      [{id: "total", value: 1}],
      [{id: "total", value: 2}],
    ))
  })
})
