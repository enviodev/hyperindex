// https://github.com/enviodev/hyperindex/issues/1950
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: simulate-field-errors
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
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  { contract: "Token", event: "Transfer", fields: { block: ["hash"], transaction: ["hash"] } },
  async () => {},
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const transfer = { contract: "Token", event: "Transfer" } as const;

const errorOf = (simulate: object[]) =>
  createTestIndexer()
    .process({ chains: { 1: { simulate: simulate as any } } })
    .then(
      () => undefined,
      (error: Error) => error.message,
    );

describe("A simulate item with a field value its column can't hold", () => {
  it("is named in the error, with the field and what it takes", async (t) => {
    t.expect([
      await errorOf([transfer, { ...transfer, transaction: { hash: "0x01" } }]),
      await errorOf([transfer, { transaction: { from: "0xalice", hash: "abc" } }]),
      await errorOf([transfer, { ...transfer, block: { hash: "0x02" } }]),
      await errorOf([transfer, { block: { number: 1, parentHash: "0x03" } }]),
      await errorOf([transfer, { ...transfer, block: { hsah: "0x" + "0".repeat(64) } }]),
      await errorOf([{ transaction: { transactionIndex: 2 } }, { transaction: { transactionIndex: 2 } }]),
      await errorOf([{ block: { number: 1 } }, { block: { number: 1 } }]),
    ]).toEqual([
      "chains.1.simulate[1].transaction.hash: expected 32 bytes, got 1",
      'chains.1.simulate[1].transaction.hash: Invalid hex prefix. Hex string doesn\\'t start with "0x". Value was: "abc"',
      "chains.1.simulate[1].block.hash: expected 32 bytes, got 1",
      "chains.1.simulate[1].block.parentHash: expected 32 bytes, got 1",
      'chains.1.simulate[1].block.hsah: unknown block field "hsah"',
      "chains.1.simulate[1].transaction: block 0 already has a transaction at index 2. Give each one a distinct transactionIndex (or omit it to take the next free one).",
      "chains.1.simulate[1].block: another item is already block 1. Give each block's fields in one item.",
    ]);
  });
});
`,
)
