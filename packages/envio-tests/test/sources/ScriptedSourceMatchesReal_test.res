open Vitest

// A scenario's scripted source stands in for the real clients, so what it
// reports of a chain has to be what they do. One chain is indexed three times,
// over HyperSync, over RPC and over the scripted source, and the checkpoints
// show which blocks each reported a hash of. A scripted source leaving some out
// makes reorg tests pass or fail for reasons no real run has.
let hyperSyncPort = 18796
let rpcPort = 18797
let head = 300
let lastSafeBlock = 100

let token = "0x1000000000000000000000000000000000000001"
let transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let eventBlocks = [50, 105, 150]

let _ = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort,
  ~rpcPort,
  ~height=head,
  ~logs=eventBlocks->Array.map((blockNumber): ServedEvmChain.log => {
    blockNumber,
    logIndex: 0,
    address: token,
    topics: [transfer, token->ServedEvmChain.addressTopic, token->ServedEvmChain.addressTopic],
    data: "1"->ServedEvmChain.word,
  }),
)

let makeScenario = source =>
  Scenario.make(
    ~configYaml=`
name: scripted-source-matches-real
chains:
  - id: 1337
    start_block: 1
    max_reorg_depth: ${(head - lastSafeBlock - 1)->Int.toString}
    block_lag: 0${source}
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
  context.Seen.set({ id: "" + event.block.number });
});
`,
  )

let hyperSyncScenario = makeScenario(
  `
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}`,
)

let rpcScenario = makeScenario(
  `
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: sync`,
)

type checkpoint = {block: int, events: int, hasHash: bool}

let checkpoints = async (indexer: IndexerRunner.t) =>
  (await indexer.queryCheckpoints())->Array.map(({blockNumber, eventsProcessed, blockHash}) => {
    block: blockNumber,
    events: eventsProcessed,
    hasHash: blockHash->Null.toOption->Option.isSome,
  })

let checkpointsOverRealSource = async scenario => {
  let result = ref([])
  await scenario->Scenario.run(~yamlSources=true, async (~indexer, ~source as _) => {
    // The pages are read over HTTP from the local server.
    await Scenario.waitUntilAsync(
      async () =>
        (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value) == [
            head->Int.toString,
          ],
      ~message=`block ${head->Int.toString}`,
      ~timeoutMs=10_000.,
    )
    await indexer.getBatchWritePromise()
    result := (await checkpoints(indexer))
  })
  result.contents
}

describe("The scripted source against the real ones", () => {
  Async.it("reports the hash of the same blocks", async t => {
    let scripted = ref([])
    await rpcScenario->Scenario.run(
      ~sources=[{chain: 1337}],
      async (~indexer, ~source) => {
        let source = source(1337)
        await Scenario.resolveInitialHeight(~source, ~head)
        await source.respondUpTo(
          head,
          ~items=eventBlocks->Array.map(
            (blockNumber): ScriptedSource.itemMock => {
              event: "Token.Transfer",
              blockNumber,
              logIndex: 0,
              params: dict{
                "from": token->(Utils.magic: string => unknown),
                "to": token->(Utils.magic: string => unknown),
                "value": 1n->(Utils.magic: bigint => unknown),
              },
            },
          ),
        )
        await indexer.getBatchWritePromise()
        scripted := (await checkpoints(indexer))
      },
    )

    // Below the reorg window only the event's block gets a checkpoint.
    let expected = [
      {block: 50, events: 1, hasHash: false},
      ...Array.fromInitializer(
        ~length=head - lastSafeBlock,
        index => {
          let block = lastSafeBlock + 1 + index
          {block, events: eventBlocks->Array.includes(block) ? 1 : 0, hasHash: true}
        },
      ),
    ]
    t.expect({
      "hyperSync": await hyperSyncScenario->checkpointsOverRealSource,
      "rpc": await rpcScenario->checkpointsOverRealSource,
      "scripted": scripted.contents,
    }).toEqual({
      "hyperSync": expected,
      "rpc": expected,
      "scripted": expected,
    })
  })
})
