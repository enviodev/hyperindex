open Vitest

// `Run_RpcReorgWhileStopped` through the real HyperSync client, against a
// local HyperSync server. The indexer stops at the head, the chain replaces
// the last blocks it indexed, and it starts again under a head further ahead
// than `max_reorg_depth`. The first page after the restart carries HyperSync's
// rollback guard, whose parent hash names the new block at the stored tip.
let port = 18841
let maxReorgDepth = 50
let headWhenStopped = 100
// The reorg replaces blocks 95 to 100: six blocks, well within the depth.
let reorgedFrom = 95

let token = "0x1000000000000000000000000000000000000001"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let blockHash = (blockNumber, ~hasReorged) =>
  "0x" ++
  (hasReorged && blockNumber >= reorgedFrom ? "f" : "0") ++
  blockNumber->Int.toString(~radix=16)->String.padStart(63, "0")

// One transfer every tenth block up to the block the indexer stops at. The new
// fork's block 100 carries another value than the block it replaced.
let chain = (~hasReorged, ~height): MockHyperSyncServer.chain => {
  blocks: Array.fromInitializer(~length=height + 1, number => JSON.Object(
    dict{
      "number": JSON.Number(number->Int.toFloat),
      "timestamp": JSON.Number(number->Int.toFloat),
      "hash": JSON.String(number->blockHash(~hasReorged)),
    },
  )),
  logs: Array.fromInitializer(~length=headWhenStopped / 10, index => {
    let blockNumber = (index + 1) * 10
    let value = hasReorged && blockNumber >= reorgedFrom ? blockNumber + 1000 : blockNumber
    JSON.Object(
      dict{
        "block_number": JSON.Number(blockNumber->Int.toFloat),
        "log_index": JSON.Number(0.),
        "transaction_index": JSON.Number(0.),
        "address": JSON.String(token),
        "data": JSON.String(
          value->ServedEvmChain.hex->ServedEvmChain.dropPrefix->ServedEvmChain.word,
        ),
        "topic0": JSON.String(transferSighash),
        "topic1": JSON.String(token->ServedEvmChain.addressTopic),
        "topic2": JSON.String(token->ServedEvmChain.addressTopic),
      },
    )
  }),
}

let server: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeEach(async () => {
  let created = MockHyperSyncServer.make(~height=headWhenStopped, ~port)
  created->MockHyperSyncServer.serveChain(chain(~hasReorged=false, ~height=headWhenStopped))
  server := Some(created)
})
Async.afterEach(async () => server.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = Scenario.makeWithEnvironmentVariable(
  "ENVIO_API_TOKEN",
  Some(MockHyperSyncServer.apiToken),
  () =>
    Scenario.make(
      ~configYaml=`
name: hypersync-reorg-while-stopped-served
rollback_on_reorg: true
chains:
  - id: 1337
    start_block: 1
    max_reorg_depth: ${maxReorgDepth->Int.toString}
    hypersync_config:
      url: ${ServedEvmChain.url(port)}
    contracts:
      - name: Token
        address: "${token}"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
      ~schema=`
type Transfer {
  id: ID!
  value: BigInt!
}
`,
      ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Transfer.set({ id: \`\${event.block.number}\`, value: event.params.value });
});
`,
    ),
)

type transfer = {id: string, value: bigint}

let progressIs = async (indexer: IndexerRunner.t, block) =>
  (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value) == [
      block->Int.toString,
    ]

let valueOfBlock100 = transfers =>
  transfers->Array.find(({id}) => id === "100")->Option.map(({value}) => value)

let case = (name, ~headWhenRestarted) =>
  Async.it(name, async t => {
    let served = server.contents->Option.getOrThrow
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real HyperSync client against a local server: its reads resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await Scenario.waitUntilAsync(
          () => indexer->progressIs(headWhenStopped),
          ~message="the head it stops at",
          ~timeoutMs=15_000.,
        )
        let beforeStop: array<transfer> = await indexer.query("Transfer")

        served->MockHyperSyncServer.serveChain(chain(~hasReorged=true, ~height=headWhenRestarted))
        served->MockHyperSyncServer.setHeight(headWhenRestarted)
        // The rollback guard of the first page after the restart, from a
        // server that still holds every block of the range in memory: the
        // head, and the parent of the range's first block, which is the new
        // block 100.
        served->MockHyperSyncServer.pushResponse({
          nextBlock: headWhenRestarted + 1,
          rollbackGuard: JSON.Object(
            dict{
              "blockNumber": JSON.Number(headWhenRestarted->Int.toFloat),
              "timestamp": JSON.Number(headWhenRestarted->Int.toFloat),
              "hash": JSON.String(headWhenRestarted->blockHash(~hasReorged=true)),
              "firstBlockNumber": JSON.Number((headWhenStopped + 1)->Int.toFloat),
              "firstParentHash": JSON.String(headWhenStopped->blockHash(~hasReorged=true)),
            },
          ),
        })
        let restarted = await indexer.restart()
        await Scenario.waitUntilAsync(
          () => restarted->progressIs(headWhenRestarted),
          ~message="the head it restarts under",
          ~timeoutMs=15_000.,
        )
        let afterRestart: array<transfer> = await restarted.query("Transfer")

        t.expect((beforeStop->valueOfBlock100, afterRestart->valueOfBlock100)).toEqual((
          Some(100n),
          Some(1100n),
        ))
      },
    )
  })

describe("A reorg of the last indexed blocks while the indexer is stopped (HyperSync)", () => {
  // Control: the head is still within max_reorg_depth of the stored block.
  case(
    "is rolled back on a restart that finds the head within max_reorg_depth",
    ~headWhenRestarted=120,
  )
  case(
    "is rolled back on a restart that finds the head past max_reorg_depth",
    ~headWhenRestarted=200,
  )
})
