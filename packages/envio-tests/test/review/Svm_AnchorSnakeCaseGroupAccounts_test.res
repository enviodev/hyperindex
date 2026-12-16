// Anchor 0.30+ writes every IDL name in snake_case, composite account groups
// included. Flattening a group joins the group and member names by
// capitalizing the member, which only reads right for a legacy camelCase IDL:
// here `deposit_accounts` + `owner` becomes `deposit_accountsOwner`, a name
// in neither convention, beside the IDL's own `token_program`.

let idl = `{
  "address": "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  "metadata": {"name": "vault", "version": "0.1.0", "spec": "0.1.0"},
  "instructions": [
    {
      "name": "deposit_funds",
      "discriminator": [1, 2, 3, 4, 5, 6, 7, 8],
      "accounts": [
        {"name": "fee_payer", "signer": true},
        {"name": "deposit_accounts", "accounts": [{"name": "owner"}, {"name": "token_vault"}]},
        {"name": "token_program"}
      ],
      "args": [{"name": "amount", "type": "u64"}]
    }
  ],
  "types": []
}`

let _ = InternalTestIndexer.fromUserApi(
  ~files=dict{"idls/vault.json": idl},
  ~configYaml=`
name: svm-anchor-snake-case-groups
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Vault
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    idl: idls/vault.json
`,
  ~schema=`
type Call {
  id: ID!
  accountNames: [String!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  { program: "Vault", instruction: "deposit_funds", fields: { instruction: ["accounts"] } },
  async ({ instruction, context }) => {
    context.Call.set({
      id: instruction.block.slot.toString(),
      accountNames: Object.values(instruction.accounts).map((account) => account.accountName),
    });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("Anchor 0.30 composite account groups", () => {
  it("names a group's members in the IDL's own snake_case", async (t) => {
    const indexer = createTestIndexer();
    const key = "So11111111111111111111111111111111111111112";
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            {
              program: "Vault",
              instruction: "deposit_funds",
              slot: 1,
              accountArguments: [key, key, key, key],
            },
          ],
        },
      },
    });
    t.expect(await indexer.Call.getAll()).toEqual([
      {
        id: "1",
        accountNames: [
          "fee_payer",
          "deposit_accounts_owner",
          "deposit_accounts_token_vault",
          "token_program",
        ],
      },
    ]);
  });
});
`,
)
