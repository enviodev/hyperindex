open Vitest

// While a handler waits for its rows, the events after it run ahead, which brings
// theirs into memory. So handlers past the first batches wait for no read, though
// only storage has the rows.
let port = 18822
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

let firstPool = 1000
let poolsCount = 80
let batchSize = 20
let tokensCount = 8
let seedBlock = 1
let headAfterSeeding = 1
let lastBlock = headAfterSeeding + poolsCount

let log = (~blockNumber, ~signature, ~value): ServedEvmChain.log => {
  blockNumber,
  logIndex: 0,
  address,
  topics: [toEventSelector(signature)],
  data: value->BigInt.fromInt->ServedEvmChain.uintTopic,
}

let logsOf = (~swap) =>
  Array.concat(
    [log(~blockNumber=seedBlock, ~signature="event Seed(uint256)", ~value=poolsCount)],
    Array.fromInitializer(~length=poolsCount, index =>
      log(
        ~blockNumber=headAfterSeeding + 1 + index,
        ~signature=`event ${swap}(uint256)`,
        ~value=firstPool + index,
      )
    ),
  )
let logs = ref([])

let height = ref(headAfterSeeding)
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

let scenario = Scenario.make(
  ~configYaml=`
name: expected-rows
full_batch_size: ${batchSize->Int.toString}
rollback_on_reorg: false
contracts:
  - name: Exchange
    events:
      - event: "Seed(uint256 pools)"
      - event: "Swap(uint256 pool)"
      - event: "PreloadedSwap(uint256 pool)"
      - event: "SlowSwap(uint256 pool)"
      - event: "Link(uint256 pool)"
chains:
  - id: 1
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync
      polling_interval: 10
    start_block: ${seedBlock->Int.toString}
    max_reorg_depth: 0
    contracts:
      - name: Exchange
        address: "${address}"
`,
  ~schema=`
type Pool {
  id: ID!
  token: String!
}

type Token {
  id: ID!
  symbol: String!
  swaps: Int!
}

type Swap {
  id: ID!
  symbol: String!
  runs: Int!
}

type Link {
  id: ID!
  pool: String!
  runs: Int!
}

type SlowSwap {
  id: ID!
  symbol: String!
  ranAheadBy: Int!
}

type PreloadedSwap {
  id: ID!
  symbol: String!
  runs: [String!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Exchange", event: "Seed" }, async ({ event, context }) => {
  for (let pool = ${firstPool->Int.toString}; pool < ${(firstPool + poolsCount)
      ->Int.toString}; pool++) {
    context.Pool.set({ id: "pool-" + pool, token: "0xToken" + (pool % ${tokensCount->Int.toString}) });
  }
  for (let token = 0; token < ${tokensCount->Int.toString}; token++) {
    context.Token.set({ id: "0xtoken" + token, symbol: "T" + token, swaps: 0 });
  }
});

// How often the handler ran for the event so far.
const runsOf: Record<string, number> = {};
const countRun = (key: string) => (runsOf[key] = (runsOf[key] ?? 0) + 1);
// Real time: the first event is slow, for those after it to run ahead.
const waitAtFirst = (pool: bigint) =>
  pool === ${firstPool->Int.toString}n ? new Promise((resolve) => setTimeout(resolve, 200)) : undefined;

indexer.onEvent({ contract: "Exchange", event: "Swap" }, async ({ event, context }) => {
  const runs = countRun("swap" + event.params.pool);
  await waitAtFirst(event.params.pool);
  const pool = await context.Pool.getOrThrow("pool-" + event.params.pool);
  const token = await context.Token.getOrThrow(pool.token.toLowerCase());
  context.Swap.set({ id: String(event.params.pool), symbol: token.symbol, runs });
  context.Token.set({ ...token, swaps: token.swaps + 1 });
});

// Every other event creates the row that names the pool the next one reads.
indexer.onEvent({ contract: "Exchange", event: "Link" }, async ({ event, context }) => {
  const index = Number(event.params.pool) - ${firstPool->Int.toString};
  const runs = countRun("link" + event.params.pool);
  await waitAtFirst(event.params.pool);
  const pairId = String(index - (index % 2));
  if (index % 2 === 0) {
    context.Link.set({ id: pairId, pool: "pool-" + event.params.pool, runs });
    return;
  }
  const link = await context.Link.getOrThrow(pairId);
  await context.Pool.getOrThrow(link.pool);
  context.Link.set({ ...link, runs });
});

let handled = -1;
const handledWhenRunAhead: Record<string, number> = {};
indexer.onEvent({ contract: "Exchange", event: "SlowSwap" }, async ({ event, context }) => {
  const id = String(event.params.pool);
  if (context.isPreload) handledWhenRunAhead[id] = handled;
  const pool = await context.Pool.getOrThrow("pool-" + id);
  const token = await context.Token.getOrThrow(pool.token.toLowerCase());
  if (context.isPreload) return;
  // Real time: a slow handler, for the next batch's items to arrive while it runs.
  await new Promise((resolve) => setTimeout(resolve, 2));
  handled = Number(event.params.pool);
  context.SlowSwap.set({ id, symbol: token.symbol, ranAheadBy: handledWhenRunAhead[id]! });
});

const runs: Record<string, string[]> = {};
indexer.onEvent({ contract: "Exchange", event: "PreloadedSwap" }, async ({ event, context }) => {
  const id = String(event.params.pool);
  (runs[id] ??= []).push(context.isPreload ? "preload" : "in order");
  const pool = await context.Pool.getOrThrow("pool-" + id);
  const token = await context.Token.getOrThrow(pool.token.toLowerCase());
  if (context.isPreload) return;
  context.PreloadedSwap.set({ id, symbol: token.symbol, runs: [...runs[id]!] });
});
`,
)

