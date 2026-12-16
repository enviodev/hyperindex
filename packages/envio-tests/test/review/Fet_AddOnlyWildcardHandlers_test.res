// Every handler of the chain is a wildcard, so nothing is fetched by address.
// A contractRegister adding an address then stops the indexer with "Invalid
// configuration. No events to fetch for the dynamic contract registration.",
// where the same add is accepted as soon as any other event of the chain is
// address-bound (see Fet_AddUnlistedContract_test.res).
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: fet-add-only-wildcard
contracts:
  - name: Factory
    events:
      - event: Created(address child)
  - name: Pair
    events:
      - event: Swap(address indexed sender, uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Factory
      - name: Pair
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "Created", wildcard: true }, async ({ event, context }) => {
  context.chain.Pair.add(event.params.child);
});
indexer.onEvent({ contract: "Pair", event: "Swap", wildcard: true }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.chainId}-\${event.block.number}\` });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const child = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("A contractRegister adding an address on a chain with only wildcard handlers", () => {
  it("keeps indexing", async (t) => {
    const indexer = createTestIndexer();
    const outcome = await indexer
      .process({ chains: { 1: { simulate: [
        { contract: "Factory", event: "Created", srcAddress: child, block: { number: 5 }, params: { child } },
        { contract: "Pair", event: "Swap", srcAddress: child, block: { number: 6 }, params: { sender: child, amount: 1n } },
      ] } } })
      .then(() => ({ seen: true }), (error: Error) => ({ error: error.message }));
    t.expect({ outcome, seen: await indexer.Seen.getAll() }).toEqual({ outcome: { seen: true }, seen: [{ id: "1-6" }] });
  });
});
`,
)
