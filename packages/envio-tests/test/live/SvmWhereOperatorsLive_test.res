// Live test against solana.hypersync.xyz over a pinned slot window: every
// filter keeps exactly the instructions the same condition written in
// JavaScript keeps of the unfiltered ones.

let _apiToken =
  TestEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live SVM where operators test",
  )

let startSlot = 420650000
let endSlot = 420650100

// Name, `where`, and the same condition on an instruction of the unfiltered
// handler.
let cases = [
  (
    "arg range",
    `{ args: { amountIn: { _gte: 1_000_000_000n } } }`,
    `args.amountIn >= 1_000_000_000n`,
  ),
  (
    "two args",
    `{ args: { amountIn: { _lt: 100_000_000n }, minAmountOut: { _gt: 0n } } }`,
    `args.amountIn < 100_000_000n && args.minAmountOut > 0n`,
  ),
  ("fee", `{ transaction: { fee: { _gt: 10_000n } } }`, `transaction.fee > 10_000n`),
  (
    "compute units",
    `{ transaction: { computeUnitsConsumed: { _gt: 100_000n, _lte: 300_000n } } }`,
    `transaction.computeUnitsConsumed > 100_000n && transaction.computeUnitsConsumed <= 300_000n`,
  ),
  (
    "block height",
    `{ block: { height: { _gte: MIDDLE_HEIGHT } } }`,
    `block.height >= MIDDLE_HEIGHT`,
  ),
  (
    "arg, transaction and isInner",
    `{ isInner: true, args: { amountIn: { _gte: 1_000_000n } }, transaction: { fee: { _gt: 5_000n } } }`,
    `instruction.isInner && args.amountIn >= 1_000_000n && transaction.fee > 5_000n`,
  ),
]

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: svm-where-operators-live
ecosystem: svm
chains:
  - id: solana
    start_slot: ${startSlot->Int.toString}
    end_slot: ${endSlot->Int.toString}
programs:
  - name: Raydium
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
        args:
          - { name: amountIn, type: u64 }
          - { name: minAmountOut, type: u64 }
        accounts:
          - tokenProgram
`,
  ~schema=`
type Hit {
  id: ID!
  condition: String!
  instruction: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

// Splits the window's blocks in two.
const MIDDLE_HEIGHT = 398_739_447;
const fields = {
  instruction: ["path", "args", "isInner"],
  transaction: ["signature", "fee", "computeUnitsConsumed"],
  block: ["height"],
} as const;
const idOf = (instruction: { path: readonly number[]; transaction: { signature: string } }) =>
  instruction.transaction.signature + ":" + instruction.path.join(".");

indexer.onInstruction(
  { program: "Raydium", instruction: "swap", fields },
  async ({ instruction, context }) => {
    const { args, transaction, block } = instruction as any;
    const conditions: Record<string, boolean> = {
      all: true,
${cases
    ->Array.map(((name, _, condition)) => `      "${name}": ${condition},`)
    ->Array.join("\n")}
    };
    for (const [condition, holds] of Object.entries(conditions)) {
      if (!holds) continue;
      const id = idOf(instruction);
      context.Hit.set({ id: "expected:" + condition + ":" + id, condition: "expected " + condition, instruction: id });
    }
  },
);
${cases
    ->Array.map(((name, where, _)) =>
      `
indexer.onInstruction(
  {
    program: "Raydium",
    instruction: "swap",
    fields: { instruction: ["path"], transaction: ["signature"] },
    where: ${where},
  },
  async ({ instruction, context }) => {
    const id = idOf(instruction);
    context.Hit.set({ id: "filtered:${name}:" + id, condition: "${name}", instruction: id });
  },
);`
    )
    ->Array.join("\n")}
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("SVM onInstruction where operators (live)", () => {
  it(
    "keeps what the same condition in JavaScript keeps",
    async (t) => {
      const indexer = createTestIndexer();
      await indexer.process({ chains: { 7565164: { endBlock: ${endSlot->Int.toString} } } });
      const hits = await indexer.Hit.getAll();
      const instructions = (condition: string) =>
        hits.filter((hit) => hit.condition === condition).map((hit) => hit.instruction).sort();
      const all = instructions("expected all").length;
      const names = ${cases
    ->Array.map(((name, _, _)) => name)
    ->JSON.stringifyAny
    ->Option.getOrThrow};

      t.expect(Object.fromEntries(names.map((name) => [name, instructions(name)]))).toEqual(
        Object.fromEntries(names.map((name) => [name, instructions("expected " + name)])),
      );
      // A condition every instruction or none meets would prove nothing.
      t.expect(
        names.filter((name) => instructions(name).length === 0 || instructions(name).length === all),
      ).toEqual([]);
    },
    300_000,
  );
});
`,
)
