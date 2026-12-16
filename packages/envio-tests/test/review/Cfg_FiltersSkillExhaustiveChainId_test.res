// The handler is the "Per-Event startBlock" example of the indexer-filters
// skill (packages/cli/templates/static/shared/.claude/skills/indexer-filters/SKILL.md),
// verbatim, against a config with the two chains it switches over. The skill
// promises its `default: never` branch type-checks until a chain is added.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: filters-skill
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  - id: 8453
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"
`,
  ~schema=`
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => {
      let startBlock: number;
      switch (chain.id) {
        case 1:
          startBlock = 18000000;
          break;
        case 8453:
          startBlock = 2000000;
          break;
        default: {
          // Exhaustiveness check: TypeScript errors here if a new chain ID
          // is added to config.yaml but not handled above.
          const _exhaustive: never = chain.id;
          return false;
        }
      }
      return {
        block: { number: { _gte: startBlock } },
        params: [{ from: chain.ERC20.addresses }, { to: chain.ERC20.addresses }],
      };
    },
  },
  async ({ event, context }) => {
    context.Seen.set({ id: \`\${event.chainId}-\${event.block.number}-\${event.srcAddress}\` });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("The indexer-filters skill's per-event startBlock example", () => {
  it("type-checks and indexes the transfers of the chain's ERC20 addresses", async (t) => {
    const indexer = createTestIndexer();
    const usdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const other = "0x1111111111111111111111111111111111111111";
    const emitter = "0x2222222222222222222222222222222222222222";
    await indexer.process({
      chains: {
        1: {
          simulate: [
            { contract: "ERC20", event: "Transfer", srcAddress: emitter, block: { number: 18000001 }, params: { from: usdc, to: other, value: 1n } },
            { contract: "ERC20", event: "Transfer", srcAddress: emitter, block: { number: 18000003 }, params: { from: other, to: usdc, value: 1n } },
          ],
        },
      },
    });
    t.expect((await indexer.Seen.getAll()).map((s) => s.id).sort()).toEqual([
      "1-18000001-" + emitter,
      "1-18000003-" + emitter,
    ]);
  });
});
`,
)
