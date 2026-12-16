open Vitest

// An RPC entry with `headers` (an Authorization bearer token for a gated
// endpoint) and a `ws` url. config.yaml documents `headers` as "sent with
// every request to this RPC endpoint". The newHeads WebSocket handshake to the
// same provider needs them too: without them a gated provider refuses the
// upgrade and the indexer silently polls instead.

let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let logs: array<ServedEvmChain.log> = [
  {
    blockNumber: 3,
    logIndex: 0,
    address: token,
    topics: [transfer, token->ServedEvmChain.addressTopic, token->ServedEvmChain.addressTopic],
    data: "1"->ServedEvmChain.word,
  },
]
let head = 10

let rpcServer = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~getResult=(~method, ~params) =>
    ServedEvmChain.rpcResult(~logs, ~height=head, ~method, ~params)
  )
)

module WsServer = {
  type socket
  type request = {headers: dict<string>}
  type t
  @module("ws") @new external make: {"port": int} => t = "WebSocketServer"
  @send
  external onConnection: (t, @as("connection") _, (socket, request) => unit) => unit = "on"
  @send external address: t => {"port": int} = "address"
  @send external close: (t, unit => unit) => unit = "close"
  @send external onMessage: (socket, @as("message") _, 'data => unit) => unit = "on"
  @send external send: (socket, string) => unit = "send"
  @send external terminate: socket => unit = "terminate"
  @send external toString: 'data => string = "toString"
}

let sockets: array<WsServer.socket> = []
// The Authorization header of every handshake the server accepted.
let handshakeAuthorizations: array<option<string>> = []
let wsServer: ref<option<WsServer.t>> = ref(None)
Async.beforeAll(async () => {
  let server = WsServer.make({"port": 0})
  server->WsServer.onConnection((socket, request) => {
    sockets->Array.push(socket)->ignore
    handshakeAuthorizations->Array.push(request.headers->Dict.get("authorization"))->ignore
    socket->WsServer.onMessage(
      data =>
        if data->WsServer.toString->String.includes("eth_subscribe") {
          socket->WsServer.send(`{"jsonrpc":"2.0","id":1,"result":"0xsub"}`)
        },
    )
  })
  wsServer := Some(server)
})
Async.afterAll(async () =>
  switch wsServer.contents {
  | Some(server) =>
    sockets->Array.forEach(WsServer.terminate)
    await Promise.make((resolve, _) => server->WsServer.close(() => resolve()))
  | None => ()
  }
)

let scenario = () =>
  Scenario.make(
    ~configYaml=`
name: hs-rpc-ws-headers
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1337
    rpc:
      url: ${rpcServer().url}
      ws: ws://127.0.0.1:${(
        wsServer.contents->Option.getOrThrow->WsServer.address
      )["port"]->Int.toString}
      for: sync
      headers:
        Authorization: Bearer gated-endpoint-token
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "${token}"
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

describe("An RPC with headers and a ws url", () => {
  Async.it("sends the headers with the newHeads WebSocket handshake", async t => {
    await scenario()->Scenario.run(
      ~yamlSources=true,
      async (~indexer, ~source as _) => {
        await indexer.waitUntilReady()
        await Scenario.waitUntil(
          () => handshakeAuthorizations->Array.length > 0,
          ~message="the newHeads WebSocket to connect",
          ~timeoutMs=10_000.,
        )
        t.expect(handshakeAuthorizations->Array.get(0)).toEqual(
          Some(Some("Bearer gated-endpoint-token")),
        )
      },
    )
  })
})
