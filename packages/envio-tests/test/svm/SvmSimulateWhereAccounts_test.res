// A simulated instruction reaches a handler only if the same call on chain
// would: an account `where` that excludes it leaves it unrouted.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"
let watchedPk = "So11111111111111111111111111111111111111112"
let otherPk = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type Swap {
  id: ID!
}
`,
  ~configYaml=`
name: svm-simulate-where-accounts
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
          - payer
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    where: { accounts: { payer: ["${watchedPk}"] } },
  },
  async ({ instruction, context }) => {
    context.Swap.set({ id: instruction.block.slot.toString() });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM simulate applies an account where", () => {
  it("runs the handler on the matching instruction and reports the one the where filters out", async (t) => {
    const indexer = createTestIndexer();
    const outcome = await indexer
      .process({
        chains: {
          7565164: {
            simulate: [
              {
                program: "Swapper",
                instruction: "swap",
                slot: 1,
                accounts: { payer: { address: "${watchedPk}" } },
              },
              {
                program: "Swapper",
                instruction: "swap",
                slot: 2,
                accounts: { payer: { address: "${otherPk}" } },
              },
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
