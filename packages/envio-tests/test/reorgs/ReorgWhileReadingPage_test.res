open Vitest

// A reorg can land while an RPC source reads one page: the logs and the lower
// headers come from the old branch, the last header from the new one. All that
// says so is the last header's parentHash, against the hash the logs of the
// block below carry.
let port = 18743
let contractAddress = "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
let transferTopic = "0x248dd4076d0a389d795107efafd558ce7f31ae37b441ccb9a599c60868f480d5"

type branch = Old | New

let height = ref(3)
// What the node answered from the old branch, each request once.
let answeredFromOldBranch: Utils.Set.t<string> = Utils.Set.make()

let hashOf = (blockNumber, branch) =>
  ServedEvmChain.word(
    (branch === New && blockNumber >= 2 ? "b" : "a") ++
    blockNumber->ServedEvmChain.hex->ServedEvmChain.dropPrefix,
  )
let valueIn = branch =>
  switch branch {
  | Old => 1
  | New => 2
  }

// Block 3, with no event, is only ever answered from the new branch: the node
// switched while it read the page.
let branchFor = request =>
  if answeredFromOldBranch->Utils.Set.has(request) {
    New
  } else {
    answeredFromOldBranch->Utils.Set.add(request)->ignore
    Old
  }

let getLogs = filter => {
  let quantityOf = field => filter->Dict.get(field)->Option.map(ServedEvmChain.quantity)
  switch (quantityOf("fromBlock"), quantityOf("toBlock")) {
  | (Some(fromBlock), Some(toBlock)) if fromBlock <= 2 && 2 <= toBlock =>
    let branch = branchFor("logs")
    [
      dict{
        "address": JSON.String(contractAddress),
        "topics": JSON.Array([JSON.String(transferTopic)]),
        "data": JSON.String(branch->valueIn->Int.toString->ServedEvmChain.word),
        "blockNumber": JSON.String("0x2"),
        "blockHash": JSON.String(hashOf(2, branch)),
        "transactionHash": JSON.String("1"->ServedEvmChain.word),
        "transactionIndex": JSON.String("0x0"),
        "logIndex": JSON.String("0x0"),
        "removed": JSON.Boolean(false),
      },
    ]
  | _ => []
  }->Array.map(log => JSON.Object(log))
}

let getBlock = blockNumber => {
  let branch = blockNumber >= 3 ? New : branchFor(`header ${blockNumber->Int.toString}`)
  JSON.Object(
    dict{
      "number": JSON.String(blockNumber->ServedEvmChain.hex),
      "timestamp": JSON.String(blockNumber->ServedEvmChain.hex),
      "hash": JSON.String(hashOf(blockNumber, branch)),
      "parentHash": JSON.String(hashOf(blockNumber - 1, branch)),
      "logsBloom": JSON.String("0x" ++ String.repeat("0", 512)),
      "transactions": JSON.Array([]),
    },
  )
}

let _ = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) => {
    let first = params->JSON.Decode.array->Option.flatMap(params => params[0])
    switch (method, first) {
    | ("eth_chainId", _) => JSON.String(1337->ServedEvmChain.hex)
    | ("eth_blockNumber", _) => JSON.String(height.contents->ServedEvmChain.hex)
    | ("eth_getLogs", Some(JSON.Object(filter))) => JSON.Array(getLogs(filter))
    | ("eth_getBlockByNumber", Some(blockNumber)) => getBlock(blockNumber->ServedEvmChain.quantity)
    | _ => JsError.throwWithMessage(`Unexpected RPC method ${method}`)
    }
  })
)

let scenario = Scenario.make(
  ~configYaml=`
name: reorg-while-reading-page
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:
  - id: 1337
    rpc:
      url: http://127.0.0.1:${port->Int.toString}
      for: sync
      polling_interval: 5
    start_block: 1
    max_reorg_depth: 10
    contracts:
      - name: Token
        address: "${contractAddress}"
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
  context.Transfer.set({ id: String(event.block.number), value: event.params.value });
});
`,
)

type transfer = {id: string, value: bigint}

describe("A reorg while an RPC source reads a page", () => {
  Async.it("isn't lost: the old branch's events are not stored", async t => {
    await scenario->Scenario.run(
      ~yamlSources=true,
      // A real RPC source against a local server: its reads resolve on real I/O.
      ~virtualTime=false,
      async (~indexer, ~source as _) => {
        let waitForBlock = blockNumber =>
          Scenario.waitUntilAsync(
            async () =>
              (await indexer.queryChains())[0]->Option.map(chain => chain.progressBlock) ===
                Some(blockNumber),
            ~message=`block ${blockNumber->Int.toString} to be stored`,
            ~timeoutMs=10_000.,
          )
        await waitForBlock(3)
        height := 4
        await waitForBlock(4)

        let transfers: array<transfer> = await indexer.query("Transfer")
        t.expect(transfers).toEqual([{id: "2", value: 2n}])
      },
    )
  })
})
