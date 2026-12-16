// config.yaml names the contract `erc20`. The runtime knows every contract by
// its capitalized name (test/config/UserApiValidation_test.res pins `let` ->
// `Let`), so `Erc20` is the name a handler registers under. The generated
// types have to offer that name: today they offer only `erc20`, which the
// runtime then refuses with `Contract "erc20" is not configured on any chain`.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: lowercase-contract
contracts:
  - name: erc20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: erc20
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
`,
  ~schema=`
type Seen {
  id: ID!
  addrs: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";
let n = -1;
indexer.onEvent(
  {
    contract: "Erc20",
    event: "Transfer",
    where: ({ chain }) => {
      n = chain.Erc20.addresses.length;
      return { params: { from: chain.Erc20.addresses } };
    },
  },
  async ({ event, context }) => {
    context.Seen.set({ id: event.contractName + "-" + event.eventName, addrs: n });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("A contract named in lowercase in config.yaml", () => {
  it("is registered and simulated under the name its types give", async (t) => {
    const indexer = createTestIndexer();
    const a = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    await indexer.process({
      chains: {
        1: { simulate: [{ contract: "Erc20", event: "Transfer", params: { from: a, to: a, value: 1n } }] },
      },
    });
    t.expect(await indexer.Seen.getAll()).toEqual([{ id: "Erc20-Transfer", addrs: 1 }]);
    t.expect(indexer.chains[1].Erc20.addresses).toEqual([a]);
  });
});
`,
)
