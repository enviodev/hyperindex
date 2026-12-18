open Vitest

// Solidity's `uint` and `int` are aliases of `uint256` and `int256`, and a
// log's topic0 hashes the canonical names. An event declared with the alias
// used to select a topic0 no log carries, so the indexer ran and wrote
// nothing. `Token` declares Transfer by signature, `HandWritten` through an
// ABI file that spells the type `uint`. Chain 1 fetches over HyperSync and
// chain 2 over RPC, from the same served logs.

let token = "0x1111111111111111111111111111111111111111"
let handWritten = "0x2222222222222222222222222222222222222222"
let from = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let to = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

// keccak256("Transfer(address,address,uint256)")
let transferTopic0 = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let transfer = (~address, ~blockNumber, value): ServedEvmChain.log => {
  blockNumber,
  logIndex: 0,
  address,
  topics: [transferTopic0, from->ServedEvmChain.addressTopic, to->ServedEvmChain.addressTopic],
  data: ServedEvmChain.uintTopic(value),
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18815,
  ~rpcPort=18816,
  ~height=2,
  ~logs=[
    transfer(~address=token, ~blockNumber=1, 7n),
    transfer(~address=handWritten, ~blockNumber=2, 9n),
  ],
)

let handWrittenAbi = `[
  {
    "type": "event",
    "name": "Transfer",
    "anonymous": false,
    "inputs": [
      { "name": "from", "type": "address", "indexed": true },
      { "name": "to", "type": "address", "indexed": true },
      { "name": "value", "type": "uint", "indexed": false }
    ]
  }
]`

let scenario = Scenario.make(
  ~configYaml=`
name: event-type-alias
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint value)
  - name: HandWritten
    abi_file_path: abis/HandWritten.json
    events:
      - event: Transfer
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Token
        address: "${token}"
      - name: HandWritten
        address: "${handWritten}"`,
    )}
`,
  ~files=dict{"abis/HandWritten.json": handWrittenAbi},
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
type TransferEvent = Routable & { params: { value: bigint } };
const transfer = (name: string) => async ({ event, context }: { event: TransferEvent; context: any }) =>
  context.Routed.set(routed(event, \`\${name}-\${event.params.value}\`));

indexer.onEvent({ contract: "Token", event: "Transfer" }, transfer("Token"));
indexer.onEvent({ contract: "HandWritten", event: "Transfer" }, transfer("HandWritten"));
`,
)

describe("an event declared with the uint shorthand", () => {
  Async.it("indexes the logs whose topic0 hashes uint256, over HyperSync and RPC alike", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer =>
        t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
          [1, 2]
          ->Array.flatMap(
            chainId => [
              ServedEvmChain.routed(~chainId, ~blockNumber=1, "Token-7"),
              ServedEvmChain.routed(~chainId, ~blockNumber=2, "HandWritten-9"),
            ],
          )
          ->ServedEvmChain.sorted,
        ),
    )
  )
})
