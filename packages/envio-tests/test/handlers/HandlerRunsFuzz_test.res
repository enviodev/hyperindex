open Vitest

@module("viem") external toEventSelector: string => string = "toEventSelector"

// Handlers start early, run once where they can, and read rows brought early,
// cached, freed or restored after a reorg. None of it may show in what is
// stored: the entities, and their history, are those of handling the events
// that survived the reorgs strictly one after another, in the order the
// checkpoints give. The same goes for the deliveries, and for the rows that
// `onRollback` reads. Each seed is a run of random events on three chains that
// raise their heads, reorg and restart at random, checked against the same
// handler applied to plain maps.
//
// Handlers that name isPreload anywhere are run differently from those that
// don't, so both are fuzzed.
//
// FUZZ_FIRST_SEED and FUZZ_SEEDS run other seeds; FUZZ_REPORT names a file that takes the outcome
// of each.

let makeRandom: int => unit => float = %raw(`seed => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}`)

// How long a slow storage call takes, off the seeded generator: calls race.
let takeUpTo20Millis: unit => promise<unit> = %raw(`() =>
  new Promise((resolve) => setTimeout(resolve, Math.random() * 20))`)

let env = NodeJs.Process.process.env
let envInt = (name, ~default) =>
  env->Dict.get(name)->Option.flatMap(value => value->Int.fromString)->Option.getOr(default)
let firstSeed = envInt("FUZZ_FIRST_SEED", ~default=1)
let seedsCount = envInt("FUZZ_SEEDS", ~default=2)
let reportPath = env->Dict.get("FUZZ_REPORT")
let reports = reportPath->Option.isSome
@module("node:fs") external appendFileSync: (string, string) => unit = "appendFileSync"
let report = line => reportPath->Option.forEach(path => appendFileSync(path, line ++ "\n"))

// ClickHouse keeps an empty text for the document of a deleted row, which the tests can't read
// back with the rest of its history.
let hasDocuments = IndexerRunner.selectedBackend !== #clickhouse

let schema = `
enum Kind {
  ZETA
  ALPHA
  MID
}

type Row {
  id: ID!
  bucket: Int! @index
  value: Int!
  big: BigInt!
  dec: BigDecimal!
  opt: String
  list: [Int!]!
  next: String!
  at: Timestamp!
  ratio: Float!
  kind: Kind
${hasDocuments ? "  data: Json!" : ""}
  bytes: Bytes!
  flag: Boolean!
}

type Pool {
  id: ID!
  token: Int!
  swaps: Int!
}

type Token {
  id: Int!
  swaps: Int!
  volume: BigInt!
}

type Account {
  id: ID!
  token: Int! @index
  balance: BigInt!
}

type Twin {
  id: ID!
  value: Int!
}

type Result {
  id: ID!
  block: Int! @index
  seen: Int!
}
`

// The address in the transactions that their handler runs on.
let pickedAddress = "0x00000000000000000000000000000000000000aa"

