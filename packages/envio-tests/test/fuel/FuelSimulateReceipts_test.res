// A simulated Mint, Burn or Transfer becomes the receipt a Fuel chain holds
// for it, so its params come back from the receipt decoder.
let _ = InternalTestIndexer.fromUserApi(
  ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
  ~configYaml=`
name: fuel-simulate-receipts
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
          - name: Burn
          - name: Transfer
`,
  ~schema=`
type Receipt {
  id: ID!
  params: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

const store = (kind: string) => async ({ event, context }: any) => {
  context.Receipt.set({
    id: kind,
    params: JSON.stringify(event.params, (_key, value) =>
      typeof value === "bigint" ? value.toString() + "n" : value,
    ),
  });
};

indexer.onEvent({ contract: "Greeter", event: "Mint" }, store("Mint"));
indexer.onEvent({ contract: "Greeter", event: "Burn" }, store("Burn"));
indexer.onEvent({ contract: "Greeter", event: "Transfer" }, store("Transfer"));
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const subId = "0x2222222222222222222222222222222222222222222222222222222222222222" as const;
const to = "0x3333333333333333333333333333333333333333333333333333333333333333" as const;
const assetId = "0x4444444444444444444444444444444444444444444444444444444444444444" as const;

describe("Fuel simulate receipts", () => {
  it("hands each receipt kind its params back", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        0: {
          simulate: [
            { contract: "Greeter", event: "Mint", block: { height: 1 }, params: { subId, amount: 5n } },
            { contract: "Greeter", event: "Burn", block: { height: 2 }, params: { subId, amount: 6n } },
            { contract: "Greeter", event: "Transfer", block: { height: 3 }, params: { to, assetId, amount: 7n } },
          ],
        },
      },
    });
    t.expect(
      Object.fromEntries((await indexer.Receipt.getAll()).map(({ id, params }) => [id, JSON.parse(params)])),
    ).toEqual({
      Mint: { subId, amount: "5n" },
      Burn: { subId, amount: "6n" },
      Transfer: { to, assetId, amount: "7n" },
    });
  });
});
`,
)
