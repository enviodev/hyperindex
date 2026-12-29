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
  ~abortsRuns=true,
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
          - event: "Walk(uint256 index)"
          - event: "BadId(uint256 index)"
          - event: "BadFilter(uint256 index)"
          - event: "StaleEffect(uint256 index)"
          - event: "CaughtEffect(uint256 index)"
          - event: "LateWrite(uint256 index)"
          - event: "BuiltInName(uint256 index)"
          - event: "Unawaited(uint256 index)"
          - event: "LeftBehind(uint256 index)"
          - event: "UnawaitedCreate(uint256 index)"
          - event: "ReadThenSet(uint256 index)"
          - event: "OddId(uint256 index)"
          - event: "CaughtRead(uint256 index)"
          - event: "Branches(uint256 index)"
          - event: "Collected(uint256 index)"
          - event: "NeverAwaited(uint256 index)"
          - event: "FailsFirst(uint256 index)"
          - event: "WaitsTogether(uint256 index)"
          - event: "CaughtRefusal(uint256 index)"
          - event: "Races(uint256 index)"
          - event: "Documents(uint256 index)"
          - event: "InEarnest(uint256 index)"
          - event: "RacesInEarnest(uint256 index)"
          - event: "GivesUpInEarnest(uint256 index)"
          - event: "CallsSideBySide(uint256 index)"
          - event: "NeedsNothing(uint256 index)"
          - event: "BadIdAmongOthers(uint256 index)"
          - event: "FiltersAfterWrites(uint256 index)"
          - event: "SetsPrice(uint256 index)"
          - event: "UsesPrice(uint256 index)"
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

type Price {
  id: ID!
  value: BigDecimal!
}

type Numbered {
  id: BigInt!
}

type Document {
  id: ID!
  parts: [Json!]!
  reads: Int!
}

type Runs {
  id: ID!
  isPreload: [String!]!
}
`,
  ~handlers=`
import { indexer, createEffect, BigDecimal, S } from "envio";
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

// Each read waits for the one before it.
indexer.onEvent({ contract: "Counter", event: "Walk" }, async ({ event, context }) => {
  for (let value = 0; value < 1100; value++) {
    await context.Row.getWhere({ value: { _eq: value } });
  }
  context.Result.set({ id: event.params.index.toString(), seen: 1100 });
});

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const inEarnest: Record<string, number> = {};

// Asks for everything only past the guard, so the run that counts waits.
indexer.onEvent({ contract: "Counter", event: "InEarnest" }, async ({ event, context }) => {
  if (context.isPreload) return;
  const index = Number(event.params.index);
  const id = String(index);
  inEarnest[id] = (inEarnest[id] ?? 0) + 1;
  const last = await context.Row.getWhere({ value: { _eq: index - 1 } });
  void context.Row.getOrCreate({ id: "made" + id, bucket: 0, value: -5, next: "" });
  const made = await context.Row.getOrThrow("made" + id);
  const [row, price] = await Promise.all([context.Row.get("earnest"), context.effect(tripled, 9000 + index)]);
  context.Row.set({ id: "earnest", bucket: 0, value: index, next: String(last.length) });
  void context.Row.getOrCreate({ id: "left" + id, bucket: 0, value: -5, next: "" });
  context.Result.set({ id, seen: made.value + 5 + (inEarnest[id]! - 1) * 1_000_000 + price - 27000 - 3 * index + (index - 1 - (row?.value ?? -1)) + (index > 0 ? last.length - 1 : last.length) });
});

// Each saves again what the one before it saved.
indexer.onEvent({ contract: "Counter", event: "Documents" }, async ({ context }) => {
  const document = (await context.Document.get("d")) ?? { id: "d", parts: [{ a: 1 }, "text", 2], reads: 0 };
  context.Document.set({ ...document, reads: document.reads + 1 });
});

