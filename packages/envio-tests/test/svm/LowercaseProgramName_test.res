// A program is named in handlers, tests and types exactly as config.yaml spells
// it, a lowercase first letter included.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: lowercase-program-name
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: raydium_amm
    program_id: ${programId}
    instructions:
      - name: swap
        discriminator: "0x09"
        args: []
        accounts:
          - payer
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction({ program: "raydium_amm", instruction: "swap" }, async ({ instruction, context }) => {
  context.Seen.set({ id: \`\${instruction.programName}-\${instruction.block.slot}\` });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("A program whose name starts lowercase", () => {
  it("is handled and simulated under that name", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: { simulate: [{ program: "raydium_amm", instruction: "swap", slot: 1 }] },
      },
    });
    t.expect(await indexer.Seen.getAll()).toEqual([{ id: "raydium_amm-1" }]);
  });
});
`,
)
