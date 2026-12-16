// The generated types name a contract the way config.yaml spells it, so
// `contract: "factory"` is what type-checks for a contract declared as
// `name: factory`. The runtime knows it only under its capitalized name and
// refuses the registration (`Configured contracts: "Factory", "Pool"`), while
// the spelling it asks for, `contract: "Factory"`, does not type-check. A
// handler has to register, simulate and read `event.contractName` under the
// one name its types give the contract.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: lowercase-contract-name
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: factory
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Created(address indexed pool)
      - name: pool
        events:
          - event: Swap(address indexed who, uint256 value)
`,
  ~schema=`
type Swap {
  id: ID!
  contractName: String!
  value: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.contractRegister({ contract: "factory", event: "Created" }, async ({ event, context }) => {
  context.chain.pool.add(event.params.pool);
});

indexer.onEvent({ contract: "pool", event: "Swap" }, async ({ event, context }) => {
  context.Swap.set({ id: "1", contractName: event.contractName, value: event.params.value });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer, TestHelpers } from "envio";

describe("contracts named in lowercase in config.yaml", () => {
  it("register and run under the name the generated types give them", async (t) => {
    const indexer = createTestIndexer();
    const pool = TestHelpers.Addresses.mockAddresses[2]!;
    await indexer.process({
      chains: {
        1: {
          simulate: [
            { contract: "factory", event: "Created", params: { pool } },
            { contract: "pool", event: "Swap", srcAddress: pool, params: { who: pool, value: 7n } },
          ],
        },
      },
    });
    t.expect(await indexer.Swap.getAll()).toEqual([{ id: "1", contractName: "pool", value: 7n }]);
  });
});
`,
)
