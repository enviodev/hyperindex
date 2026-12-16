// `raw_events: true` with the `authorizationList` transaction field: the list's
// `chainId` is a bigint one level down, and RawEvent.convertFieldsToJson only
// stringifies top-level bigints, so the raw_events insert throws and the
// indexer stops on the first EIP-7702 transaction.
open Vitest

let scenario = Scenario.make(
  ~configYaml=`
name: fin-raw-events-authorization-list
raw_events: true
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
type Gravatar {
  id: ID!
}
`,
  ~unsupported=[
    {
      backend: #clickhouse,
      reason: "reads raw_events with Postgres SQL, which a run keeping no entity in Postgres skips",
    },
  ],
)

describe("Raw events of a log in an EIP-7702 transaction", () => {
  let errors = []
  scenario->Scenario.it(
    "keep the transaction's authorizationList",
    ~sources=[{chain: 1}],
    ~onError=errHandler =>
      errors
      ->Array.push(
        switch errHandler.exn {
        | Persistence.StorageError({message, reason}) =>
          message ++
          ": " ++
          (reason->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"]
        | exn => (exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"]
        },
      )
      ->ignore,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                blockNumber: 5,
                logIndex: 3,
                handler: async _ => (),
                blockFields: dict{
                  "timestamp": 9999->(Utils.magic: int => unknown),
                  "hash": "0xblockhash"->(Utils.magic: string => unknown),
                },
                transactionFields: dict{
                  "hash": "0xtxhash"->(Utils.magic: string => unknown),
                  // As the source delivers it: `chainId` is a bigint.
                  "authorizationList": %raw(`[{chainId: 1n, address: "0x00000000000000000000000000000000000000aa", nonce: 7, yParity: 1, r: "0x01", s: "0x02"}]`),
                },
              },
            ],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.advanceTime(1000)

      let rows = ref([])
      await indexer.usePostgresSql(async sql => {
        let found: array<JSON.t> = await sql->Sql.queryForTests(
          `SELECT "transaction_fields" FROM "${indexer.pgSchema}"."raw_events";`,
        )
        rows := found
      })
      t.expect((errors, rows.contents)).toEqual((
        [],
        [
          JSON.parseOrThrow(`{"transaction_fields": {"hash": "0xtxhash", "authorizationList": [{"chainId": "1", "address": "0x00000000000000000000000000000000000000aa", "nonce": 7, "yParity": 1, "r": "0x01", "s": "0x02"}]}}`),
        ],
      ))
    },
  )
})
