open Vitest

// An RPC url carrying basic-auth credentials (`https://user:password@host`).
// The source is named by its host so that a key in the url never reaches the
// logs or the metrics; the userinfo part must not either.
let port = 19412
let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let lastBlock = 5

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

let _ = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.start(~port, ~handler=body => {
    let request = body->JSON.parseOrThrow
    let fields = request->JSON.Decode.object->Option.getOrThrow
    let method = fields->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow
    let params = fields->Dict.getUnsafe("params")
    (
      200,
      JSON.stringify(
        JSON.Object(
          dict{
            "jsonrpc": JSON.String("2.0"),
            "id": fields->Dict.get("id")->Option.getOr(Null),
            "result": ServedEvmChain.rpcResult(~logs, ~height=lastBlock, ~method, ~params),
          },
        ),
      ),
    )
  })
)

let scenario = Scenario.make(
  ~configYaml=`
name: hs-rpc-url-credentials
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    end_block: ${lastBlock->Int.toString}
    max_reorg_depth: 0
    rpc:
      url: http://alice:s3cretpassw0rd@127.0.0.1:${port->Int.toString}
      for: sync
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

describe("An RPC url with basic-auth credentials", () => {
  Async.it("indexes without writing the password to the logs or the metrics", async t => {
    let exited = ref(false)
    let result = ref(None)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        await Scenario.waitUntil(
          () => exited.contents,
          ~message="the chain to reach its end block",
          ~timeoutMs=20000.,
        )
        let rows: array<seen> = await indexer.query("Seen")
        let metrics = await indexer.metric("envio_source_request_total")
        result :=
          Some((
            rows->Array.length,
            indexer.allLogsAsJson()
            ->Array.filter(
              line => JSON.stringify(JSON.Object(line))->String.includes("s3cretpassw0rd"),
            )
            ->Array.length,
            metrics->JSON.stringifyAny->Option.getOr("")->String.includes("s3cretpassw0rd"),
          ))
      },
    )
    t.expect(result.contents).toEqual(Some((lastBlock, 0, false)))
  })
})
