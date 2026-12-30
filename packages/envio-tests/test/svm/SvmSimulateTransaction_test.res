let feePayerAddr = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"
let blockhash = "So11111111111111111111111111111111111111112"
let mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
let signature = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7"

let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type SimTx {
  id: ID!
  slot: Int!
  signature: String!
  allSignatures: [String!]!
  feePayer: String!
  success: Boolean!
  err: String
  fee: BigInt!
  computeUnitsConsumed: BigInt!
  accountKeys: [String!]!
  recentBlockhash: String!
  version: String!
  touched: [String!]!
}
`,
  ~configYaml=`
name: svm-simulate-transaction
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
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  {
    program: "Swapper",
    instruction: "swap",
    fields: {
      transaction: [
        "signature",
        "allSignatures",
        "feePayer",
        "success",
        "err",
        "fee",
        "computeUnitsConsumed",
        "accountKeys",
        "recentBlockhash",
        "version",
      ],
      accountActivity: ["address"],
    },
  },
  async ({ instruction, context }) => {
    const tx = instruction.transaction;
    context.SimTx.set({
      id: "tx",
      slot: instruction.block.slot,
      signature: tx.signature,
      allSignatures: tx.allSignatures,
      feePayer: tx.feePayer,
      success: tx.success,
      err: tx.err,
      fee: tx.fee,
      computeUnitsConsumed: tx.computeUnitsConsumed ?? 0n,
      accountKeys: tx.accountKeys,
      recentBlockhash: tx.recentBlockhash,
      version: tx.version ?? "",
      touched: tx.accountActivities.map(({ address }) => address),
    });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const feePayerAddr = "${feePayerAddr}";
const blockhash = "${blockhash}";
const signature = "${signature}";
const cosignature = "1".repeat(64);
const mint = "${mint}";

describe("SVM simulate transaction fields", () => {
  // A top-level \`slot\` is the documented way to place an SVM simulate item; it
  // also has to widen the processed range, or the item falls outside it and
  // never reaches the handler.
  it("routes an item placed by top-level slot and carries its transaction fields", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            {
              program: "Swapper",
              instruction: "swap",
              slot: 142,
              transaction: {
                signature,
                allSignatures: [signature, cosignature],
                feePayer: feePayerAddr,
                success: true,
                fee: 5000n,
                computeUnitsConsumed: 1234n,
                accountKeys: [feePayerAddr],
                recentBlockhash: blockhash,
                version: "legacy",
                accountActivities: [{ address: blockhash }, { address: mint }],
              },
            },
          ],
        },
      },
    });

    t.expect(await indexer.SimTx.getOrThrow("tx")).toEqual({
      id: "tx",
      slot: 142,
      signature,
      allSignatures: [signature, cosignature],
      feePayer: feePayerAddr,
      success: true,
      err: undefined,
      fee: 5000n,
      computeUnitsConsumed: 1234n,
      accountKeys: [feePayerAddr],
      recentBlockhash: blockhash,
      version: "legacy",
      // Given without their indexes, they stay in the order given.
      touched: [blockhash, mint],
    });
  });

  it("rejects a block whose slot isn't the item's", async (t) => {
    const indexer = createTestIndexer();
    await t
      .expect(
        indexer.process({
          chains: {
            7565164: {
              simulate: [{ program: "Swapper", instruction: "swap", slot: 142, block: { slot: 143 } }],
            },
          },
        }),
      )
      .rejects.toThrowError(
        "chains.7565164.simulate[0].slot: is 142 but block.slot is 143. Give the slot once.",
      );
  });

  it("rejects two items at the same instruction path", async (t) => {
    const swap = { program: "Swapper", instruction: "swap", slot: 142, path: [1] } as const;
    await t
      .expect(createTestIndexer().process({ chains: { 7565164: { simulate: [swap, swap] } } }))
      .rejects.toThrowError(
        "chains.7565164.simulate[1]: resolves to slot 142, transaction 0, path [1], the same as simulate[0]. Give each item a distinct path (or omit path to take the transaction's next one).",
      );
  });

  it("rejects an auto instruction path past the highest a path step can take", async (t) => {
    const indexer = createTestIndexer();
    await t
      .expect(
        indexer.process({
          chains: {
            7565164: {
              simulate: [
                { program: "Swapper", instruction: "swap", slot: 142, path: [4294967295] },
                { program: "Swapper", instruction: "swap", slot: 142 },
              ],
            },
          },
        }),
      )
      .rejects.toThrowError(
        "the transaction already holds an instruction at top-level index 4294967295, the highest a path step can take. Give this instruction an explicit path.",
      );
  });
});
`,
)
