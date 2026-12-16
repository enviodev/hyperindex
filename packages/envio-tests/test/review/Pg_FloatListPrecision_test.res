open Vitest

// A `[Float!]!` field is staged as the list's JSON text, which the Postgres
// write parses back into numbers before spelling the array literal. A scalar
// Float keeps every bit; an element of a list has to as well.

let scenario = Scenario.make(
  ~configYaml=`
name: pg-float-list-precision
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
  price: Float!
  prices: [Float!]!
}
`,
)

type pool = {id: string, price: float, prices: array<float>}
type poolOps = {set: pool => unit}
type handlerContext = {@as("Pool") pool: poolOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

// Ordinary values: prices and ratios of 16 and 17 significant digits.
let prices = [0.47051630453671445, 229.41035684774081, 94577.60630937041, 0.021903473596545722]

describe("A [Float!]! field", () => {
  scenario->Scenario.it(
    "stores each element as the number the handler set, like a scalar Float",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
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
                  prices->Array.forEachWithIndex(
                    (price, index) =>
                      (args->contextOf).pool.set({id: index->Int.toString, price, prices: [price]}),
                  ),
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      let pools: array<pool> = await indexer.query("Pool")

      t.expect(pools->Array.map(pool => (pool.price, pool.prices))).toEqual(
        prices->Array.map(price => (price, [price])),
      )
    },
  )
})
