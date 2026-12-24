// A registration the runtime rejects names the line of the handler file that
// made it, so the error leads to the code to fix.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: registration-error-stack
handlers: test/fixtures/invalid_where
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

describe("An invalid registration", () => {
  it("fails with the message and the line of the call, and nothing else", async (t) => {
    const indexer = createTestIndexer();
    const error = await indexer.process({ chains: { 1: { simulate: [] } } }).then(
      () => undefined,
      (error: Error) => error,
    );

    t.expect(error?.stack?.replaceAll(process.cwd(), ".")).toBe(
      "Error: Invalid where configuration for the \\"Transfer\\" event on contract \\"Token\\". Unknown field \\"parmas\\". A filter by the event's parameters goes under \\\`params\\\`, by its transaction's fields under \\\`transaction\\\` and by its block's under \\\`block\\\`.\\n    at file://./test/fixtures/invalid_where/Transfers.ts:5:9",
    );
  });
});
`,
)
