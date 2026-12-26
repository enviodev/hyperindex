open Vitest

// Handlers run ahead of the event being handled, for the rows of many events to be
// read in one query. After a restart only storage has the rows, so how often
// the indexer has nothing left to do without them tells whether every event waited for
// its own.
let port = 18829
let proxyPort = 18834
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

let eventsPerBlock = 50
let blocks = 100
let events = blocks * eventsPerBlock

let log = (~blockNumber, ~logIndex, ~signature, ~value): ServedEvmChain.log => {
  blockNumber,
  logIndex,
  address,
  topics: [toEventSelector(`event ${signature}(uint256)`)],
  data: value->BigInt.fromInt->ServedEvmChain.uintTopic,
}

let logsOf = (~signature, ~events) =>
  Array.concat(
    [log(~blockNumber=1, ~logIndex=0, ~signature="Seed", ~value=events)],
    Array.fromInitializer(~length=events, index =>
      log(
        ~blockNumber=2 + index / eventsPerBlock,
        ~logIndex=mod(index, eventsPerBlock),
        ~signature,
        ~value=index,
      )
    ),
  )
let logs = ref([])
let height = ref(1)
let server = ref(None)
Async.beforeAll(async () =>
  server :=
    Some(
      await MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
        ServedEvmChain.rpcResult(~logs=logs.contents, ~height=height.contents, ~method, ~params)
      ),
    )
)
Async.afterAll(async () =>
  switch server.contents {
  | Some(server) => await server.closeAsync()
  | None => ()
  }
)

let proxy = ref(None)
Async.beforeAll(async () =>
  proxy := Some(await PostgresOutage.start(~port=proxyPort, ~upstreamPort=TestEnv.read().pgPort))
)
Async.afterAll(async () =>
  switch proxy.contents {
  | Some(proxy) => await proxy.close()
  | None => ()
  }
)

let scenario = Scenario.make(
  ~configYaml=`
name: rows-read-together
full_batch_size: 500
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: "Seed(uint256 rows)"
      - event: "AfterShared(uint256 row)"
      - event: "NowAndThen(uint256 row)"
      - event: "ByOwner(uint256 row)"
      - event: "PreloadsShared(uint256 row)"
      - event: "KeepsPromise(uint256 row)"
      - event: "KeepsHelperPromise(uint256 row)"
      - event: "TakesTurns(uint256 row)"
      - event: "FiltersById(uint256 row)"
chains:
  - id: 1
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync
      polling_interval: 10
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "${address}"
`,
  ~schema=`
type Tally {
  id: ID!
  owner: String! @index
  count: Int!
}
`,
  ~handlers=`
import { indexer, type Tally } from "envio";

type Tallies = { Tally: { getOrThrow: (id: string) => Promise<Tally>; set: (tally: Tally) => void } };

indexer.onEvent({ contract: "Token", event: "Seed" }, async ({ event, context }) => {
  context.Tally.set({ id: "shared", owner: "nobody", count: 0 });
  for (let row = 0; row < Number(event.params.rows); row++) {
    context.Tally.set({ id: String(row), owner: "owner of " + row, count: 0 });
  }
});

const count = async (context: Tallies, id: string) => {
  const tally = await context.Tally.getOrThrow(id);
  context.Tally.set({ ...tally, count: tally.count + 1 });
};

indexer.onEvent({ contract: "Token", event: "AfterShared" }, async ({ event, context }) => {
  await count(context, "shared");
  await count(context, String(event.params.row));
});

indexer.onEvent({ contract: "Token", event: "NowAndThen" }, async ({ event, context }) => {
  await count(context, "shared");
  if (event.params.row % 7n === 0n) await count(context, String(event.params.row));
});

indexer.onEvent({ contract: "Token", event: "ByOwner" }, async ({ event, context }) => {
  const tallies = await context.Tally.getWhere({ owner: { _eq: "owner of " + event.params.row } });
  for (const tally of tallies) context.Tally.set({ ...tally, count: tally.count + 1 });
});

// Every event waits for the row the front reads first.
indexer.onEvent({ contract: "Token", event: "PreloadsShared" }, async ({ event, context }) => {
  const isPreload = context.isPreload;
  const { owner } = await context.Tally.getOrThrow("shared");
  if (isPreload) return;
  context.Tally.set({ id: "seen" + event.params.row, owner, count: 1 });
});

// Ten events share a row, and the promise of whichever run asked for it first.
const kept: Record<string, Promise<Tally>> = {};
indexer.onEvent({ contract: "Token", event: "KeepsPromise" }, async ({ event, context }) => {
  const id = String(event.params.row / 10n);
  const { owner } = await (kept[id] ??= context.Tally.getOrThrow(id));
  context.Tally.set({ id: "seen" + event.params.row, owner, count: 1 });
});

// The same with a promise of several reads. The one that failed is not kept.
const keptByHelper: Record<string, Promise<string> | undefined> = {};
const readOwner = async (context: Tallies, id: string) => {
  try {
    const { owner } = await context.Tally.getOrThrow(id);
    await context.Tally.getOrThrow("shared");
    return owner;
  } catch (error) {
    keptByHelper[id] = undefined;
    throw error;
  }
};
indexer.onEvent({ contract: "Token", event: "KeepsHelperPromise" }, async ({ event, context }) => {
  const id = String(event.params.row / 10n);
  const owner = await (keptByHelper[id] ??= readOwner(context, id));
  context.Tally.set({ id: "seen" + event.params.row, owner, count: 1 });
});

// One run reads at a time.
let turn: Promise<unknown> = Promise.resolve();
indexer.onEvent({ contract: "Token", event: "TakesTurns" }, async ({ event, context }) => {
  const before = turn;
  let endTurn = () => {};
  turn = new Promise<void>((resolve) => (endTurn = resolve));
  await before;
  try {
    await count(context, String(event.params.row));
  } finally {
    endTurn();
  }
});

// Reads by id one way beside others.
indexer.onEvent({ contract: "Token", event: "FiltersById" }, async ({ event, context }) => {
  const id = String(event.params.row);
  if (event.params.row % 5n !== 0n) return count(context, id);
  for (const tally of await context.Tally.getWhere({ id: { _eq: id } })) {
    context.Tally.set({ ...tally, count: tally.count + 1 });
  }
});
`,
)

