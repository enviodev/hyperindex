open Vitest

// The whole production path for a pushed height: a real HyperSync source
// against a local server, whose height stream (`/height/sse`) runs in Rust and
// answers the chain's wait from a Rust thread.
let hyperSyncPort = 18741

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
  let server = MockHyperSyncServer.make(~height=backfillHead, ~port=hyperSyncPort)
  server->MockHyperSyncServer.serveChain(ServedEvmChain.hyperSyncChain(~logs, ~height=newBlock))
  hyperSync := Some(server)
})
Async.afterAll(async () => hyperSync.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: height-stream-served
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1337
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}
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

describe("A HyperSync source's height stream", () => {
  Async.it("Indexes a new block as soon as the stream pushes its height", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real HyperSync source against a local server: it resolves on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await indexer->waitForSeen("3")
        await indexer.waitUntilReady()

        let count = async (name, ~method=?) =>
          (await indexer.metric(name))
          ->Array.filter(
            ({labels}) => method->Option.mapOr(true, m => labels->Dict.get("method") === Some(m)),
          )
          ->Array.map(({value}) => value)
        // The wait at the head opens the stream, and polls only until the
        // stream accounts for the head it came up on. Polled every 400ms
        // before then, so a second without a poll is the stream carrying the
        // wait alone: from here only a push can move the height.
        let deadline = Date.now() +. 10_000.
        let polls = ref(await count("envio_source_request_total", ~method="getHeight"))
        let quietSince = ref(Date.now())
        while Date.now() -. quietSince.contents < 1_000. && Date.now() < deadline {
          await Utils.delay(50)
          let now = await count("envio_source_request_total", ~method="getHeight")
          if now != polls.contents {
            polls := now
            quietSince := Date.now()
          }
        }

        hyperSync.contents
        ->Option.getOrThrow
        ->MockHyperSyncServer.setHeight(newBlock)
        await indexer->waitForSeen(Int.toString(newBlock))

        t.expect((
          await count("envio_source_height_stream_connects_total"),
          await count("envio_source_height_stream_disconnects_total"),
          await count("envio_source_request_total", ~method="heightPush"),
        )).toEqual((["1"], [], ["1"]))
      },
    )
  })
})
