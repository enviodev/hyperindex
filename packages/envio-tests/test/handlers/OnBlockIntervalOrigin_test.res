// A block handler counts its interval from its own start, even one below the
// chain's start block, and without one from the chain's. The same whether its
// blocks are generated or fetched for their fields.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-interval-origin
chains:
  - id: 1
    start_block: 3
`,
  ~schema=`
type Run {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock(
  { name: "fetched", where: () => ({ block: { number: { _every: 5 } } }), fields: { block: ["timestamp"] } },
  async ({ block, context }) => {
    context.Run.set({ id: \`fetched:\${block.number}\` });
  },
);

indexer.onBlock(
  {
    name: "fetchedFrom1",
    where: () => ({ block: { number: { _gte: 1, _every: 5 } } }),
    fields: { block: ["timestamp"] },
  },
  async ({ block, context }) => {
    context.Run.set({ id: \`fetchedFrom1:\${block.number}\` });
  },
);

indexer.onBlock(
  { name: "generatedFrom1", where: () => ({ block: { number: { _gte: 1, _every: 5 } } }) },
  async ({ block, context }) => {
    context.Run.set({ id: \`generatedFrom1:\${block.number}\` });
  },
);

indexer.onBlock(
  { name: "everyBlockTo4", where: () => ({ block: { number: { _gte: 0, _lte: 4 } } }) },
  async ({ block, context }) => {
    context.Run.set({ id: \`everyBlockTo4:\${block.number}\` });
  },
);

indexer.onBlock(
  { name: "generated", where: () => ({ block: { number: { _every: 5 } } }) },
  async ({ block, context }) => {
    context.Run.set({ id: \`generated:\${block.number}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("A block handler's interval origin", () => {
  it("is its own start, or else the chain's start block", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 3,
          endBlock: 13,
          simulate: [3, 6, 8, 11, 13].map((number) => ({ block: { number, timestamp: number } })),
        },
      },
    });
    t.expect((await indexer.Run.getAll()).map((run) => run.id).sort()).toEqual([
      "everyBlockTo4:3",
      "everyBlockTo4:4",
      "fetched:13",
      "fetched:3",
      "fetched:8",
      "fetchedFrom1:11",
      "fetchedFrom1:6",
      "generated:13",
      "generated:3",
      "generated:8",
      "generatedFrom1:11",
      "generatedFrom1:6",
    ]);
  });
});
`,
)