// The first event creates the row whose field the second reads by. Started
// early, the second reads by undefined, together with what the third reads.
indexer.onEvent({ contract: "Counter", event: "BadId" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  if (id === "0") {
    await pause(20);
    context.Runs.set({ id: "head", isPreload: [] });
    context.Row.set({ id: "pointer", bucket: 0, value: 0, next: "fine" });
  } else if (id === "1") {
    const pointer = await context.Runs.get("head");
    const row = await context.Row.get(pointer === undefined ? (undefined as unknown as string) : "pointer");
    context.Result.set({ id, seen: row === undefined ? 0 : 1 });
  } else {
    await context.Runs.get("nothing");
    const row = await context.Row.get("fine");
    context.Result.set({ id, seen: row === undefined ? 0 : 1 });
  }
});

// Started early, the second event filters on NaN, which storage refuses.
indexer.onEvent({ contract: "Counter", event: "BadFilter" }, async ({ event, context }) => {
  if (event.params.index === 0n) {
    await pause(20);
    context.Row.set({ id: "input", bucket: 0, value: 5, next: "" });
  } else if (event.params.index === 2n) {
    // Read together with what storage refuses, which also comes second.
    await context.Row.get("input");
    const prices = await context.Price.getWhere({ value: { _eq: new BigDecimal(7) } });
    context.Result.set({ id: "sevens", seen: prices.length });
  } else {
    const value = new BigDecimal(Number((await context.Row.get("input"))?.value));
    const prices = await context.Price.getWhere({ value: { _eq: value } });
    context.Result.set({ id: "fives", seen: prices.length });
  }
});

// Both reads come before the write, though the write may come before them.
indexer.onEvent({ contract: "Counter", event: "ReadThenSet" }, async ({ event, context }) => {
  const value = Number(event.params.index);
  const id = "read-" + ((value * 7919) % 100003).toString(36);
  const byId = context.Row.get(id);
  const byFilter = context.Row.getWhere({ value: { _eq: value } });
  context.Row.set({ id, bucket: 0, value, next: "" });
  const seen = ((await byId) === undefined ? 0 : 1) + (await byFilter).length;
  context.Result.set({ id: event.params.index.toString(), seen });
});

// Ids storage spells another way: a slice through an emoji, and a number.
indexer.onEvent({ contract: "Counter", event: "OddId" }, async ({ event, context }) => {
  for (const id of ["ab" + String.fromCharCode(0xd83d), 5 as unknown as string]) {
    const row = await context.Row.get(id);
    context.Row.set({ id, bucket: 0, value: (row?.value ?? 0) + 1, next: "" });
  }
  const refusal = await context.Numbered.get("nope" as unknown as bigint).then(
    () => "",
    (error) => error.message,
  );
  if (event.params.index === 0n) context.Runs.set({ id: "refusal", isPreload: [refusal] });
});

// Started early, the second reads by an id only right once the first wrote it,
// together with what the third reads.
indexer.onEvent({ contract: "Counter", event: "CaughtRead" }, async ({ event, context }) => {
  if (event.params.index === 0n) {
    await pause(20);
    context.Runs.set({ id: "nine", isPreload: ["9"] });
  } else if (event.params.index === 1n) {
    const nine = (await context.Runs.get("nine"))?.isPreload[0] ?? "not written yet";
    await context.Numbered.get(nine as unknown as bigint);
  } else {
    await context.Runs.get("nothing");
    const seen = await context.Numbered.get(7n).then(() => 1, () => 0);
    context.Result.set({ id: "caught", seen });
  }
});

// Two branches add to one row after a different number of reads, so the second
// finds what the first wrote.
indexer.onEvent({ contract: "Counter", event: "Branches" }, async ({ event, context }) => {
  const add = async (depth: number) => {
    for (let i = 0; i < depth; i++) await context.Row.get("x" + event.params.index);
    const total = await context.Row.get("total");
    context.Row.set({ id: "total", bucket: 0, value: (total?.value ?? 0) + 1, next: "" });
  };
  await Promise.all([add(1), add(2)]);
});

