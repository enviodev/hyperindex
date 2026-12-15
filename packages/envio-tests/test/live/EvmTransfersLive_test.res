// Live test against eth.hypersync.xyz, driven through the user API: real
// config, real handlers, the real source. USDC's Transfers over five blocks,
// each reaching its handler routed, from USDC, in range, with decoded params.

let _apiToken =
  IndexerEnv.Testing.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live EVM transfers test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: evm-transfers-live
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 23500000
    end_block: 23500004
    contracts:
      - name: ERC20
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
`,
  ~schema=`
type SeenTransfer {
  id: ID!
  blockNumber: Int!
  srcAddress: String!
  decoded: Boolean!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "ERC20", event: "Transfer" }, async ({ event, context }) => {
  context.SeenTransfer.set({
    id: \`\${event.block.number}-\${event.logIndex}\`,
    blockNumber: event.block.number,
    srcAddress: event.srcAddress.toLowerCase(),
    decoded:
      typeof event.params.from === "string" &&
      typeof event.params.to === "string" &&
      typeof event.params.value === "bigint",
  });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("Transfers over live HyperSync", () => {
  it("hands each USDC Transfer of the range to its handler, decoded", { timeout: 60_000 }, async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { startBlock: 23500000, endBlock: 23500004 } } });

    const seen = await indexer.SeenTransfer.getAll();
    t.expect({
      hasTransfers: seen.length > 0,
      everyFromUsdc: seen.every((transfer) => transfer.srcAddress === "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"),
      everyInRange: seen.every((transfer) => transfer.blockNumber >= 23500000 && transfer.blockNumber <= 23500004),
      everyDecoded: seen.every((transfer) => transfer.decoded),
    }).toEqual({ hasTransfers: true, everyFromUsdc: true, everyInRange: true, everyDecoded: true });
  });
});
`,
)
