// Live against eth.hypersync.xyz: an event emitted by a legacy (type 0)
// transaction, with `accessList` selected. `index.d.ts` types the field
// `readonly unknown[] | undefined`, so a legacy transaction should read
// `undefined` and the handler should run.

let _apiToken =
  IndexerEnv.read().envioApiToken->Option.getOrThrow(
    ~message="ENVIO_API_TOKEN env var must be set to run this live test",
  )

let run = (~field) =>
  InternalTestIndexer.fromUserApi(
    ~configYaml=`
name: hs-legacy-${field}
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 5000000
    end_block: 5000002
`,
    ~schema=`
type SeenTransfer {
  id: ID!
  accessList: String!
}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onEvent(
  { contract: "ERC20", event: "Transfer", wildcard: true, fields: { transaction: ["gasUsed", "${field}"] } },
  async ({ event, context }) => {
    context.SeenTransfer.set({
      id: \`\${event.block.number}-\${event.logIndex}\`,
      accessList: JSON.stringify((event.transaction as any).${field} ?? null),
    });
  },
);
`,
    ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("${field} selected on events of legacy transactions (live HyperSync)", () => {
  it("indexes the events, with no access list", { timeout: 60_000 }, async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1: { startBlock: 5000000, endBlock: 5000002 } } });
    const seen = await indexer.SeenTransfer.getAll();
    t.expect({
      hasTransfers: seen.length > 0,
      everyListAbsent: seen.every((transfer) => ("${field}" as string) === "hash" || transfer.accessList === "null"),
    }).toEqual({ hasTransfers: true, everyListAbsent: true });
  });
});
`,
  )
