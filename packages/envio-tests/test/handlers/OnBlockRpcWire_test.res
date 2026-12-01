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

// Calls go out concurrently, so they are compared as a sorted list of what
// each asked for.
Vitest.it("reads only the handlers' blocks, never the logs", t => {
  let asked = mock().requests->Array.map(body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let method = request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow
    switch request->Dict.getUnsafe("params")->JSON.Decode.array->Option.flatMap(Array.get(_, 0)) {
    | Some(JSON.String(_) as block) => `${method} ${block->RpcE2eChain.hexParam->Int.toString}`
    | _ => method
    }
  })
  t.expect(asked->Array.toSorted(String.compare)).toEqual([
    "eth_getBlockByNumber 100",
    "eth_getBlockByNumber 120",
    "eth_getBlockByNumber 140",
    "eth_getBlockByNumber 150",
    "eth_getBlockByNumber 153",
    "eth_getBlockByNumber 156",
    "eth_getBlockByNumber 159",
    "eth_getBlockByNumber 160",
  ])
})
