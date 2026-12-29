// What the live tests of EVM `where` operators index: every filter must keep
// exactly the rows the same condition written in JavaScript keeps of the
// unfiltered ones, whichever source answered. The block has
// transactions of four types, among them a contract creation that failed.

let block = 26400001

let usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
let createdContract = "0xfeeeac564e06afbb88e24eeedb8b46ecabb2c1d2"
let creation = "0xf55659ae52319ec695a77f87d7f41f405e85debfa4eb1dab5a040aa46ce04a27"

// Name, `where`, and the same condition on a row of the unfiltered handler.
let transactionCases = [
  (
    "value",
    `{ transaction: { value: { _gt: 10n ** 17n } } }`,
    `tx.status === 1 && tx.value > 10n ** 17n`,
  ),
  (
    "gas of any status",
    `{ transaction: { status: [0, 1], gasUsed: { _gte: 21_001n, _lt: 100_000n } } }`,
    `tx.gasUsed >= 21_001n && tx.gasUsed < 100_000n`,
  ),
  ("failed", `{ transaction: { status: 0, gasUsed: { _gt: 0n } } }`, `tx.status === 0`),
  (
    "type",
    `{ transaction: { type: [0, 3] } }`,
    `tx.status === 1 && (tx.type === 0 || tx.type === 3)`,
  ),
  (
    "to and nonce",
    `{ transaction: { to: "${usdc}", nonce: { _lt: 100n } } }`,
    `tx.status === 1 && tx.to?.toLowerCase() === "${usdc}" && tx.nonce < 100n`,
  ),
  ("hash", `{ transaction: { status: 0, hash: "${creation}" } }`, `tx.hash === "${creation}"`),
  (
    "created contract",
    `{ transaction: { status: 0, contractAddress: "${createdContract}" } }`,
    `tx.contractAddress?.toLowerCase() === "${createdContract}"`,
  ),
  (
    "place in the block",
    `{ transaction: { transactionIndex: { _lte: 50 } } }`,
    `tx.status === 1 && tx.transactionIndex <= 50`,
  ),
]

let eventCases = [
  (
    "amount",
    `{ params: { value: { _gte: 1_000_000_000n } } }`,
    `event.params.value >= 1_000_000_000n`,
  ),
  (
    "sent to the token",
    `({ chain }: any) => ({ transaction: { to: chain.ERC20.addresses } })`,
    `event.transaction.to?.toLowerCase() === "${usdc}"`,
  ),
]

let schema = `
type Hit {
  id: ID!
  condition: String!
  row: String!
}
`

// The rest of a chain, whose source each test names.
let configYaml = (~name, ~source) =>
  `
name: ${name}
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
${source}
    start_block: ${block->Int.toString}
    end_block: ${block->Int.toString}
    contracts:
      - name: ERC20
        address: "${usdc}"
`

let recordExpected = (cases, ~row) =>
  `{
    const conditions: Record<string, boolean> = {
${cases
    ->Array.map(((name, _, condition)) => `      "${name}": ${condition},`)
    ->Array.join("\n")}
    };
    for (const [condition, holds] of Object.entries(conditions)) {
      if (holds) record(context, "expected " + condition, ${row});
    }
  }`

let handlers = `
import { indexer } from "envio";

const record = (context: any, condition: string, row: string) =>
  context.Hit.set({ id: condition + ":" + row, condition, row });

indexer.onTransaction(
  {
    name: "all",
    where: () => ({ transaction: { status: [0, 1] } }),
    fields: {
      transaction: ["hash", "to", "value", "gasUsed", "status", "type", "nonce", "contractAddress", "transactionIndex"],
    },
  },
  async ({ transaction, context }) => {
    const tx = transaction as any;
    record(context, "every transaction", tx.hash);
    ${transactionCases->recordExpected(~row="tx.hash")}
  },
);
${transactionCases
  ->Array.map(((name, where, _)) =>
    `
indexer.onTransaction(
  { name: "${name}", where: () => (${where}), fields: { transaction: ["hash"] } },
  async ({ transaction, context }) => record(context, "${name}", transaction.hash),
);`
  )
  ->Array.join("\n")}

indexer.onEvent(
  { contract: "ERC20", event: "Transfer", fields: { transaction: ["to"] } },
  async ({ event, context }) => {
    record(context, "every transfer", String(event.logIndex));
    ${eventCases->recordExpected(~row="String(event.logIndex)")}
  },
);
${eventCases
  ->Array.map(((name, where, _)) =>
    `
indexer.onEvent(
  { contract: "ERC20", event: "Transfer", where: ${where} },
  async ({ event, context }) => record(context, "${name}", String(event.logIndex)),
);`
  )
  ->Array.join("\n")}
`

let namesOf = cases =>
  cases->Array.map(((name, _, _)) => name)->JSON.stringifyAny->Option.getOrThrow

let test = (~title) =>
  `
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("${title}", () => {
  it("keeps what the same condition in JavaScript keeps", { timeout: 60_000 }, async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { startBlock: ${block->Int.toString}, endBlock: ${block->Int.toString} } } });
    const hits = await indexer.Hit.getAll();
    const rows = (condition: string) =>
      hits.filter((hit) => hit.condition === condition).map((hit) => hit.row).sort();

    const transactions = ${transactionCases->namesOf};
    const transfers = ${eventCases->namesOf};
    const names = [...transactions, ...transfers];
    t.expect(Object.fromEntries(names.map((name) => [name, rows(name)]))).toEqual(
      Object.fromEntries(names.map((name) => [name, rows("expected " + name)])),
    );
    // A condition every row or none meets would prove nothing.
    const provesNothing = (all: string) => (name: string) =>
      rows(name).length === 0 || rows(name).length === rows(all).length;
    t.expect([
      ...transactions.filter(provesNothing("every transaction")),
      ...transfers.filter(provesNothing("every transfer")),
    ]).toEqual([]);
  });
});
`
