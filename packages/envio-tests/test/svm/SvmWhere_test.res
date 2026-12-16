// `where.block.slot._gte` starts the registration at that slot, read in
// JavaScript; a `where` with no block range keeps the chain's start. The
// account filters resolve in Rust and are tested in
// `packages/cli/src/indexer/registration.rs`.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"

let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type Swap {
  id: ID!
}
`,
  ~configYaml=`
name: svm-where
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Swapper
    program_id: ${programId}
    instructions:
      - name: swap
        discriminator: "0x09"
        args: []
        accounts:
          - source
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", where: { isInner: false, block: { slot: { _gte: 100 } } } },
  async ({ instruction, context }) => {
    context.Swap.set({ id: \`from-slot-100:\${instruction.block.slot}\` });
  },
);

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", where: { isInner: false } },
  async ({ instruction, context }) => {
    context.Swap.set({ id: \`from-chain-start:\${instruction.block.slot}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM onInstruction where", () => {
  it("starts a registration at block.slot._gte, and one without a block range at the chain's start", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            { program: "Swapper", instruction: "swap", slot: 50 },
            { program: "Swapper", instruction: "swap", slot: 100 },
          ],
        },
      },
    });
    t.expect((await indexer.Swap.getAll()).map(({ id }) => id).sort()).toEqual([
      "from-chain-start:100",
      "from-chain-start:50",
      "from-slot-100:100",
    ]);
  });
});
`,
)
