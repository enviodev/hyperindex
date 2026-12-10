// A handler's first run counts as final unless something in its batch says
// otherwise: it read an entity an earlier event of the batch then wrote, it
// read `context.isPreload`, it logged, or it threw. Only then does it run again.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-run-count
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "FactoryEvent(address indexed contract, string testCase)"
`,
  ~schema=`
type Run {
  id: ID!
  runs: Int!
}

type Counter {
  id: ID!
  count: Int!
}

type Item {
  id: ID!
  owner: String! @index
}

type Seen {
  id: ID!
  value: Int!
  isPreload: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

const runsById = new Map<string, number>();
let nextId = 0;

indexer.onEvent({ contract: "Gravatar", event: "FactoryEvent" }, async ({ event, context }) => {
  const id = event.block.number + "-" + event.logIndex;
  // Each test simulates under its own contract, as the handler module outlives a test.
  const runKey = event.params.contract + id;
  const runs = (runsById.get(runKey) ?? 0) + 1;
  runsById.set(runKey, runs);
  switch (event.params.testCase) {
    case "writeOnly": {
      context.Run.set({ id, runs });
      return;
    }
    case "increment": {
      const counter = await context.Counter.get("shared");
      context.Counter.set({ id: "shared", count: (counter?.count ?? 0) + 1 });
      context.Run.set({ id, runs });
      return;
    }
    case "addItem": {
      context.Item.set({ id: String(nextId++), owner: "alice" });
      context.Run.set({ id, runs });
      return;
    }
    case "countItems": {
      const items = await context.Item.getWhere({ owner: { _eq: "alice" } });
      context.Seen.set({ id, value: items.length, isPreload: false });
      context.Run.set({ id, runs });
      return;
    }
    case "readCreated": {
      const counter = await context.Counter.getOrThrow("shared");
      context.Seen.set({ id, value: counter.count, isPreload: false });
      context.Run.set({ id, runs });
      return;
    }
    case "readIsPreload": {
      context.Seen.set({ id, value: 0, isPreload: context.isPreload });
      context.Run.set({ id, runs });
      return;
    }
    case "log": {
      context.log.info("logged once");
      context.Run.set({ id, runs });
      return;
    }
  }
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

let nextContract = 0;
const runCases = (indexer: ReturnType<typeof createTestIndexer>, testCases: string[], startBlock = 1) => {
  // Typed as one literal address, which the simulate params take as an address.
  const contract = ("0x" + String(++nextContract).padStart(40, "0")) as "0x0000000000000000000000000000000000000000";
  return indexer.process({
    chains: {
      1: {
        startBlock,
        endBlock: startBlock + 99,
        simulate: testCases.map((testCase) => ({
          contract: "Gravatar" as const,
          event: "FactoryEvent" as const,
          params: { contract, testCase },
        })),
      },
    },
  });
};

const runsOf = async (indexer: ReturnType<typeof createTestIndexer>) =>
  (await indexer.Run.getAll()).map(({ runs }) => runs);

describe("Handler run count", () => {
  it("runs a handler that only writes once per event", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["writeOnly", "writeOnly", "writeOnly"]);

    t.expect(await runsOf(indexer)).toEqual([1, 1, 1]);
  });

  it("runs again only the events that read what an earlier event of the batch wrote", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["increment", "writeOnly", "increment", "increment"]);

    t.expect({
      counter: await indexer.Counter.get("shared"),
      runs: await runsOf(indexer),
    }).toEqual({ counter: { id: "shared", count: 3 }, runs: [1, 1, 2, 2] });
  });

  it("keeps a run that reads an entity an earlier batch stored", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["increment"]);
    await runCases(indexer, ["increment"], 101);

    t.expect({
      counter: await indexer.Counter.get("shared"),
      runs: await runsOf(indexer),
    }).toEqual({ counter: { id: "shared", count: 2 }, runs: [1, 1] });
  });

  it("runs getWhere again when an earlier event of the batch wrote its entity", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["addItem", "addItem", "countItems"]);

    t.expect({
      seen: (await indexer.Seen.getAll()).map(({ value }) => value),
      runs: await runsOf(indexer),
    }).toEqual({ seen: [2], runs: [1, 1, 2] });
  });

  it("runs again a handler whose first run threw on an entity an earlier event created", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["increment", "readCreated"]);

    t.expect({
      seen: (await indexer.Seen.getAll()).map(({ value }) => value),
      runs: await runsOf(indexer),
    }).toEqual({ seen: [1], runs: [1, 2] });
  });

  it("keeps the writes of the run where context.isPreload is false", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["readIsPreload"]);

    t.expect({
      seen: (await indexer.Seen.getAll()).map(({ isPreload }) => isPreload),
      runs: await runsOf(indexer),
    }).toEqual({ seen: [false], runs: [2] });
  });

  it("runs a handler that logs again, so its lines come from the final run", async (t) => {
    const indexer = createTestIndexer();
    await runCases(indexer, ["log"]);

    t.expect(await runsOf(indexer)).toEqual([2]);
  });
});
`,
)
