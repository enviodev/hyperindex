// SVM programs are conventionally named in snake_case (an Anchor IDL names its
// program `raydium_amm`, `token_swap`, ...). The generated types keep the name
// config.yaml gives the program, but the runtime registers it capitalized, so
// the spelling that type-checks is refused at registration.
let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type Seen {
  id: ID!
  price: BigInt!
}
`,
  ~configYaml=`
name: svm-lowercase-program
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: token_swap
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
        args:
          - name: price
            type: u64
        accounts:
          - source
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "token_swap", instruction: "swap", fields: { instruction: ["args"] } },
  async ({ instruction, context }) => {
    context.Seen.set({ id: "1", price: instruction.args.price });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("an SVM program named in snake_case", () => {
  it("registers and runs under the name config.yaml and the generated types give it", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            {
              program: "token_swap",
              instruction: "swap",
              path: [0],
              args: { price: 7n },
              accountArguments: ["675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"],
              block: { slot: 5, time: 1 },
              transaction: { transactionIndex: 0, accountActivities: [] },
            },
          ],
        },
      },
    });
    t.expect(await indexer.Seen.getAll()).toEqual([{ id: "1", price: 7n }]);
  });
});
`,
)
