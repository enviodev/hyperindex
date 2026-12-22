// A handler may start before earlier events are handled and run again, which
// must never show in what it stores: the entities are those of handling the
// events one after another.
let step = `
type Row = { id: string; bucket: number; value: number; next: string };
type Store = {
  get: (id: string) => Promise<Row | undefined>;
  where: (bucket: number) => Promise<Row[]>;
  set: (row: Row) => void;
  remove: (id: string) => void;
  tripled: (value: number) => Promise<number>;
  isPreload: () => boolean;
};

const ids = ["0", "a'b", "A,b", "ünïcode", "4", "5", '"6"', "7"];

// Does a few random operations and returns what depends on all they read.
const step = async (index: number, store: Store): Promise<number> => {
  let seed = (index * 2654435761) >>> 0;
  const random = (below: number) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return seed % below;
  };
  let seen = index;
  const see = (rows: (Row | undefined)[]) => {
    for (const row of rows) {
      seen = (Math.imul(seen, 31) + (row === undefined ? 7 : row.value + row.bucket)) | 0;
    }
  };
  for (let operation = 0; operation < 5; operation++) {
    const id = ids[random(ids.length)]!;
    switch (random(9)) {
      case 0:
      case 1: {
        const row = await store.get(id);
        see([row]);
        if (row !== undefined) see([await store.get(row.next)]);
        break;
      }
      case 2:
      case 3:
      case 4:
        store.set({ id, bucket: random(3), value: seen, next: ids[random(ids.length)]! });
        break;
      case 5:
        store.remove(id);
        break;
      case 6: {
        const rows = await store.where(random(3));
        see(rows.sort((a, b) => (a.id < b.id ? -1 : 1)));
        break;
      }
      case 7:
        if (random(4) === 0) seen = (seen + (await store.tripled(random(1000)))) | 0;
        break;
      case 8:
        if (random(6) === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        else if (random(12) === 0 && store.isPreload()) return seen;
        break;
    }
  }
  return seen;
};
`

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-runs
full_batch_size: 100
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Counter
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "Step(uint256 index)"
          - event: "Plain(uint256 index)"
          - event: "Guarded(uint256 index)"
          - event: "Late(uint256 index)"
`,
  ~schema=`
type Row {
  id: ID!
  bucket: Int! @index
  value: Int!
  next: String!
}

type Result {
  id: ID!
  seen: Int!
}

type Runs {
  id: ID!
  isPreload: [String!]!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";
${step}

const tripled = createEffect(
  { name: "tripled", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return input * 3;
  }
);

indexer.onEvent({ contract: "Counter", event: "Step" }, async ({ event, context }) => {
  const seen = await step(Number(event.params.index), {
    get: (id) => context.Row.get(id),
    where: (bucket) => context.Row.getWhere({ bucket: { _eq: bucket } }).then((rows) => [...rows]),
    set: (row) => context.Row.set(row),
    remove: (id) => context.Row.deleteUnsafe(id),
    tripled: (value) => context.effect(tripled, value),
    isPreload: () => context.isPreload,
  });
  context.Result.set({ id: event.params.index.toString(), seen });
});

const runs: Record<string, string[]> = {};

// Reads context.isPreload in no run it reports.
indexer.onEvent({ contract: "Counter", event: "Plain" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  (runs[id] ??= []).push("unread");
  await context.Row.get("shared");
  context.Row.set({ id: "shared", bucket: 0, value: Number(id), next: "" });
  context.Runs.set({ id, isPreload: [...runs[id]!] });
});

indexer.onEvent({ contract: "Counter", event: "Guarded" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  (runs[id] ??= []).push(String(context.isPreload));
  context.Runs.set({ id, isPreload: [...runs[id]!] });
});

// A read nobody awaits lands while later events are handled.
indexer.onEvent({ contract: "Counter", event: "Late" }, async ({ event, context }) => {
  const index = Number(event.params.index);
  void context.Row.getWhere({ value: { _eq: index } });
  void context.Row.get("shared");
  const row = await context.Row.get("counter");
  context.Row.set({ id: "counter", bucket: 0, value: (row?.value ?? 0) + 1, next: "" });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";
${step}

const process = (
  indexer: ReturnType<typeof createTestIndexer>,
  event: "Step" | "Plain" | "Guarded" | "Late",
  count: number
) =>
  indexer.process({
    chains: {
      1: {
        startBlock: 1,
        endBlock: count,
        simulate: Array.from({ length: count }, (_, index) => ({
          contract: "Counter" as const,
          event,
          params: { index: BigInt(index) },
          block: { number: index + 1 },
        })),
      },
    },
  });

const byId = <T extends { id: string }>(rows: readonly T[]) =>
  Object.fromEntries(rows.map((row) => [row.id, row]));

describe("Handler runs", () => {
  it("store what handling the events one after another stores", async (t) => {
    const indexer = createTestIndexer();
    const count = 2000;
    await process(indexer, "Step", count);

    const rows = new Map<string, Row>();
    const results: { id: string; seen: number }[] = [];
    for (let index = 0; index < count; index++) {
      const seen = await step(index, {
        get: async (id) => rows.get(id),
        where: async (bucket) => [...rows.values()].filter((row) => row.bucket === bucket),
        set: (row) => void rows.set(row.id, row),
        remove: (id) => void rows.delete(id),
        tripled: async (value) => value * 3,
        isPreload: () => false,
      });
      results.push({ id: String(index), seen });
    }

    t.expect({
      rows: byId(await indexer.Row.getAll()),
      results: byId(await indexer.Result.getAll()),
    }).toEqual({ rows: byId([...rows.values()]), results: byId(results) });
  });

  it("happen once for an event past the first batch when its rows are at hand", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Plain", 300);

    const runs = await indexer.Runs.getAll();
    t.expect(
      runs.filter((run) => Number(run.id) >= 100 && run.isPreload.length !== 1)
    ).toEqual([]);
  });

  it("end with one where isPreload is false when the handler reads it", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Guarded", 300);

    const runs = await indexer.Runs.getAll();
    t.expect({
      count: runs.length,
      keptPreload: runs.filter((run) => run.isPreload.at(-1) !== "false"),
    }).toEqual({ count: 300, keptPreload: [] });
  });

  it("are not disturbed by reads nobody awaits", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Late", 300);

    t.expect(await indexer.Row.get("counter")).toEqual({
      id: "counter",
      bucket: 0,
      value: 300,
      next: "",
    });
  });
});
`,
)
