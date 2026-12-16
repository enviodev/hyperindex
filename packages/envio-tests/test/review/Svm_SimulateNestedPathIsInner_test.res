// A simulated instruction whose `path` places it under another instruction
// (`[0, 1]`) is a CPI-invoked one: on chain `isInner` is true for every path
// deeper than one step. Simulate defaults `isInner` to false whatever the
// path, so a handler registered with `where: { isInner: true }` never sees
// the item, and the payload a handler does get contradicts its own path.

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: svm-simulate-nested-path
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
`,
  ~schema=`
type Call {
  id: ID!
  isInner: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Swapper", instruction: "swap", fields: { instruction: ["path", "isInner"] } },
  async ({ instruction, context }) => {
    context.Call.set({ id: instruction.path.join("."), isInner: instruction.isInner });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM simulate nested path", () => {
  it("marks an instruction simulated under another one as inner", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            { program: "Swapper", instruction: "swap", slot: 1, path: [0] },
            { program: "Swapper", instruction: "swap", slot: 1, path: [0, 1] },
          ],
        },
      },
    });
    t.expect(await indexer.Call.getAll()).toEqual([
      { id: "0", isInner: false },
      { id: "0.1", isInner: true },
    ]);
  });
});
`,
)
