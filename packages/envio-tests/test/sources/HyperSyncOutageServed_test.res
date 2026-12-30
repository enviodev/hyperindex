open Vitest

// https://github.com/enviodev/hyperindex/issues/1818
// HyperSync refuses every query for a while, with a healthy RPC fallback, both
// real sources against local servers. Reading history from an RPC takes a
// request per block and per transaction, so the outage must not reach it.
let hyperSyncPort = 18781
let rpcPort = 18782

let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let lastBlock = 20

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

let rpcMethods: array<string> = []

let _ = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~port=rpcPort, ~getResult=(~method, ~params) => {
    rpcMethods->Array.push(method)
    ServedEvmChain.rpcResult(~logs, ~height=lastBlock, ~method, ~params)
  })
)

let hyperSync: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeAll(async () => {
  let server = MockHyperSyncServer.make(~height=lastBlock, ~port=hyperSyncPort)
  server->MockHyperSyncServer.serveChain(ServedEvmChain.hyperSyncChain(~logs, ~height=lastBlock))
  // The client asks twice before it reports a failure.
  for _ in 1 to 16 {
    server->MockHyperSyncServer.pushRawReply({status: 503, body: "unavailable"})
  }
  hyperSync := Some(server)
})
Async.afterAll(async () => hyperSync.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: hypersync-outage
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    end_block: ${lastBlock->Int.toString}
    max_reorg_depth: 0
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: fallback
    contracts:
      - name: Token
        address: "${token}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.block.number}\` });
});
`,
)

type seen = {id: string}

describe("A HyperSync outage during historical sync", () => {
  Async.it("is waited out, without asking the RPC fallback for anything", async t => {
    let exited = ref(false)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        let steps = ref(0)
        while !exited.contents && steps.contents < 200 {
          await indexer.advanceTime(1_000)
          steps := steps.contents + 1
        }
        let rows: array<seen> = await indexer.query("Seen")
        t.expect((
          exited.contents,
          rows->Array.length,
          rpcMethods,
          indexer.infoAndAboveLogs()
          ->Array.filterMap(({msg}) => msg->String.includes("RPC fallback") ? Some(msg) : None)
          ->Array.at(0)
          ->Option.map(msg => msg->String.split(". ")->Array.slice(~start=-2)->Array.join(". ")),
        )).toEqual((
          true,
          lastBlock,
          [],
          Some(
            "Historical sync waits for HyperSync and continues once it answers. The RPC fallback is only used after every chain has caught up; to read an EVM chain's history from the RPC now, set its `for` to `sync` in config.yaml.",
          ),
        ))
      },
    )
  })
})