type swap = {id: string, symbol: string, runs: int}

let waitForBlock = (indexer: IndexerRunner.t, blockNumber) =>
  Scenario.waitUntilAsync(
    async () =>
      (await indexer.queryChains())->Array.every(chain => chain.progressBlock === blockNumber),
    ~message=`block ${blockNumber->Int.toString} to be stored`,
    ~timeoutMs=20_000.,
  )

// Indexes the pools and tokens, then the swaps in a run that knows none of the
// rows the first one wrote.
let indexSwaps = async (indexer: IndexerRunner.t, ~swap="Swap") => {
  logs := logsOf(~swap)
  height := headAfterSeeding
  await indexer->waitForBlock(headAfterSeeding)
  let indexer = await indexer.restart()
  height := lastBlock
  await indexer->waitForBlock(lastBlock)
  indexer
}

type token = {id: string, swaps: int}
type link = {id: string, runs: int}
type slowSwap = {id: string, ranAheadBy: int}
type preloadedSwap = {id: string, symbol: string, runs: array<string>}

describe("Rows handlers read by id", () => {
  Async.it("are at hand for events that ran ahead, of the next batch too", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its polls resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        let indexer = await indexer->indexSwaps
        let swaps: array<swap> = await indexer.query("Swap")
        let handled = await indexer.metric("envio_processing_handler_total")
        t.expect((
          swaps
          ->Array.toSorted((a, b) => String.compare(a.id, b.id))
          ->Array.slice(~start=1, ~end=2 * batchSize),
          handled->Array.map(({value}) => value),
        )).toEqual((
          Array.fromInitializer(
            ~length=2 * batchSize - 1,
            index => {
              let pool = firstPool + 1 + index
              let swap: swap = {
                id: pool->Int.toString,
                symbol: `T${mod(pool, tokensCount)->Int.toString}`,
                // One ahead, and the one that is kept.
                runs: 2,
              }
              swap
            },
          ),
          [poolsCount->Int.toString],
        ))
      },
    )
  })

  Async.it(
    "are at hand in order for a handler that reads isPreload, after one preload run",
    async t => {
      await scenario->Scenario.run(
        ~yamlSources=true,
        // A real RPC source against a local server: its polls resolve on real I/O.
        ~virtualTime=false,
        async (~indexer, ~source as _) => {
          let indexer = await indexer->indexSwaps(~swap="PreloadedSwap")
          let swaps: array<preloadedSwap> = await indexer.query("PreloadedSwap")
          t.expect(
            swaps
            ->Array.toSorted((a, b) => String.compare(a.id, b.id))
            ->Array.slice(~start=3 * batchSize),
          ).toEqual(
            Array.fromInitializer(
              ~length=poolsCount - 3 * batchSize,
              index => {
                let pool = firstPool + 3 * batchSize + index
                {
                  id: pool->Int.toString,
                  symbol: `T${mod(pool, tokensCount)->Int.toString}`,
                  runs: ["preload", "in order"],
                }
              },
            ),
          )
        },
      )
    },
  )

  Async.it("are read for a batch while the handlers of the one before run", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its polls resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        let indexer = await indexer->indexSwaps(~swap="SlowSwap")
        let swaps: array<slowSwap> = await indexer.query("SlowSwap")
        // Run ahead only once the batch before was over: none, past the first
        // batches, which show that the handler reads isPreload.
        t.expect((
          swaps->Array.length,
          swaps
          ->Array.filter(
            ({id, ranAheadBy}) => {
              let index = id->Int.fromString->Option.getOrThrow - firstPool
              let batchStart = firstPool + index / batchSize * batchSize
              index >= 2 * batchSize && ranAheadBy >= batchStart - 1
            },
          )
          ->Array.map(({id}) => id),
        )).toEqual((poolsCount, []))
      },
    )
  })

  Async.it("are found through rows an event ahead created", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its polls resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        let indexer = await indexer->indexSwaps(~swap="Link")
        let links: array<link> = await indexer.query("Link")
        t.expect((
          links->Array.length,
          links->Array.filter(
            ({id, runs}) => {
              // The first is of the event nothing ran ahead of.
              let index = id->Int.fromString->Option.getOrThrow
              index > 0 && index < 2 * batchSize && runs !== 2
            },
          ),
        )).toEqual((poolsCount / 2, []))
      },
    )
  })

  // Every batch frees what the ones before it wrote as soon as it is saved, so
  // each token is read back from storage, over and over, as last written.
  Async.it("are right whatever memory lets go of", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its polls resolve on real I/O.
      ~virtualTime=false,
      ~inMemoryObjectsTarget=0,
      async (~indexer, ~source as _) => {
        let indexer = await indexer->indexSwaps
        let tokens: array<token> = await indexer.query("Token")
        t.expect(
          tokens
          ->Array.map(({id, swaps}) => (id, swaps))
          ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b)),
        ).toEqual(
          Array.fromInitializer(
            ~length=tokensCount,
            token => (`0xtoken${token->Int.toString}`, poolsCount / tokensCount),
          ),
        )
      },
    )
  })
})
