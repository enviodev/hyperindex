// A handler reads `indexer.chains[<id>].<Contract>.addresses`, as the
// `indexer-handlers` skill documents, to tell whether an address is one of the
// contracts the factory registered.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: hnd-handler-reads-addresses
contracts:
  - name: Factory
    events:
      - event: Created(address child)
  - name: Child
    events:
      - event: Ping(address peer)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Factory
        address: "0x1111111111111111111111111111111111111111"
      - name: Child
`,
  ~schema=`
type Ping {
  id: ID!
  registeredChildren: [String!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Child.add(event.params.child);
});
indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});

indexer.onEvent({ contract: "Child", event: "Ping" }, async ({ event, context }) => {
  context.Ping.set({
    id: \`\${event.block.number}\`,
    registeredChildren: [...indexer.chains[1].Child.addresses],
  });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const child = "0x2222222222222222222222222222222222222222";

describe("indexer.chains[id].Contract.addresses read by a handler under createTestIndexer", () => {
  it("lists a contract the factory registered in an earlier block", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: { 1: { simulate: [{ contract: "Factory", event: "Created", params: { child }, block: { number: 1 } }] } },
    });
    await indexer.process({
      chains: { 1: { simulate: [{ contract: "Child", event: "Ping", srcAddress: child, block: { number: 5 } }] } },
    });

    t.expect({
      seenByTest: indexer.chains[1].Child.addresses,
      seenByHandler: (await indexer.Ping.getOrThrow("5")).registeredChildren,
    }).toEqual({ seenByTest: [child], seenByHandler: [child] });
  });
});
`,
)
