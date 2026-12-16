open Vitest

// A chain's `contracts` list may name the same contract in two entries, say to
// give a second address its own `start_block`. Config validation accepts it
// (only the same address twice under one contract is refused), so both
// entries' addresses have to be indexed.

let first = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
let second = "0x3333333333333333333333333333333333333333"
// keccak256("Ping()")
let pingSighash = "0xca6e822df923f741dfe968d15d80a18abd25bd1e748bcb9ad81fea5bbb7386af"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19613,
  ~rpcPort=19614,
  ~height=10,
  ~logs=[
    {blockNumber: 3, logIndex: 0, address: first, topics: [pingSighash]},
    {blockNumber: 6, logIndex: 0, address: second, topics: [pingSighash]},
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: contract-listed-twice
rollback_on_reorg: false
contracts:
  - name: Pinger
    events:
      - event: Ping()
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[],
      ~contracts=`
      - name: Pinger
        address: "${first}"
      - name: Pinger
        address: "${second}"
        start_block: 4`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
indexer.onEvent({ contract: "Pinger", event: "Ping" }, async ({ event, context }) =>
  context.Routed.set(routed(event, event.srcAddress)),
);
`,
)

describe("A contract listed in two entries of one chain", () => {
  Async.it("indexes the addresses of both entries", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer =>
        t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
          [
            ServedEvmChain.routed(~chainId=1, ~blockNumber=3, first),
            ServedEvmChain.routed(~chainId=1, ~blockNumber=6, second),
          ]->ServedEvmChain.sorted,
        ),
    )
  )
})
