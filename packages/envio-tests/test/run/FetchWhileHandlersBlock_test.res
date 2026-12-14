open Vitest

// https://github.com/enviodev/hyperindex/pull/1972
// A handler that keeps the JavaScript thread busy must not stop fetching: the
// engine runs on its own thread, so the next queries go out while the handler
// runs. HyperSync is a real local server that ends every page after one block,
// so the backfill takes a query per block.
let hyperSyncPort = 18781

let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let lastBlock = 200
let blockedMillis = 500

let logs = Array.fromInitializer(~length=lastBlock, index => {
  let blockNumber = index + 1
  let log: ServedEvmChain.log = {
    blockNumber,
    logIndex: 0,
    address: token,
    topics: [transfer, token->ServedEvmChain.addressTopic, token->ServedEvmChain.addressTopic],
    data: blockNumber->ServedEvmChain.hex->ServedEvmChain.dropPrefix->ServedEvmChain.word,
  }
  log
})

let hyperSync: ref<option<MockHyperSyncServer.t>> = ref(None)
let queriesSeen = ref(0)

// What the handler reads, through the process's global object: the handler
// module is the scenario's own source, loaded in this process.
let setQueriesSeen: (unit => int) => unit = %raw(`fn => { globalThis.envioTestQueriesSeen = fn }`)

Async.beforeAll(async () => {
  let server = MockHyperSyncServer.make(~height=lastBlock, ~port=hyperSyncPort)
  server->MockHyperSyncServer.serveChain({
    ...ServedEvmChain.hyperSyncChain(~logs, ~height=lastBlock),
    blocksPerPage: 1,
  })
  hyperSync := Some(server)
  setQueriesSeen(() => {
    queriesSeen := queriesSeen.contents + server->MockHyperSyncServer.takeQueriesJson->Array.length
    queriesSeen.contents
  })
})
Async.afterAll(async () => hyperSync.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: fetch-while-handlers-block
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    end_block: ${lastBlock->Int.toString}
    max_reorg_depth: 0
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}
    contracts:
      - name: Token
        address: "${token}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Blocked {
  id: ID!
  queriesBefore: Int!
  queriesAfter: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

const queriesSeen = (globalThis as unknown as { envioTestQueriesSeen: () => number })
  .envioTestQueriesSeen;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  if (event.block.number === 1) {
    const queriesBefore = queriesSeen();
    const until = Date.now() + ${blockedMillis->Int.toString};
    while (Date.now() < until) {}
    const queriesAfter = queriesSeen();
    context.Blocked.set({ id: "1", queriesBefore, queriesAfter });
  }
});
`,
)

type blocked = {queriesBefore: int, queriesAfter: int}

describe("A handler that keeps the JavaScript thread busy", () => {
  Async.it("Doesn't stop the next queries from going out", async t => {
    let exited = ref(false)
    await scenario->Scenario.run(
      ~yamlSources=true,
      // Real time: on virtual time the engine runs in lockstep on the
      // JavaScript thread, and HyperSync is a real server answering over I/O.
      ~virtualTime=false,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        let deadline = Date.now() +. 30_000.
        while !exited.contents {
          if Date.now() > deadline {
            JsError.throwWithMessage("Timed out waiting for the backfill to the end block")
          }
          await Utils.delay(10)
        }
        let rows: array<blocked> = await indexer.query("Blocked")
        let {queriesBefore, queriesAfter} = rows->Array.getUnsafe(0)
        // On the JavaScript thread, the fetch loop waits for the handler, and
        // at most the query already on its way lands meanwhile.
        t.expect(queriesAfter - queriesBefore).toBeGreaterThan(5)
      },
    )
  })
})