let handlersWith = (~readsIsPreload) =>
  `
import { indexer, createEffect, BigDecimal, S } from "envio";

const shared = globalThis as any;
// What each effect returns, by the effect. The outputs of those cached are noted as the model
// calls them.
const effects: Map<unknown, (input: any) => any> = (shared.fuzzEffects = new Map());
const cached = (name: string, output: (input: any) => any) => (input: any) => {
  const returned = output(input);
  (shared.fuzzCached[name] ??= {})[JSON.stringify(input)] = returned;
  return returned;
};

const triple = (input: number) => input * 3;
const tripled = createEffect(
  { name: "tripled", input: S.number, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    if (Math.random() < 0.5) await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
    return triple(input);
  }
);
effects.set(tripled, triple);

const label = (input: string) => {
  if (input.length % 3 === 0) throw new Error("refused " + input);
  return "<" + input + ">";
};
const labelled = createEffect(
  { name: "labelled", input: S.string, output: S.string, rateLimit: false, cache: true },
  async ({ input }) => {
    if (Math.random() < 0.5) await new Promise((resolve) => setImmediate(resolve));
    return label(input);
  }
);
effects.set(labelled, cached("labelled", label));

// Fails for an input that only comes up in runs before earlier events are handled.
const agree = (input: string) => {
  const [left, right] = input.split(" ");
  if (left !== right) throw new Error("twins differ: " + left + " and " + right);
  return true;
};
const agreeing = createEffect(
  { name: "agreeing", input: S.string, output: S.boolean, rateLimit: false, cache: false },
  async ({ input }) => {
    if (Math.random() < 0.5) await new Promise((resolve) => setImmediate(resolve));
    return agree(input);
  }
);
effects.set(agreeing, agree);

const readOptions = {
  mode: "readWithSpeculativeInput",
  crossChain: false,
  input: S.number,
  output: S.number,
  timeout: { seconds: 10 },
  retry: {
    backoff: { initial: { milliseconds: 1 }, factor: 2, max: { milliseconds: 4 } },
    giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
  },
} as const;
const fourfold = (input: number) => input * 4;
const flaky = createEffect({ ...readOptions, name: "flaky", rateLimit: false, cache: true }, async ({ input }) => {
  if (Math.random() < 0.5) await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
  if (Math.random() < 0.4) throw new Error("try again");
  return fourfold(input);
});
const flakyOutput = cached("flaky", fourfold);
effects.set(flaky, flakyOutput);
const limited = createEffect(
  { ...readOptions, name: "limited", rateLimit: { calls: 3, per: 5 }, cache: false },
  async ({ input }) => {
    if (Math.random() < 0.2) throw new Error("try again");
    return input + 5;
  }
);
effects.set(limited, (input) => input + 5);
// Calls others, one of which may fail before the turn of the event.
const nested = createEffect(
  { ...readOptions, name: "nested", rateLimit: false, cache: true },
  async ({ input, context }) => {
    const [one, two] = await Promise.all([context.effect(flaky, input), context.effect(tripled, input % 7)]);
    const three = await context.effect(limited, one % 50);
    return one + two + three;
  }
);
effects.set(
  nested,
  cached("nested", (input) => flakyOutput(input) + triple(input % 7) + (fourfold(input) % 50) + 5)
);

const deliveryOptions = {
  mode: "durableDeliveryAfterCommit",
  crossChain: false,
  ordering: "unordered",
  rateLimit: false,
  timeout: { seconds: 10 },
  retry: { backoff: { initial: { milliseconds: 1 }, factor: 1, max: { milliseconds: 5 } }, giveUpAfter: "never" },
} as const;
const notify = createEffect(
  { ...deliveryOptions, name: "notify", input: { id: S.string, seen: S.number } },
  async () => {
    if (Math.random() < 0.1) throw new Error("try again");
  }
);
effects.set(notify, (input) => {
  shared.fuzzNotified.push(JSON.stringify([input.id, input.seen]));
});
const notifyRollback = createEffect(
  { ...deliveryOptions, name: "notifyRollback", input: { toBlock: S.number, leftOver: S.number, digest: S.number } },
  async () => {}
);

const ids = ["0", "a'b", "A,b", "ünïcode", "4", "5", '"6"', "7", "constructor", "x9"];
const texts = ["a", "ab", "b", "ba", "z", undefined];
const ratios = [0.1, -2.5, 1e21, 1e-7, 3, 0];
const kinds = ["ZETA", "ALPHA", "MID", undefined] as const;
const documents: any[] = [
  { a: 1, b: ["ü", null, 1.5] }, [], "text", 7, true, { nested: { deep: "'\\"" } }, { big: 1e21 },
];
const blobs = ["0x", "0x00ff", "0xdeadbeef"];
const operators = ["_eq", "_gt", "_lt", "_gte", "_lte", "_in"];

const hashOf = (start: number, text: string) => {
  let hash = start;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return hash;
};
const show = (row: any): string =>
  row === undefined
    ? "none"
    : [row.id, row.bucket, row.value, row.big, row.dec?.toString(), row.opt, row.list, row.next,
       row.at?.getTime(), row.ratio, row.kind, row.data && shared.fuzzText(row.data), row.bytes, row.flag,
       row.token, row.swaps, row.volume, row.balance, row.block, row.seen].join("|");
const digest = (rows: any[]) => hashOf(0, rows.map(show).sort().join("\\n"));
shared.fuzzDigest = digest;

// What handlers keep between events, new for every start of the indexer.
shared.fuzzKept = {};
// How often it started before.
shared.fuzzStarts = 0;
type Sum = { block: bigint; logIndex: number; sum: number };
const sums: Record<number, Sum> = {};

const handle = async (kind: string, event: any, context: any, pause: () => Promise<void>) => {
  const { index, a, b } = event.params as { index: bigint; a: bigint; b: bigint };
  let seed = Math.imul(Number(index), 2654435761) >>> 0;
  const random = (below: number) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return seed % below;
  };
  let seen = Number(index);
  const mix = (text: string) => {
    seen = hashOf(seen, text);
  };
  const see = (row: any) => mix(show(row));
  const resultId = event.chainId + "-" + event.block.number + "-" + event.logIndex;
  const kept = shared.fuzzKept;
  const start = shared.fuzzStarts;
  context.log.info(start + " " + resultId + " " + index + " starts");
  const seeAll = (rows: any[]) => {
    mix("#" + rows.length);
    [...rows].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1)).forEach(see);
  };
  const newRow = (id: string) => ({
    id,
    bucket: random(4),
    value: seen % 100000,
    big: BigInt(seen) * 10n ** 12n,
    dec: new BigDecimal(random(40)).div(4),
    opt: texts[random(texts.length)],
    list: Array.from({ length: random(3) }, () => random(5)),
    next: ids[random(ids.length)]!,
    at: new Date(random(1000) * 86400_123),
    ratio: ratios[random(ratios.length)]!,
    kind: kinds[random(kinds.length)],
    ${hasDocuments ? "data: documents[random(documents.length)]!," : ""}
    bytes: blobs[random(blobs.length)]!,
    flag: random(2) === 0,
  });
  const filterOn = (field: string) => {
    const value = () =>
      field === "bucket" ? random(4)
      : field === "value" ? random(100000) - 50000
      : field === "big" ? BigInt(random(100000) - 50000) * 10n ** 16n
      : field === "dec" ? new BigDecimal(random(40)).div(4)
      : field === "at" ? new Date(random(1000) * 86400_123)
      : field === "ratio" ? ratios[random(ratios.length)]
      : field === "flag" ? random(2) === 0
      : field === "bytes" ? blobs[random(blobs.length)]
      : texts[random(texts.length - 1)];
    const operator = operators[random(operators.length)]!;
    return { [operator]: operator === "_in" ? [value(), value()] : value() };
  };
  const where = () => {
    const fields = ["bucket", "bucket", "value", "big", "dec", "opt", "at", "ratio", "flag", "bytes"];
    const first = fields[random(fields.length)]!;
    const filter: any = { [first]: filterOn(first) };
    if (random(4) === 0) {
      const second = fields[random(fields.length)]!;
      filter[second] = filterOn(second);
    }
    return filter;
  };

  if (kind !== "Tally" && random(5) === 0) await pause();

  // After an effect failed in an early run, everything that run asks for rejects. The handler can't
  // tell that from a failure of its own call.
  let hasFailed = false;
  if (kind === "Step") {
    for (let operation = random(7); operation >= 0; operation--) {
      const id = ids[random(ids.length)]!;
      switch (random(25)) {
        case 0:
        case 1: {
          const row = await context.Row.get(id);
          see(row);
          if (row !== undefined) see(await context.Row.get(row.next));
          break;
        }
        case 2:
        case 3:
          context.Row.set(newRow(id));
          break;
        case 4:
          context.Row.deleteUnsafe(id);
          break;
        case 5: {
          const row = await context.Row.getOrCreate(newRow(id));
          see(row);
          break;
        }
        case 6: {
          const row = await context.Row.get(id);
          if (row !== undefined) context.Row.set({ ...row, bucket: random(4), value: row.value + 1 });
          break;
        }
        case 7:
        case 8:
          seeAll(await context.Row.getWhere(where()));
          break;
        case 9: {
          const [one, many, other] = await Promise.all([
            context.Row.get(id),
            context.Row.getWhere(where()),
            context.Row.get(ids[random(ids.length)]!),
          ]);
          see(one);
          seeAll(many);
          see(other);
          break;
        }
        case 10:
          mix(String(await context.effect([tripled, flaky, limited, nested][random(4)]!, Math.abs(seen) % 50)));
          break;
        case 11:
          try {
            mix(await context.effect(labelled, "k" + (Math.abs(seen) % 300)));
          } catch (error) {
            mix("refused");
            hasFailed = true;
          }
          break;
        case 12:
          if (random(3) === 0) await pause();
          ${readsIsPreload ? "else if (random(6) === 0 && context.isPreload) return;" : ""}
          break;
        case 14: {
          // Branches that change the same rows after a different number of waits.
          const branches = [0, 1, 2].map(() => ({
            path: Array.from({ length: random(4) }, () => ids[random(ids.length)]!),
            filter: random(3) === 0 ? where() : undefined,
          }));
          await Promise.all(
            branches.map(async ({ path, filter }) => {
              for (const step of path) see(await context.Row.get(step));
              if (filter !== undefined) seeAll(await context.Row.getWhere(filter));
              const row = await context.Row.get(id);
              if (row !== undefined) context.Row.set({ ...row, value: row.value + 1 });
            })
          );
          break;
        }
        case 15: {
          // Branches that go on without the context once their waits are over.
          const deeper = async (work: Promise<any>) => await work;
          const order: number[] = [];
          const paths = [0, 1, 2].map(() => Array.from({ length: 1 + random(2) }, () => ids[random(ids.length)]!));
          await Promise.all(
            paths.map(async (path, at) => {
              for (const step of path) await context.Row.get(step);
              order.push(at);
            })
          );
          const filters = [where(), where()];
          await Promise.all([
            ...filters.map((filter, at) => deeper(context.Row.getWhere(filter)).then(() => order.push(3 + at))),
            deeper(context.Row.get(id)).then(() => order.push(5)),
          ]);
          const inputs = [seen % 50, (seen + 1) % 50];
          await Promise.all(inputs.map((input, at) => context.effect(tripled, input).then(() => order.push(6 + at))));
          mix(order.join());
          break;
        }
        case 13:
          try {
            see(await context.Row.getOrThrow(id));
          } catch {
            mix("missing");
          }
          break;
        case 16: {
          // Branches that wait on timers of their own beside one that doesn't.
          const own = newRow("");
          const found = await Promise.all(
            [0, 1, 2].map(async (at) => {
              const other = ids[random(ids.length)]!;
              if (at < 2) await pause();
              const row = await context.Row.get(other);
              context.Row.set({ ...own, id: resultId + "-" + operation + "-" + at });
              return row;
            })
          );
          found.forEach(see);
          break;
        }
        case 17: {
          // Up to four rows, each named by the one before.
          let row = await context.Row.get(id);
          for (let level = 1 + random(3); level > 0 && row !== undefined; level--) {
            see(row);
            row = await context.Row.get(row.next);
          }
          see(row);
          if (row !== undefined) context.Row.set({ ...row, next: ids[Math.abs(seen) % ids.length]! });
          break;
        }
        case 18:
          // An id no other run asks for. So the run that counts has to wait, and the branches of what
          // came after would go on in the order of the answers.
          if (random(8) === 0) {
            see(await context.Row.get("new-" + crypto.randomUUID()));
            operation = 0;
          }
          break;
        case 19: {
          // The promise of whichever run of the events nearby asked first.
          const absent = "absent-" + index / 4n;
          see(await (kept[absent] ??= context.Row.get(absent)));
          break;
        }
        case 20:
          // Reads back what it wrote before a wait of its own.
          context.Row.set(newRow(id));
          await pause();
          see(await context.Row.get(id));
          break;
        case 21:
          // Goes on without the effect if that takes longer.
          await Promise.race([context.effect(tripled, seen % 50), pause()]);
          see(await context.Row.get(id));
          break;
        case 22: {
          // Keeps what an effect returned outside the handler. The docs say not to keep a promise
          // or a fallback value there, because it may come from a run that Envio aborted.
          const input = random(2) === 0 ? seen % 50 : Number(index % 50n);
          mix(String((kept["value-" + input] ??= await context.effect(tripled, input))));
          break;
        }
        case 23: {
          // The same with a function that asks for one thing after another.
          const input = random(2) === 0 ? seen % 50 : Number(index % 50n);
          const load = async () => {
            const row = await context.Row.get("absent-" + input);
            return show(row) + (await context.effect(tripled, input));
          };
          mix((kept["load-" + input] ??= await load()));
          break;
        }
        case 24: {
          // One run at a time.
          const before = kept.lock;
          let release = () => {};
          kept.lock = new Promise<void>((resolve) => (release = resolve));
          await before;
          try {
            see(await context.Row.get(id));
          } finally {
            release();
          }
          break;
        }
      }
    }
  } else if (kind === "Swap") {
    const pool = await context.Pool.get("pool-" + a);
    if (pool === undefined) {
      context.Pool.set({ id: "pool-" + a, token: 700 + Number(b % 7n), swaps: 0 });
    } else {
      const token = await context.Token.getOrCreate({ id: pool.token, swaps: 0, volume: 0n });
      const account = await context.Account.getOrCreate({
        id: pool.token + "-" + b,
        token: pool.token,
        balance: 0n,
      });
      see(pool);
      see(token);
      see(account);
      if (random(3) === 0) await pause();
      context.Pool.set({ ...pool, swaps: pool.swaps + 1 });
      context.Token.set({ ...token, swaps: token.swaps + 1, volume: token.volume + index });
      context.Account.set({ ...account, balance: account.balance + index });
    }
  } else if (kind === "Repoint") {
    const pool = await context.Pool.get("pool-" + a);
    if (pool !== undefined) context.Pool.set({ ...pool, token: 700 + Number(b % 7n) });
  } else if (kind === "Drop") {
    if (random(2) === 0) context.Pool.deleteUnsafe("pool-" + a);
    else {
      const accounts = await context.Account.getWhere({ token: { _eq: 700 + Number(a % 7n) } });
      seeAll(accounts);
      for (const account of accounts) context.Account.deleteUnsafe(account.id);
    }
  } else if (kind === "Pair") {
    const id = "twin-" + (a % 3n) + "-";
    const left = await context.Twin.get(id + "left");
    context.effect(notify, { id: resultId + "-left", seen: left?.value ?? 0 });
    if (random(2) === 0) await pause();
    const right = await context.Twin.get(id + "right");
    if (random(2) === 0) await context.effect(agreeing, left?.value + " " + right?.value);
    if (left?.value !== right?.value) {
      throw new Error("twins differ: " + left?.value + " and " + right?.value);
    }
    const value = (left?.value ?? 0) + 1;
    mix(String(value));
    context.Twin.set({ id: id + "left", value });
    if (random(2) === 0) await pause();
    context.Twin.set({ id: id + "right", value });
  } else if (kind === "Sum") {
${readsIsPreload
      ? `    // Past the guard a variable outside the handler is as handling in order leaves it.
    if (context.isPreload) return;
    const block = index - BigInt(event.logIndex / 2);
    const last = sums[event.chainId];
    const isFirst = last === undefined || last.block !== block || last.logIndex >= event.logIndex;
    const sum = (isFirst ? 0 : last.sum) + Number(a);
    sums[event.chainId] = { block, logIndex: event.logIndex, sum };
    mix(String(sum));`
      : ""}
    const row = await context.Row.get(ids[random(ids.length)]!);
    see(row);
    if (random(2) === 0) await pause();
    context.Row.set(newRow(ids[random(ids.length)]!));
  }
  if (kind === "Tally") {
    // Only waits for rows, which add up what every earlier event did to them.
    for (const id of [Number(index % 7n), 10 + Number((a - 1000n) * 9n + (b - 5000n))]) {
      const token = await context.Token.getOrCreate({ id, swaps: 0, volume: 0n });
      see(token);
      context.Token.set({ id, swaps: token.swaps + 1, volume: (token.volume * 31n + index) % 1_000_003n });
    }
    // Rows that move from one filter's matches to another's, most of them unread.
    if (random(4) === 0) seeAll(await context.Account.getWhere({ token: { _eq: random(5) } }));
    if (random(60) === 0) seeAll(await context.Account.getWhere({ balance: { _gt: index - 40n } }));
    if (random(2) === 0) context.Account.set({ id: "tally-" + a + "-" + b, token: random(5), balance: index });
    else if (random(9) === 0) context.Account.deleteUnsafe("tally-" + a + "-" + b);
  }
  if (kind === "Race") {
    // A row at hand comes before the event loop turns, and one that is waited for after. All rows
    // are asked for at once, so the run that counts has them at hand.
    const order: number[] = [];
    await Promise.all([
      new Promise<void>((resolve) => setImmediate(resolve)).then(() => order.push(9)),
      ...[0, 1, 2].map((at) => context.Row.get(ids[random(ids.length)]!).then(() => order.push(at))),
    ]);
    mix(order.join());
  }
  context.log.info(start + " " + resultId + " " + index + " saw " + seen);
  if (random(3) === 0) context.effect(notify, { id: resultId, seen });
  context.Result.set({ id: resultId, block: event.block.number, seen });
};
shared.fuzzHandle = handle;

const pause = () => {
  const how = Math.random();
  if (how < 0.3) return new Promise<void>((resolve) => setImmediate(resolve));
  return new Promise<void>((resolve) => setTimeout(resolve, Math.random() * 6));
};

indexer.onEvent({ contract: "Fuzz", event: "Step" }, ({ event, context }) => handle("Step", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Swap" }, ({ event, context }) => handle("Swap", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Repoint" }, ({ event, context }) => handle("Repoint", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Drop" }, ({ event, context }) => handle("Drop", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Pair" }, ({ event, context }) => handle("Pair", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Sum" }, ({ event, context }) => handle("Sum", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Race" }, ({ event, context }) => handle("Race", event, context, pause));
indexer.onEvent({ contract: "Fuzz", event: "Tally" }, ({ event, context }) => handle("Tally", event, context, pause));

// The handlers for blocks and transactions, and for a contract that another event registers right
// before its first event.
const about = (chainId: number, block: number, place: string, index: bigint) => ({
  chainId,
  block: { number: block },
  logIndex: place,
  params: { index, a: 1000n + (index % 12n), b: 5000n + (index % 9n) },
});
shared.fuzzBlockEvent = (chainId: number, block: number) =>
  (block - 1) % 3 === 0 ? about(chainId, block, "block", BigInt(chainId * 1000 + block)) : undefined;
shared.fuzzTransactionEvent = (chainId: number, block: number, index: bigint) =>
  index % 4n === 0n ? about(chainId, block, "transaction" + index, index + 10n ** 9n) : undefined;
indexer.onBlock({ name: "tick", where: () => ({ block: { number: { _every: 3 } } }) }, ({ block, context }) =>
  handle("Swap", shared.fuzzBlockEvent(context.chain.id, block.number), context, pause)
);
indexer.onTransaction(
  {
    name: "picked",
    where: () => ({ transaction: { to: ["${pickedAddress}"], status: [0, 1] } }),
    fields: { transaction: ["hash"] },
  },
  ({ transaction, context }) =>
    handle(
      "Step",
      shared.fuzzTransactionEvent(context.chain.id, transaction.block.number, BigInt(transaction.hash)),
      context,
      pause
    )
);
const childOf = (a: bigint) => \`0x\${(0xc000n + a).toString(16).padStart(40, "0")}\` as const;
indexer.contractRegister({ contract: "Fuzz", event: "Spawn" }, async ({ event, context }) => {
  if (Math.random() < 0.3) await pause();
  context.chain.Child.add(childOf(event.params.a));
});
indexer.onEvent({ contract: "Fuzz", event: "Spawn" }, ({ event, context }) => handle("Step", event, context, pause));
indexer.onEvent({ contract: "Child", event: "Hatch" }, ({ event, context }) => handle("Swap", event, context, pause));

// Reads all rows, to compare them with what the blocks that remain give.
indexer.onRollback(async ({ rollback, context }) => {
  const toBlock = rollback.progressBlockAfter.number;
  if (Math.random() < 0.3) await pause();
  const ownId = context.chain.id + "-";
  const removed = await context.Result.getWhere({ block: { _gt: toBlock } });
  if (Math.random() < 0.3) await pause();
  const [rows, results, tokens, accounts] = await Promise.all([
    context.Row.getWhere({ bucket: { _gte: 0 } }),
    context.Result.getWhere({ block: { _gte: 0 } }),
    Promise.all([700, 701, 702, 703, 704, 705, 706].map((id) => context.Token.get(id))),
    context.Account.getWhere({ token: { _gte: 0 } }),
  ]);
  context.effect(notifyRollback, {
    toBlock,
    leftOver: removed.filter(({ id }) => id.startsWith(ownId)).length,
    digest: digest([...rows, ...results, ...tokens.filter((token) => token !== undefined), ...accounts]),
  });
});
`

