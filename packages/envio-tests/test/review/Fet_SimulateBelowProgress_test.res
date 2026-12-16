// A simulate item at a block an earlier `process()` call already processed is
// reported as "filtered out before the handler", with a list of causes that
// doesn't include the real one: the block is below where this call starts.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: fet-simulate-below-progress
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
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.block.number}-\${event.logIndex}\` });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

const { Addresses } = TestHelpers;
const transfer = (number: number, logIndex: number) => ({
  contract: "Token" as const,
  event: "Transfer" as const,
  block: { number },
  logIndex,
  params: { from: Addresses.mockAddresses[1], to: Addresses.mockAddresses[2], value: 1n },
});

describe("A simulate item at a block a previous process() call covered", () => {
  it("is refused with the block range as the reason", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { simulate: [transfer(5, 0)] } } });
    const message = await indexer
      .process({ chains: { 1: { simulate: [transfer(5, 1)] } } })
      .then(() => "no error", (error: Error) => error.message);
    t.expect(message).toMatch(/already processed|previously processed|startBlock/);
  });
});
`,
)
