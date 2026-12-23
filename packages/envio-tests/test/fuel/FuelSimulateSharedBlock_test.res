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
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Greeter", event: "Mint" }, async () => {});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const mint = { contract: "Greeter", event: "Mint" } as const;

describe("Fuel simulate items on one block", () => {
  it("refuse a second value for a block field", async (t) => {
    await t
      .expect(
        createTestIndexer().process({
          chains: { 0: { simulate: [{ ...mint, block: { time: 100 } }, { ...mint, block: { time: 200 } }] } },
        }),
      )
      .rejects.toThrow(
        "chains.0.simulate[1].block.time: the block at height 0 already has 100, got 200. Items on one block share its fields. Give this item its own block.height (left out, it is the previous item's) or the same time.",
      );
  });
});
`,
)
