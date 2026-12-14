// https://github.com/enviodev/hyperindex/issues/1820
// The registering module is a dependency of the handler file config.yaml
// names, not a handler file itself. The test imports it directly, so it runs
// twice all the same, and the test's copy is the one that registers.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: double-handler-import-dependency
handlers: test/fixtures/double_import_dependency/handlers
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
type Total {
  id: ID!
  value: BigInt!
}
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";
import { handled } from "../fixtures/double_import_dependency/registrations/Totals";

describe("A module a handler file imports, which a test imports too", () => {
  it("runs its handlers once, from the copy the test imported", async (t) => {
    const indexer = createTestIndexer();

    await indexer.process({
      chains: {
        1: {
          simulate: [
            { contract: "Token", event: "Transfer", params: { value: 1n } },
            { contract: "Token", event: "Transfer", params: { value: 2n } },
          ],
        },
      },
    });

    t.expect({ total: await indexer.Total.get("total"), testCopyRan: handled > 0 }).toEqual({
      total: { id: "total", value: 3n },
      testCopyRan: true,
    });
  });
});
`,
)
