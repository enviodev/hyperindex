open Vitest

// Stopping the indexer ends a JavaScript source's calls unanswered. A query
// still in flight then has nobody to answer, which is the stop, not a source
// failure.
let configYaml = `
name: stop-query-in-flight
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`
let schema = `
type Gravatar {
  id: ID!
  owner: String!
}
`
let scenario = Scenario.make(~configYaml, ~schema)

let errorMessages = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("error")), Some(String(msg))) => Some(msg)
    | _ => None
    }
  )

describe("Stopping with a query in flight", () => {
  scenario->Scenario.it(
    "logs no error for the query the stop left unanswered",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100)
      await sync.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      await indexer.stop()
      await indexer.advanceTime(0)
      t.expect(indexer->errorMessages).toEqual([])
    },
  )
})
