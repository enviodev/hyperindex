open Vitest

// An indexed array or struct param is only its keccak hash on chain, and the
// handler reads that hash as `event.params.<name>`. With `raw_events: true`
// the row's `params` should hold the same hash.

@module("viem")
external toEventSelector: string => string = "toEventSelector"

let taggedAddress = "0x00000000000000000000000000000000000000a4"
let idsHash = "0x1111111111111111111111111111111111111111111111111111111111111111"
let pairHash = "0x2222222222222222222222222222222222222222222222222222222222222222"

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18821,
  ~rpcPort=18822,
  ~height=1,
  ~logs=[
    {
      blockNumber: 1,
      logIndex: 0,
      address: taggedAddress,
      topics: [
        toEventSelector("event Tagged(uint256[] indexed, (address,uint256) indexed)"),
        idsHash,
        pairHash,
      ],
    },
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: raw-events-indexed-dynamic-param
rollback_on_reorg: false
raw_events: true
address_format: lowercase
contracts:
  - name: Shapes
    events:
      - event: Tagged(uint256[] indexed ids, (address owner, uint256 amount) indexed pair)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1],
      ~contracts=`
      - name: Shapes
        address: "${taggedAddress}"`,
    )}
`,
  ~schema=`
type Seen {
  id: ID!
  params: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Shapes", event: "Tagged" }, async ({ event, context }) =>
  context.Seen.set({ id: \`\${event.logIndex}\`, params: JSON.stringify(event.params) }),
);
`,
  ~unsupported=[
    {
      backend: #clickhouse,
      reason: "reads raw_events with Postgres SQL, which a run keeping no entity in Postgres skips",
    },
  ],
)

type seen = {id: string, params: string}
type rawEvent = {params: JSON.t}

describe("Raw events of an event with indexed array and struct params", () => {
  Async.it("keep the hashes the handler reads", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        let seen: array<seen> = await indexer.query("Seen")
        let rawEvents = ref([])
        await indexer.usePostgresSql(
          async sql => {
            let rows: array<rawEvent> = await sql->Sql.queryForTests(
              `SELECT "params" FROM "${indexer.pgSchema}"."raw_events";`,
            )
            rawEvents := rows
          },
        )
        let hashes = JSON.parseOrThrow(`{"ids":"${idsHash}","pair":"${pairHash}"}`)
        t.expect((
          seen->Array.map(row => row.params->JSON.parseOrThrow),
          rawEvents.contents->Array.map(row => row.params),
        )).toEqual(([hashes], [hashes]))
      },
    )
  )
})
