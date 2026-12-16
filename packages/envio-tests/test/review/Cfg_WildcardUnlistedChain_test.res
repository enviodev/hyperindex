open Vitest

// config.yaml defines the Pinger contract under chain 1 only, with no
// address. A wildcard handler for it should index chain 1, the chain the user
// put it on, and leave chain 2 alone: chain 2 never names Pinger.

let emitter = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
let pingSighash = "0xca6e822df923f741dfe968d15d80a18abd25bd1e748bcb9ad81fea5bbb7386af"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19631,
  ~rpcPort=19632,
  ~height=10,
  ~logs=[{blockNumber: 3, logIndex: 0, address: emitter, topics: [pingSighash]}],
)

let url = ServedEvmChain.url(19631)
let scenario = Scenario.make(
  ~configYaml=`
name: wildcard-unlisted-chain
rollback_on_reorg: false
chains:
  - id: 1
    start_block: 1
    end_block: 10
    hypersync_config:
      url: ${url}
    contracts:
      - name: Pinger
        events:
          - event: Ping()
  - id: 2
    start_block: 1
    end_block: 10
    hypersync_config:
      url: ${url}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
indexer.onEvent({ contract: "Pinger", event: "Ping", wildcard: true }, async ({ event, context }) =>
  context.Routed.set(routed(event, "ping")),
);
`,
)

describe("A wildcard handler of a contract only chain 1 lists", () => {
  Async.it("indexes the contract on chain 1 only", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer =>
        t.expect(await indexer->ServedEvmChain.readRouted).toEqual([
          ServedEvmChain.routed(~chainId=1, ~blockNumber=3, "ping"),
        ]),
    )
  )
})
