// https://github.com/enviodev/hyperindex/issues/1951
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-shared-block
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Transfer {
  id: ID!
  timestamp: Int!
  gasUsed: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["timestamp", "gasUsed"] } },
  async ({ event, context }) => {
    context.Transfer.set({
      id: event.block.number + "_" + event.logIndex,
      timestamp: event.block.timestamp,
      gasUsed: event.block.gasUsed,
    });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const transfer = { contract: "Token", event: "Transfer" } as const;

describe("Simulate items on one block", () => {
  it("share the fields any of them gives", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          simulate: [
            transfer,
            { ...transfer, block: { timestamp: 100 } },
            { ...transfer, block: { number: 0, timestamp: 100, gasUsed: 7n } },
            { ...transfer, block: { number: 1, timestamp: 200 } },
            { block: { number: 1, gasUsed: 8n } },
          ],
        },
      },
    });

    t.expect(await indexer.Transfer.getAll()).toEqual([
      { id: "0_0", timestamp: 100, gasUsed: 7n },
      { id: "0_1", timestamp: 100, gasUsed: 7n },
      { id: "0_2", timestamp: 100, gasUsed: 7n },
      { id: "1_3", timestamp: 200, gasUsed: 8n },
    ]);
  });

  it("agree on a value spelled two ways", async (t) => {
    const indexer = createTestIndexer();
    const block = { timestamp: 100, gasUsed: 7n, uncles: ["0x" + "ab".repeat(32)] };
    const respelled = { timestamp: "0x64", gasUsed: "0x7", uncles: ["0x" + "AB".repeat(32)] };
    await indexer.process({
      chains: { 1: { simulate: [{ ...transfer, block }, { ...transfer, block: respelled as any }] } },
    });

    t.expect(await indexer.Transfer.getAll()).toEqual([
      { id: "0_0", timestamp: 100, gasUsed: 7n },
      { id: "0_1", timestamp: 100, gasUsed: 7n },
    ]);
  });

  it("move to the next block when one that gives no number gives another value", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          simulate: [
            { ...transfer, block: { timestamp: 100 } },
            { ...transfer, block: { timestamp: 200 } },
            // Nothing conflicts: still the block of the item before.
            transfer,
            { block: { number: 1, gasUsed: 7n } },
            { ...transfer, block: { number: 5, timestamp: 500 } },
            { ...transfer, block: { number: 4, timestamp: 400 } },
            // Block 5 holds another value too.
            { ...transfer, block: { timestamp: 600 } },
            transfer,
          ],
        },
      },
    });

    t.expect(await indexer.Transfer.getAll()).toEqual([
      { id: "0_0", timestamp: 100, gasUsed: 0n },
      { id: "1_1", timestamp: 200, gasUsed: 7n },
      { id: "1_2", timestamp: 200, gasUsed: 7n },
      { id: "4_4", timestamp: 400, gasUsed: 0n },
      { id: "5_3", timestamp: 500, gasUsed: 0n },
      { id: "6_5", timestamp: 600, gasUsed: 0n },
      { id: "6_6", timestamp: 600, gasUsed: 0n },
    ]);
  });

  it("land on block 0 when they give it after a later block", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          simulate: [
            { ...transfer, block: { number: 5, timestamp: 500 } },
            { ...transfer, block: { number: 0, timestamp: 100 } },
          ],
        },
      },
    });

    t.expect(await indexer.Transfer.getAll()).toEqual([
      { id: "0_1", timestamp: 100, gasUsed: 0n },
      { id: "5_0", timestamp: 500, gasUsed: 0n },
    ]);
  });

  it("refuse another value on a block given by number, from an event or a block on its own", async (t) => {
    const errorOf = (second: object) =>
      createTestIndexer()
        .process({
          chains: { 1: { simulate: [{ ...transfer, block: { timestamp: 100 } }, second as any] } },
        })
        .then(
          () => undefined,
          (error: Error) => error.message,
        );
    const message =
      "chains.1.simulate[1].block.timestamp: the block at number 0 already has 100, got 200. Items on one block share its fields. Give this item another number, or leave the number out to put it on the next block.";

    t.expect([
      await errorOf({ ...transfer, block: { number: 0, timestamp: 200 } }),
      await errorOf({ block: { number: 0, timestamp: 200 } }),
    ]).toEqual([message, message]);
  });
});
`,
)
