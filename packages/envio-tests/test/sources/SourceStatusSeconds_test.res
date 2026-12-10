open Vitest

// Chain 1 reaches its end block with one query, then has nothing left to fetch
// or wait for. Chain 2's query stays in flight, keeping the indexer running.
let scenario = Scenario.make(
  ~configYaml=`
name: source-status-seconds
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    end_block: 100
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 2
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
)

let chainOneSeconds = async (indexer: IndexerRunner.t, name) =>
  (await indexer.metric(name))
  ->Array.find(({labels}) => labels->Dict.get("chainId") == Some("1"))
  ->Option.flatMap(({value}) => value->Float.fromString)

describe("Source status seconds", () => {
  scenario->Scenario.it(
    "counts a query's time as querying and the time after its answer as idle",
    ~sources=[{chain: 1}, {chain: 2}],
    async (~t, ~indexer, ~source) => {
      let finishing = source(1)
      let running = source(2)
      finishing.resolveGetHeightOrThrow(1000)
      running.resolveGetHeightOrThrow(1000)
      await running.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      await finishing.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      let idleBefore = await indexer->chainOneSeconds("envio_indexing_idle_seconds")
      await indexer.advanceTime(2000)
      await finishing.expectItemsQueries([
        {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
      ])
      await indexer.waitUntilIdle()
      await indexer.advanceTime(3000)
      t.expect((
        await indexer->chainOneSeconds("envio_indexing_source_querying_seconds"),
        (await indexer->chainOneSeconds("envio_indexing_idle_seconds"))->Option.map(
          idle => idle -. idleBefore->Option.getOr(0.),
        ),
      )).toEqual((Some(2.), Some(3.)))
    },
  )
})
