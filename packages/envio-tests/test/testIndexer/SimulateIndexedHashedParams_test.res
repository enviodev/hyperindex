// An indexed string, bytes, array or tuple param is logged as the keccak256
// hash of its value, so the handler gets that hash, typed as Hex, and a test
// simulates it with the hash too.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-indexed-hashed-params
strict_hex_type: true
contracts:
  - name: Vault
    events:
      - event: Deposited((address holder, uint256 amount) indexed share, uint256[] indexed ids, string indexed label, uint256 value)
      - event: Paired(uint256[2] indexed pair, bytes indexed data, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Vault
        address: "0x1000000000000000000000000000000000000000"
`,
  ~schema=`
type Hashes {
  id: ID!
  hashes: [String!]!
}
`,
  ~handlers=`
import { indexer, type Hex } from "envio";

indexer.onEvent({ contract: "Vault", event: "Deposited" }, async ({ event, context }) => {
  const hashes: Hex[] = [event.params.share, event.params.ids, event.params.label];
  context.Hashes.set({ id: event.params.value.toString(), hashes });
});

indexer.onEvent({ contract: "Vault", event: "Paired" }, async ({ event, context }) => {
  const hashes: Hex[] = [event.params.pair, event.params.data];
  context.Hashes.set({ id: event.params.value.toString(), hashes });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const hash = (digit: string) => \`0x\${digit.repeat(64)}\` as const;

describe("indexed string, bytes, array and tuple params", () => {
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
              params: { share: hash("1"), ids: hash("2"), label: hash("3"), value: 1n },
            },
            { contract: "Vault", event: "Paired", params: { pair: hash("4"), data: hash("5"), value: 2n } },
          ],
        },
      },
    });

    t.expect(await indexer.Hashes.getAll()).toEqual([
      { id: "1", hashes: [hash("1"), hash("2"), hash("3")] },
      { id: "2", hashes: [hash("4"), hash("5")] },
    ]);
  });
});
`,
)
