open Vitest

// A chain with no reorg depth can never be rolled back, so nothing it writes
// needs history, and with no history to anchor, no checkpoints either. The
// reorg threshold it enters immediately (its pre-threshold lag is zero) says
// nothing about that.

type counter = {
  id: string,
  count: bigint,
}

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let handlers = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: "total", count: event.params.count });
});
`

let chainYaml = (chainId, ~maxReorgDepth) =>
  `
  - id: ${chainId->Int.toString}
    rpc:
      url: https://rpc${chainId->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: ${maxReorgDepth->Int.toString}
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

// One chain, and the default cross-chain entities that make its checkpoint
// sequence a shared one.
let singleChainScenario = Scenario.make(
  ~supervised=false,
  ~schema,
  ~handlers,
  ~configYaml=`
name: zero-reorg-depth-history
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100, ~maxReorgDepth=0)}
`,
)

// No cross-chain entity, so each chain counts its own checkpoints and only the
// chain that can be rolled back keeps any.
let perChainScenario = Scenario.make(
  ~supervised=false,
  ~schema,
  ~handlers,
  ~configYaml=`
name: zero-reorg-depth-history-per-chain
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100, ~maxReorgDepth=199)}${chainYaml(1337, ~maxReorgDepth=0)}
`,
)

// A reorg depth, but no rollback to use it: a run resumed within that depth of
// the head starts in the reorg threshold, which is all it would take otherwise.
let noRollbackScenario = Scenario.make(
  ~supervised=false,
  ~schema,
  ~handlers,
  ~configYaml=`
name: zero-reorg-depth-history-no-rollback
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100, ~maxReorgDepth=10)}
`,
)

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

let setCounter = (~block, ~count: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"count": count->(Utils.magic: bigint => unknown)},
}

let checkpointChains = async (indexer: IndexerRunner.t) =>
  (await indexer.queryCheckpoints())
  ->Array.map(({chainId}) => chainId->ChainId.toInt)
  ->Array.toSorted((a, b) => (a - b)->Int.toFloat)

describe("A chain with no reorg depth keeps no history", () => {
  singleChainScenario->Scenario.it(
    "Writes neither history nor checkpoints for the only chain, past the threshold",
    ~sources=[{chain: 100, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      await Scenario.resolveInitialHeight(~source=source100, ~head=120)

      await source100.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [setCounter(~block=110, ~count=1n), setCounter(~block=111, ~count=2n)],
            latestFetchedBlockNumber: 120,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      t.expect(
        (
          await indexer.metric("envio_reorg_threshold"),
          (await indexer.queryCheckpoints())->Array.length,
        ),
        ~message="A chain no rollback can reach writes no checkpoints",
      ).toEqual(([{IndexerRunner.value: "1", labels: Dict.make()}], 0))
      await indexer.usePostgresSql(
        async _ => {
          let history: array<HistoryRow.t<counter>> = await indexer.queryHistory("Counter")
          t.expect(
            history->Array.length,
            ~message="A chain no rollback can reach writes no history",
          ).toBe(0)
        },
      )
    },
  )

  noRollbackScenario->Scenario.it(
    "Writes no history for a chain that isn't rolled back, resumed within its reorg depth",
    ~sources=[{chain: 100, methods}],
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      await Scenario.resolveInitialHeight(~source=source100, ~head=120)
      await source100.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [setCounter(~block=110, ~count=1n)],
            latestFetchedBlockNumber: 120,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      let restarted = await indexer.restart()
      source100.resolveGetHeightOrThrow(130)
      await source100.expectItemsQueries([
        {
          fromBlock: 121,
          reply: Respond({
            items: [setCounter(~block=125, ~count=2n)],
            latestFetchedBlockNumber: 130,
          }),
        },
      ])
      await restarted.getBatchWritePromise()
      await restarted.waitUntilIdle()

      await restarted.usePostgresSql(
        async _ => {
          let history: array<HistoryRow.t<counter>> = await restarted.queryHistory("Counter")
          t.expect(history).toEqual([])
        },
      )
    },
  )

  perChainScenario->Scenario.it(
    "Keeps checkpoints only for the chain that can be rolled back",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)
      let _ = await Promise.all2((
        Scenario.resolveInitialHeight(~source=source100, ~head=300),
        Scenario.resolveInitialHeight(~source=source1337, ~head=300),
      ))

      // Chain 100 is held 200 blocks below the head until it reaches block 100,
      // which is what takes the indexer into the reorg threshold. Chain 1337 has
      // no depth to lag by and fetches to the head at once.
      await source100.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({items: [setCounter(~block=50, ~count=1n)]}),
        },
      ])
      await source1337.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [setCounter(~block=50, ~count=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      // A second batch on both chains. The stale-history prune is throttled to
      // one run per interval, so whatever this batch writes is still there.
      source1337.setAutoHeight(400)
      await source100.expectItemsQueries([
        {
          coversBlock: 101,
          reply: Respond({
            items: [setCounter(~block=150, ~count=3n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await source1337.expectItemsQueries([
        {
          coversBlock: 301,
          reply: Respond({
            items: [setCounter(~block=350, ~count=4n)],
            latestFetchedBlockNumber: 400,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      t.expect(
        await checkpointChains(indexer),
        ~message="Only the chain a rollback can reach gets checkpoints: one per block, 101 to 300",
      ).toEqual(Array.make(~length=200, 100))
    },
  )
})
