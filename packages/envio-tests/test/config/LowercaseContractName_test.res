// A contract is named in handlers, tests and types exactly as config.yaml spells
// it, a lowercase first letter included.
let factoryAddress = "0x1111111111111111111111111111111111111111"
let childAddress = "0x2222222222222222222222222222222222222222"

// What `indexer.chains[1]` holds besides its contracts.
let chainFields = ["id", "startBlock", "endBlock", "name", "isRealtime"]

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

indexer.contractRegister({ contract: "factory", event: "Created" }, async ({ event, context }) => {
  context.chain.child_token.add(event.params.child);
});
indexer.onEvent({ contract: "factory", event: "Created" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.contractName}-\${event.srcAddress}\` });
});
indexer.onEvent(
  {
    contract: "child_token",
    event: "Transfer",
    where: ({ chain }) => ({ params: [{ to: chain.child_token.addresses }] }),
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
  it("are registered, handled, simulated and read under those names", async (t) => {
    const indexer = createTestIndexer();
    const before = indexer.chains[1].factory.addresses;
    await indexer.process({
      chains: {
        1: {
          startBlock: 1,
          endBlock: 10,
          simulate: [
            {
              contract: "factory",
              event: "Created",
              block: { number: 1 },
              params: { child: "${childAddress}" },
            },
            {
              contract: "child_token",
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
      chainKeys: Object.keys(indexer.chains[1]),
      before,
      after: indexer.chains[1].child_token.addresses,
      seen: (await indexer.Seen.getAll()).map(({ id }) => id).toSorted(),
    }).toEqual({
      chainKeys: [${chainFields
    ->Array.map(field => `"${field}"`)
    ->Array.join(", ")}, "child_token", "factory"],
      before: ["${factoryAddress}"],
      after: ["${childAddress}"],
      seen: ["child_token-${childAddress}", "factory-${factoryAddress}"],
    });
  });
});
`,
)

let parseError = configYaml =>
  try {
    InternalTestIndexer.fromUserApi(~configYaml)->ignore
    "the parse to fail, but it succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
  }

let taken = (~kind, name) =>
  `The ${kind} name "${name}" is taken: \`indexer.chains[<id>].${name}\` is a field of the chain itself. Rename the ${kind} in config.yaml, for example to "${name->Utils.String.capitalize}".`

Vitest.it("rejects a contract named like a field of the chain", t => {
  t.expect(
    chainFields->Array.map(name =>
      parseError(
        `
name: contract-named-like-a-chain-field
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ${name}
        address: "${factoryAddress}"
        events:
          - event: Created(address child)
`,
      )
    ),
  ).toEqual(chainFields->Array.map(name => taken(~kind="contract", name)))
})

Vitest.it("rejects a program named like a field of the chain", t => {
  t.expect(
    parseError(`
name: program-named-like-a-chain-field
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: name
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions: []
`),
  ).toBe(taken(~kind="program", "name"))
})

// Fuel contract types stand in a namespace per contract, which can't be named
// by a keyword.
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