let waitForBlock = (indexer: IndexerRunner.t, blockNumber) =>
  Scenario.waitUntilAsync(
    async () =>
      (await indexer.queryChains())->Array.every(chain => chain.progressBlock === blockNumber),
    ~message=`block ${blockNumber->Int.toString} to be stored`,
    ~timeoutMs=60_000.,
  )

type tally = {id: string, count: int}

// Creates the rows, restarts and handles the events. What the rows count then, and
// how often the indexer had nothing to do but wait for reads, where `countsRounds`.
let readRows = async (~signature, ~blocks=blocks, ~countsRounds=false, assert_) => {
  let proxy = proxy.contents->Option.getOrThrow
  await scenario->Scenario.run(
    ~yamlSources=true,
    // A real RPC source against a local server: its polls resolve on real I/O.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    // Real time: commits that take a while, for batches to follow one not stored yet.
    ~interceptStorage=async _ =>
      await Promise.make((resolve, _) => setTimeout(() => resolve(), 5)->ignore),
    async (~indexer, ~source as _) => {
      logs := logsOf(~signature, ~events=blocks * eventsPerBlock)
      height := 1
      await indexer->waitForBlock(1)
      let indexer = await indexer.restart()
      if countsRounds {
        proxy.answerReadsInRounds(~table="Tally")
      }
      height := 1 + blocks
      await indexer->waitForBlock(1 + blocks)
      let rounds = proxy.endRounds()
      let tallies: array<tally> = await indexer.query("Tally")
      assert_({
        "counted": tallies->Array.reduce(0, (sum, {count}) => sum + count),
        // Six to eleven, against seventy and more where events wait for their own.
        "waits": rounds <= 20 ? "few" : `${rounds->Int.toString} times`,
      })
    },
  )
}

describe("The rows of many events", () => {
  Async.it("are read together when handlers ask for them last", async t =>
    await readRows(
      ~signature="AfterShared",
      ~countsRounds=true,
      result => t.expect(result).toEqual({"counted": 2 * events, "waits": "few"}),
    )
  )

  Async.it("are read together when few events ask for one", async t =>
    await readRows(
      ~signature="NowAndThen",
      ~countsRounds=true,
      result =>
        t.expect(result).toEqual({"counted": events + (events - 1) / 7 + 1, "waits": "few"}),
    )
  )

  Async.it("are read together when handlers filter by a value", async t =>
    await readRows(
      ~signature="ByOwner",
      ~countsRounds=true,
      result => t.expect(result).toEqual({"counted": events, "waits": "few"}),
    )
  )
})

describe("Handlers that run ahead on rows only storage has", () => {
  // Those that read one at a time ask storage once per event.
  let blocks = 20
  [
    ("read isPreload and wait for the row the front reads", "PreloadsShared"),
    ("keep the promise of a read for other events", "KeepsPromise"),
    ("keep a promise of their own that reads", "KeepsHelperPromise"),
    ("read one at a time", "TakesTurns"),
    ("filter by id beside reads by id", "FiltersById"),
  ]->Array.forEach(((what, signature)) =>
    Async.it(
      `handle every event when they ${what}`,
      async t =>
        await readRows(
          ~signature,
          ~blocks,
          result => t.expect(result["counted"]).toEqual(blocks * eventsPerBlock),
        ),
    )
  )
})
