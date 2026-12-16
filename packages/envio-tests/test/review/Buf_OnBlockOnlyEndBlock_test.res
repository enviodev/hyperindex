open Vitest

// A chain whose only handlers are block handlers reading the number alone
// fetches nothing, so no query is there to stop at the chain's end_block:
// its block handlers run past it, up to the head.

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=19949,
  ~rpcPort=19950,
  ~height=20,
  ~logs=[],
)

let scenario = Scenario.make(
  ~configYaml=`
name: buf-on-block-only-end-block
rollback_on_reorg: false
chains:
  - id: 1
    start_block: 1
    end_block: 10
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

describe("A chain with only block handlers and end_block: 10", () => {
  Async.it("runs them up to block 10 and no further", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        t.expect(await indexer->ServedEvmChain.readRouted).toEqual(
          Array.fromInitializer(
            ~length=10,
            index => (index + 1)->Int.toString->String.padStart(3, "0"),
          ),
        )
      },
    )
  )
})
