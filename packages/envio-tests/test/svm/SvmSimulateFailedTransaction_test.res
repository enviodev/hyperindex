// A failed transaction's instructions had their state changes rolled back, so
// a chain hands none of them to a handler. A simulated instruction whose
// transaction sets success:false is reported as never reaching a handler.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"

let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type Swap {
  id: ID!
}
`,
  ~configYaml=`
name: svm-simulate-failed-transaction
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
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction({ program: "Swapper", instruction: "swap" }, async ({ instruction, context }) => {
  context.Swap.set({ id: instruction.block.slot.toString() });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM simulate drops a failed transaction's instructions", () => {
  it("runs the handler on the succeeding call and reports the failed one", async (t) => {
    const indexer = createTestIndexer();
    const outcome = await indexer
      .process({
        chains: {
          7565164: {
            simulate: [
              { program: "Swapper", instruction: "swap", slot: 1, transaction: { success: true } },
              { program: "Swapper", instruction: "swap", slot: 2, transaction: { success: false } },
            ],
          },
        },
      })
      .then(
        () => "succeeded",
        (error: Error) => error.message,
      );
    t.expect({
      outcome,
      swaps: (await indexer.Swap.getAll()).map(({ id }) => id),
    }).toEqual({
      outcome:
        "simulate: 1 item you passed to simulate never reached a handler, so nothing ran for them. Each was filtered out before the handler, usually by a non-wildcard srcAddress that isn't indexed for the contract, a where/block filter that excluded the event, or, for a transaction, no onTransaction filter matching the fields it gives. Unrouted items, by index in each chain's simulate array:\\n  - chain 7565164: 1",
      swaps: ["1"],
    });
  });
});
`,
)
