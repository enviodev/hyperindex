// `full_batch_size: 0` is accepted by config parsing, and then no batch ever
// takes an item: the run never finishes.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: zero-batch
full_batch_size: 0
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
type Account {
  id: ID!
  balance: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Account.set({ id: event.params.to, balance: event.params.value });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

const { Addresses } = TestHelpers;

describe("full_batch_size: 0", () => {
  it("still processes events (or is refused as config)", async (t) => {
    const indexer = createTestIndexer();
    const to = Addresses.defaultAddress;
    const done = indexer.process({
      chains: {
        1: {
          simulate: [
            { contract: "Token", event: "Transfer", params: { from: Addresses.mockAddresses[1], to, value: 5n } },
          ],
        },
      },
    }).then(() => "done", (e) => "error: " + e.message);
    const outcome = await Promise.race([
      done,
      // Real time: bounds a process() call that would otherwise never resolve.
      new Promise((resolve) => setTimeout(() => resolve("hang"), 8000)),
    ]);
    t.expect(outcome).not.toBe("hang");
  }, 20000);
});
`,
)
