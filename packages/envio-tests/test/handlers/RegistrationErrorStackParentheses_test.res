// A handlers directory whose name has parentheses, as a copied folder gets.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: registration-error-stack-parentheses
handlers: "test/fixtures/invalid_where (parentheses)"
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("An invalid registration in a folder with parentheses", () => {
  it("names the line of the call", async (t) => {
    const indexer = createTestIndexer();
    const error = await indexer.process({ chains: { 1: { simulate: [] } } }).then(
      () => undefined,
      (error: Error) => error,
    );

    t.expect(error?.stack?.replaceAll(process.cwd(), ".").split("\\n")[1]).toBe(
      "    at file://./test/fixtures/invalid_where%20(parentheses)/Transfers.ts:5:9",
    );
  });
});
`,
)