const slow = createEffect(
  { name: "slow", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => {
    await pause(15);
    return input;
  }
);
const fast = createEffect(
  { name: "fast", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => input
);

// Branches that only push to a list once their one wait is over.
indexer.onEvent({ contract: "Counter", event: "Collected" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  const list: string[] = [];
  await Promise.all([slow, fast].map(async (effect, at) => list.push(await context.effect(effect, at + "-" + id) && String(at))));
  await Promise.all(
    ["new" + id, "hot"].map(async (rowId) => {
      await context.Row.get(rowId);
      list.push(rowId.slice(0, 3));
    }),
  );
  await Promise.all([
    context.Row.getWhere({ value: { _eq: Number(id) } }).then(() => list.push("where")),
    context.Row.get("hot").then(() => list.push("hot")),
  ]);
  context.Row.set({ id: "hot", bucket: 0, value: -1, next: "" });
  context.Runs.set({ id, isPreload: list });
});

// What it asks for next depends on the order its waits before ended in.
indexer.onEvent({ contract: "Counter", event: "Races" }, async ({ event, context }) => {
  const orders: string[] = [];
  for (let stage = 0; stage < 5; stage++) {
    const order: number[] = [];
    const input = event.params.index + "-" + orders.join(";");
    await Promise.all([slow, fast].map(async (effect, at) => {
      await context.effect(effect, input);
      order.push(at);
    }));
    orders.push(order.join());
  }
  context.Runs.set({ id: event.params.index.toString(), isPreload: orders });
});

const never = createEffect(
  { name: "never", input: S.string, output: S.string, rateLimit: false },
  () => new Promise<string>(() => {})
);

const reads: Record<string, number> = {};

// Branches that wait for more or less, in a run that isn't made again.
indexer.onEvent({ contract: "Counter", event: "RacesInEarnest" }, async ({ event, context }) => {
  if (context.isPreload) return;
  const id = event.params.index.toString();
  reads[id] = (reads[id] ?? 0) + 1;
  const order: string[] = ["run " + reads[id]];
  await Promise.all([
    context.effect(slow, "earnest" + id).then(() => order.push("slow")),
    context.effect(fast, "earnest" + id).then(() => order.push("fast")),
    context.Row.getWhere({ value: { _eq: Number(id) } }).then(() => order.push("rows")),
    context.Row.get("none").then(() => order.push("row")),
  ]);
  context.Runs.set({ id, isPreload: order });
});

// Gives up on an effect beside a read.
indexer.onEvent({ contract: "Counter", event: "GivesUpInEarnest" }, async ({ event, context }) => {
  if (context.isPreload) return;
  const [price, row] = await Promise.all([
    Promise.race([context.effect(never, "earnest"), pause(10).then(() => "gave up")]),
    context.Row.get("none"),
  ]);
  context.Runs.set({ id: event.params.index.toString(), isPreload: [price, String(row)] });
});

// Started early, the third reads by an id only right once the first wrote it, among what
// the others read.
indexer.onEvent({ contract: "Counter", event: "BadIdAmongOthers" }, async ({ event, context }) => {
  const { index } = event.params;
  if (index === 0n) {
    await pause(20);
    context.Runs.set({ id: "one", isPreload: ["1"] });
  } else if (index === 2n) {
    const one = (await context.Runs.get("one"))?.isPreload[0] ?? "not written yet";
    await context.Numbered.get(one as unknown as bigint);
  } else {
    await context.Runs.get("nothing");
    const row = await context.Numbered.get(index);
    context.Result.set({ id: String(index), seen: Number(row?.id ?? -1n) });
  }
});

// Every tenth filters on what the ones before it wrote by id, the first time after ten.
indexer.onEvent({ contract: "Counter", event: "FiltersAfterWrites" }, async ({ event, context }) => {
  const index = Number(event.params.index);
  const id = "filtered " + (index % 25);
  const row = await context.Row.get(id);
  context.Row.set({ id, bucket: index % 2, value: (row?.value ?? 0) + 1, next: "" });
  if (index % 10 !== 9) return;
  const rows = await context.Row.getWhere({ bucket: { _eq: 1 } });
  context.Result.set({ id: String(index), seen: rows.reduce((sum, { value }) => sum + value, 0) });
});

const preloads: Record<string, string[]> = {};

// Whatever it reads is at hand.
indexer.onEvent({ contract: "Counter", event: "NeedsNothing" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  await context.Row.get("same");
  (preloads[id] ??= []).push(String(context.isPreload));
  if (context.isPreload) return;
  context.Runs.set({ id, isPreload: [...preloads[id]!] });
});

let noteFirstHandled = () => {};
const firstHandled = new Promise<void>((resolve) => (noteFirstHandled = resolve));
const endsAfterFirst = createEffect(
  { name: "endsAfterFirst", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await (input === 1 ? pause(200) : firstHandled);
    return input;
  }
);

// Events 1 and on call while event 0 takes its time. All other calls wait for event 1 to
// have its output.
indexer.onEvent({ contract: "Counter", event: "CallsSideBySide" }, async ({ event, context }) => {
  const index = Number(event.params.index);
  if (index === 0) return pause(20) as Promise<void>;
  const seen = await context.effect(endsAfterFirst, index);
  context.Result.set({ id: String(index), seen });
  if (index === 1) noteFirstHandled();
});

const failed = new Set<string>();
const failsFirst = (name: string, milliseconds: number) =>
  createEffect({ name, input: S.string, output: S.string, rateLimit: false }, async ({ input }) => {
    if (!failed.has(name + input)) {
      failed.add(name + input);
      throw new Error("not yet");
    }
    await pause(milliseconds);
    return input;
  });
const failingFirst = [failsFirst("failsFirstSlow", 6), failsFirst("failsFirstFast", 0)];

// Both calls of an event's first run fail, and those of the run after it have
// an output.
indexer.onEvent({ contract: "Counter", event: "FailsFirst" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  const list: string[] = [];
  await Promise.all(
    failingFirst.map(async (effect, at) => {
      await context.effect(effect, id);
      list.push(String(at));
    }),
  );
  context.Runs.set({ id, isPreload: list });
});

const doubled = createEffect(
  { name: "doubled", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => input * 2
);
const waitsTogetherRuns: Record<string, string[]> = {};

// Waits that end together, or come one after another.
indexer.onEvent({ contract: "Counter", event: "WaitsTogether" }, async ({ event, context }) => {
  const index = Number(event.params.index);
  const id = event.params.index.toString();
  (waitsTogetherRuns[id] ??= []).push("run");
  await Promise.all([context.Row.get("one" + id), context.Row.get("two" + id)]);
  if (index % 4 === 0) await context.Row.getWhere({ value: { _eq: index } });
  if (index % 4 === 1) await context.effect(doubled, index);
  if (index % 4 === 2) await Promise.all([context.effect(doubled, index), context.effect(doubled, index)]);
  if (index % 4 === 3) await Promise.all([context.effect(doubled, 10000 + index), context.effect(doubled, 5000 + index)]);
  context.Runs.set({ id, isPreload: [...waitsTogetherRuns[id]!] });
});

const neverAwaitedRuns: Record<string, string[]> = {};

// A call that is on its way for as long as the handler runs, however often.
indexer.onEvent({ contract: "Counter", event: "NeverAwaited" }, async ({ event, context }) => {
  const id = event.params.index.toString();
  (neverAwaitedRuns[id] ??= []).push("run");
  void context.effect(never, id);
  await context.Row.get("new" + id);
  context.Runs.set({ id, isPreload: [...neverAwaitedRuns[id]!] });
});

const refusals = ((globalThis as unknown as { refusals: string[] }).refusals = []) as string[];

// Storage refuses NaN, and the handler catches it. Any other run than the one that counts may
// catch that Envio aborted it.
indexer.onEvent({ contract: "Counter", event: "CaughtRefusal" }, async ({ context }) => {
  if (context.isPreload) return;
  try {
    await context.Price.getWhere({ value: { _eq: new BigDecimal(NaN) } });
  } catch (error) {
    refusals.push(String(error));
  }
});

const refusesZero = createEffect(
  { name: "refusesZero", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await pause(1);
    if (input <= 0) throw new Error("refused " + input);
    return input;
  }
);

let attempts = 0;
const failsOnce = createEffect(
  { name: "failsOnce", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    if (attempts++ === 0) throw new Error("not yet");
    return input;
  }
);

indexer.onEvent({ contract: "Counter", event: "CaughtEffect" }, async ({ context }) => {
  try {
    const seen = await context.effect(failsOnce, 3);
    context.Result.set({ id: "caught", seen });
  } catch {
    return;
  }
});

const late = ((globalThis as unknown as { lateWrites: string[] }).lateWrites = []) as string[];

// The second event writes once it is over, without awaiting it, while the
// first still holds it back.
indexer.onEvent({ contract: "Counter", event: "LateWrite" }, async ({ event, context }) => {
  if (event.params.index === 1n) {
    setTimeout(() => {
      try {
        context.Row.set({ id: "late", bucket: 0, value: 1, next: "" });
      } catch (error) {
        late.push((error as Error).message);
      }
    }, 5);
  } else {
    await pause(event.params.index === 0n ? 40 : 120);
  }
});

// Started early, the second event calls the effect with what the first is yet
// to write, and awaits the calls one after another.
indexer.onEvent({ contract: "Counter", event: "StaleEffect" }, async ({ event, context }) => {
  if (event.params.index === 0n) {
    await pause(20);
    context.Row.set({ id: "input", bucket: 0, value: 5, next: "" });
  } else {
    const value = (await context.Row.get("input"))?.value ?? 0;
    const first = context.effect(refusesZero, value);
    const second = context.effect(refusesZero, value === 0 ? -1 : value + 1);
    context.Result.set({ id: "sum", seen: (await first) + (await second) });
  }
});

const refusesZeroAtOnce = createEffect(
  { name: "refusesZeroAtOnce", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    if (input === 0) throw new Error("refused");
    return input;
  }
);

// Started early, the effect fails before the read nobody awaits lands.
indexer.onEvent({ contract: "Counter", event: "Unawaited" }, async ({ event, context }) => {
  if (event.params.index === 0n) {
    await pause(20);
    context.Row.set({ id: "input", bucket: 0, value: 5, next: "" });
  } else {
    const input = await context.Row.get("input");
    void context.Row.getOrCreate({ id: "unawaited", bucket: 0, value: 1, next: "" });
    const seen = await context.effect(refusesZeroAtOnce, input?.value ?? 0);
    await context.Row.get("unawaited");
    context.Result.set({ id: event.params.index.toString(), seen });
  }
});

// The last event of a batch leaves a filter unawaited, which the first of the
// next batch reads by.
indexer.onEvent({ contract: "Counter", event: "LeftBehind" }, async ({ event, context }) => {
  const index = Number(event.params.index);
  if (index === 0) context.Row.set({ id: "only", bucket: 1, value: 0, next: "" });
  if (index % 100 === 99) void context.Row.getWhere({ bucket: { _eq: 1 } });
  if (index > 0 && index % 100 === 0) {
    const rows = await context.Row.getWhere({ bucket: { _eq: 1 } });
    context.Result.set({ id: index.toString(), seen: rows.length });
  }
});

indexer.onEvent({ contract: "Counter", event: "UnawaitedCreate" }, async ({ event, context }) => {
  void context.Row.getOrCreate({ id: event.params.index.toString(), bucket: 0, value: 1, next: "" });
});

// One handler leaves a value outside for another, which alone reads isPreload.
let price = -1;
indexer.onEvent({ contract: "Counter", event: "SetsPrice" }, async ({ event }) => {
  if (event.params.index === 0n) await pause(20);
  price = Number(event.params.index);
});
indexer.onEvent({ contract: "Counter", event: "UsesPrice" }, async ({ event, context }) => {
  if (context.isPreload) return;
  context.Result.set({ id: event.params.index.toString(), seen: price });
});

// Ids that are names every JavaScript object has.
indexer.onEvent({ contract: "Counter", event: "BuiltInName" }, async ({ event, context }) => {
  await context.Row.getWhere({ bucket: { _eq: 1 } });
  for (const id of ["constructor", "__proto__"]) {
    if (event.params.index === 0n) context.Row.set({ id, bucket: 1, value: 0, next: "" });
    else context.Row.deleteUnsafe(id);
  }
  const rows = await context.Row.getWhere({ bucket: { _eq: 1 } });
  context.Result.set({ id: event.params.index.toString(), seen: rows.length });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, BigDecimal } from "envio";
${step}

const process = (
  indexer: ReturnType<typeof createTestIndexer>,
  event: "Step" | "Plain" | "Guarded" | "Late" | "Walk" | "BadId" | "BadFilter" | "StaleEffect" | "CaughtEffect" | "LateWrite" | "BuiltInName" | "Unawaited" | "LeftBehind" | "UnawaitedCreate" | "ReadThenSet" | "OddId" | "CaughtRead" | "Branches" | "Collected" | "NeverAwaited" | "FailsFirst" | "WaitsTogether" | "CaughtRefusal" | "Races" | "Documents" | "InEarnest" | "RacesInEarnest" | "GivesUpInEarnest" | "CallsSideBySide" | "NeedsNothing" | "BadIdAmongOthers" | "FiltersAfterWrites",
  count: number,
  firstIndex = 0
) =>
  indexer.process({
    chains: {
      1: {
        startBlock: 1,
        endBlock: count,
        simulate: Array.from({ length: count }, (_, index) => ({
          contract: "Counter" as const,
          event,
          params: { index: BigInt(firstIndex + index) },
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
      runs.filter((run) => Number(run.id) >= 100 && run.isPreload.length === 1).length
    ).toEqual(200);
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

  it("find past the guard on isPreload what another handler left outside", async (t) => {
    const indexer = createTestIndexer();
    const count = 300;
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: count,
          simulate: Array.from({ length: 2 * count }, (_, at) => ({
            contract: "Counter" as const,
            event: at % 2 === 0 ? ("SetsPrice" as const) : ("UsesPrice" as const),
            params: { index: BigInt(at >> 1) },
            block: { number: (at >> 1) + 1 },
          })),
        },
      },
    });

    t.expect(byId(await indexer.Result.getAll())).toEqual(
      byId(Array.from({ length: count }, (_, index) => ({ id: String(index), seen: index })))
    );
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

  it("read what was there when they asked, not what they wrote since", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "ReadThenSet", 300);

    const results = await indexer.Result.getAll();
    t.expect(results.filter((result) => result.seen !== 0)).toEqual([]);
  });

  it("store the same whether or not their rows were at hand", async (t) => {
    const totals = [];
    for (const count of [1, 2, 10, 300]) {
      const indexer = createTestIndexer();
      await process(indexer, "Branches", count);
      totals.push((await indexer.Row.get("total"))?.value);
    }

    t.expect(totals).toEqual([2, 4, 20, 600]);
  });

  it("go on after parallel waits in the order they asked, whichever ends first", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Collected", 300);

    const orders = (await indexer.Runs.getAll()).map((run) => run.isPreload.join());
    t.expect({ count: orders.length, orders: [...new Set(orders)] }).toEqual({
      count: 300,
      orders: ["0,1,new,hot,where,hot"],
    });
  });

  it("go on in that order when what they ask for depends on it", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Races", 1);

    t.expect(await indexer.Runs.getAll()).toEqual([{ id: "0", isPreload: Array(5).fill("0,1") }]);
  });

  it("go on in that order when an effect fails at first", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "FailsFirst", 300);

    const orders = (await indexer.Runs.getAll()).map((run) => run.isPreload.join());
    t.expect({ count: orders.length, orders: [...new Set(orders)] }).toEqual({
      count: 300,
      orders: ["0,1"],
    });
  });

  it("happen twice however many waits follow each other", async (t) => {
    // Each alone: an event after one that waited may run ahead too.
    const runs = [];
    for (const index of [0, 1, 2, 3]) {
      const indexer = createTestIndexer();
      await process(indexer, "WaitsTogether", 1, index);
      runs.push(...(await indexer.Runs.getAll()).map((run) => run.isPreload.length));
    }
    t.expect(runs).toEqual([2, 2, 2, 2]);
  });

  it("happen once past the guard on isPreload, with the right rows whatever they wait for", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "InEarnest", 300);

    // Whatever is off, or ran more than once, adds to seen.
    const results = await indexer.Result.getAll();
    t.expect({
      count: results.length,
      off: results.filter((result) => result.seen !== 0),
      made: (await indexer.Row.getAll()).filter((row) => row.value === -5).length,
    }).toEqual({ count: 300, off: [], made: 600 });
  });

  it("go on in the order their branches asked past the guard on isPreload, without another run", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "RacesInEarnest", 100);

    const orders = (await indexer.Runs.getAll()).map((run) => run.isPreload.join());
    t.expect({ count: orders.length, orders: [...new Set(orders)] }).toEqual({
      count: 100,
      orders: ["run 1,slow,fast,rows,row"],
    });
  });

  it("go on past the guard on isPreload beside an effect that never ends", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "GivesUpInEarnest", 1);

    t.expect(await indexer.Runs.getAll()).toEqual([{ id: "0", isPreload: ["gave up", "undefined"] }]);
  });

  it("start with isPreload false once the handler was found to need nothing brought", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "NeedsNothing", 400);

    const runs = byId(await indexer.Runs.getAll());
    t.expect({ first: runs["0"]!.isPreload, last: runs["399"]!.isPreload }).toEqual({
      first: ["true", "false"],
      last: ["false"],
    });
  });

  it("each read their own row beside one that reads by a bad id", async (t) => {
    const indexer = createTestIndexer();
    for (let id = 1n; id < 12n; id++) indexer.Numbered.set({ id });
    await process(indexer, "BadIdAmongOthers", 12);

    t.expect((await indexer.Result.getAll()).map(({ id, seen }) => [id, seen]).sort()).toEqual(
      [1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => [String(index), index]).sort()
    );
  });

  it("find by a filter what the events before wrote by id", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "FiltersAfterWrites", 300);

    const rows = new Map<number, { bucket: number; value: number }>();
    const expected: [string, number][] = [];
    for (let index = 0; index < 300; index++) {
      rows.set(index % 25, { bucket: index % 2, value: (rows.get(index % 25)?.value ?? 0) + 1 });
      if (index % 10 !== 9) continue;
      const seen = [...rows.values()].filter((row) => row.bucket === 1).reduce((sum, row) => sum + row.value, 0);
      expected.push([String(index), seen]);
    }
    t.expect((await indexer.Result.getAll()).map(({ id, seen }) => [id, seen]).sort()).toEqual(expected.sort());
  });

  it("get the output of a call beside one that takes longer", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "CallsSideBySide", 10);

    t.expect((await indexer.Result.getAll()).map((result) => result.seen).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("read a list of documents as it was saved, batch after batch", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Documents", 300);

    t.expect(await indexer.Document.get("d")).toEqual({ id: "d", parts: [{ a: 1 }, "text", 2], reads: 300 });
  });

  it("happen a limited number of times beside a call that never ends", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "NeverAwaited", 200);

    t.expect((await indexer.Runs.getAll()).filter((run) => run.isPreload.length > 11)).toEqual([]);
  });

  it("find a row by an id storage spells another way, and refuse one it can't be", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "OddId", 300);

    t.expect({
      values: (await indexer.Row.getAll()).map((row) => row.value),
      refusal: await indexer.Runs.getAll(),
    }).toEqual({
      values: [300, 300],
      refusal: [
        {
          id: "refusal",
          isPreload: [
            '"nope" cannot be the id of a Numbered: its id is a number in schema.graphql. Pass a number or a bigint.',
          ],
        },
      ],
    });
  });

  it("are told why storage refused a read, which still stops the indexer", async (t) => {
    const indexer = createTestIndexer();
    const reason = await process(indexer, "CaughtRefusal", 1).then(
      () => "nothing",
      (error) => error.message,
    );

    const { refusals } = globalThis as unknown as { refusals: string[] };
    const message =
      'Check the value the handler reads by, then restart the indexer. Failed loading "Price" from storage by "value" Eq NaN: \`NaN\` is not a number';
    t.expect({ refusals, reason }).toEqual({ refusals: ["Error: " + message], reason: message });
  });

  it("started early are not kept with an error of a read of another", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "CaughtRead", 3);

    t.expect(await indexer.Result.getAll()).toEqual([{ id: "caught", seen: 1 }]);
  });

  it("can each wait on a thousand reads and more", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Walk", 1);

    t.expect(await indexer.Result.getAll()).toEqual([{ id: "0", seen: 1100 }]);
  });

  it("started early fail alone, whatever they read by", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "BadId", 3);

    t.expect(byId(await indexer.Result.getAll())).toEqual({
      "1": { id: "1", seen: 1 },
      "2": { id: "2", seen: 0 },
    });
  });

  it("started early never stop the indexer with a filter storage refuses", async (t) => {
    const indexer = createTestIndexer();
    indexer.Price.set({ id: "five", value: new BigDecimal(5) });
    indexer.Price.set({ id: "seven", value: new BigDecimal(7) });
    await process(indexer, "BadFilter", 3);

    t.expect(byId(await indexer.Result.getAll())).toEqual({
      fives: { id: "fives", seen: 1 },
      sevens: { id: "sevens", seen: 1 },
    });
  });

  it("started early leave no trace of the effects that failed them", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "StaleEffect", 2);

    t.expect(await indexer.Result.getAll()).toEqual([{ id: "sum", seen: 11 }]);
  });

  it("started early are not kept once an effect failed them, even caught", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "CaughtEffect", 1);

    t.expect(await indexer.Result.getAll()).toEqual([{ id: "caught", seen: 3 }]);
  });

  it("started early never fail the indexer with a call nobody awaits", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "Unawaited", 3);

    t.expect(byId(await indexer.Result.getAll())).toEqual({
      "1": { id: "1", seen: 5 },
      "2": { id: "2", seen: 5 },
    });
  });

  it("read every row by a filter the batch before left unawaited", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "LeftBehind", 2000);

    t.expect((await indexer.Result.getAll()).map(({ seen }) => seen)).toEqual(Array(19).fill(1));
  });

  it("never lose what a call nobody awaits creates", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "UnawaitedCreate", 3);

    t.expect((await indexer.Row.getAll()).map(({ id }) => id).sort()).toEqual(["0", "1", "2"]);
  });

  it("take any text for an id", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "BuiltInName", 2);

    t.expect(byId(await indexer.Result.getAll())).toEqual({
      "0": { id: "0", seen: 2 },
      "1": { id: "1", seen: 0 },
    });
  });

  it("started early write nothing once they are over, and say so", async (t) => {
    const indexer = createTestIndexer();
    await process(indexer, "LateWrite", 3);

    t.expect({
      row: await indexer.Row.get("late"),
      late: (globalThis as unknown as { lateWrites: string[] }).lateWrites,
    }).toEqual({
      row: undefined,
      late: [
        "Impossible to access context.Row after the handler is resolved. Make sure you didn't miss an await in the handler.",
      ],
    });
  });
});
`,
)
