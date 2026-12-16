open Vitest

// An event signature in config.yaml may spell a type by its Solidity alias:
// `uint` is `uint256` and `int` is `int256`. The topic0 a log carries is the
// hash of the canonical signature, so `Transfer(address,address,uint)` has to
// select the same logs as `Transfer(address,address,uint256)`.

let token = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
let alice = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
let bob = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
// keccak256("Transfer(address,address,uint256)")
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19611,
  ~rpcPort=19612,
  ~height=10,
  ~logs=[
    {
      blockNumber: 5,
      logIndex: 0,
      address: token,
      topics: [
        transferSighash,
        alice->ServedEvmChain.addressTopic,
        bob->ServedEvmChain.addressTopic,
      ],
      data: 7n->ServedEvmChain.uintTopic,
    },
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: event-sig-uint-alias
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint value)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[2],
      ~contracts=`
      - name: Token
        address: "${token}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) =>
  context.Routed.set(routed(event, "Transfer-" + event.params.value)),
);
`,
)

describe("An event signature spelling uint256 as uint", () => {
  Async.it("indexes the Transfer logs the chain emits, over HyperSync and RPC", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer =>
        t.expect(await indexer->ServedEvmChain.readRouted).toEqual([
          ServedEvmChain.routed(~chainId=1, ~blockNumber=5, "Transfer-7"),
          ServedEvmChain.routed(~chainId=2, ~blockNumber=5, "Transfer-7"),
        ]),
    )
  )
})
