// https://github.com/enviodev/hyperindex/issues/1820
// `createTestIndexer` loads `test/fixtures/double_import` itself, as config.yaml
// names it. The test module imports the same file too, a habit from older
// versions, so the file runs twice. Its second evaluation, by envio's loader, registers
// nothing: the handlers of the copy the test imported run, the one `vi.mock`
// applies to.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: double-handler-import
handlers: test/fixtures/double_import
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
import { handled } from "../fixtures/double_import/Totals";

describe("A handler file a test imports while config.yaml loads it", () => {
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
