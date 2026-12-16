// A `where` narrowing an indexed param to an empty list of values, as a
// per-chain whitelist that has no entry for this chain gives. The skill says
// "Array value in a field → match any value in the array", so an empty list
// matches nothing; the registration instead treats it as no filter at all and
// the wildcard handler runs on every Transfer of the chain. `onTransaction`
// rejects the same empty list, and `chain.<Contract>.addresses` with no
// address registered matches nothing.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: fet-empty-where
contracts:
  - name: Factory
    events:
      - event: Created(address child)
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Factory
        address: "0x2222222222222222222222222222222222222222"
      - name: Token
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

const WHITELIST: Record<number, \`0x\${string}\`[]> = { 137: ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"] };

indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  context.chain.Token.add(event.params.child);
});
indexer.onEvent(
  { contract: "Token", event: "Transfer", wildcard: true, where: ({ chain }) => ({ params: { from: WHITELIST[chain.id] ?? [] } }) },
  async ({ event, context }) => {
    context.Seen.set({ id: \`whitelist-\${event.block.number}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const stranger = "0x5555555555555555555555555555555555555555";
const other = "0x6666666666666666666666666666666666666666";

describe("A where naming no values for an indexed param", () => {
  it("matches no event when the list of values is empty", async (t) => {
    const indexer = createTestIndexer();
    let error: unknown;
    try {
      await indexer.process({ chains: { 1: { simulate: [
        { contract: "Token", event: "Transfer", srcAddress: other, block: { number: 5 }, params: { from: stranger, to: stranger, value: 1n } },
      ] } } });
    } catch (e) { error = e; }
    t.expect({ seen: await indexer.Seen.getAll(), failed: error !== undefined }).toEqual({ seen: [], failed: true });
  });
});
`,
)
