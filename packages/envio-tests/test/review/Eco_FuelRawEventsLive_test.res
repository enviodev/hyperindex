open Vitest

// `raw_events: true` on a Fuel indexer. Live against fuel-testnet.hypersync.xyz
// (needs ENVIO_API_TOKEN): block 22158283 holds one LogData receipt per
// AllEvents logged type (the block FuelLogDataLive_test pins). Mint, Burn and
// Transfer receipts do store: their bigint amount goes through a schema that
// writes it as a string.
//
// Today the run dies with "Failed writing batch to the database": the params of
// a LogData event go to the jsonb column as decoded, so a `u64` (a bigint)
// fails with "Do not know how to serialize a BigInt", and a logged `()` (params
// `undefined`) with "No value for the `params` column, which is not nullable".

let makeScenario = (~name, ~fromBlock, ~toBlock, ~events: array<(string, option<string>)>) =>
  Scenario.make(
    ~files=dict{"abis/all-events-abi.json": FuelAbiFixtures.allEvents},
    ~unsupported=Scenario.noClickHouse("reads raw_events with Postgres SQL"),
    ~configYaml=`
name: ${name}
ecosystem: fuel
raw_events: true
chains:
  - id: 0
    start_block: ${fromBlock->Int.toString}
    end_block: ${toBlock->Int.toString}
    contracts:
      - name: AllEvents
        address: 0xd298efffbf3cdf38b4b55ffe76a97a67b9146d7edd61b92cca730bd6e0eb415d
        abi_file_path: abis/all-events-abi.json
        events:
${events
      ->Array.map(((name, logId)) =>
        switch logId {
        | Some(logId) => `          - name: ${name}\n            logId: "${logId}"`
        | None => `          - name: ${name}`
        }
      )
      ->Array.join("\n")}
`,
    ~schema=`
type Seen {
  id: ID!
}
`,
    ~handlers=`
import { indexer } from "envio";
${events
      ->Array.map(((name, _)) =>
        `indexer.onEvent({ contract: "AllEvents", event: "${name}" }, async ({ event, context }) => {
  context.Seen.set({ id: String(event.logIndex) });
});`
      )
      ->Array.join("\n")}
`,
  )

type rawEvent = {event_name: string, block_number: int, log_index: int, params: JSON.t}

// The raw events the run stored, or the error it stopped with.
let rawEventsOf = async scenario => {
  let exited = ref(false)
  let failure = ref(None)
  let stored = ref(None)
  await scenario->Scenario.run(
    ~yamlSources=true,
    // Real HyperFuel: its replies arrive on real I/O.
    ~virtualTime=false,
    ~onExit=() => exited := true,
    ~onError=(error: ErrorHandling.t) => failure := Some(error),
    async (~indexer, ~source as _) => {
      await Scenario.waitUntil(
        () => exited.contents || failure.contents->Option.isSome,
        ~message="the chain to reach its end block",
        ~timeoutMs=60000.,
      )
      await indexer.usePostgresSql(async sql => {
        let rows: array<rawEvent> = await sql->Sql.queryForTests(
          `SELECT "event_name", "block_number", "log_index", "params" FROM "${indexer.pgSchema}"."raw_events" ORDER BY "block_number", "log_index";`,
        )
        stored := Some(rows)
      })
    },
  )
  switch failure.contents {
  | Some({msg, exn}) =>
    Error(
      msg->Option.getOr("") ++
      ": " ++
      %raw(`exn => JSON.stringify(exn && exn.reason ? exn.reason.message : String(exn))`)(exn),
    )
  | None => Ok(stored.contents->Option.getOr([]))
  }
}

describe("Fuel raw_events (live)", () => {
  Async.it(
    "stores a LogData event whose params hold a u64",
    async t => {
      let scenario = makeScenario(
        ~name="fuel-raw-events-u64",
        ~fromBlock=22158283,
        ~toBlock=22158283,
        ~events=[("U64Log", Some("1515152261580153489"))],
      )
      t.expect(await scenario->rawEventsOf).toEqual(
        Ok([
          {
            event_name: "U64Log",
            block_number: 22158283,
            log_index: 7,
            params: JSON.String("6"),
          },
        ]),
      )
    },
    ~timeout=120000,
  )

  Async.it(
    "stores a LogData event that logs the unit type",
    async t => {
      let scenario = makeScenario(
        ~name="fuel-raw-events-unit",
        ~fromBlock=22158283,
        ~toBlock=22158283,
        ~events=[("UnitLog", Some("3330666440490685604"))],
      )
      t.expect(
        (await scenario->rawEventsOf)->Result.map(rows =>
          rows->Array.map(row => (row.event_name, row.log_index))
        ),
      ).toEqual(Ok([("UnitLog", 1)]))
    },
    ~timeout=120000,
  )
})
