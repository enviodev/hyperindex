open Vitest

// Handlers whose next read depends on what an earlier event writes. The rows of many
// events can still be read together: an event that ran on what the events ahead of it
// are about to leave asks for the right row before its turn. So this counts how often
// the indexer had nothing left to do but wait for storage, and how often it called
// the outside, not how long it took.
let port = 18837
let proxyPort = 18838
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

type kind =
  | WritesFirst
  | TwoLevels
  | FourLevels
  | CreatesOrder
  | NewIds
  | Quotes
  | ManyWrites

let kindName = kind =>
  switch kind {
  | WritesFirst => "WritesFirst"
  | TwoLevels => "TwoLevels"
  | FourLevels => "FourLevels"
  | CreatesOrder => "CreatesOrder"
  | NewIds => "NewIds"
  | Quotes => "Quotes"
  | ManyWrites => "ManyWrites"
  }
let kinds = [WritesFirst, TwoLevels, FourLevels, CreatesOrder, NewIds, Quotes, ManyWrites]
let eventsPerBlock = 50

let log = (~blockNumber, ~logIndex, ~event, ~value): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  address,
  topics: [toEventSelector(`event ${event}(uint256)`)],
  data: value->BigInt.fromInt->ServedEvmChain.uintTopic,
}
let logs = ref([])
let height = ref(1)
let server = ref(None)
let proxy = ref(None)
Async.beforeAll(async () => {
  server :=
    Some(
      await MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
        ServedEvmChain.rpcResult(~logs=logs.contents, ~height=height.contents, ~method, ~params)
      ),
    )
  proxy := Some(await PostgresOutage.start(~port=proxyPort, ~upstreamPort=TestEnv.read().pgPort))
})
Async.afterAll(async () => {
  switch proxy.contents {
  | Some(proxy) => await proxy.close()
  | None => ()
  }
  switch server.contents {
  | Some(server) => await server.closeAsync()
  | None => ()
  }
})

