open Vitest

// An indexer stops at the head, the chain reorgs the last blocks it indexed,
// and by the time it starts again the head is further ahead than
// `max_reorg_depth`. The blocks it indexed were not final when it stopped, so
// the restart should notice they changed and index the chain's own block.
let port = 18823
let maxReorgDepth = 50
let headWhenStopped = 100
let headWhenRestarted = 200
// The reorg replaces blocks 95 to 100: six blocks, well within the depth.
let reorgedFrom = 95

let height = ref(headWhenStopped)
let hasReorged = ref(false)

let contractAddress = "0x1111111111111111111111111111111111111111"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let hex = n => "0x" ++ n->Int.toString(~radix=16)
let word = body => "0x" ++ body->String.padStart(64, "0")
let isOnNewFork = blockNumber => hasReorged.contents && blockNumber >= reorgedFrom
// A block of the new fork has another hash than the one it replaced.
let blockHash = blockNumber =>
  "0x" ++
  (blockNumber->isOnNewFork ? "f" : "0") ++
  blockNumber->Int.toString(~radix=16)->String.padStart(63, "0")
let blockNumberOfHash = hash =>
  hash
  ->String.slice(~start=58, ~end=66)
  ->Int.fromString(~radix=16)
  ->Option.getOrThrow(~message="expected a block hash")
// One transfer every tenth block. The new fork's block 100 carries another
// value than the block it replaced.
let hasTransfer = blockNumber => mod(blockNumber, 10) === 0
let transferValue = blockNumber => blockNumber->isOnNewFork ? blockNumber + 1000 : blockNumber

let blockJson = blockNumber =>
  JSON.parseOrThrow(
    `{"number":"${blockNumber->hex}","timestamp":"${blockNumber->hex}","hash":"${blockNumber->blockHash}","parentHash":"${(blockNumber - 1)
        ->blockHash}"}`,
  )

let logJson = blockNumber =>
  JSON.parseOrThrow(
    `{"address":"${contractAddress}","topics":["${transferSighash}","${word("a")}","${word(
        "b",
      )}"],"data":"${blockNumber
      ->transferValue
      ->Int.toString(~radix=16)
      ->word}","blockNumber":"${blockNumber->hex}","transactionHash":"${word(
        "aa" ++ blockNumber->Int.toString(~radix=16),
      )}","transactionIndex":"0x0","blockHash":"${blockNumber->blockHash}","logIndex":"0x0","removed":false}`,
  )

let quantity = json =>
  json
  ->JSON.Decode.string
  ->Option.getOrThrow(~message="expected a hex quantity")
  ->String.slice(~start=2)
  ->Int.fromString(~radix=16)
  ->Option.getOrThrow(~message="expected a parsable hex quantity")

let mock = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) => {
    let arg = i => params->JSON.Decode.array->Option.getOrThrow->Array.getUnsafe(i)
    switch method {
    | "eth_chainId" => JSON.String(hex(1337))
    | "eth_blockNumber" => JSON.String(height.contents->hex)
    | "eth_getBlockByNumber" =>
      let blockNumber = arg(0)->quantity
      blockNumber > height.contents ? JSON.Null : blockNumber->blockJson
    | "eth_getLogs" =>
      let filter = arg(0)->JSON.Decode.object->Option.getOrThrow
      let (fromBlock, toBlock) = switch filter->Dict.get("blockHash") {
      | Some(hash) =>
        let blockNumber =
          hash->JSON.Decode.string->Option.getOrThrow(~message="expected a hash")->blockNumberOfHash
        (blockNumber, blockNumber)
      | None => (
          filter->Dict.getUnsafe("fromBlock")->quantity,
          filter->Dict.getUnsafe("toBlock")->quantity,
        )
      }
      JSON.Array(
        Array.fromInitializer(~length=height.contents + 1, i => i)
        ->Array.filter(
          blockNumber =>
            blockNumber >= fromBlock && blockNumber <= toBlock && blockNumber->hasTransfer,
        )
        ->Array.map(logJson),
      )
    | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  })
)

let scenario = Scenario.make(
  ~configYaml=`
name: rpc-reorg-while-stopped
rollback_on_reorg: true
chains:
  - id: 1337
    start_block: 1
    max_reorg_depth: ${maxReorgDepth->Int.toString}
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync
    contracts:
      - name: Token
        address: "${contractAddress}"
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
)

type transfer = {id: string, value: bigint}

let progressIs = async (indexer: IndexerRunner.t, block) =>
  (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value) == [
      block->Int.toString,
    ]

describe("A reorg of the last indexed blocks while the indexer is stopped", () => {
  Async.it("is rolled back on a restart that finds the head past max_reorg_depth", async t => {
    let _ = mock()
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its reads resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        await Scenario.waitUntilAsync(
          () => indexer->progressIs(headWhenStopped),
          ~message="the head it stops at",
          ~timeoutMs=15_000.,
        )
        let beforeStop: array<transfer> = await indexer.query("Transfer")

        hasReorged := true
        height := headWhenRestarted
        let restarted = await indexer.restart()
        await Scenario.waitUntilAsync(
          () => restarted->progressIs(headWhenRestarted),
          ~message="the head it restarts under",
          ~timeoutMs=15_000.,
        )
        let afterRestart: array<transfer> = await restarted.query("Transfer")

        let valueOfBlock100 = transfers =>
          transfers->Array.find(({id}) => id === "100")->Option.map(({value}) => value)
        t.expect((beforeStop->valueOfBlock100, afterRestart->valueOfBlock100)).toEqual((
          Some(100n),
          Some(1100n),
        ))
      },
    )
  })
})
