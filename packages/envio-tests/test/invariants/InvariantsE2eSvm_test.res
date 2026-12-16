// SVM account filters across partitions, driven through the real indexer loop
// (fetch state, chain buffer merge, walk and matching) over the simulate
// source. Its own file: `fromUserApi` with a test module claims the process.
//
// Two programs on one program id are two contracts with an address each, so
// MAX_PARTITION_SIZE=1 gives each a partition of its own. Every address
// partition shares the chain's one selection of address-dependent
// registrations (`create_partitions`, packages/cli/src/fetching/fetch_state.rs),
// and an `onInstruction` is never a wildcard, so each partition's query selects
// both instructions and fetches `account_arguments` for the filtered one
// (`instruction_query_columns`, chain_buffer/selection/svm_fields.rs). No row
// the walk reaches lacks the accounts, whichever partition answers first.
//
// What this can't script: the simulate source writes every row with its
// accounts and answers at once, and the scripted source hands over decoded
// events instead of rows, so neither can hold one partition back or serve a
// row without `account_arguments`. This checks what the walk delivers.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"
let watchedPk = "So11111111111111111111111111111111111111112"
let otherPk = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

let _ = Scenario.makeWithEnvironmentVariable("MAX_PARTITION_SIZE", Some("1"), () =>
  InternalTestIndexer.fromUserApi(
    ~schema=`
type Swap {
  id: ID!
}
`,
    ~configYaml=`
name: invariants-e2e-svm-partitions
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Filtered
    program_id: ${programId}
    instructions:
      - name: swap
        discriminator: "0x09"
        args: []
        accounts:
          - payer
  - name: Unfiltered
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
  { program: "Filtered", instruction: "swap", where: { accounts: { payer: ["${watchedPk}"] } } },
  async ({ instruction, context }) => {
    context.Swap.set({ id: \`filtered:\${instruction.block.slot}\` });
  },
);

indexer.onInstruction(
  { program: "Unfiltered", instruction: "swap" },
  async ({ instruction, context }) => {
    context.Swap.set({ id: \`unfiltered:\${instruction.block.slot}\` });
  },
);
`,
    ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM account filters across partitions", () => {
  it("delivers a call to the filtered registration only when its accounts match, and to the unfiltered one always", async (t) => {
    const indexer = createTestIndexer();
    const outcome = await indexer
      .process({
        chains: {
          7565164: {
            simulate: [
              { program: "Unfiltered", instruction: "swap", slot: 1, accounts: { payer: { address: "${watchedPk}" } } },
              { program: "Unfiltered", instruction: "swap", slot: 2, accounts: { payer: { address: "${otherPk}" } } },
              { program: "Filtered", instruction: "swap", slot: 3, accounts: { payer: { address: "${watchedPk}" } } },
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
      swaps: (await indexer.Swap.getAll()).map(({ id }) => id).sort(),
    }).toEqual({
      outcome: "succeeded",
      swaps: ["filtered:1", "filtered:3", "unfiltered:1", "unfiltered:2", "unfiltered:3"],
    });
  });
});
`,
  )
)
