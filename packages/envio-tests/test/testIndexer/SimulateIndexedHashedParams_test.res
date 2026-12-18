// An indexed struct or array param is logged as the keccak256 hash of its
// value, so the handler gets that hash, typed as Hex, and a test simulates it
// with the hash too.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-indexed-hashed-params
raw_events: true
contracts:
  - name: Vault
    events:
      - event: Deposited((address holder, uint256 amount) indexed share, uint256[] indexed ids, string indexed label, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Vault
        address: "0x1000000000000000000000000000000000000000"
`,
  ~schema=`
type Deposit {
  id: ID!
  share: String!
  ids: String!
  label: String!
}
`,
  ~handlers=`
import { indexer, type Hex } from "envio";

indexer.onEvent({ contract: "Vault", event: "Deposited" }, async ({ event, context }) => {
  const share: Hex = event.params.share;
  const ids: Hex = event.params.ids;
  const label: Hex = event.params.label;
  context.Deposit.set({ id: event.params.value.toString(), share, ids, label });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const shareHash = "0x1111111111111111111111111111111111111111111111111111111111111111";
const idsHash = "0x2222222222222222222222222222222222222222222222222222222222222222";
const labelHash = "0x3333333333333333333333333333333333333333333333333333333333333333";

describe("indexed struct and array params", () => {
  it("reach the handler as the hashes the test simulates", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 10,
          simulate: [
            {
              contract: "Vault",
              event: "Deposited",
              params: { share: shareHash, ids: idsHash, label: labelHash, value: 7n },
            },
          ],
        },
      },
    });

    t.expect(await indexer.Deposit.getAll()).toEqual([
      { id: "7", share: shareHash, ids: idsHash, label: labelHash },
    ]);
  });
});
`,
)