let scenario = Scenario.make(
  ~configYaml=`
name: dependent-rows
full_batch_size: 500
rollback_on_reorg: false
contracts:
  - name: Shop
    events:
      - event: "Seed(uint256 index)"
${kinds->Array.map(kind => `      - event: "${kind->kindName}(uint256 index)"`)->Array.join("\n")}
chains:
  - id: 1
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync
      polling_interval: 10
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Shop
        address: "${address}"
`,
  ~schema=`
type Row {
  id: ID!
  count: Int!
  seen: Int!
  next: String!
}
`,
  ~handlers=`
import { indexer, createEffect, S, type Row } from "envio";

type Store = {
  get: (id: string) => Promise<Row | undefined>;
  set: (row: Row) => void;
  quote: (input: string) => Promise<number>;
};
const calls = { count: 0 };

const priceOf = (input: string) => {
  let price = 7;
  for (let i = 0; i < input.length; i++) price = (Math.imul(price, 31) + input.charCodeAt(i)) | 0;
  return price;
};
const quote = createEffect(
  { name: "quote", input: S.string, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    calls.count++;
    // Real time: a request takes a while.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return priceOf(input);
  }
);

const accounts = 20;
const read = async (store: Store, id: string) => (await store.get(id)) ?? { id, count: 0, seen: 0, next: "" };
const mix = (seen: number, value: number) => (Math.imul(seen, 31) + value) | 0;

const handlers = {
  // Only rows storage has, for the ids that no event ahead creates.
  Seed: async (store: Store, index: number) => {
    for (let i = 0; i < index; i++) {
      store.set({ id: "shop-" + i, count: 0, seen: i, next: "token-" + i });
      store.set({ id: "token-" + i, count: 0, seen: i, next: "item-" + i });
      store.set({ id: "item-" + i, count: 0, seen: i, next: "" });
    }
  },
  // Names the next row by a number it raises before it reads it.
  WritesFirst: async (store: Store, index: number) => {
    const account = await read(store, "account-" + (index % accounts));
    store.set({ ...account, count: account.count + 1 });
    const entry = await read(store, account.id + "-" + account.count);
    store.set({ ...entry, count: entry.count + 1, seen: mix(account.seen, index) });
  },
  TwoLevels: async (store: Store, index: number) => {
    const account = await read(store, "account-" + (index % accounts));
    const entry = await read(store, account.id + "-" + account.count);
    store.set({ ...entry, count: entry.count + 1, seen: mix(entry.seen, index) });
    store.set({ ...account, count: account.count + 1, seen: mix(account.seen, entry.seen + index) });
  },
  // User, vault, strategy and asset, each named by a number in the one before.
  FourLevels: async (store: Store, index: number) => {
    const user = await read(store, "user-" + (index % accounts));
    const vault = await read(store, "vault-" + user.id + "-" + (user.count >> 1));
    const strategy = await read(store, "strategy-" + vault.id + "-" + (vault.count >> 1));
    const asset = await read(store, "asset-" + strategy.id + "-" + (strategy.count & 1));
    store.set({ ...asset, count: asset.count + 1, seen: mix(asset.seen, index) });
    store.set({ ...strategy, count: strategy.count + 1 });
    store.set({ ...vault, count: vault.count + 1 });
    store.set({ ...user, count: user.count + 1 });
  },
  // Every other event creates the order that names the item the next one reads, and
  // needs two rows for it first.
  CreatesOrder: async (store: Store, index: number) => {
    const pair = Math.floor(index / 2);
    if (index % 2 === 0) {
      const shop = await store.get("shop-" + pair);
      const token = await store.get(shop!.next);
      store.set({ id: "order-" + pair, count: 0, seen: index, next: token!.next });
    } else {
      const order = await store.get("order-" + pair);
      if (order === undefined) throw new Error("No order " + pair);
      const item = await store.get(order.next);
      store.set({ ...item!, count: item!.count + 1, seen: mix(order.seen, item!.seen) });
    }
  },
  // Reads by an id that no other run asks for.
  NewIds: async (store: Store, index: number) => {
    const account = await read(store, "account-" + (index % accounts));
    const none = await store.get(crypto.randomUUID());
    store.set({ ...account, count: account.count + 1, seen: mix(account.seen, none === undefined ? index : 0) });
  },
  // Asks the outside about what every event of the account changes.
  Quotes: async (store: Store, index: number) => {
    const account = await read(store, "account-" + (index % accounts));
    const entry = await read(store, account.id + "-" + account.count);
    const price = await store.quote(account.id + ":" + account.seen);
    store.set({ ...entry, count: entry.count + 1, seen: mix(entry.seen, price) });
    store.set({ ...account, count: account.count + 1, seen: mix(account.seen, index) });
  },
  // Reads back what it wrote, which the next event finds in turn.
  ManyWrites: async (store: Store, index: number) => {
    for (let i = 0; i < 10_000; i++) {
      const row = index === 0 ? undefined : await store.get("many-" + i);
      store.set({ id: "many-" + i, count: (row?.count ?? 0) + 1, seen: mix(row?.seen ?? 0, i), next: "" });
    }
    let total = 0;
    for (let i = 0; i < 10_000; i++) total += (await store.get("many-" + i))!.count;
    store.set({ id: "total-" + index, count: total, seen: 0, next: "" });
  },
};
type Kind = keyof typeof handlers;

for (const event of Object.keys(handlers) as Kind[]) {
  indexer.onEvent({ contract: "Shop", event }, ({ event: { params }, context }) =>
    handlers[event](
      {
        get: (id) => context.Row.get(id),
        set: (row) => context.Row.set(row),
        quote: (input) => context.effect(quote, input),
      },
      Number(params.index)
    )
  );
}

(globalThis as any).dependentRows = {
  calls,
  // The rows that handling the events one after another leaves.
  inOrder: async (events: [Kind, number][]) => {
    const rows = new Map<string, Row>();
    for (const [event, index] of events) {
      await handlers[event](
        {
          get: async (id) => rows.get(id),
          set: (row) => void rows.set(row.id, row),
          quote: async (input) => priceOf(input),
        },
        index
      );
    }
    return [...rows.values()];
  },
};
`,
)

