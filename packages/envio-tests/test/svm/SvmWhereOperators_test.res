// `indexer.onInstruction` `where` on decoded args and on the fields of the
// instruction's transaction and block, from a user's config.yaml and handler
// source to the rows it writes. The layout puts args after ones of variable
// length, whose place depends on the data. The served run is
// `test/live/SvmWhereOperatorsLive_test.res`.
let programId = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8"
let usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
let wsol = "So11111111111111111111111111111111111111112"

let cases = [
  ("unsigned range", `{ args: { amountIn: { _gte: 1_000_000n } } }`, [2, 3]),
  ("past 64 bits", `{ args: { liquidity: { _gt: 2n ** 64n } } }`, [3]),
  ("signed range", `{ args: { tick: { _lt: 0 } } }`, [1, 3]),
  ("bool", `{ args: { exact: true } }`, [1, 3]),
  ("pubkey", `{ args: { mint: "${usdc}" } }`, [1, 2]),
  ("list", `{ args: { mint: ["${usdc}", "${wsol}"] } }`, [1, 2, 3]),
  ("after a string", `{ args: { memo: "hi", fee: { _lte: 30 } } }`, [1]),
  // A none has no value to compare, so no filter on it matches.
  ("option", `{ args: { limit: { _gte: 0n } } }`, [2, 3]),
  ("enum by name", `{ args: { side: "Ask" } }`, [2]),
  ("fixed bytes", `{ args: { tag: new Uint8Array([1, 2]) } }`, [1, 3]),
  ("in a struct", `{ args: { route: { hops: { _gt: 2 } } } }`, [3]),
  // A none has no fields to compare either.
  ("in an optional struct", `{ args: { referral: { share: { _gte: 0 } } } }`, [2, 3]),
  ("one value in an optional struct", `{ args: { referral: { share: 9 } } }`, [3]),
  ("transaction", `{ transaction: { feePayer: "${wsol}", fee: { _gt: 5000n } } }`, [2]),
  ("block", `{ block: { time: { _gt: 100, _lte: 300 } } }`, [2, 3]),
  ("account and arg", `{ accounts: { payer: "${usdc}" }, args: { amountIn: { _gt: 5n } } }`, [2]),
  (
    "all of them",
    `{ isInner: false, args: { exact: true }, transaction: { feePayer: "${usdc}" }, block: { time: 300 } }`,
    [3],
  ),
]

let _ = InternalTestIndexer.fromUserApi(
  ~schema=`
type Hit {
  id: ID!
}
`,
  ~configYaml=`
name: svm-where-operators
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
        accounts:
          - payer
        args:
          - { name: amountIn, type: u64 }
          - { name: liquidity, type: u128 }
          - { name: tick, type: i32 }
          - { name: exact, type: bool }
          - { name: mint, type: pubkey }
          - { name: memo, type: string }
          - { name: fee, type: u16 }
          - { name: limit, type: { option: u64 } }
          - { name: side, type: { enum: [{ name: Bid }, { name: Ask }] } }
          - { name: tag, type: { array: [u8, 2] } }
          - { name: route, type: { struct: [{ name: label, type: string }, { name: hops, type: u8 }] } }
          - { name: referral, type: { option: { struct: [{ name: code, type: string }, { name: share, type: u8 }] } } }
          - { name: ratio, type: f64 }
`,
  ~handlers=`
import { indexer } from "envio";
` ++
  cases
  ->Array.map(((name, where, _)) =>
    `
indexer.onInstruction(
  { program: "Swapper", instruction: "swap", where: ${where} },
  async ({ instruction, context }) =>
    context.Hit.set({ id: \`${name} \${instruction.block.slot}\` }),
);
`
  )
  ->Array.join("") ++ `
// Filtering by a field doesn't select it: only \`fields\` does.
indexer.onInstruction(
  { program: "Swapper", instruction: "swap", where: { args: { amountIn: 5n }, transaction: { fee: 1n } } },
  async ({ instruction, context }) => {
    const { args, transaction } = instruction as any;
    context.Hit.set({ id: \`reads \${args} \${transaction.fee}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const base = { program: "Swapper", instruction: "swap" } as const;

describe("SVM onInstruction where", () => {
  it("runs a handler only on the instructions its filter matches", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        7565164: {
          simulate: [
            {
              ...base,
              slot: 1,
              block: { time: 100 },
              accounts: { payer: { address: "${usdc}" } },
              transaction: { feePayer: "${usdc}", fee: 1n },
              args: {
                amountIn: 5n, liquidity: 1n, tick: -3, exact: true, mint: "${usdc}", memo: "hi", fee: 30,
                limit: null, side: "Bid", tag: new Uint8Array([1, 2]), route: { label: "x", hops: 1 }, referral: null, ratio: 0.5,
              },
            },
            {
              ...base,
              slot: 2,
              block: { time: 200 },
              accounts: { payer: { address: "${usdc}" } },
              transaction: { feePayer: "${wsol}", fee: 5001n },
              args: {
                amountIn: 1_000_000n, liquidity: 2n ** 64n, tick: 0, exact: false, mint: "${usdc}", memo: "hi", fee: 31,
                limit: 0n, side: "Ask", tag: new Uint8Array([2, 1]), route: { label: "longer", hops: 2 }, referral: { code: "abc", share: 8 }, ratio: 0.5,
              },
            },
            {
              ...base,
              slot: 3,
              block: { time: 300 },
              accounts: { payer: { address: "${wsol}" } },
              transaction: { feePayer: "${usdc}", fee: 9000n },
              args: {
                amountIn: 2n ** 64n - 1n, liquidity: 2n ** 127n, tick: -2147483648, exact: true, mint: "${wsol}", memo: "", fee: 0,
                limit: 7n, side: "Bid", tag: new Uint8Array([1, 2]), route: { label: "", hops: 3 }, referral: { code: "", share: 9 }, ratio: 0.5,
              },
            },
          ],
        },
      },
    });
    t.expect((await indexer.Hit.getAll()).map(({ id }) => id).sort()).toEqual(${[
      "reads undefined undefined",
      ...cases->Array.flatMap(((name, _, slots)) =>
        slots->Array.map(slot => `${name} ${slot->Int.toString}`)
      ),
    ]
    ->Array.toSorted(String.compare)
    ->JSON.stringifyAny
    ->Option.getOrThrow}.sort());
  });
});
`,
)
