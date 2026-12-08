open Vitest

// The whole production path for a pushed height, from both kinds of stream:
// a real source against local servers, its height stream (HyperSync's
// `/height/sse`, an RPC's `newHeads` over its `ws` url) run in Rust, and the
// chain's wait answered from a Rust thread. A live run against HyperSync is
// HeightStreamLive_test. Every server listens on a port the OS picks, and each
// test's config is built from the urls they report.

let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let transferred = (~blockNumber): ServedEvmChain.log => {
  blockNumber,
  logIndex: 0,
  address: token,
  topics: [transfer, token->ServedEvmChain.addressTopic, token->ServedEvmChain.addressTopic],
  data: "1"->ServedEvmChain.word,
}

let backfillHead = 10
let newBlock = 11
let logs = [transferred(~blockNumber=3), transferred(~blockNumber=newBlock)]

let hyperSync: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeAll(async () => {
  let server = MockHyperSyncServer.make(~height=backfillHead)
  server->MockHyperSyncServer.serveChain(ServedEvmChain.hyperSyncChain(~logs, ~height=newBlock))
  hyperSync := Some(server)
})
Async.afterAll(async () => hyperSync.contents->Option.forEach(MockHyperSyncServer.close))

// The RPC node: JSON-RPC over HTTP at `rpcHeight`, and `newHeads` over a
// WebSocket that the test pushes heads on.
let rpcHeight = ref(backfillHead)
// Every eth_blockNumber the node has answered.
let blockNumberRequests = ref(0)
let rpcServer = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~getResult=(~method, ~params) => {
    if method === "eth_blockNumber" {
      blockNumberRequests := blockNumberRequests.contents + 1
    }
    ServedEvmChain.rpcResult(~logs, ~height=rpcHeight.contents, ~method, ~params)
  })
)