type row = {id: string, count: int, seen: int, next: string}
let inOrder: array<(string, int)> => promise<array<row>> = %raw(`(events) =>
  globalThis.dependentRows.inOrder(events)`)
let resetCalls: unit => unit = %raw(`() => { globalThis.dependentRows.calls.count = 0; }`)
let callsCount: unit => int = %raw(`() => globalThis.dependentRows.calls.count`)

let waitForBlock = (indexer: IndexerRunner.t, blockNumber) =>
  Scenario.waitUntilAsync(
    async () =>
      (await indexer.queryChains())->Array.every(chain => chain.progressBlock === blockNumber),
    ~message=`block ${blockNumber->Int.toString} to be stored`,
    ~timeoutMs=100_000.,
  )

let byId = rows =>
  rows->Array.toSorted((a: row, b: row) => a.id < b.id ? -1. : a.id > b.id ? 1. : 0.)

let upTo = (count, limit) =>
  count <= limit ? "few" : `${count->Int.toString}, not ${limit->Int.toString} at most`

let check = async (~t: Vitest.testContext, ~kind, ~events, ~mostWaits, ~mostCalls=0) => {
  let proxy = proxy.contents->Option.getOrThrow
  let blocks = (events - 1) / eventsPerBlock + 1
  let seeded = events / 2
  await scenario->Scenario.run(
    ~yamlSources=true,
    // A real RPC source against a local server: its polls resolve on real I/O.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    async (~indexer, ~source as _) => {
      logs :=
        Array.concat(
          [log(~blockNumber=1, ~logIndex=0, ~event="Seed", ~value=seeded)],
          Array.fromInitializer(~length=events, index =>
            log(
              ~blockNumber=2 + index / eventsPerBlock,
              ~logIndex=mod(index, eventsPerBlock),
              ~event=kind->kindName,
              ~value=index,
            )
          ),
        )
      height := 1
      await indexer->waitForBlock(1)
      // For only storage to know which rows there are.
      let indexer = await indexer.restart()
      resetCalls()
      proxy.answerReadsInRounds(~table="Row")
      height := 1 + blocks
      await indexer->waitForBlock(1 + blocks)
      let waits = proxy.endRounds()
      let calls = callsCount()
      let rows: array<row> = await indexer.query("Row")
      let expected = await inOrder(
        [("Seed", seeded)]->Array.concat(
          Array.fromInitializer(~length=events, index => (kind->kindName, index)),
        ),
      )
      t.expect({
        "waitsForStorage": waits->upTo(mostWaits),
        "outsideCalls": calls->upTo(mostCalls),
        "rows": rows->byId,
      }).toEqual({
        "waitsForStorage": "few",
        "outsideCalls": "few",
        "rows": expected->byId,
      })
    },
  )
}

describe("Rows named by what earlier events write", () => {
  [
    ("are read together when the handler writes before it reads the next one", WritesFirst, 10),
    ("are read together two levels deep", TwoLevels, 60),
    ("are read together four levels deep", FourLevels, 120),
    ("are read together when one event creates the row that names another's", CreatesOrder, 10),
  ]->Array.forEach(((name, kind, mostWaits)) =>
    Async.it(name, ~timeout=120_000, async t => await check(~t, ~kind, ~events=400, ~mostWaits))
  )

  Async.it("take few outside calls about what earlier events change", ~timeout=120_000, async t =>
    await check(~t, ~kind=Quotes, ~events=400, ~mostWaits=100, ~mostCalls=520)
  )
})

describe("A handler", () => {
  // The run that waits for the row reads by yet another id than the one before it.
  Async.it(
    "that reads by a new id in every run waits a few times an event",
    ~timeout=120_000,
    async t => await check(~t, ~kind=NewIds, ~events=100, ~mostWaits=300),
  )

  Async.it("that writes 10,000 rows reads them back without storage", ~timeout=120_000, async t =>
    await check(~t, ~kind=ManyWrites, ~events=4, ~mostWaits=5)
  )
})
