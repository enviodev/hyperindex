// An error that stops the indexer while a handler waits reaches whoever called process().
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: test-indexer-failure-while-waiting
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Factory
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Created(address pool)
      - name: Pool
        events:
          - event: Swap()
`,
  ~schema=`
type Priced {
  id: ID!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: { calls: 1, per: "minute" } },
  async ({ input }) => input.length
);

let startWaiting = () => {};
const isWaiting = new Promise<void>((resolve) => (startWaiting = resolve));

indexer.onEvent({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  await context.effect(price, "first");
  startWaiting();
  await context.effect(price, "a minute later");
  context.Priced.set({ id: String(event.block.number) });
});
indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Pool.add(event.params.pool);
});
indexer.contractRegister({ contract: "Pool", event: "Swap" }, async () => {
  await isWaiting;
  // Real time: for the handler to have nothing left to do.
  await new Promise((resolve) => setTimeout(resolve, 100));
  throw new Error("no pool");
});
indexer.onEvent({ contract: "Pool", event: "Swap" }, async () => {});
`,
  ~test=`
import { it } from "vitest";
import { createTestIndexer } from "envio";

const pool = "0x2222222222222222222222222222222222222222" as const;

it("rejects process() though a handler waits for the rate limit of an effect", async (t) => {
  const indexer = createTestIndexer();
  await t
    .expect(
      indexer.process({
        chains: {
          1: {
            startBlock: 1,
            endBlock: 100,
            simulate: [
              { contract: "Factory", event: "Created", params: { pool }, block: { number: 2 } },
              { contract: "Pool", event: "Swap", srcAddress: pool, block: { number: 50 } },
            ],
          },
        },
      })
    )
    .rejects.toThrowError("no pool");
});
`,
)
