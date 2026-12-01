// What the RPC source asks for to run block handlers with no events beside
// them: each block a handler runs on, read once with eth_getBlockByNumber, and
// never eth_getLogs. The values a live node gives those reads are checked in
// EvmOnBlockFieldsRpcLive_test.
let port = 18554
let url = `http://127.0.0.1:${port->Int.toString}`

let mock = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
    RpcE2eChain.resultFor(~transfers=[], ~height=200, ~method, ~params)
  )
)

let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: on-block-rpc-wire
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: ${url}
      for: sync
    start_block: 100
    end_block: 160
`,
  ~schema=`
type SeenBlock {
  id: ID!
  timestamp: Int!
}
`,
  ~handlers=`
import { indexer, type EvmOnBlockHandler } from "envio";

const fields = { block: ["timestamp"] } as const;

const record =
  (name: string): EvmOnBlockHandler<typeof fields> =>
  async ({ block, context }) => {
    context.SeenBlock.set({ id: \`\${name}:\${block.number}\`, timestamp: block.timestamp });
  };

indexer.onBlock(
  { name: "sparse", where: () => ({ block: { number: { _gte: 100, _every: 20 } } }), fields },
  record("sparse"),
);

indexer.onBlock(
  { name: "dense", where: () => ({ block: { number: { _gte: 150, _lte: 159, _every: 3 } } }), fields },
  record("dense"),
);
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("onBlock over RPC", () => {
  it("runs each handler on its blocks", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({ chains: { 1337: { startBlock: 100, endBlock: 160 } } });

    t.expect((await indexer.SeenBlock.getAll()).map((row) => row.id).sort()).toEqual([
      "dense:150",
      "dense:153",
      "dense:156",
      "dense:159",
      "sparse:100",
      "sparse:120",
      "sparse:140",
      "sparse:160",
    ]);
  });
});
`,
)

Vitest.it("reads only the handlers' blocks, never the logs", t => {
  t.expect((mock()->RpcE2eChain.callSummary, mock()->RpcE2eChain.distinctBlocksRead)).toEqual((
    Array.make(~length=8, "eth_getBlockByNumber"),
    [100, 120, 140, 150, 153, 156, 159, 160],
  ))
})
