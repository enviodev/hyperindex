// Events that do random things to a few rows and call an effect, whose handlers run ahead and
// again. What they store and what `process` returns is checked against the same steps applied
// to a map, one event after another.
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

// `isPreload` is what the handler takes for it: one that names `context.isPreload` is run
// differently.
let register = (~isPreload) =>
  InternalTestIndexer.fromUserApi(
    ~configYaml=`
name: handler-runs-steps
full_batch_size: 100
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Counter
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "Step(uint256 index)"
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
    isPreload: () => ${isPreload},
  });
  context.Result.set({ id: event.params.index.toString(), seen });
});
`,
    ~test=`
import { it } from "vitest";
import { createTestIndexer } from "envio";
${step}
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

it("Many events store and report what handling them one after another does", async (t) => {
  const count = 2000;
  const indexer = createTestIndexer();
  const { changes } = await indexer.process({
    chains: {
      1: {
        startBlock: 1,
        endBlock: count,
        simulate: Array.from({ length: count }, (_, index) => ({
          contract: "Counter" as const,
          event: "Step" as const,
          params: { index: BigInt(index) },
          block: { number: index + 1 },
        })),
      },
    },
  });

  const rows = new Map<string, Row>();
  const results: { id: string; seen: number }[] = [];
  const expected = [];
  for (let index = 0; index < count; index++) {
    const changed = new Map<string, Row | undefined>();
    const calls: { input: number; output: number }[] = [];
    const seen = await step(index, {
      get: async (id) => rows.get(id),
      where: async (bucket) => [...rows.values()].filter((row) => row.bucket === bucket),
      set: (row) => {
        rows.set(row.id, row);
        changed.set(row.id, row);
      },
      remove: (id) => {
        rows.delete(id);
        changed.set(id, undefined);
      },
      tripled: async (value) => {
        calls.push({ input: value, output: value * 3 });
        return value * 3;
      },
      isPreload: () => false,
    });
    results.push({ id: String(index), seen });
    const sets = [...changed.values()].filter((row) => row !== undefined).sort(byId);
    const deleted = [...changed].filter(([, row]) => row === undefined).map(([id]) => id).sort();
    expected.push({
      block: index + 1,
      chainId: 1,
      eventsProcessed: 1,
      ...(changed.size > 0 && {
        Row: { ...(sets.length > 0 && { sets }), ...(deleted.length > 0 && { deleted }) },
      }),
      Result: { sets: [{ id: String(index), seen }] },
      ...(calls.length > 0 && { effectCalls: { tripled: calls } }),
    });
  }

  t.expect({
    rows: [...(await indexer.Row.getAll())].sort(byId),
    results: [...(await indexer.Result.getAll())].sort(byId),
    changes: changes.map((change) =>
      change.Row === undefined
        ? change
        : {
            ...change,
            Row: {
              ...(change.Row.sets && { sets: [...change.Row.sets].sort(byId) }),
              ...(change.Row.deleted && { deleted: [...change.Row.deleted].sort() }),
            },
          },
    ),
  }).toEqual({ rows: [...rows.values()].sort(byId), results: results.sort(byId), changes: expected });
});
`,
  )
