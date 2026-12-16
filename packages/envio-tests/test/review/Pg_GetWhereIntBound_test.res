open Vitest

// A getWhere bound on an Int field is a JavaScript number, and nothing says
// it has to be one the column could hold: a fraction, or a number past 32
// bits such as `Date.now()`. Rows still in memory are compared to it as
// numbers; Postgres is handed it as an INTEGER parameter and refuses it.

let scenario = Scenario.make(
  ~configYaml=`
name: pg-getwhere-int-bound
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
type Swap {
  id: ID!
  timestamp: Int! @index
}
`,
)

type swap = {id: string, timestamp: int}
type swapOps = {
  set: swap => unit,
  getWhere: {"timestamp": dict<float>} => promise<array<swap>>,
}
type handlerContext = {@as("Swap") swap: swapOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let case = (name, ~filter: dict<float>, ~expected) => {
  let refused = []
  scenario->Scenario.it(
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
                handler: async args => {
                  let context = args->contextOf
                  context.swap.set({id: "one", timestamp: 1})
                  context.swap.set({id: "two", timestamp: 2})
                },
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      sourceMock.setAutoHeight(100)
      let restarted = await indexer.restart()

      let found = ref(None)
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [
              {
                blockNumber: 2,
                logIndex: 0,
                handler: async args =>
                  found :=
                    Some(
                      (await (args->contextOf).swap.getWhere({"timestamp": filter}))
                      ->Array.map(swap => swap.id)
                      ->Array.toSorted(String.compare),
                    ),
              },
            ],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await restarted.advanceTime(0)

      t.expect((refused, found.contents)).toEqual(([], Some(expected)))
    },
  )
}

describe("getWhere on an Int field", () => {
  case(
    "takes a bound past 32 bits, such as a time in milliseconds",
    ~filter=dict{"_lt": 1700000000000.},
    ~expected=["one", "two"],
  )
  case("takes a bound with a fraction", ~filter=dict{"_gt": 1.5}, ~expected=["two"])
})
