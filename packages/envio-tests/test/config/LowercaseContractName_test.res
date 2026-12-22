// A contract is named in handlers, tests and types exactly as config.yaml spells
// it, a lowercase first letter included.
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
      before,
      after: indexer.chains[1].child_token.addresses,
      seen: (await indexer.Seen.getAll()).map(({ id }) => id).toSorted(),
    }).toEqual({
      before: ["${factoryAddress}"],
      after: ["${childAddress}"],
      seen: ["child_token-${childAddress}", "factory-${factoryAddress}"],
    });
  });
});
`,
)
