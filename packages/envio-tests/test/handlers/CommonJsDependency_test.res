// https://github.com/enviodev/hyperindex/issues/1949
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: commonjs-dependency
handlers: test/fixtures/commonjs_reexport
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Transfer {
  id: ID!
  price: Int!
}
`,
  ~test=`
import module from "node:module";
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("A handler importing a CommonJS dependency", () => {
  it("gets the names it re-exports from a file it requires", async (t) => {
    // The handler file gives envio's hooks a Set of conditions. Registered
    // before them, this runs after them: Node takes the array it expects.
    module.registerHooks({
      resolve: (specifier, context, nextResolve) =>
        nextResolve(specifier, { ...context, conditions: [...(context.conditions ?? [])] }),
    });
    const indexer = createTestIndexer();

    await indexer.process({
      chains: { 1: { simulate: [{ contract: "Token", event: "Transfer" }] } },
    });

    t.expect(await indexer.Transfer.getAll()).toEqual([{ id: "1_0_0", price: 42 }]);
  });
});
`,
)
