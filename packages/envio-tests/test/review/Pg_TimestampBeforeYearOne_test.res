open Vitest

// A JavaScript Date reaches back to 271821 BC and Postgres' timestamptz to
// 4713 BC, but a year before 1 AD is written as `-001-01-01T…`, which Postgres
// does not read: it wants `0002-01-01 … BC`.

let scenario = Scenario.make(
  ~configYaml=`
name: pg-timestamp-before-year-one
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
type Moment {
  id: ID!
  at: Timestamp!
}
`,
)

type moment = {id: string, at: Date.t}
type momentOps = {set: moment => unit}
type handlerContext = {@as("Moment") moment: momentOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

describe("A Timestamp before the year 1", () => {
  let refused = []
  scenario->Scenario.it(
    "is stored",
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
      // -000001-01-01T00:00:00.000Z
      let at = Date.fromTime(-62198755200000.)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({
            items: [
              {
                blockNumber: 1,
                logIndex: 0,
                handler: async args => (args->contextOf).moment.set({id: "bc", at}),
              },
            ],
          }),
        },
      ])
      await indexer.advanceTime(0)
      let moments: array<moment> = await indexer.query("Moment")

      t.expect((refused, moments->Array.map(moment => moment.at->Date.getTime))).toEqual((
        [],
        [-62198755200000.],
      ))
    },
  )
})