// The same handlers without effects and `onRollback`.
// Their source must not name any of these. Without filters, runs in order last longer.
let handlersOfRows = (~readsByFilter) => {
  let source = handlersWith(~readsIsPreload=false)
  let between = (from, to) =>
    source->String.slice(~start=source->String.indexOf(from), ~end=source->String.indexOf(to))
  `
import { indexer, BigDecimal } from "envio";

const shared = globalThis as any;
const tripled = (input: number) => input * 3;
const [flaky, limited, nested] = [tripled, tripled, tripled];
const labelled = (input: string) => {
  if (input.length % 3 === 0) throw new Error("refused " + input);
  return "<" + input + ">";
};
const agreeing = (input: string) => {
  const [left, right] = input.split(" ");
  if (left !== right) throw new Error("twins differ: " + left + " and " + right);
  return true;
};
const notify = (_: { id: string; seen: number }) => {};
const compute = async <I, O>(of: (input: I) => O, input: I) => of(input);
const noRows = async (_: any): Promise<any[]> => [];
` ++
  between("const ids = ", "// The handlers for blocks and")
  ->String.replaceAll("context.effect(", "compute(")
  ->(source =>
    readsByFilter ? source : source->String.replaceRegExp(/context\.\w+\.getWhere\(/g, "noRows("))
  ->String.replaceRegExp(/^ *\/\/.*\n/gm, "")
}

// Without `onRollback` alone.
let handlersOfEffects = () => {
  let source = handlersWith(~readsIsPreload=false)
  source
  ->String.slice(~start=0, ~end=source->String.indexOf("// The handlers for blocks and"))
  ->String.replaceRegExp(/^ *\/\/.*\n/gm, "")
}

type handlers = Any | ReadIsPreload | HideIsPreload | ReadRowsById | ReadRows | CallEffects
// Whether there are handlers for blocks, transactions and registered contracts too.
let handleAll = handlers =>
  switch handlers {
  | Any | ReadIsPreload | HideIsPreload => true
  | ReadRowsById | ReadRows | CallEffects => false
  }

let sourceOf = handlers =>
  switch handlers {
  | Any => handlersWith(~readsIsPreload=false)
  | ReadIsPreload => handlersWith(~readsIsPreload=true)
  // A package that the handlers import may read it like this, where no check of the source finds
  // it.
  | HideIsPreload =>
    handlersWith(~readsIsPreload=true)->String.replaceAll(
      "context.isPreload",
      `context[("isPre" + "load") as "isPreload"]`,
    )
  | ReadRowsById => handlersOfRows(~readsByFilter=false)
  | ReadRows => handlersOfRows(~readsByFilter=true)
  | CallEffects => handlersOfEffects()
  }

// Three chains that the real RPC source reads. No other file uses these ports, which config.yaml
// has to name before any hook runs.
let chainIds = [1, 10, 137]
let basePort = 18840
let portOf = chainId => basePort + chainId
// Between the indexer and Postgres, for rows to be answered late.
let proxyPort = basePort + 5
let contractAddress = "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
let eventKinds = ["Step", "Swap", "Repoint", "Drop", "Pair", "Sum", "Race", "Tally", "Spawn"]
let selectorOf =
  [...eventKinds, "Hatch"]
  ->Array.map(kind => (kind, toEventSelector(`event ${kind}(uint256, uint256, uint256)`)))
  ->Dict.fromArray
let entityNames = ["Row", "Pool", "Token", "Account", "Twin", "Result"]

let makeScenario = (~fullBatchSize, ~maxReorgDepth, ~perChain, ~handlers) =>
  Scenario.make(
    ~schema,
    ~handlers=sourceOf(handlers),
    ~configYaml=`
name: handler-runs-fuzz
rollback_on_reorg: true
full_batch_size: ${fullBatchSize->Int.toString}${perChain
        ? "\ndisable_default_cross_chain: true"
        : ""}
contracts:
  - name: Fuzz
    events:
${eventKinds
      ->Array.map(event => `      - event: ${event}(uint256 index, uint256 a, uint256 b)`)
      ->Array.join("\n")}
  - name: Child
    events:
      - event: Hatch(uint256 index, uint256 a, uint256 b)
chains:
${chainIds
      ->Array.map(id =>
        `  - id: ${id->Int.toString}
    rpc:
      url: http://127.0.0.1:${portOf(id)->Int.toString}
      for: sync
      polling_interval: 5
    start_block: 1
    max_reorg_depth: ${maxReorgDepth->Int.toString}
    contracts:
      - name: Fuzz
        address: "${contractAddress}"
      - name: Child`
      )
      ->Array.join("\n")}
`,
  )

type event = {kind: string, logIndex: int, index: bigint, a: bigint, b: bigint}
type block = {hash: string, events: array<event>}
type chain = {chainId: int, mutable blocks: array<block>, mutable head: int}
type checkpoint = {id: bigint, chainId: int, blockNumber: int}

type modelled = {
  // The rows that are left, by entity. Their keys have the chain if chains keep their rows apart.
  rows: dict<array<JSON.t>>,
  history: dict<array<JSON.t>>,
  // The deliveries made, each as its id and what the handler had seen.
  deliveries: array<string>,
  // Stands for the rows `onRollback` reads.
  digest: int,
  // What the handlers logged.
  lines: array<string>,
  // By effect, the outputs of the inputs it was called with, by the input's JSON.
  outputs: dict<dict<JSON.t>>,
}

// What the node of each chain answers right now.
let served: dict<chain> = Dict.make()
let answerRpc: (
  ~chain: option<chain>,
  ~method: string,
  ~params: JSON.t,
  ~selectorOf: dict<string>,
  ~address: string,
  ~pickedAddress: string,
) => JSON.t = %raw(`(chain, method, params, selectorOf, address, pickedAddress) => {
  const hex = (n) => "0x" + BigInt(n).toString(16);
  const word = (n) => BigInt(n).toString(16).padStart(64, "0");
  if (method === "eth_chainId") return hex(chain?.chainId ?? 1);
  // Between two runs a chain is empty.
  if (chain === undefined) return method === "eth_getLogs" ? [] : method === "eth_blockNumber" ? "0x0" : null;
  const same = (x, y) => x.toLowerCase() === y.toLowerCase();
  const matches = (wanted, actual) =>
    wanted == null || (Array.isArray(wanted) ? wanted.some((w) => same(w, actual)) : same(wanted, actual));
  switch (method) {
    case "eth_blockNumber":
      return hex(chain.head);
    case "eth_getBlockByNumber": {
      const number = params[0] === "latest" ? chain.head : Number(params[0]);
      if (number > chain.head) return null;
      return {
        number: hex(number),
        timestamp: hex(number),
        hash: chain.blocks[number].hash,
        parentHash: number === 0 ? "0x" + word(0) : chain.blocks[number - 1].hash,
        logsBloom: "0x" + "f".repeat(512),
        transactions: chain.blocks[number].events.map(({ logIndex, index }) => ({
          hash: "0x" + word(index),
          transactionIndex: hex(logIndex),
          blockNumber: hex(number),
          blockHash: chain.blocks[number].hash,
          from: address,
          to: index % 4n === 0n ? pickedAddress : address,
        })),
      };
    }
    case "eth_getLogs": {
      const [filter] = params;
      const logs = [];
      chain.blocks.forEach((block, number) => {
        const isAsked = filter.blockHash
          ? same(filter.blockHash, block.hash)
          : number >= Number(filter.fromBlock) && number <= Number(filter.toBlock);
        if (!isAsked || number > chain.head) return;
        for (const { kind, logIndex, index, a, b } of block.events) {
          const emitter = kind === "Hatch" ? "0x" + (0xc000n + a).toString(16).padStart(40, "0") : address;
          if (!matches(filter.address, emitter) || !matches(filter.topics?.[0], selectorOf[kind])) continue;
          logs.push({
            address: emitter,
            topics: [selectorOf[kind]],
            data: "0x" + word(index) + word(a) + word(b),
            blockNumber: hex(number),
            blockHash: block.hash,
            transactionHash: "0x" + word(index),
            transactionIndex: hex(logIndex),
            logIndex: hex(logIndex),
            removed: false,
          });
        }
      });
      return logs;
    }
    default:
      throw new Error("Unexpected RPC method " + method);
  }
}`)

// Applies the events one after another to plain maps, with the very function
// the handlers run.
let applyInOrder: (
  ~checkpoints: array<checkpoint>,
  ~eventsOf: (int, int) => array<event>,
  ~perChain: bool,
  ~handlesAll: bool,
  ~entityNames: array<string>,
) => promise<modelled> = %raw(`async (checkpoints, eventsOf, perChain, handlesAll, entityNames) => {
  const { fuzzHandle, fuzzEffects } = globalThis;
  const text = globalThis.fuzzText;
  const tables = {};
  const history = {};
  globalThis.fuzzNotified = [];
  globalThis.fuzzCached = {};
  globalThis.fuzzKept = {};
  const lines = [];
  for (const name of entityNames) { tables[name] = new Map(); history[name] = []; }
  const compare = (x, y) =>
    typeof x === "object" && x !== null && typeof x.comparedTo === "function"
      ? x.comparedTo(y)
      : x < y ? -1 : x > y ? 1 : 0;
  const matches = (row, filter) =>
    Object.entries(filter).every(([field, operations]) =>
      Object.entries(operations).every(([operator, value]) => {
        const actual = row[field];
        if (operator === "_in") return actual != null && value.some((v) => compare(actual, v) === 0);
        if (actual == null) return false;
        const order = compare(actual, value);
        switch (operator) {
          case "_eq": return order === 0;
          case "_gt": return order > 0;
          case "_lt": return order < 0;
          case "_gte": return order >= 0;
          case "_lte": return order <= 0;
        }
      })
    );
  for (const { id: checkpointId, chainId, blockNumber } of checkpoints) {
    const touched = {};
    for (const name of entityNames) touched[name] = new Map();
    const context = {
      isPreload: false,
      log: { info: (line) => lines.push(line) },
      effect: async (effect, input) => fuzzEffects.get(effect)(input),
    };
    for (const name of entityNames) {
      const table = tables[name];
      const keyOf = (id) => (perChain ? chainId + ":" : "") + id;
      const own = perChain ? (key) => key.startsWith(chainId + ":") : () => true;
      const set = (row) => {
        const stored = perChain ? { ...row, chain: chainId } : row;
        table.set(keyOf(row.id), stored);
        touched[name].set(keyOf(row.id), { set: stored });
      };
      const get = async (id) => table.get(keyOf(id));
      context[name] = {
        get,
        getOrThrow: async (id) => {
          const row = await get(id);
          if (row === undefined) throw new Error("missing");
          return row;
        },
        getOrCreate: async (row) => {
          const found = await get(row.id);
          if (found !== undefined) return found;
          set(row);
          return row;
        },
        getWhere: async (filter) =>
          [...table].filter(([key, row]) => own(key) && matches(row, filter)).map(([, row]) => row),
        set,
        deleteUnsafe: (id) => {
          table.delete(keyOf(id));
          touched[name].set(keyOf(id), { deleted: id });
        },
      };
    }
    const run = (kind, event) => event && fuzzHandle(kind, event, context, async () => {});
    for (const { kind, logIndex, index, a, b } of eventsOf(chainId, blockNumber)) {
      if (handlesAll) await run("Step", globalThis.fuzzTransactionEvent(chainId, blockNumber, index));
      await run(kind === "Spawn" ? "Step" : kind === "Hatch" ? "Swap" : kind, {
        chainId,
        logIndex,
        block: { number: blockNumber },
        params: { index, a, b },
      });
    }
    if (handlesAll) await run("Swap", globalThis.fuzzBlockEvent(chainId, blockNumber));
    for (const name of entityNames)
      for (const change of touched[name].values())
        history[name].push(text({ checkpointId, ...change }));
  }
  return {
    rows: Object.fromEntries(entityNames.map((name) => [name, [...tables[name].values()].map(text).sort()])),
    history: Object.fromEntries(entityNames.map((name) => [name, history[name].sort()])),
    deliveries: globalThis.fuzzNotified.sort(),
    digest: globalThis.fuzzDigest(["Row", "Result", "Token", "Account"].flatMap((name) => [...tables[name].values()])),
    lines,
    outputs: globalThis.fuzzCached,
  };
}`)

// One spelling of a row, wherever it came from.
let installText: string => unit = %raw(`(chainField) => {
  const plain = (value) =>
    value === null || value === undefined ? undefined
    : typeof value === "bigint" ? value.toString() + "n"
    : Array.isArray(value) ? value.map(plain)
    : value instanceof Date ? "at " + value.getTime()
    : typeof value === "object" && typeof value.comparedTo === "function" ? value.toFixed() + "d"
    : typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .map(([key, v]) => [key === chainField ? "chain" : key, plain(v)])
            .filter(([, v]) => v !== undefined)
            .sort(([x], [y]) => (x < y ? -1 : 1)))
    : value;
  globalThis.fuzzText = (value) => JSON.stringify(plain(value));
}`)
let text: 'a => JSON.t = %raw(`(value) => globalThis.fuzzText(value)`)
let sorted: array<JSON.t> => array<JSON.t> = %raw(`(rows) => rows.sort()`)

// The lines of a chain's events, each without the start of the indexer it is of. What an earlier
// start still prints once another did is left out: its process would be gone.
let linesOfChain: (array<string>, int) => array<string> = %raw(`(lines, chainId) => {
  let latest = 0;
  const own = [];
  for (const line of lines) {
    const [start] = line.split(" ", 1);
    if (Number(start) < latest) continue;
    latest = Number(start);
    const text = line.slice(start.length + 1);
    if (text.startsWith(chainId + "-")) own.push(text);
  }
  return own;
}`)
// The last of each line that an event logs every time it is handled, for the events in `among`.
let lastOfEach: (array<string>, ~among: array<string>) => array<string> = %raw(`(lines, among) => {
  const keyOf = (line) => line.split(" ").slice(0, 3).join(" ");
  const wanted = new Set(among.map(keyOf));
  const last = new Map();
  for (const line of lines) {
    const key = keyOf(line);
    if (!wanted.has(key)) continue;
    last.delete(key);
    last.set(key, line);
  }
  return [...last.values()];
}`)
let differenceAt: (array<string>, array<string>) => int = %raw(`(these, those) => {
  const at = these.findIndex((line, index) => line !== those[index]);
  return at === -1 ? these.length : at;
}`)

let cachedEffects = ["labelled", "flaky", "nested"]
// The stored outputs of all chains and across chains, by the JSON of the input.
let storedOutputs = async (indexer: IndexerRunner.t, ~effect) => {
  let outputs = Dict.make()
  let scopes = [
    Internal.CrossChain,
    ...chainIds->Array.map(chainId => Internal.Chain(chainId->ChainId.fromInt)),
  ]
  for at in 0 to scopes->Array.length - 1 {
    switch await indexer.queryEffectCache(
      {"name": effect}->(Utils.magic: {"name": string} => Envio.effect<unknown, unknown>),
      ~scope=scopes->Array.getUnsafe(at),
    ) {
    | rows => rows->Array.forEach(row => outputs->Dict.set(row["id"], row["output"]))
    // Without outputs there is no table.
    | exception _ => ()
    }
  }
  outputs
}

// A stopped process takes the promises its handlers kept with it.
let forgetKept: unit => unit = %raw(`() => {
  globalThis.fuzzKept = {};
  globalThis.fuzzStarts++;
}`)

type notified = {id: string, seen: int}
type rolledBack = {toBlock: int, leftOver: int, digest: int}
@val external parseInput: string => 'input = "JSON.parse"

type stats = {
  mutable events: int,
  mutable reorgs: int,
  mutable restarts: int,
  mutable deliveries: int,
  mutable rollbacksSeen: int,
}

external toUnknown: 'a => unknown = "%identity"

// What the blocks hold: events of every kind, or many that only add to rows they read. Those
// run in order for long, and past where JavaScript lets go of its rows.
type events = Mixed | Tallies
let runSeed = async (
  ~seed,
  ~t: Vitest.testContext,
  ~name,
  ~scenario,
  ~maxReorgDepth,
  ~perChain,
  ~handlesAll,
  ~isUndisturbed,
  ~events,
  ~stats,
  ~proxy: PostgresOutage.t,
) => {
  // Most seeds have too few events for a handler to be left for its turn otherwise.
  RunState.eventsToLeaveForTheirTurn := (mod(seed, 2) === 0 ? 8 : 256)
  let random = makeRandom(seed)
  let below = count => (random() *. count->Int.toFloat)->Float.toInt
  let chance = probability => random() < probability
  // Real time: the point is how storage, handlers and the source interleave.
  let inMemoryObjectsTarget =
    [None, Some(0), Some(0), Some(1), Some(60), Some(400)][below(6)]->Option.flatMap(target =>
      target
    )
  let inMemoryObjectsTarget = switch events {
  | Mixed => inMemoryObjectsTarget
  | Tallies => Some([60, 150, 400][below(3)]->Option.getOr(60))
  }
  let superviseRun = chance(0.3)
  let slowsStorage = chance(0.5)
  let slowsAnswers = chance(0.5)
  let holdsReads = chance(0.5)
  let eventsPerBlock = [2, 6, 15, 60][below(4)]->Option.getOr(2)
  let kinds = switch below(5) {
  | 0 => ["Step", "Step", "Race"]
  | 1 => ["Swap", "Swap", "Swap", "Swap", "Swap", "Repoint", "Drop"]
  | 2 => ["Sum", "Sum", "Step", "Race"]
  | _ => ["Step", "Step", "Swap", "Swap", "Swap", "Pair", "Pair", "Repoint", "Drop", "Sum", "Race"]
  }
  let (eventsPerBlock, kinds) = switch events {
  | Mixed => (eventsPerBlock, kinds)
  | Tallies => (300, ["Tally"])
  }
  let kinds = handlesAll ? [...kinds, "Spawn"] : kinds
  let finalHead = 20 + below(30)
  let nextIndex = ref(0)
  let forks = ref(0)
  let makeBlock = blockNumber => {
    hash: ServedEvmChain.uintTopic(
      BigInt.fromInt(blockNumber) + BigInt.fromInt(forks.contents) * 1_000_000n,
    ),
    events: Array.fromInitializer(~length=chance(0.3) ? 0 : below(eventsPerBlock) + 1, place => {
      let makeEvent = (~kind, ~logIndex, ~a) => {
        nextIndex := nextIndex.contents + 1
        {
          kind,
          logIndex,
          index: (seed * 100_000 + nextIndex.contents)->BigInt.fromInt,
          a,
          b: (5000 + below(9))->BigInt.fromInt,
        }
      }
      let kind = kinds[below(kinds->Array.length)]->Option.getOrThrow
      let event = makeEvent(~kind, ~logIndex=2 * place, ~a=(1000 + below(12))->BigInt.fromInt)
      kind === "Spawn"
        ? [event, makeEvent(~kind="Hatch", ~logIndex=2 * place + 1, ~a=event.a)]
        : [event]
    })->Array.flat,
  }
  let chains = chainIds->Array.map(chainId => {
    chainId,
    blocks: Array.fromInitializer(~length=finalHead + 1, makeBlock),
    head: 1 + below(finalHead - 1),
  })
  // The blocks of each chain on every fork so far.
  let forksOf = chains->Array.map(({blocks}) => [blocks])
  let hasEverReorged = ref(false)
  let hasEverRestarted = ref(false)
  let actions = []
  let note = action => actions->Array.push(action)->ignore

  let check = async (~indexer: IndexerRunner.t) => {
    let checkpoints = (await indexer.queryCheckpoints())->Array.map((row): checkpoint => {
      id: row.id,
      chainId: row.chainId->ChainId.toString->Int.fromString->Option.getOrThrow,
      blockNumber: row.blockNumber,
    })
    let eventsOf = (chainId, blockNumber) =>
      switch chains->Array.find(chain => chain.chainId === chainId) {
      | Some({blocks}) => (blocks->Array.getUnsafe(blockNumber)).events
      | None => []
      }
    // Chains that keep their rows apart can be applied one after another, which
    // needs no checkpoint; pruning leaves few of them.
    let isPruned = maxReorgDepth < finalHead
    let checkpoints = isPruned
      ? chains->Array.flatMap(({chainId, blocks}) =>
          blocks->Array.mapWithIndex((_, blockNumber) => {
            id: 0n,
            chainId,
            blockNumber,
          })
        )
      : checkpoints->Array.toSorted((x, y) => x.id < y.id ? -1. : x.id > y.id ? 1. : 0.)
    let processed =
      checkpoints->Array.filterMap(({chainId, blockNumber}) =>
        eventsOf(chainId, blockNumber)->Array.length > 0
          ? Some(`${chainId->Int.toString}:${blockNumber->Int.toString}`)
          : None
      )
    let expectedProcessed = chains->Array.flatMap(({chainId, blocks}) =>
      blocks
      ->Array.mapWithIndex(({events}, blockNumber) =>
        events->Array.length > 0 && blockNumber > 0
          ? Some(`${chainId->Int.toString}:${blockNumber->Int.toString}`)
          : None
      )
      ->Array.filterMap(key => key)
    )
    let checkpoints = checkpoints->Array.filter(({blockNumber}) => blockNumber > 0)
    // ClickHouse also keeps what a rollback took back, and the rows that undid it. They tell by
    // their checkpoint, whose id is one of a chain's own where chains keep their rows apart.
    let keepsReverted = IndexerRunner.selectedBackend === #clickhouse && hasEverReorged.contents
    let isHistoryComparable = !isPruned && !(keepsReverted && perChain)
    let checkpointsLeft = checkpoints->Array.map(({id}) => id)->Utils.Set.fromArray
    let expected = await applyInOrder(~checkpoints, ~eventsOf, ~perChain, ~handlesAll, ~entityNames)
    let actualRows = Dict.make()
    let actualHistory = Dict.make()
    for i in 0 to entityNames->Array.length - 1 {
      let entity = entityNames->Array.getUnsafe(i)
      actualRows->Dict.set(entity, (await indexer.query(entity))->Array.map(text)->sorted)
      if isHistoryComparable {
        actualHistory->Dict.set(
          entity,
          (await indexer.queryHistory(entity))
          ->Array.filter(row =>
            !keepsReverted || checkpointsLeft->Utils.Set.has(row->HistoryRow.getCheckpointId)
          )
          ->Array.map(row =>
            switch row {
            | HistoryRow.Set({entity, checkpointId}) =>
              {"checkpointId": checkpointId, "set": entity}->text
            | Delete({entityId, checkpointId}) =>
              {"checkpointId": checkpointId, "deleted": entityId}->text
            }
          )
          ->sorted,
        )
      } else {
        actualHistory->Dict.set(entity, expected.history->Dict.getUnsafe(entity))
      }
    }
    // Only what differs, by entity: whole tables bury the row that does.
    let missingFrom = (these, those) => {
      let those = those->Utils.Set.fromArray
      these->Array.filter(row => !(those->Utils.Set.has(row)))
    }
    let differences = Dict.make()
    let compareRows = (what, expected, actual) =>
      if expected != actual {
        differences->Dict.set(
          what,
          {
            "missing": missingFrom(expected, actual)->Array.slice(~start=0, ~end=8),
            "unexpected": missingFrom(actual, expected)->Array.slice(~start=0, ~end=8),
          },
        )
      }
    // One of a block since removed may have been sent before that. No checkpoint id of a
    // chain is used twice, so where history is whole those of the blocks left are told apart.
    let deliveries = await indexer.queryDeliveries()
    let sentFor = isLeft =>
      deliveries
      ->Array.filter(({isRollbackBoundary, status, chainId, checkpointId}) =>
        !isRollbackBoundary && status === "succeeded" && isLeft(chainId, checkpointId)
      )
      ->Array.map(({input}) => {
        let {id, seen}: notified = input->parseInput
        JSON.Array([id->JSON.Encode.string, seen->JSON.Encode.int])->JSON.stringify->JSON.String
      })
      ->sorted
    let called = expected.deliveries->Array.map(key => JSON.String(key))
    if isPruned {
      compareRows("deliveries", missingFrom(called, sentFor((_, _) => true)), [])
    } else {
      let keyOf = (chainId, id) => `${chainId->Int.toString}:${id->Int.toString}`
      let left =
        checkpoints
        ->Array.map(({chainId, id}) => keyOf(chainId, id->BigInt.toInt))
        ->Utils.Set.fromArray
      compareRows(
        "deliveries",
        called,
        sentFor((chainId, id) => left->Utils.Set.has(keyOf(chainId, id))),
      )
    }
    stats.deliveries = stats.deliveries + deliveries->Array.length
    // Of a chain that shares no rows, what a rollback left is what the blocks up to there hold.
    // A later fork may have replaced them since.
    let rollbacks = deliveries->Array.filter(({isRollbackBoundary}) => isRollbackBoundary)
    stats.rollbacksSeen = stats.rollbacksSeen + rollbacks->Array.length
    for at in 0 to rollbacks->Array.length - 1 {
      let {chainId, input} = rollbacks->Array.getUnsafe(at)
      let {toBlock, leftOver, digest}: rolledBack = input->parseInput
      let forks = perChain ? forksOf->Array.getUnsafe(chainIds->Array.indexOf(chainId)) : []
      let digests = []
      for fork in 0 to forks->Array.length - 1 {
        let blocks = forks->Array.getUnsafe(fork)
        let left = await applyInOrder(
          ~checkpoints=Array.fromInitializer(~length=toBlock, index => {
            id: 0n,
            chainId,
            blockNumber: index + 1,
          }),
          ~eventsOf=(_, blockNumber) => (blocks->Array.getUnsafe(blockNumber)).events,
          ~perChain,
          ~handlesAll,
          ~entityNames,
        )
        digests->Array.push(left.digest)->ignore
      }
      if leftOver > 0 || (perChain && !(digests->Array.includes(digest))) {
        differences->Dict.set(
          `onRollback of chain ${chainId->Int.toString} to block ${toBlock->Int.toString}`,
          {"missing": [], "unexpected": [input->JSON.String]},
        )
      }
    }
    // An event is handled again after a reorg took back its block, or where it wasn't stored
    // before the indexer stopped. The last time is the one that counts.
    let isHandledOnce = !hasEverReorged.contents && !hasEverRestarted.contents
    let logged = indexer->IndexerRunner.handlerMessages
    chainIds->Array.forEach(chainId => {
      let expected = expected.lines->linesOfChain(chainId)
      let actual = logged->linesOfChain(chainId)
      let actual = isHandledOnce ? actual : actual->lastOfEach(~among=expected)
      if expected != actual {
        let at = differenceAt(expected, actual)
        let near = lines =>
          lines
          ->Array.slice(~start=Math.Int.max(0, at - 2), ~end=at + 6)
          ->Array.map(JSON.Encode.string)
        differences->Dict.set(
          `lines of chain ${chainId->Int.toString} from ${at->Int.toString} on`,
          {"missing": near(expected), "unexpected": near(actual)},
        )
      }
    })
    for at in 0 to cachedEffects->Array.length - 1 {
      let effect = cachedEffects->Array.getUnsafe(at)
      let called = expected.outputs->Dict.get(effect)->Option.getOr(Dict.make())->Dict.toArray
      let stored = (await indexer->storedOutputs(~effect))->Dict.toArray
      let texts = outputs =>
        outputs
        ->Array.map(((input, output)) => JSON.String(`${input} gives ${output->JSON.stringify}`))
        ->sorted
      let (called, stored) = (called->texts, stored->texts)
      // Outputs outlive the events that asked for them.
      let what = `outputs of ${effect}`
      isHandledOnce
        ? compareRows(what, called, stored)
        : compareRows(what, missingFrom(called, stored), [])
    }
    let asJson = keys => keys->Array.toSorted(String.compare)->Array.map(key => JSON.String(key))
    if !isPruned {
      compareRows("processed blocks", expectedProcessed->asJson, processed->asJson)
    }
    entityNames->Array.forEach(entity => {
      compareRows(entity, expected.rows->Dict.getUnsafe(entity), actualRows->Dict.getUnsafe(entity))
      compareRows(
        `${entity} history`,
        expected.history->Dict.getUnsafe(entity),
        actualHistory->Dict.getUnsafe(entity),
      )
    })
    t.expect(
      differences,
      ~message=`seed ${seed->Int.toString} of ${name}: ${actions->Array.join(" ")}\n${differences
        ->JSON.stringifyAny(~space=1)
        ->Option.getOr("")}`,
    ).toEqual(Dict.make())
  }

  chains->Array.forEach(chain => served->Dict.set(chain.chainId->Int.toString, chain))
  await scenario->Scenario.run(
    ~yamlSources=true,
    // Real time: the handlers wait on real timers, and the run has to go on
    // fetching, writing and reorging while they do.
    ~virtualTime=false,
    ~inMemoryObjectsTarget?,
    ~superviseRun,
    ~postgresPort=proxyPort,
    ~interceptStorage=async call =>
      if slowsStorage && call.phase === #start && Math.random() < 0.4 {
        await takeUpTo20Millis()
      },
    async (~indexer, ~source as _) => {
      let running = ref(indexer)
      let progress = async () =>
        (await running.contents.queryChains())->Array.map(chain => chain.progressBlock)
      // A slow store outlasts the turns `waitUntilIdle` gives it.
      let rec waitUntilIdle = async (~attempts=20) =>
        switch await running.contents.waitUntilIdle() {
        | () => ()
        | exception _ if attempts > 0 => await waitUntilIdle(~attempts=attempts - 1)
        }
      // The chains stored up to their heads, on the forks they have now.
      let settle = async () => {
        await Scenario.waitUntilAsync(async () => {
          let reached = await progress()
          chains->Array.everyWithIndex((chain, index) => reached[index] === Some(chain.head)) &&
            !running.contents.isResolvingReorg()
        }, ~message=`the chains to reach their heads, seed ${seed->Int.toString} of ${name}: ${actions->Array.join(
            " ",
          )}`, ~timeoutMs=180_000.)
        await waitUntilIdle()
      }
      let slowAnswers = () =>
        if slowsAnswers {
          proxy.answerAfter(~millis=[0, 0, 3, 12, 40][below(5)]->Option.getOr(0))
        }
      // What is stored or rolled back meanwhile is not in the answers.
      let holdFilterReads = (~millis) => proxy.holdFilterReads(~table="Row", ~millis)
      // An indexer stopped or rolled back to a block with no event, within a range
      // it fetched, doesn't have that block's hash, so it can't tell when the chain
      // changes below it next. Until it settles nothing asks that of it.
      let hasReorged = ref(false)
      let hasRestarted = ref(false)
      let settleFor = async isNeeded =>
        if isNeeded {
          await settle()
          hasReorged := false
          hasRestarted := false
        }

      let reorg = async chain => {
        await settleFor(hasReorged.contents || hasRestarted.contents)

        // Some reorg while handlers run for the blocks they remove, and wait for rows.
        if chain.head + 2 < finalHead && chance(0.6) {
          chain.head = Math.Int.min(finalHead - 2, chain.head + 1 + below(10))
          if holdsReads {
            holdFilterReads(~millis=100 + below(250))
            let isDone = async () =>
              (await progress())[chainIds->Array.indexOf(chain.chainId)] === Some(chain.head)
            await Scenario.waitUntilAsync(
              async () => proxy.readsHeld() > 0 || (await isDone()),
              ~message="the indexer to ask storage by a filter, or to be done",
              ~timeoutMs=60_000.,
            )
          } else if slowsAnswers {
            proxy.answerAfter(~millis=20 + below(130))
            await Scenario.waitUntil(
              () => proxy.answersHeld() > 0,
              ~message="the indexer to ask storage",
              ~timeoutMs=60_000.,
            )
          }
        }
        let raisedTo = chain.head + 1
        if raisedTo < finalHead && chain.head > 1 {
          let depth = 1 + below(Math.Int.min(maxReorgDepth - 1, chance(0.5) ? 5 : chain.head - 1))
          let validUpTo = Math.Int.max(chain.head - depth, 1)
          forks := forks.contents + 1
          hasReorged := true
          hasEverReorged := true
          stats.reorgs = stats.reorgs + 1
          note(
            `reorg(${chain.chainId->Int.toString}, above ${validUpTo->Int.toString}, head ${chain.head->Int.toString})`,
          )
          chain.blocks =
            chain.blocks->Array.mapWithIndex((block, blockNumber) =>
              blockNumber > validUpTo ? makeBlock(blockNumber) : block
            )
          forksOf
          ->Array.getUnsafe(chainIds->Array.indexOf(chain.chainId))
          ->Array.push(chain.blocks)
          ->ignore

          // The rollback can overtake the rows asked for before it.
          if slowsAnswers {
            proxy.answerAfter(~millis=0)
          }
          chain.head = raisedTo
        }
      }

      let reorgsLeft = ref(isUndisturbed ? 0 : below(7))
      let restartsLeft = ref(isUndisturbed ? 0 : below(3))
      while chains->Array.some(chain => chain.head < finalHead) {
        if chance(0.7) {
          await Utils.delay(below(chance(0.2) ? 80 : 12))
        }
        if chance(0.3) {
          slowAnswers()
        }
        if holdsReads && chance(0.2) {
          holdFilterReads(~millis=20 + below(200))
        }
        let chain = chains->Array.getUnsafe(below(chains->Array.length))
        switch below(12) {
        | 0 | 1 | 2 =>
          // No further from a reorg still to be noticed than the indexer looks.
          await settleFor(hasReorged.contents && maxReorgDepth < finalHead)
          chain.head = Math.Int.min(finalHead, chain.head + 1 + below(chance(0.3) ? 20 : 3))
        | 3 | 5 if reorgsLeft.contents > 0 =>
          reorgsLeft := reorgsLeft.contents - 1
          await reorg(chain)
        | 4 if restartsLeft.contents > 0 && chance(0.5) =>
          restartsLeft := restartsLeft.contents - 1
          await settleFor(hasReorged.contents)
          hasRestarted := true
          hasEverRestarted := true
          stats.restarts = stats.restarts + 1
          note("restart")
          await running.contents.stop()
          forgetKept()
          running := (await running.contents.restart())
        | _ => ()
        }
      }
      proxy.answerAfter(~millis=0)
      await settle()
      await Scenario.waitUntilAsync(
        async () =>
          (await running.contents.queryDeliveries())->Array.every(({status}) =>
            status === "succeeded" || status === "rolled_back"
          ),
        ~message=`every delivery to be sent, seed ${seed->Int.toString} of ${name}`,
        ~timeoutMs=20_000.,
      )
      stats.events =
        stats.events +
        chains->Array.reduce(0, (sum, {blocks}) =>
          sum + blocks->Array.reduce(0, (sum, {events}) => sum + events->Array.length)
        )
      await check(~indexer=running.contents)
    },
  )
}

