// A block filter the indexer can't honour fails the `indexer.onBlock` call that
// registered it. An `_lte` left undefined by a lookup would otherwise run the
// handler to the chain's head.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-where-errors
chains:
  - id: 1
    start_block: 5
    rpc: https://rpc.example.test
`,
  ~schema=`
type Noop {
  id: ID!
}
`,
  ~test=`
import { describe, it } from "vitest";
import { indexer } from "envio";

const errorOf = (where: unknown) => {
  try {
    indexer.onBlock({ name: "bad", where: (() => where) as any }, async () => {});
    return "no error";
  } catch (error) {
    return (error as Error).message;
  }
};

const isUndefined = (path: string) =>
  \`\\\`indexer.onBlock("bad")\\\` \\\`where\\\` returned an invalid filter: \\\`\${path}\\\` is undefined, which would filter nothing. Give it a value, or leave it out to match any.\`;

describe("onBlock where errors", () => {
  it("names a bound left undefined", (t) => {
    t.expect({
      lastBlock: errorOf({ block: { number: { _gte: 1, _lte: undefined } } }),
      number: errorOf({ block: { number: undefined } }),
      block: errorOf({ block: undefined }),
    }).toEqual({
      lastBlock: isUndefined("block.number._lte"),
      number: isUndefined("block.number"),
      block: isUndefined("block"),
    });
  });

  it("names a range it can't read or that holds no block", (t) => {
    const invalid = (message: string) =>
      \`\\\`indexer.onBlock("bad")\\\` \\\`where\\\` returned an invalid filter: \${message}\`;
    const fix = "Fix its bounds, or return \\\`false\\\` from the \\\`where\\\` callback to skip a chain.";
    const range = (number: unknown) => errorOf({ block: { number } });
    t.expect({
      eq: range({ _eq: 10 }),
      text: range({ _gte: "10" }),
      missing: range({ _gte: null }),
      zero: range({ _every: 0 }),
      negative: range({ _every: -1 }),
      crossed: range({ _gte: 20, _lt: 20 }),
      beforeTheChain: range({ _lte: 4 }),
      bare: errorOf({ block: 10 }),
      otherField: errorOf({ block: { timestamp: { _gte: 10 } } }),
      otherKey: errorOf({ number: { _gte: 10 } }),
      everyOperator: range({ _gte: 10, _gt: 10, _lte: 20, _lt: 20, _every: 1 }),
      empty: errorOf({}),
      emptyBlock: errorOf({ block: {} }),
      emptyRange: range({}),
    }).toEqual({
      eq: invalid('\\\`block.number\\\` has no operator "_eq". It takes \\\`_gte\\\`, \\\`_gt\\\`, \\\`_lte\\\`, \\\`_lt\\\` and \\\`_every\\\`; for a single block, give \\\`_gte\\\` and \\\`_lte\\\` the same number.'),
      text: invalid('\\\`block.number._gte\\\` must be a whole number from 0 to 2147483647, not "10".'),
      missing: invalid('\\\`block.number._gte\\\` must be a whole number from 0 to 2147483647, not null.'),
      zero: invalid('\\\`block.number._every\\\` must be a whole number from 1 to 2147483647, not 0.'),
      negative: invalid('\\\`block.number._every\\\` must be a whole number from 1 to 2147483647, not -1.'),
      crossed: invalid(\`no block can be in \\\`block.number\\\`: it starts at block 20 and ends at block 19. \${fix}\`),
      beforeTheChain: invalid(\`The range ends at block 4, before the chain starts at block 5, so the handler would never run. \${fix}\`),
      bare: invalid("Expected an object like { block: { number: { _gte: 100 } } }."),
      otherField: invalid('"timestamp" can\\'t be filtered by, only \\\`block.number\\\`, e.g. { block: { number: { _gte: 100 } } }. Check anything else in the handler.'),
      otherKey: invalid('"number" can\\'t be filtered by, only \\\`block.number\\\`, e.g. { block: { number: { _gte: 100 } } }. Check anything else in the handler.'),
      everyOperator: "no error",
      empty: "no error",
      emptyBlock: "no error",
      emptyRange: "no error",
    });
  });
});
`,
)
