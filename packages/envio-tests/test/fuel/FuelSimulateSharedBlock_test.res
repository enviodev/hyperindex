// https://github.com/enviodev/hyperindex/issues/1951
let _ = InternalTestIndexer.fromUserApi(
  ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
  ~configYaml=`
name: fuel-simulate-shared-block
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: Mint
`,
  ~schema=`
type Receipt {
  id: ID!
  time: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Greeter", event: "Mint" }, async ({ event, context }) => {
  context.Receipt.set({ id: String(event.block.height), time: event.block.time });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const mint = { contract: "Greeter", event: "Mint" } as const;

describe("Fuel simulate items on one block", () => {
  it("move to the next block when one that gives no height gives another value", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: { 0: { simulate: [{ ...mint, block: { time: 100 } }, { ...mint, block: { time: 200 } }, mint] } },
    });
    t.expect(await indexer.Receipt.getAll()).toEqual([
      { id: "0", time: 100 },
      { id: "1", time: 200 },
    ]);
  });

  it("refuse another value on a block given by height", async (t) => {
    await t
      .expect(
        createTestIndexer().process({
          chains: { 0: { simulate: [{ ...mint, block: { time: 100 } }, { ...mint, block: { height: 0, time: 200 } }] } },
        }),
      )
      .rejects.toThrow(
        "chains.0.simulate[1].block.time: the block at height 0 already has 100, got 200. Items on one block share its fields. Give this item another height, or leave the height out to put it on the next block.",
      );
  });
});
`,
)
