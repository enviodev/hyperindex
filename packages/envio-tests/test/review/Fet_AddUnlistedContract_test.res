// A contractRegister adding an address onto a contract the event's chain does
// not list: nothing on that chain can ever index the address.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: fet-add-unlisted-contract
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
        address: "0x2222222222222222222222222222222222222222"
      - name: Pair
  - id: 137
    start_block: 0
    contracts:
      - name: Factory
        address: "0x2222222222222222222222222222222222222222"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Pair.add(event.params.child);
});
indexer.onEvent({ contract: "Pair", event: "Swap" }, async ({ event, context }) => {
  context.Seen.set({ id: \`\${event.chainId}-\${event.block.number}\` });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const child = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("Adding an address onto a contract the chain does not list", () => {
  it("fails the run instead of dropping the address", async (t) => {
    const indexer = createTestIndexer();
    const outcome = await indexer
      .process({ chains: { 137: { simulate: [
        { contract: "Factory", event: "Created", block: { number: 5 }, params: { child } },
      ] } } })
      .then((result) => ({ changes: result.changes }), (error: Error) => ({ error: error.message }));
    t.expect(outcome).toEqual({ error: t.expect.stringContaining("Pair") });
  });
});
`,
)
