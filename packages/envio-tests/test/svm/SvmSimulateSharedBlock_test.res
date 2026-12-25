// https://github.com/enviodev/hyperindex/issues/1951
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: svm-simulate-shared-block
ecosystem: svm
chains:
  - id: solana
    start_slot: 100
programs:
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
`,
  ~schema=`
type Swap {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", fields: { block: ["time"] } },
  async () => {},
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const swap = { program: "Swapper", instruction: "swap" } as const;

describe("SVM simulate items on one slot", () => {
  it("refuse a second value for a field of their transaction", async (t) => {
    await t
      .expect(
        createTestIndexer().process({
          chains: {
            7565164: { simulate: [{ ...swap, transaction: { fee: 1n } }, { ...swap, transaction: { fee: 2n } }] },
          },
        }),
      )
      .rejects.toThrow(
        'chains.7565164.simulate[1].transaction: slot 100 already has a transaction at index 0 with another "fee". Give this item its own transaction.transactionIndex (0 when left out) or the same fee.',
      );
  });

  it("refuse a second value for a block field", async (t) => {
    await t
      .expect(
        createTestIndexer().process({
          chains: {
            7565164: { simulate: [{ ...swap, block: { time: 100 } }, { ...swap, block: { time: 200 } }] },
          },
        }),
      )
      .rejects.toThrow(
        "chains.7565164.simulate[1].block.time: the block at slot 100 already has 100, got 200. Items on one block share its fields. Give this item its own block.slot (left out, it is the previous item's) or the same time.",
      );
  });
});
`,
)
