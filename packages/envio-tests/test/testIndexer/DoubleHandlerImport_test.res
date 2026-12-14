// https://github.com/enviodev/hyperindex/issues/1820
// `createTestIndexer` loads `test/fixtures/double_import` itself, as config.yaml
// names it. The test module imports the same file too, a habit from older
// versions, so the file runs twice and would register its handler twice.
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
import "../fixtures/double_import/Totals";

describe("A handler file a test imports while config.yaml loads it", () => {
  it("fails, naming the file, instead of running its handlers twice", async (t) => {
    const indexer = createTestIndexer();

    const error = await indexer
      .process({
        chains: {
          1: {
            simulate: [
              { contract: "Token", event: "Transfer", params: { value: 1n } },
              { contract: "Token", event: "Transfer", params: { value: 2n } },
            ],
          },
        },
      })
      .then(
        () => undefined,
        (error: Error) => error,
      );

    t.expect(error?.message).toBe(
      "\`indexer.onEvent\` for Token.Transfer at test/fixtures/double_import/Totals.ts:3 was called a second time with the same options, so its handler would run twice for each event. The file was evaluated twice: a test most likely imports it, or a module that imports it, while config.yaml already loads it. Remove that import: createTestIndexer loads the handler files itself.",
    );
  });
});
`,
)
