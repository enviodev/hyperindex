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
import { relative } from "node:path";

// The first stack frame in a fixture, relative to the working directory.
const fixtureFrame = (error: unknown) => {
  const cause = (error as { cause?: { stack?: string } }).cause;
  const frame = cause?.stack?.split("\\n").find((line) => line.includes("/test/fixtures/"));
  const location = frame?.match(/(\\/[^\\s()]+:\\d+):\\d+/)?.[1];
  return location === undefined ? undefined : relative(process.cwd(), location);
};

describe("An invalid registration", () => {
  it("keeps the stack of the call that made it", async (t) => {
    const indexer = createTestIndexer();
    const error = await indexer.process({ chains: { 1: { simulate: [] } } }).then(
      () => undefined,
      (error: unknown) => error,
    );

    t.expect(fixtureFrame(error)).toBe("test/fixtures/invalid_where/Transfers.ts:5");
  });
});
`,
)
