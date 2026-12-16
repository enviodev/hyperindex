open Vitest

// `envio dev` starts the stock postgres image, whose databases sort text by
// en_US rules. This file runs against a database created the same way:
//   CREATE DATABASE "envio-review-pg-en" TEMPLATE template0
//     LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LOCALE 'C.UTF-8';
// A getWhere range over a String field is answered by Postgres for committed
// rows and by a JavaScript `<`/`>` for rows the batch still holds in memory,
// and the two order text differently.
%%raw(`process.env.ENVIO_PG_DATABASE = "envio-review-pg-en"`)

let scenario = Scenario.make(
  ~configYaml=`
name: pg-getwhere-collation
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
type Token {
  id: ID!
  symbol: String! @index
}
`,
)

type token = {id: string, symbol: string}
type tokenOps = {
  set: token => unit,
  getWhere: {"symbol": {"_lt": string}} => promise<array<token>>,
}
type handlerContext = {@as("Token") token: tokenOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

describe("getWhere with a range over a String field", () => {
  scenario->Scenario.it(
    "answers the same for a committed row and for one the batch just set",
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
                  (args->contextOf).token.set({id: "committed", symbol: "WETH"}),
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      sourceMock.setAutoHeight(100)
      let restarted = await indexer.restart()

      let found = ref([])
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [
              {
                blockNumber: 2,
                logIndex: 0,
                handler: async args => {
                  let context = args->contextOf
                  // Same symbol as the committed row.
                  context.token.set({id: "fresh", symbol: "WETH"})
                  found :=
                    (await context.token.getWhere({"symbol": {"_lt": "dai"}}))
                    ->Array.map(token => token.id)
                    ->Array.toSorted(String.compare)
                },
              },
            ],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await restarted.getBatchWritePromise()

      // Both rows hold the same symbol, so a filter on it takes both or neither.
      // "WETH" < "dai" by code units, which is how the in-memory rows are
      // compared, and "WETH" > "dai" under en-US, which is how Postgres does.
      t.expect(found.contents).toEqual(["committed", "fresh"])
    },
  )
})
