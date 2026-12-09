open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: loop-seconds-metric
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
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Tally {
  id: ID!
}
`,
)

describe("envio_indexing_loop_seconds", () => {
  scenario->Scenario.it(
    "counts the JavaScript thread's time in the indexer's loop",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [{blockNumber: 5, logIndex: 1, handler: async _ => ()}],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      // Real time: the metric counts the CPU time of polls, which virtual time
      // can't set, and a value is printed rounded to milliseconds, so one
      // batch on a fast machine prints 0. Only that it is exposed is fixed.
      t.expect(
        (await indexer.metric("envio_indexing_loop_seconds"))->Array.map(({labels}) => labels),
      ).toEqual([dict{}])
    },
  )
})
