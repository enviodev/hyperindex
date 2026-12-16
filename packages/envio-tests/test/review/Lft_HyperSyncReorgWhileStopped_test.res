open Vitest

// The HyperSync shape of `Run_RpcReorgWhileStopped`: a source that reports the
// parent hash of a query's first block (HyperSync's rollback guard). The
// indexer stops at head 300, the chain reorgs the last blocks it indexed, and
// it restarts under a head further ahead than `max_reorg_depth`. The stored
// block 300 was not final when it stopped, so the changed hash the first
// query after the restart reports for it has to roll it back.
let scenario = Scenario.make(
  ~configYaml=`
name: hypersync-reorg-while-stopped
rollback_on_reorg: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: String(event.block.number), count: event.params.value });
});
`,
)

type counter = {id: string, count: bigint}

external toUnknown: bigint => unknown = "%identity"

let setCounter = (~block, ~count): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->toUnknown},
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

let case = (name, ~headWhenRestarted, ~restarts=true) =>
  scenario->Scenario.it(name, ~sources=[{chain: 1, methods}], async (~t, ~indexer, ~source) => {
    let source = source(1)
    source.resolveGetHeightOrThrow(300)
    await source.expectItemsQueries([
      {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
    ])
    await indexer.getBatchWritePromise()
    // Block 300 is the head: one confirmation, anything but final.
    await source.expectItemsQueries([
      {
        fromBlock: 101,
        reply: Respond({items: [setCounter(~block=300, ~count=1n)], latestFetchedBlockNumber: 300}),
      },
    ])
    await indexer.getBatchWritePromise()
    let beforeStop: array<counter> = await indexer.query("Counter")

    // While it is stopped block 300 is replaced and the head moves on by
    // more than max_reorg_depth.
    // Without a restart the same happens to an indexer that asks nothing for
    // a while (its source is down, or it is rate-limited): the next height it
    // hears is past max_reorg_depth.
    let restarted = if restarts {
      source.setAutoHeight(headWhenRestarted)
      await indexer.restart()
    } else {
      source.resolveGetHeightOrThrow(headWhenRestarted)
      indexer
    }
    // The first query after the restart starts at 301 and reports the parent
    // of its first block: block 300, under the new fork's hash.
    await source.expectItemsQueries([
      {
        fromBlock: 301,
        reply: RespondWith(
          query => {
            items: [],
            latestFetchedBlockNumber: switch query.toBlock {
            | Bounded(toBlock) => toBlock
            | Unbounded => headWhenRestarted
            },
            prevRangeLastBlock: {blockNumber: 300, blockHash: "0x300a"},
          },
        ),
      },
    ])
    await restarted.advanceTime(0)
    let rollbacks = (restarted.snapshot()->IndexerRunner.reported).rollbackCount
    let isResolving = restarted.isResolvingReorg()
    let afterRestart: array<counter> = await restarted.query("Counter")

    t.expect((beforeStop, rollbacks > 0 || isResolving || afterRestart == [])).toEqual((
      [{id: "300", count: 1n}],
      true,
    ))
  })

describe(
  "A reorg of the last indexed blocks while the indexer is stopped (parent-hash source)",
  () => {
    // Control: the head is still within max_reorg_depth of the stored block.
    case(
      "is rolled back on a restart that finds the head within max_reorg_depth",
      ~headWhenRestarted=400,
    )
    case(
      "is rolled back on a restart that finds the head past max_reorg_depth",
      ~headWhenRestarted=1000,
    )
  },
)

describe(
  "A reorg of the last indexed blocks while the source reports no height (parent-hash source)",
  () => {
    case(
      "is rolled back when the next height it hears is past max_reorg_depth",
      ~headWhenRestarted=1000,
      ~restarts=false,
    )
  },
)