describe("Handlers under reorgs and restarts store what running in order does", () => {
  installText("chainId")
  chainIds->Array.forEach(chainId =>
    RpcE2eChain.serveDuringSuite(
      () =>
        MockRpcServer.makeWithParams(
          ~port=portOf(chainId),
          ~getResult=(~method, ~params) =>
            answerRpc(
              ~chain=served->Dict.get(chainId->Int.toString),
              ~method,
              ~params,
              ~selectorOf,
              ~address=contractAddress,
              ~pickedAddress,
            ),
        ),
    )->ignore
  )
  let proxy = PostgresOutage.serveDuringSuite(~port=proxyPort)
  [
    ("in batches of one", 1, 1000, false, Any, Mixed),
    ("in small batches", 4, 1000, false, Any, Mixed),
    ("in small batches of handlers that read isPreload", 4, 1000, false, ReadIsPreload, Mixed),
    ("in large batches", 5000, 1000, false, Any, Mixed),
    ("in large batches of handlers that read isPreload", 5000, 1000, false, ReadIsPreload, Mixed),
    ("in small batches of rows per chain", 7, 1000, true, Any, Mixed),
    (
      "in small batches of rows per chain and handlers that read isPreload",
      7,
      1000,
      true,
      ReadIsPreload,
      Mixed,
    ),
    ("in large batches of rows per chain, pruning history", 5000, 12, true, Any, Mixed),
    ("in small batches of rows per chain, pruning history", 5, 12, true, ReadIsPreload, Mixed),
    ("in small batches of handlers that hide isPreload", 4, 1000, false, HideIsPreload, Mixed),
    (
      "in large batches of rows per chain and handlers that hide isPreload",
      5000,
      1000,
      true,
      HideIsPreload,
      Mixed,
    ),
    ("in batches of one, reading rows by id only", 1, 1000, false, ReadRowsById, Mixed),
    ("in small batches, reading rows by id only", 4, 1000, false, ReadRowsById, Mixed),
    ("in large batches, reading rows by id only", 5000, 1000, false, ReadRowsById, Mixed),
    (
      "in small batches of rows per chain, reading rows by id only",
      7,
      1000,
      true,
      ReadRowsById,
      Mixed,
    ),
    (
      "in large batches of rows per chain, pruning history and reading rows by id only",
      5000,
      12,
      true,
      ReadRowsById,
      Mixed,
    ),
    ("of tallies in small batches", 50, 1000, false, ReadRowsById, Tallies),
    ("of tallies in large batches of rows per chain", 5000, 1000, true, ReadRowsById, Tallies),
    ("in batches of one, reading rows alone", 1, 1000, false, ReadRows, Mixed),
    ("in small batches, reading rows alone", 4, 1000, false, ReadRows, Mixed),
    ("in large batches, reading rows alone", 5000, 1000, false, ReadRows, Mixed),
    ("in small batches of rows per chain, reading rows alone", 7, 1000, true, ReadRows, Mixed),
    (
      "in large batches of rows per chain, pruning history and reading rows alone",
      5000,
      12,
      true,
      ReadRows,
      Mixed,
    ),
    ("in batches of one, calling effects", 1, 1000, false, CallEffects, Mixed),
    ("in small batches, calling effects", 4, 1000, false, CallEffects, Mixed),
    ("in large batches, calling effects", 5000, 1000, false, CallEffects, Mixed),
    ("in small batches of rows per chain, calling effects", 7, 1000, true, CallEffects, Mixed),
    (
      "in large batches of rows per chain, pruning history and calling effects",
      5000,
      12,
      true,
      CallEffects,
      Mixed,
    ),
    ("of tallies by filters in small batches", 50, 1000, false, ReadRows, Tallies),
    (
      "of tallies by filters in large batches of rows per chain",
      5000,
      1000,
      true,
      ReadRows,
      Tallies,
    ),
  ]->Array.forEachWithIndex((
    (name, fullBatchSize, maxReorgDepth, perChain, handlers, events),
    at,
  ) => {
    let scenario = makeScenario(~fullBatchSize, ~maxReorgDepth, ~perChain, ~handlers)
    Async.it(
      name,
      async t => {
        let stats = {events: 0, reorgs: 0, restarts: 0, deliveries: 0, rollbacksSeen: 0}
        let failures = []
        for seed in firstSeed to firstSeed + seedsCount - 1 {
          switch await runSeed(
            ~seed,
            ~t,
            ~name,
            ~scenario,
            ~maxReorgDepth,
            ~perChain,
            ~handlesAll=handlers->handleAll,
            // Then each event is handled once, and more can be told of that.
            ~isUndisturbed=mod(seed + at, 4) === 0,
            ~events,
            ~stats,
            ~proxy=proxy(),
          ) {
          | () => ()
          | exception exn if reports =>
            failures->Array.push(seed)->ignore
            report(
              `FAIL ${name} seed ${seed->Int.toString}: ${exn
                ->Utils.prettifyExn
                ->Utils.exnMessage
                // Of what no handler threw, such as the indexer's own exceptions.
                ->Option.getOr(exn->NodeJs.Util.inspect({depth: Int(4)}))}`,
            )
          }
        }
        if reports {
          report(
            `DONE ${name}: ${seedsCount->Int.toString} seeds, ${stats.events->Int.toString} events, ${stats.reorgs->Int.toString} reorgs, ${stats.restarts->Int.toString} restarts, ${stats.deliveries->Int.toString} deliveries, ${stats.rollbacksSeen->Int.toString} rollbacks seen, failed ${failures
              ->Array.map(seed => seed->Int.toString)
              ->Array.join(",")}`,
          )
        }
        t.expect(failures).toEqual([])
      },
      // Many events that each wait for answers held up take most of it.
      ~timeout=180_000 * seedsCount,
    )
  })
})
