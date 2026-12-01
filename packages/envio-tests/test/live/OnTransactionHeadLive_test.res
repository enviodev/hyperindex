// Live test at the mainnet head: transaction handlers over HyperSync across
// blocks still inside the reorg window, cross-checked against the same blocks
// read in full from a public RPC node while the test runs.

let _apiToken =
  IndexerEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run the live onTransaction head test",
  )

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-transaction-head-live
chains:
  - id: 1
    start_block: 0
`,
  ~schema=`
type UsdtTransfer {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onTransaction(
  {
    name: "usdt-transfers",
    where: () => ({ transaction: { to: ["0xdac17f958d2ee523a2206206994597c13d831ec7"], status: [0, 1] } }),
    fields: { transaction: ["hash", "input"] },
  },
  async ({ transaction, context }) => {
    if (transaction.input.startsWith("0xa9059cbb")) context.UsdtTransfer.set({ id: transaction.hash });
  },
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

// The public node is load-balanced: a backend behind the one that answered
// \`eth_blockNumber\` can still miss a block, a request can be rate limited, or
// it can hang with no answer, so a call without a result in time is asked again.
const rpc = async (method: string, params: unknown[]) => {
  for (let attempt = 1; ; attempt++) {
    const result = await fetch("https://ethereum-rpc.publicnode.com", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => (response.ok ? ((await response.json()) as { result?: any }).result : undefined))
      .catch(() => undefined);
    if (result != null) return result;
    if (attempt === 10) throw new Error(\`\${method} returned no result after \${attempt} attempts\`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
};

describe("onTransaction at the mainnet head", () => {
  it("runs on exactly the transactions the RPC node holds", { timeout: 120_000 }, async (t) => {
    const head = parseInt(await rpc("eth_blockNumber", []), 16);
    // Recent enough to sit inside the reorg window, old enough for both
    // sources to have every block.
    const startBlock = head - 30;
    const endBlock = head - 10;
    const blocks = await Promise.all(
      Array.from({ length: endBlock - startBlock + 1 }, (_, offset) =>
        rpc("eth_getBlockByNumber", ["0x" + (startBlock + offset).toString(16), true]),
      ),
    );
    const expected: string[] = [];
    for (const block of blocks) {
      for (const transaction of block.transactions) {
        if (
          transaction.to?.toLowerCase() === "0xdac17f958d2ee523a2206206994597c13d831ec7" &&
          transaction.input.startsWith("0xa9059cbb")
        ) {
          expected.push(transaction.hash);
        }
      }
    }
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { startBlock, endBlock } } });
    t.expect((await indexer.UsdtTransfer.getAll()).map((row) => row.id).sort()).toEqual(expected.sort());
  });
});
`,
)
