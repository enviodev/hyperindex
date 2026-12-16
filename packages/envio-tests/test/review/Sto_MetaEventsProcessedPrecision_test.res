open Vitest

// `_meta.eventsProcessed` and `chain_metadata.num_events_processed` are what
// the GraphQL API and the Hosted Service read a chain's event count from. Both
// views cast the count to float4, which holds 24 bits: past 16,777,216 events
// the count they show is rounded, and it stops moving for every event that
// doesn't cross the next representable value.

let scenario = Scenario.make(
  ~configYaml=`
name: sto-meta-events-processed-precision
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Doc {
  id: ID!
}
`,
)

type counts = {
  stored: string,
  meta: string,
  @as("chainMetadata") chainMetadata: string,
}

describe("The event count the API serves", () => {
  scenario->Scenario.it("is the count the chain has processed", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1)
    await Scenario.resolveInitialHeight(~source, ~head=100)
    await source.expectItemsQueries([
      {
        coversBlock: 1,
        reply: Respond({
          items: [{blockNumber: 1, logIndex: 0, handler: async _ => ()}],
          latestFetchedBlockNumber: 1,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    // Stands in for an indexer that has processed 123,456,788 events.
    await indexer.usePostgresSql(
      async sql => {
        let _ = await sql->Sql.queryForTests(
          `UPDATE "${indexer.pgSchema}"."envio_chains" SET "events_processed" = 123456788;`,
        )
      },
    )
    source.setAutoHeight(100)
    let indexer = await indexer.restart()
    await source.expectItemsQueries([
      {
        coversBlock: 2,
        reply: Respond({
          items: [{blockNumber: 2, logIndex: 0, handler: async _ => ()}],
          latestFetchedBlockNumber: 2,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    let counts = ref([])
    await indexer.usePostgresSql(
      async sql =>
        counts :=
          (
            await sql->Sql.queryForTests(
              `SELECT c."events_processed"::text AS "stored", m."eventsProcessed"::numeric::text AS "meta", cm."num_events_processed"::numeric::text AS "chainMetadata"
               FROM "${indexer.pgSchema}"."envio_chains" c, "${indexer.pgSchema}"."_meta" m, "${indexer.pgSchema}"."chain_metadata" cm;`,
            )
          ),
    )
    t.expect(counts.contents).toEqual([
      {stored: "123456789", meta: "123456789", chainMetadata: "123456789"},
    ])
  })
})
