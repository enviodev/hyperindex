open Vitest

// A batch arrives with the rows its handlers read by id, once earlier batches
// showed how the ids follow from an event: here from its param, and from a
// field of the row that names. So handlers past the first batches wait for no
// read, though only storage has the rows.
let port = 18817
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

let firstPool = 1000
let poolsCount = 80
let batchSize = 20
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

let logs = Array.concat(
  [log(~blockNumber=seedBlock, ~signature="event Seed(uint256)", ~value=poolsCount)],
  Array.fromInitializer(~length=poolsCount, index =>
    log(
      ~blockNumber=headAfterSeeding + 1 + index,
      ~signature="event Swap(uint256)",
      ~value=firstPool + index,
    )
  ),
)

let height = ref(headAfterSeeding)
let server = ref(None)
Async.beforeAll(async () =>
  server :=
    Some(
      await MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
        ServedEvmChain.rpcResult(~logs, ~height=height.contents, ~method, ~params)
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
}

type Swap {
  id: ID!
  symbol: String!
  waited: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Exchange", event: "Seed" }, async ({ event, context }) => {
  for (let pool = ${firstPool->Int.toString}; pool < ${(firstPool + poolsCount)
      ->Int.toString}; pool++) {
    context.Pool.set({ id: "pool-" + pool, token: "0xToken" + pool * 7 });
    context.Token.set({ id: "0xtoken" + pool * 7, symbol: "T" + pool });
  }
});

indexer.onEvent({ contract: "Exchange", event: "Swap" }, async ({ event, context }) => {
  let waited = false;
  const turn = setImmediate(() => { waited = true; });
  const pool = await context.Pool.getOrThrow("pool-" + event.params.pool);
  const token = await context.Token.getOrThrow(pool.token.toLowerCase());
  clearImmediate(turn);
  context.Swap.set({ id: String(event.params.pool), symbol: token.symbol, waited });
});
`,
)

type swap = {id: string, symbol: string, waited: bool}

let waitForBlock = (indexer: IndexerRunner.t, blockNumber) =>
  Scenario.waitUntilAsync(
    async () =>
      (await indexer.queryChains())->Array.every(chain => chain.progressBlock === blockNumber),
    ~message=`block ${blockNumber->Int.toString} to be stored`,
    ~timeoutMs=20_000.,
  )

describe("Rows handlers read by id", () => {
  Async.it("come with the batch once earlier ones showed which", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its polls resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer->waitForBlock(headAfterSeeding)
        // The restarted run knows none of the rows the first one wrote.
        let indexer = await indexer.restart()
        height := lastBlock
        await indexer->waitForBlock(lastBlock)

        let swaps: array<swap> = await indexer.query("Swap")
        let handled = await indexer.metric("envio_processing_handler_total")
        t.expect((
          swaps
          ->Array.toSorted((a, b) => String.compare(a.id, b.id))
          ->Array.slice(~start=2 * batchSize),
          // Each once, those of the first batch too, which run early.
          handled->Array.map(({value}) => value),
        )).toEqual((
          Array.fromInitializer(
            ~length=poolsCount - 2 * batchSize,
            index => {
              let pool = (firstPool + 2 * batchSize + index)->Int.toString
              {id: pool, symbol: "T" ++ pool, waited: false}
            },
          ),
          [poolsCount->Int.toString],
        ))
      },
    )
  })
})
