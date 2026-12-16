open Vitest

// A string a contract emits often carries NUL bytes (a bytes32 read as text
// is padded with them), and a handler that keys an entity by such a string
// writes an id Postgres can't hold: the NUL is left out on the way in
// (NulByteWrite_test). The handler still asks for the entity by the id it
// knows.

let scenario = Scenario.make(
  ~configYaml=`
name: pg-nul-id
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
  transfers: Int!
}
`,
)

type token = {id: string, transfers: int}
type tokenOps = {set: token => unit, get: string => promise<option<token>>}
type handlerContext = {@as("Token") token: tokenOps}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let nul = String.fromCharCode(0)
let symbol = `WETH${nul}${nul}${nul}${nul}`

// What a handler counting transfers per token does.
let countTransfer = async (args: Internal.handlerArgs) => {
  let context = args->contextOf
  let transfers = switch await context.token.get(symbol) {
  | Some(token) => token.transfers
  | None => 0
  }
  context.token.set({id: symbol, transfers: transfers + 1})
}

let captureErrors = () => {
  let refused = []
  (
    refused,
    (errHandler: ErrorHandling.t) =>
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
  )
}

describe("An entity whose id holds a NUL byte", () => {
  let (refused, onError) = captureErrors()
  scenario->Scenario.it(
    "is found again by that id after a restart",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({items: [{blockNumber: 1, logIndex: 0, handler: countTransfer}]}),
        },
      ])
      await indexer.getBatchWritePromise()
      sourceMock.setAutoHeight(100)
      let restarted = await indexer.restart()
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [{blockNumber: 2, logIndex: 0, handler: countTransfer}],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await restarted.advanceTime(0)
      let tokens: array<token> = await restarted.query("Token")

      t.expect((refused, tokens)).toEqual(([], [{id: "WETH", transfers: 2}]))
    },
  )

  let (refused, onError) = captureErrors()
  scenario->Scenario.it(
    "does not stop the indexer when another entity's id differs from it only by the NUL",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError,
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
                  context.token.set({id: "WETH", transfers: 1})
                  context.token.set({id: symbol, transfers: 1})
                },
              },
            ],
          }),
        },
      ])
      await indexer.advanceTime(0)

      t.expect(refused).toEqual([])
    },
  )
})
