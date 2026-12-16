open Vitest

// config.yaml's `block_lag` is "the number of blocks behind the chain head that
// the indexer should lag". A chain whose only handlers are block handlers
// reading the number alone fetches nothing, and nothing holds its block
// handlers back: they run right up to the head.

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19943,
  ~rpcPort=19944,
  ~height=20,
  ~logs=[],
)

let scenario = Scenario.make(
  ~configYaml=`
name: buf-on-block-only-block-lag
rollback_on_reorg: false
chains:
  - id: 1
    start_block: 1
    block_lag: 5
    rpc:
      url: ${ServedEvmChain.url(served.rpcPort)}
      for: sync
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock({ name: "EveryBlock" }, async ({ block, context }) => {
  context.Routed.set({ id: String(block.number).padStart(3, "0") });
});
`,
)

describe("A chain with only block handlers and block_lag: 5", () => {
  Async.it("runs them no closer to the head than the lag", async t =>
    await scenario->Scenario.run(
      ~yamlSources=true,
      async (~indexer, ~source as _) => {
        // The height is read over real I/O.
        await Scenario.waitUntilAsync(
          async () => (await indexer->ServedEvmChain.readRouted)->Array.length >= 15,
          ~message="the block handlers to run",
        )
        await indexer.advanceTime(1000)
        t.expect((await indexer->ServedEvmChain.readRouted)->Array.at(-1)).toEqual(Some("015"))
      },
    )
  )
})
