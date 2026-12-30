// A block filter the indexer can't honour fails the `indexer.onBlock` call that
// registered it. An `_lte` left undefined by a lookup would otherwise run the
// handler to the chain's head.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-where-errors
chains:
  - id: 1
    start_block: 0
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
});
`,
)
