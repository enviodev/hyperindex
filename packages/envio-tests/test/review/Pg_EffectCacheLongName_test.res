open Vitest

// An effect's cache table is `envio_effect_<name>`, and Postgres cuts an
// identifier at 63 bytes without saying so. Two effects whose names agree up
// to that cut share one table, and each reads the other's outputs.

let scenario = Scenario.make(
  ~configYaml=`
name: pg-effect-cache-long-name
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
type Note {
  id: ID!
}
`,
)

type handlerContext = {
  effect: 'input 'output. (Envio.effect<'input, 'output>, 'input) => promise<'output>,
}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

// 50 characters in common, which with the 13 of `envio_effect_` is all
// Postgres keeps of either name.
let common = "uniswapV3NonfungiblePositionManager.positionToken0"
let symbolEffect = Envio.createEffect(
  {
    name: common ++ "Symbol",
    input: S.string,
    output: S.string,
    rateLimit: Disable,
    cache: true,
  },
  async ({input}) => `symbol of ${input}`,
)
let decimalsEffect = Envio.createEffect(
  {
    name: common ++ "Decimals",
    input: S.string,
    output: S.string,
    rateLimit: Disable,
    cache: true,
  },
  async ({input}) => `decimals of ${input}`,
)

let refused = []
let onError = (errHandler: ErrorHandling.t) =>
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
  ->ignore

describe("Two cached effects with long names that share their first 50 characters", () => {
  scenario->Scenario.it(
    "each return their own output for the same input",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
      let outputs = []
      let call = (effect, input): ScriptedSource.scriptedHandler =>
        async args => outputs->Array.push(await (args->contextOf).effect(effect, input))->ignore

      // A batch each, so every cache write has landed before the next call.
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({
            items: [{blockNumber: 1, logIndex: 0, handler: call(symbolEffect, "0xtoken")}],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [{blockNumber: 2, logIndex: 0, handler: call(decimalsEffect, "0xother")}],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 3,
          reply: Respond({
            items: [{blockNumber: 3, logIndex: 0, handler: call(decimalsEffect, "0xtoken")}],
            latestFetchedBlockNumber: 4,
          }),
        },
        {where: query => query.fromBlock > 4, reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      t.expect((refused, outputs)).toEqual((
        [],
        ["symbol of 0xtoken", "decimals of 0xother", "decimals of 0xtoken"],
      ))
    },
  )
})
