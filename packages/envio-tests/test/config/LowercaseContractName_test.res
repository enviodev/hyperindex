// A contract named in lowercase in config.yaml is capitalized everywhere else:
// in handlers, tests and types.
let factoryAddress = "0x1111111111111111111111111111111111111111"
let childAddress = "0x2222222222222222222222222222222222222222"

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: lowercase-contract-name
contracts:
  - name: child_token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: factory
        address: "${factoryAddress}"
        events:
          - event: Created(address child)
      - name: child_token
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Child_token.add(event.params.child);
});
indexer.onEvent({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.contractName}-\${event.srcAddress}\` });
});
indexer.onEvent(
  {
    contract: "Child_token",
    event: "Transfer",
    where: ({ chain }) => ({ params: [{ to: chain.Child_token.addresses }] }),
  },
  async ({ event, context }) => {
    context.Seen.set({ id: \`\${event.contractName}-\${event.srcAddress}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("Contracts whose names start lowercase", () => {
  it("are registered, handled, simulated and read under capitalized names", async (t) => {
    const indexer = createTestIndexer();
    const before = indexer.chains[1].Factory.addresses;
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 10,
          simulate: [
            {
              contract: "Factory",
              event: "Created",
              block: { number: 1 },
              params: { child: "${childAddress}" },
            },
            {
              contract: "Child_token",
              event: "Transfer",
              srcAddress: "${childAddress}",
              block: { number: 2 },
              params: { to: "${childAddress}" },
            },
          ],
        },
      },
    });
    t.expect({
      before,
      after: indexer.chains[1].Child_token.addresses,
      seen: (await indexer.Seen.getAll()).map(({ id }) => id).toSorted(),
    }).toEqual({
      before: ["${factoryAddress}"],
      after: ["${childAddress}"],
      seen: ["Child_token-${childAddress}", "Factory-${factoryAddress}"],
    });
  });
});
`,
)

// Fuel contract types stand in a namespace per contract, which can't be named
// by a keyword: capitalized, none is one.
Vitest.it("generates types for a Fuel contract named like a keyword", t => {
  t.expect(
    InternalTestIndexer.declarationErrors(
      ~files=dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter},
      `
name: fuel-keyword-contract
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: class
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: NewGreeting
`,
    ),
  ).toEqual([])
})
