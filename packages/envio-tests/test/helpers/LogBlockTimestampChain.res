// A chain whose logs carry `blockTimestamp`, for the files checking when the
// RPC source takes a block's timestamp from its logs instead of its header.
// Each case needs its own file, since a user-API indexer is process-global.
//
// The run's head is its end block, 600, so blocks 400 to 600 are always read
// as checked head blocks. Below them the pages are 100-199, 200-299 and
// 300-399, read in that order. The first page's events are in blocks 105
// and 150.

let transfers: array<RpcE2eChain.transfer> = [105, 150, 250, 350, 450]->Array.map(blockNumber => {
  RpcE2eChain.blockNumber,
  value: 1,
  logIndex: 0,
})

let checkedHeadBlocks = Array.fromInitializer(~length=201, i => 400 + i)

// A served header's timestamp is its block number.
let correct = blockNumber => Some(JSON.String(blockNumber->RpcE2eChain.hex))

// Serves the chain and runs the indexer over it, checking every event gets its
// block's timestamp. Returns the server, for the reads it was asked.
let indexWith = (~name, ~port, ~logBlockTimestamp) => {
  let mock = RpcE2eChain.serveDuringSuite(() =>
    MockRpcServer.makeWithParams(~port, ~getResult=(~method, ~params) =>
      RpcE2eChain.resultFor(~transfers, ~height=1_000_000, ~logBlockTimestamp, ~method, ~params)
    )
  )
  let _ = InternalTestIndexer.fromUserApi(
    ~configYaml=RpcE2eChain.configYaml(
      ~name,
      ~url=`http://127.0.0.1:${port->Int.toString}`,
      ~extraRpc=`
      initial_block_interval: 100
      interval_ceiling: 100`,
    ),
    ~schema=`
type Transfer {
  id: ID!
  timestamp: Int!
}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Transfer.set({ id: \`\${event.block.number}\`, timestamp: event.block.timestamp });
});
`,
    ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

describe("${name}", () => {
  it("gives every event its block's timestamp", async (t) => {
    const indexer = createTestIndexer();

    await indexer.process({ chains: { 1337: { startBlock: 100, endBlock: 600 } } });

    t.expect(await indexer.Transfer.getAll()).toEqual([
      { id: "105", timestamp: 105 },
      { id: "150", timestamp: 150 },
      { id: "250", timestamp: 250 },
      { id: "350", timestamp: 350 },
      { id: "450", timestamp: 450 },
    ]);
  });
});
`,
  )
  mock
}
