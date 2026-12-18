open Vitest

// An indexed array or tuple param is logged as the keccak256 hash of its
// value, and its raw event keeps that hash as it is.

let scenario = Scenario.make(
  ~configYaml=`
name: raw-events-indexed-hashed-params
raw_events: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Vault
        address: "0x1000000000000000000000000000000000000000"
        events:
          - event: Deposited((address holder, uint256 amount) indexed share, uint256[] indexed ids, uint256[2] indexed pair, uint256 value)
`,
  ~schema=`
type Deposit {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Vault", event: "Deposited" }, async () => {});
`,
  ~unsupported=[
    {
      backend: #clickhouse,
      reason: "reads raw_events with Postgres SQL, which a run keeping no entity in Postgres skips",
    },
  ],
)

let shareHash = "0x1111111111111111111111111111111111111111111111111111111111111111"
let idsHash = "0x2222222222222222222222222222222222222222222222222222222222222222"
let pairHash = "0x3333333333333333333333333333333333333333333333333333333333333333"

describe("Raw events of indexed struct and array params", () => {
  scenario->Scenario.it("keep the hashes the handler receives", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1)
    source.resolveGetHeightOrThrow(100)
    await source.expectItemsQueries([
      {
        fromBlock: 1,
        reply: Respond({
          items: [
            {
              blockNumber: 5,
              logIndex: 0,
              event: "Vault.Deposited",
              params: dict{
                "share": shareHash->(Utils.magic: string => unknown),
                "ids": idsHash->(Utils.magic: string => unknown),
                "pair": pairHash->(Utils.magic: string => unknown),
                "value": 7n->(Utils.magic: bigint => unknown),
              },
            },
          ],
          latestFetchedBlockNumber: 100,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    await indexer.usePostgresSql(
      async sql => {
        let rows: array<JSON.t> = await sql->Sql.queryForTests(
          `SELECT "params" FROM "${indexer.pgSchema}"."raw_events";`,
        )
        t.expect(rows).toEqual([
          JSON.parseOrThrow(
            `{"params": {"share": "${shareHash}", "ids": "${idsHash}", "pair": "${pairHash}", "value": "7"}}`,
          ),
        ])
      },
    )
  })
})
