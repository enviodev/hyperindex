// `indexer.onBlock`'s `where` returns `{ block: { number: { _gte?, _lte?, _every? } } }`.
// A typo inside the range (`_gt`) is refused, and `indexer.onTransaction` and
// `onEvent` refuse a filter of the wrong shape. A block filter that misses the
// `block` wrapper, or names another key beside `number`, is taken as "every
// block" instead: the handler meant for every 100th block runs on all of them.

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-where-shape
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
  ~schema=`
type Tick {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

const errors: Record<string, string> = ((globalThis as any).onBlockWhereShapeErrors = {});
const register = (name: string, filter: unknown) => {
  try {
    indexer.onBlock({ name, where: () => filter as never }, async ({ block, context }) => {
      context.Tick.set({ id: \`\${name}-\${block.number}\` });
    });
    errors[name] = "accepted";
  } catch (error) {
    errors[name] = "refused";
  }
};

// The control: a typo inside the range is refused today.
register("typoInRange", { block: { number: { _gt: 100 } } });
// The wrapper left out.
register("noBlockWrapper", { number: { _every: 100 } });
// A sibling of \`block\` the filter doesn't have.
register("unknownOuterKey", { block: { number: { _every: 100 } }, chainId: 1 });
// A sibling of \`number\` the filter doesn't have.
register("unknownBlockKey", { block: { number: { _every: 100 }, timestamp: { _gte: 5 } } });
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("An onBlock where filter of the wrong shape", () => {
  it("is refused at registration rather than read as every block", async (t) => {
    const testIndexer = createTestIndexer();
    await testIndexer.process({ chains: { 1: { startBlock: 0, endBlock: 3 } } });
    const ranOn = (await testIndexer.Tick.getAll()).map((tick) => tick.id).sort();
    t.expect({ errors: (globalThis as any).onBlockWhereShapeErrors, ranOn }).toEqual({
      errors: {
        typoInRange: "refused",
        noBlockWrapper: "refused",
        unknownOuterKey: "refused",
        unknownBlockKey: "refused",
      },
      ranOn: [],
    });
  });
});
`,
)