module WsServer = {
  type socket
  type t
  @module("ws") @new external make: {"port": int} => t = "WebSocketServer"
  @send external onConnection: (t, @as("connection") _, socket => unit) => unit = "on"
  @send external address: t => {"port": int} = "address"
  @send external close: (t, unit => unit) => unit = "close"
  @send external onMessage: (socket, @as("message") _, 'data => unit) => unit = "on"
  // The code the peer's close frame carried: 1005 for a frame without one,
  // 1006 for a connection that ended without any frame.
  @send external onClose: (socket, @as("close") _, int => unit) => unit = "on"
  @send external send: (socket, string) => unit = "send"
  @send external terminate: socket => unit = "terminate"
  @send external toString: 'data => string = "toString"
}

// Every socket the server accepted, those that subscribed to `newHeads`, and
// the close code of each of those that closed.
let sockets: array<WsServer.socket> = []
let subscribers: array<WsServer.socket> = []
let subscriberCloseCodes: array<int> = []
let wsServer: ref<option<WsServer.t>> = ref(None)
Async.beforeAll(async () => {
  let server = WsServer.make({"port": 0})
  server->WsServer.onConnection(socket => {
    sockets->Array.push(socket)->ignore
    socket->WsServer.onMessage(
      data =>
        if data->WsServer.toString->String.includes("eth_subscribe") {
          socket->WsServer.send(`{"jsonrpc":"2.0","id":1,"result":"0xsub"}`)
          socket->WsServer.onClose(code => subscriberCloseCodes->Array.push(code)->ignore)
          subscribers->Array.push(socket)->ignore
        },
    )
  })
  wsServer := Some(server)
})
Async.afterAll(async () =>
  switch wsServer.contents {
  | Some(server) =>
    // The server waits for every connection to end before it closes, and a
    // test that failed may have left its indexer's open, subscribed or not.
    sockets->Array.forEach(WsServer.terminate)
    await Promise.make((resolve, _) => server->WsServer.close(() => resolve()))
  | None => ()
  }
)

let pushHead = blockNumber =>
  subscribers->Array.forEach(socket =>
    socket->WsServer.send(
      `{"jsonrpc":"2.0","method":"eth_subscription","params":{"subscription":"0xsub","result":{"number":"${ServedEvmChain.hex(
          blockNumber,
        )}"}}}`,
    )
  )

let scenario = (~name, ~source) =>
  Scenario.make(
    ~configYaml=`
name: ${name}
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1337${source}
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

let hyperSyncScenario = () =>
  scenario(
    ~name="height-stream-served-hypersync",
    ~source=`
    hypersync_config:
      url: ${hyperSync.contents->Option.getOrThrow->MockHyperSyncServer.url}`,
  )

// Polls a minute apart, so within the test only the stream can bring a head.
let rpcScenario = () =>
  scenario(
    ~name="height-stream-served-rpc",
    ~source=`
    rpc:
      url: ${rpcServer().url}
      ws: ws://127.0.0.1:${(
        wsServer.contents->Option.getOrThrow->WsServer.address
      )["port"]->Int.toString}
      for: sync
      polling_interval: 60000`,
  )

// Polls a tenth of a second apart and has no stream, so polling is all that
// carries its wait at the head.
let rpcPollingScenario = () =>
  scenario(
    ~name="height-stream-served-rpc-polling",
    ~source=`
    rpc:
      url: ${rpcServer().url}
      for: sync
      polling_interval: 100`,
  )

type seen = {id: string}

let waitForSeen = async (indexer: IndexerRunner.t, id) => {
  let deadline = Date.now() +. 10_000.
  let seen = async () => {
    let rows: array<seen> = await indexer.query("Seen")
    rows->Array.some(row => row.id === id)
  }
  while !(await seen()) {
    if Date.now() > deadline {
      JsError.throwWithMessage(`Timed out waiting for block ${id} to be indexed`)
    }
    await Utils.delay(10)
  }
}

let count = async (indexer: IndexerRunner.t, name, ~method=?) =>
  (await indexer.metric(name))
  ->Array.filter(({labels}) =>
    method->Option.mapOr(true, m => labels->Dict.get("method") === Some(m))
  )
  ->Array.map(({value}) => value)

// The wait at the head opens the stream, and polls only until the stream
// accounts for the head it came up on. A second without a new poll is the
// stream carrying the wait alone: from there only a push can move the height.
let waitForPollingToStop = async (indexer: IndexerRunner.t, ~method) => {
  let deadline = Date.now() +. 10_000.
  let polls = ref(await indexer->count("envio_source_request_total", ~method))
  let quietSince = ref(Date.now())
  while Date.now() -. quietSince.contents < 1_000. {
    if Date.now() > deadline {
      JsError.throwWithMessage(`Polling with ${method} never stopped for the stream`)
    }
    await Utils.delay(50)
    let now = await indexer->count("envio_source_request_total", ~method)
    if now != polls.contents {
      polls := now
      quietSince := Date.now()
    }
  }
}

let streamMetrics = async indexer => (
  await indexer->count("envio_source_height_stream_connects_total"),
  await indexer->count("envio_source_height_stream_disconnects_total"),
  await indexer->count("envio_source_request_total", ~method="heightPush"),
)

describe("A pushed height, end to end", () => {
  Async.it("Indexes a new block as soon as HyperSync's stream pushes its height", async t => {
    await hyperSyncScenario()->Scenario.run(
      ~yamlSources=true,
      // A real source against a local server: it resolves on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer->waitForSeen("3")
        await indexer.waitUntilReady()
        await indexer->waitForPollingToStop(~method="getHeight")

        hyperSync.contents
        ->Option.getOrThrow
        ->MockHyperSyncServer.setHeight(newBlock)
        await indexer->waitForSeen(Int.toString(newBlock))

        t.expect(await indexer->streamMetrics).toEqual((["1"], [], ["1"]))
      },
    )
  })

  Async.it("Indexes a new block as soon as an RPC's newHeads pushes it", async t => {
    await rpcScenario()->Scenario.run(
      ~yamlSources=true,
      // A real RPC source and its stream against local servers: real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer->waitForSeen("3")
        await indexer.waitUntilReady()
        await Scenario.waitUntil(
          () => subscribers->Array.length > 0,
          ~message="the newHeads subscription",
        )
        await indexer->waitForPollingToStop(~method="eth_blockNumber")

        rpcHeight := newBlock
        pushHead(newBlock)
        await indexer->waitForSeen(Int.toString(newBlock))

        t.expect(await indexer->streamMetrics).toEqual((["1"], [], ["1"]))
      },
    )
  })

  // https://github.com/enviodev/hyperindex/pull/1904
  Async.it("Closes the newHeads stream with a close frame when the indexer stops", async t => {
    let subscribedBefore = subscribers->Array.length
    await rpcScenario()->Scenario.run(
      ~yamlSources=true,
      // A real RPC source and its stream against local servers: real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer.waitUntilReady()
        await Scenario.waitUntil(
          () => subscribers->Array.length > subscribedBefore,
          ~message="the newHeads subscription",
        )
      },
    )
    await Scenario.waitUntil(
      () => subscriberCloseCodes->Array.length === subscribers->Array.length,
      ~message="the stopped indexer to close its newHeads stream",
    )
    // Said goodbye with a close frame rather than dropping the connection.
    t.expect(subscriberCloseCodes).toEqual(subscribers->Array.map(_ => 1005))
  })

  // https://github.com/enviodev/hyperindex/pull/1904
  Async.it("Stops polling for a new block when the indexer stops", async t => {
    await rpcPollingScenario()->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: it resolves on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer.waitUntilReady()
        let polledBefore = blockNumberRequests.contents
        await Scenario.waitUntil(
          () => blockNumberRequests.contents > polledBefore,
          ~message="the wait at the head to poll",
        )
      },
    )
    // A poll already on its way may still land.
    await Utils.delay(200)
    let polledAtStop = blockNumberRequests.contents
    await Utils.delay(1_000)
    t.expect(blockNumberRequests.contents).toBe(polledAtStop)
  })
})
