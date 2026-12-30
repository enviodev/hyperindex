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
  time: Int
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", fields: { block: ["time"] } },
  async ({ instruction, context }) => {
    context.Swap.set({ id: String(instruction.block.slot), time: instruction.block.time });
  },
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

  it("move to the next slot when one that gives no slot gives another value", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: { simulate: [{ ...swap, block: { time: 100 } }, { ...swap, block: { time: 200 } }, swap] },
      },
    });
    t.expect(await indexer.Swap.getAll()).toEqual([
      { id: "100", time: 100 },
      { id: "101", time: 200 },
    ]);
  });

  it("refuse another value on a slot given by number", async (t) => {
    await t
      .expect(
        createTestIndexer().process({
          chains: {
            7565164: { simulate: [{ ...swap, block: { time: 100 } }, { ...swap, slot: 100, block: { time: 200 } }] },
          },
        }),
      )
      .rejects.toThrow(
        "chains.7565164.simulate[1].block.time: the block at slot 100 already has 100, got 200. Items on one block share its fields. Give this item another slot, or leave the slot out to put it on the next block.",
      );
  });
});
`,
)
