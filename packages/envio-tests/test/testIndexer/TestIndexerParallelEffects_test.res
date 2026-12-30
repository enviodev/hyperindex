// A handler that awaits the branches it started one after another: where a run of it ended at the
// first, nobody would handle that the second is rejected, and a test runner fails at that.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: test-indexer-parallel-effects
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(uint256 value)
`,
  ~schema=`
type Sum {
  id: ID!
  value: Int!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const price = createEffect(
  { name: "price", input: S.string, output: S.number, rateLimit: false },
  async ({ input }) => input.length
);
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const id = String(event.block.number);
  const priceOf = async (token: string) => (await context.effect(price, token + id)) * 2;
  const [first, second] = [priceOf("a"), priceOf("bb")];
  context.Sum.set({ id, value: (await first) + (await second) });
});
`,
  ~test=`
import { it } from "vitest";
import { createTestIndexer } from "envio";

it("leaves no rejected promise behind", async (t) => {
  const unhandled: unknown[] = [];
  const listeners = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => unhandled.push(reason));
  try {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 100,
          simulate: [2, 3, 4].map((number) => ({
            contract: "Token" as const,
            event: "Transfer" as const,
            params: { value: 1n },
            block: { number },
          })),
        },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.expect({ unhandled: unhandled.map(String), sums: await indexer.Sum.getAll() }).toEqual({
      unhandled: [],
      sums: ["2", "3", "4"].map((id) => ({ id, value: 10 })),
    });
  } finally {
    process.removeAllListeners("unhandledRejection");
    for (const listener of listeners) process.on("unhandledRejection", listener);
  }
});
`,
)
