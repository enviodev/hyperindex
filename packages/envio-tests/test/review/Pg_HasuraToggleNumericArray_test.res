open Vitest

// With Hasura on, a `[BigInt!]!` or `[BigDecimal!]!` column is created as
// TEXT[] (Hasura can't read NUMERIC[]); with it off, as NUMERIC[]. The insert
// casts to whichever the current run's ENVIO_HASURA says, not to what the
// table was created with, so a schema indexed with ENVIO_HASURA=false stops
// taking writes once the indexer is restarted with Hasura on (the default).

let scenario = Scenario.make(
  ~configYaml=`
name: pg-hasura-toggle-numeric-array
chains:
  - id: 1337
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
type Pool {
  id: ID!
  reserves: [BigInt!]!
}
`,
)

type pool = {id: string, reserves: array<bigint>}
type poolOps = {set: pool => unit}
type handlerContext = {@as("Pool") pool: poolOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let withHasura = (config: Config.t, ~enabled): Config.t => {
  ...config,
  env: {
    ...config.env,
    hasura: {...config.env.hasura, enabled},
  },
}

let case = (name, ~first, ~second) => {
  let refused = []
  {...scenario, config: scenario.config->withHasura(~enabled=first)}->Scenario.it(
    name,
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError=errHandler =>
      refused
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
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({
            items: [
              {
                blockNumber: 1,
                logIndex: 0,
                handler: async args =>
                  (args->contextOf).pool.set({id: "first", reserves: [1n, 2n]}),
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      sourceMock.setAutoHeight(100)
      let restarted = await indexer.restart(~config=indexer.config->withHasura(~enabled=second), ())

      await sourceMock.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [
              {
                blockNumber: 2,
                logIndex: 0,
                handler: async args =>
                  (args->contextOf).pool.set({id: "second", reserves: [3n, 4n]}),
              },
            ],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await restarted.advanceTime(0)
      let pools: array<pool> = await restarted.query("Pool")

      t.expect((refused, pools)).toEqual((
        [],
        [{id: "first", reserves: [1n, 2n]}, {id: "second", reserves: [3n, 4n]}],
      ))
    },
  )
}

describe("A [BigInt!]! field across a restart that changes ENVIO_HASURA", () => {
  case("keeps taking writes once Hasura is turned on", ~first=false, ~second=true)
})
