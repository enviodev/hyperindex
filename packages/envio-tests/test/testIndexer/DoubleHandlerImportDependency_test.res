// https://github.com/enviodev/hyperindex/issues/1820
// The registering module is a dependency of the handler file config.yaml
// names, not a handler file itself. The test imports it directly, so it runs
// twice all the same.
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
import "../fixtures/double_import_dependency/registrations/Totals";

describe("A module a handler file imports, which a test imports too", () => {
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
      "\`indexer.onEvent\` for Token.Transfer at test/fixtures/double_import_dependency/registrations/Totals.ts:3 was called a second time with the same options, so its handler would run twice for each event. The file was evaluated twice: a test most likely imports it, or a module that imports it, while config.yaml already loads it. Remove that import: createTestIndexer loads the handler files itself.",
    );
  });
});
`,
)
