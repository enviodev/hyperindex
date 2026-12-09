// An event reads its transaction and block from the chain's buffer. The events
// of one transaction share one transaction object holding the fields any of
// them selects, and the events of one block share one block object.

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: chain-buffer-join
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
      - event: Sync()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x3333333333333333333333333333333333333333"
`,
  ~handlers=`
import { indexer } from "envio";

const seen = (event: unknown, context: { isPreload: boolean }) => {
  if (!context.isPreload) ((globalThis as any).joinSeen ??= []).push(event);
};

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { transaction: ["hash"] } },
  async ({ event, context }) => seen(event, context),
);
indexer.onEvent(
  { contract: "Token", event: "Approval", fields: { transaction: ["from", "to"] } },
  async ({ event, context }) => seen(event, context),
);
indexer.onEvent({ contract: "Token", event: "Sync" }, async ({ event, context }) =>
  seen(event, context),
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const alice = "0x1111111111111111111111111111111111111111";
const bob = "0x2222222222222222222222222222222222222222";
const hash = (byte: string) => "0x" + byte.repeat(32);
const blockHash = (number: number) => "0x" + number.toString(16).padStart(64, "0");

describe("An event's transaction and block", () => {
  it("are shared per transaction and per block, holding the fields any event of them selects", async (t) => {
    (globalThis as any).joinSeen = [];
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          startBlock: 0,
          endBlock: 5,
          simulate: [
            {
              contract: "Token",
              event: "Transfer",
              params: { from: alice, to: bob, value: 1n },
              block: { number: 1 },
              transaction: { transactionIndex: 1, hash: hash("aa"), from: alice },
            },
            // No \`to\` on the transaction, so its object has no such key.
            {
              contract: "Token",
              event: "Approval",
              params: { owner: alice, spender: bob, value: 1n },
              block: { number: 1 },
              transaction: { transactionIndex: 1 },
            },
            {
              contract: "Token",
              event: "Transfer",
              params: { from: alice, to: bob, value: 2n },
              block: { number: 1 },
              transaction: { transactionIndex: 2, hash: hash("bb") },
            },
            // Selects no transaction field, and still gets an object.
            { contract: "Token", event: "Sync", block: { number: 1 }, transaction: { transactionIndex: 3 } },
            {
              contract: "Token",
              event: "Transfer",
              params: { from: alice, to: bob, value: 3n },
              block: { number: 2 },
              transaction: { transactionIndex: 1, hash: hash("cc") },
            },
          ],
        },
      },
    });
    const events: { transaction: unknown; block: unknown }[] = (globalThis as any).joinSeen;
    // Only Sync selects the block's timestamp and hash; the others name their
    // fields, which leaves the block its number.
    const block1 = { number: 1, timestamp: 0, hash: blockHash(1) };
    const block2 = { number: 2 };
    t.expect({
      transactions: events.map((event) => event.transaction),
      sameTransactionAsFirst: events.map((event) => event.transaction === events[0]?.transaction),
      sameBlockAsFirst: events.map((event) => event.block === events[0]?.block),
    }).toStrictEqual({
      transactions: [
        { hash: hash("aa"), from: alice, block: block1 },
        { hash: hash("aa"), from: alice, block: block1 },
        { hash: hash("bb"), block: block1 },
        { block: block1 },
        { hash: hash("cc"), block: block2 },
      ],
      sameTransactionAsFirst: [true, true, false, false, false],
      sameBlockAsFirst: [true, true, true, true, false],
    });
  });
});
`,
)
