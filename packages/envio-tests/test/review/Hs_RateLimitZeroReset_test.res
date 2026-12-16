open Vitest

// HyperSync answers 429 with `x-ratelimit-reset: 0` when the window is about to
// roll over (the header is whole seconds). The indexer must still pace its
// retries: asking again with no wait at all hammers a server that has just
// said it is over the limit.
let port = 19413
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

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
let getServer = () => server.contents->Option.getOrThrow
Async.beforeAll(async () => {
  let created = MockHyperSyncServer.make(~height=lastBlock, ~port)
  created->MockHyperSyncServer.serveChain(ServedEvmChain.hyperSyncChain(~logs, ~height=lastBlock))
  server := Some(created)
})
Async.afterAll(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.make(
  ~configYaml=`
name: hs-rate-limit-zero-reset
rollback_on_reorg: false
chains:
  - id: 1337
    start_block: 1
    end_block: ${lastBlock->Int.toString}
    max_reorg_depth: 0
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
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

describe("A 429 whose reset is zero seconds away", () => {
  Async.it("is not retried again and again within the same instant", async t => {
    let served = getServer()
    let _ = served->MockHyperSyncServer.takeQueries
    let throttled = 200
    for _ in 1 to throttled {
      served->MockHyperSyncServer.pushRawReply({
        status: 429,
        headers: dict{"x-ratelimit-reset": "0"},
      })
    }
    let asked = ref(-1)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~onExit=() => (),
      async (~indexer, ~source as _) => {
        // No time passes on the indexer's clock: only what it does without
        // waiting at all happens here.
        for _ in 1 to 30 {
          await indexer.advanceTime(0)
        }
        asked := served->MockHyperSyncServer.takeQueries->Array.length
      },
    )
    // One query, throttled, and then a wait. A handful would still be a wait.
    t.expect(
      asked.contents < 5,
      ~message=`${asked.contents->Int.toString} queries sent with no wait between them`,
    ).toBe(true)
  })
})
