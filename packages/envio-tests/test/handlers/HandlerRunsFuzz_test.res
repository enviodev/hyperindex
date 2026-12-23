open Vitest

@module("viem") external toEventSelector: string => string = "toEventSelector"

// Handlers start early, run once where they can, and read rows Rust predicted,
// cached, freed or restored after a reorg. None of it may show in what is
// stored: the entities, and their history, are those of handling the events
// that survived the reorgs strictly one after another, in the order the
// checkpoints give. Each seed is a run of random events on two chains that
// raise their heads, reorg and restart at random, checked against the same
// handler applied to plain maps.
//
// FUZZ_FIRST_SEED and FUZZ_SEEDS run other seeds; FUZZ_REPORT names a file that takes the outcome of each.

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
  data: Json!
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
  seen: Int!
}
`

let handlers = `
import { indexer, createEffect, BigDecimal, S } from "envio";

const shared = globalThis as any;
const effects: Map<unknown, (input: any) => any> = (shared.fuzzEffects = new Map());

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
effects.set(labelled, label);

const ids = ["0", "a'b", "A,b", "ünïcode", "4", "5", '"6"', "7", "constructor", "x9"];
const texts = ["a", "ab", "b", "ba", "z", undefined];
const ratios = [0.1, -2.5, 1e21, 1e-7, 3, 0];
const kinds = ["ZETA", "ALPHA", "MID", undefined] as const;
const documents: any[] = [
  { a: 1, b: ["ü", null, 1.5] }, [], "text", 7, true, { nested: { deep: "'\\"" } }, { big: 1e21 },
];
const blobs = ["0x", "0x00ff", "0xdeadbeef"];
const operators = ["_eq", "_gt", "_lt", "_gte", "_lte", "_in"];

const handle = async (kind: string, event: any, context: any, pause: () => Promise<void>) => {
  const { index, a, b } = event.params as { index: bigint; a: bigint; b: bigint };
  let seed = Math.imul(Number(index), 2654435761) >>> 0;
  const random = (below: number) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return seed % below;
  };
  let seen = Number(index);
  const mix = (text: string) => {
    for (let i = 0; i < text.length; i++) seen = (Math.imul(seen, 31) + text.charCodeAt(i)) | 0;
  };
  const see = (row: any) =>
    mix(
      row === undefined
        ? "none"
        : [row.id, row.bucket, row.value, row.big, row.dec?.toString(), row.opt, row.list, row.next,
           row.at?.getTime(), row.ratio, row.kind, row.data && shared.fuzzText(row.data), row.bytes, row.flag,
           row.token, row.swaps, row.volume, row.balance].join("|")
    );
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
    data: documents[random(documents.length)]!,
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

  if (random(5) === 0) await pause();

  if (kind === "Step") {
    for (let operation = random(7); operation >= 0; operation--) {
      const id = ids[random(ids.length)]!;
      switch (random(16)) {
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
          mix(String(await context.effect(tripled, seen % 50)));
          break;
        case 11:
          try {
            mix(await context.effect(labelled, "k" + (Math.abs(seen) % 300)));
          } catch (error) {
            mix("refused");
          }
          break;
        case 12:
          if (random(3) === 0) await pause();
          else if (random(6) === 0 && context.isPreload) return;
          break;
        case 14: {
          // Branches over the same rows that wait a different number of times.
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
    if (random(2) === 0) await pause();
    const right = await context.Twin.get(id + "right");
    if (left?.value !== right?.value) {
      throw new Error("twins differ: " + left?.value + " and " + right?.value);
    }
    const value = (left?.value ?? 0) + 1;
    mix(String(value));
    context.Twin.set({ id: id + "left", value });
    if (random(2) === 0) await pause();
    context.Twin.set({ id: id + "right", value });
  }
  context.Result.set({ id: event.chainId + "-" + event.block.number + "-" + event.logIndex, seen });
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
`

// Two chains a real RPC source reads, so its events have what rows are predicted
// by. The ports are this file's own: config.yaml names them before any hook runs.
let chainIds = [1, 137]
let portOf = chainId => 18840 + chainId
let contractAddress = "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
let eventKinds = ["Step", "Swap", "Repoint", "Drop", "Pair"]
let selectorOf =
  eventKinds
  ->Array.map(kind => (kind, toEventSelector(`event ${kind}(uint256, uint256, uint256)`)))
  ->Dict.fromArray
let entityNames = ["Row", "Pool", "Token", "Account", "Twin", "Result"]

let makeScenario = (~fullBatchSize, ~maxReorgDepth, ~perChain) =>
  Scenario.make(
    ~schema,
    ~handlers,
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
        address: "${contractAddress}"`
      )
      ->Array.join("\n")}
`,
  )

type event = {kind: string, logIndex: int, index: bigint, a: bigint, b: bigint}
type block = {hash: string, events: array<event>}
type chain = {chainId: int, mutable blocks: array<block>, mutable head: int}
type checkpoint = {id: bigint, chainId: int, blockNumber: int}

type modelled = {
  // By entity, the rows left, each keyed by chain and id where chains keep
  // rows apart.
  rows: dict<array<JSON.t>>,
  history: dict<array<JSON.t>>,
}

// What each chain's node answers for now: whatever its blocks hold.
let served: dict<chain> = Dict.make()
let answerRpc: (
  ~chain: option<chain>,
  ~method: string,
  ~params: JSON.t,
  ~selectorOf: dict<string>,
  ~address: string,
) => JSON.t = %raw(`(chain, method, params, selectorOf, address) => {
  const hex = (n) => "0x" + BigInt(n).toString(16);
  const word = (n) => BigInt(n).toString(16).padStart(64, "0");
  if (method === "eth_chainId") return hex(chain?.chainId ?? 1);
  // Between runs: a chain with nothing on it.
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
        transactions: [],
      };
    }
    case "eth_getLogs": {
      const [filter] = params;
      const logs = [];
      chain.blocks.forEach((block, number) => {
        const isAsked = filter.blockHash
          ? same(filter.blockHash, block.hash)
          : number >= Number(filter.fromBlock) && number <= Number(filter.toBlock);
        if (!isAsked || number > chain.head || !matches(filter.address, address)) return;
        for (const { kind, logIndex, index, a, b } of block.events) {
          if (!matches(filter.topics?.[0], selectorOf[kind])) continue;
          logs.push({
            address,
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
  ~entityNames: array<string>,
) => promise<modelled> = %raw(`async (checkpoints, eventsOf, perChain, entityNames) => {
  const { fuzzHandle, fuzzEffects } = globalThis;
  const text = globalThis.fuzzText;
  const tables = {};
  const history = {};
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
    for (const { kind, logIndex, index, a, b } of eventsOf(chainId, blockNumber)) {
      await fuzzHandle(
        kind,
        { chainId, logIndex, block: { number: blockNumber }, params: { index, a, b } },
        context,
        async () => {}
      );
    }
    for (const name of entityNames)
      for (const change of touched[name].values())
        history[name].push(text({ checkpointId, ...change }));
  }
  return {
    rows: Object.fromEntries(entityNames.map((name) => [name, [...tables[name].values()].map(text).sort()])),
    history: Object.fromEntries(entityNames.map((name) => [name, history[name].sort()])),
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

type stats = {mutable events: int, mutable reorgs: int, mutable restarts: int}

external toUnknown: 'a => unknown = "%identity"

let runSeed = async (
  ~seed,
  ~t: Vitest.testContext,
  ~name,
  ~scenario,
  ~maxReorgDepth,
  ~perChain,
  ~stats,
) => {
  let random = makeRandom(seed)
  let below = count => (random() *. count->Int.toFloat)->Float.toInt
  let chance = probability => random() < probability
  // Real time: the point is how storage, handlers and the source interleave.
  let inMemoryObjectsTarget =
    [None, Some(0), Some(1), Some(60), Some(400)][below(5)]->Option.flatMap(target => target)
  let superviseRun = chance(0.3)
  let slowsStorage = chance(0.5)
  let eventsPerBlock = [2, 6, 15, 60][below(4)]->Option.getOr(2)
  let kinds = switch below(4) {
  | 0 => ["Step"]
  | 1 => ["Swap", "Swap", "Swap", "Swap", "Swap", "Repoint", "Drop"]
  | _ => ["Step", "Step", "Swap", "Swap", "Swap", "Pair", "Pair", "Repoint", "Drop"]
  }
  let finalHead = 30 + below(50)
  let nextIndex = ref(0)
  let forks = ref(0)
  let makeBlock = blockNumber => {
    hash: ServedEvmChain.uintTopic(
      BigInt.fromInt(blockNumber) + BigInt.fromInt(forks.contents) * 1_000_000n,
    ),
    events: Array.fromInitializer(~length=chance(0.3) ? 0 : below(eventsPerBlock) + 1, logIndex => {
      nextIndex := nextIndex.contents + 1
      {
        kind: kinds[below(kinds->Array.length)]->Option.getOrThrow,
        logIndex: logIndex * 2,
        index: (seed * 100_000 + nextIndex.contents)->BigInt.fromInt,
        // Long enough to be told apart in an id, for rows to be predicted by.
        a: (1000 + below(12))->BigInt.fromInt,
        b: (5000 + below(9))->BigInt.fromInt,
      }
    }),
  }
  let chains = chainIds->Array.map(chainId => {
    chainId,
    blocks: Array.fromInitializer(~length=finalHead + 1, makeBlock),
    head: 1 + below(finalHead - 1),
  })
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
    let expected = await applyInOrder(~checkpoints, ~eventsOf, ~perChain, ~entityNames)
    let actualRows = Dict.make()
    let actualHistory = Dict.make()
    for i in 0 to entityNames->Array.length - 1 {
      let entity = entityNames->Array.getUnsafe(i)
      actualRows->Dict.set(entity, (await indexer.query(entity))->Array.map(text)->sorted)
      if !isPruned && IndexerRunner.selectedBackend !== #clickhouse {
        actualHistory->Dict.set(
          entity,
          (await indexer.queryHistory(entity))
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
      // Both chains stored up to their heads, on the forks they have now.
      let settle = async () => {
        await Scenario.waitUntilAsync(async () => {
          let reached = await progress()
          chains->Array.everyWithIndex((chain, index) => reached[index] === Some(chain.head)) &&
            !running.contents.isResolvingReorg()
        }, ~message=`both chains to reach their heads, seed ${seed->Int.toString} of ${name}: ${actions->Array.join(
            " ",
          )}`, ~timeoutMs=180_000.)
        await waitUntilIdle()
      }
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
        let raisedTo = chain.head + 1
        if raisedTo < finalHead && chain.head > 1 {
          let depth = 1 + below(Math.Int.min(maxReorgDepth - 1, chance(0.5) ? 5 : chain.head - 1))
          let validUpTo = Math.Int.max(chain.head - depth, 1)
          forks := forks.contents + 1
          hasReorged := true
          stats.reorgs = stats.reorgs + 1
          note(
            `reorg(${chain.chainId->Int.toString}, above ${validUpTo->Int.toString}, head ${chain.head->Int.toString})`,
          )
          chain.blocks =
            chain.blocks->Array.mapWithIndex((block, blockNumber) =>
              blockNumber > validUpTo ? makeBlock(blockNumber) : block
            )
          chain.head = raisedTo
        }
      }

      let reorgsLeft = ref(below(7))
      let restartsLeft = ref(below(3))
      while chains->Array.some(chain => chain.head < finalHead) {
        if chance(0.7) {
          await Utils.delay(below(chance(0.2) ? 80 : 12))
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
          stats.restarts = stats.restarts + 1
          note("restart")
          running := (await running.contents.restart())
        | _ => ()
        }
      }
      await settle()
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
  let servers = []
  Async.beforeAll(async () =>
    for index in 0 to chainIds->Array.length - 1 {
      let chainId = chainIds->Array.getUnsafe(index)
      let server = await MockRpcServer.makeWithParams(
        ~port=portOf(chainId),
        ~getResult=(~method, ~params) =>
          answerRpc(
            ~chain=served->Dict.get(chainId->Int.toString),
            ~method,
            ~params,
            ~selectorOf,
            ~address=contractAddress,
          ),
      )
      servers->Array.push(server)->ignore
    }
  )
  Async.afterAll(async () => {
    let _ = await servers->Array.map(server => server.closeAsync())->Promise.all
  })
  [
    ("in batches of one", 1, 1000, false),
    ("in small batches", 4, 1000, false),
    ("in large batches", 5000, 1000, false),
    ("in small batches of rows per chain", 7, 1000, true),
    ("in large batches of rows per chain, pruning history", 5000, 12, true),
    ("in small batches of rows per chain, pruning history", 5, 12, true),
  ]->Array.forEach(((name, fullBatchSize, maxReorgDepth, perChain)) => {
    let scenario = makeScenario(~fullBatchSize, ~maxReorgDepth, ~perChain)
    Async.it(
      name,
      async t => {
        let stats = {events: 0, reorgs: 0, restarts: 0}
        let failures = []
        for seed in firstSeed to firstSeed + seedsCount - 1 {
          switch await runSeed(~seed, ~t, ~name, ~scenario, ~maxReorgDepth, ~perChain, ~stats) {
          | () => ()
          | exception exn if reports =>
            failures->Array.push(seed)->ignore
            report(
              `FAIL ${name} seed ${seed->Int.toString}: ${exn
                ->Utils.prettifyExn
                ->Utils.exnMessage
                ->Option.getOr("unknown")}`,
            )
          }
        }
        if reports {
          report(
            `DONE ${name}: ${seedsCount->Int.toString} seeds, ${stats.events->Int.toString} events, ${stats.reorgs->Int.toString} reorgs, ${stats.restarts->Int.toString} restarts, failed ${failures
              ->Array.map(seed => seed->Int.toString)
              ->Array.join(",")}`,
          )
        }
        t.expect(failures).toEqual([])
      },
      ~timeout=60_000 * seedsCount,
    )
  })
})
