// Live test against solana.hypersync.xyz over a pinned slot. HyperSync returns
// the accounts a transaction touched in no useful order in slots this old, so
// only their index puts them in the transaction's own order. The handler doesn't
// select the index.

let _apiToken =
  TestEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live SVM account activity order test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: svm-account-activity-order-live
ecosystem: svm
chains:
  - id: solana
    start_slot: 417950000
    end_slot: 417950000
programs:
  - name: Token
    program_id: TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
    instructions:
      - name: transferChecked
        discriminator: "0x0c"
`,
  ~schema=`
type Touched {
  id: ID!
  positions: [Int!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  {
    program: "Token",
    instruction: "transferChecked",
    fields: { transaction: ["signature", "accountKeys"], accountActivity: ["address"] },
  },
  async ({ instruction, context }) => {
    const { signature, accountKeys, accountActivities } = instruction.transaction;
    context.Touched.set({
      id: signature,
      positions: accountActivities.map(({ address }) => accountKeys.indexOf(address)),
    });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM account activity order (live)", () => {
  it(
    "follows the transaction's account keys",
    async (t) => {
      const indexer = createTestIndexer();
      await indexer.process({ chains: { 7565164: { endBlock: 417950000 } } });
      const all = await indexer.Touched.getAll();
      const outOfOrder = all.filter(({ positions }) =>
        positions.some((position, i) => position <= (positions[i - 1] ?? -1)),
      );
      t.expect({ hasTransactions: all.length > 0, outOfOrder }).toEqual({
        hasTransactions: true,
        outOfOrder: [],
      });
    },
    300_000,
  );
});
`,
)
