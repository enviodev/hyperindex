open Vitest

// A `cache: true` effect whose output is `S.optional(...)` and that resolves to
// `undefined` ("nothing found") is stored as a NULL output. Read back, NULL is
// `null`, which the optional schema refuses, so the row is invalidated and the
// effect is called again after every restart. `S.nullable(...)` returning
// `null` is served from the cache. The indexer-external-calls skill lists
// `S.optional(...)` among the output schemas.

let scenario = Scenario.make(
  ~configYaml=`
name: fin-effect-cache-outputs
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

let runs = []
let seen = []

// `S.option` is what `S.optional` of the envio package is.
let tokenSymbol = Envio.createEffect(
  {
    name: "tokenSymbol",
    input: S.string,
    output: S.option(S.string),
    rateLimit: Disable,
    cache: true,
  },
  async ({input}) => {
    runs->Array.push(input)->ignore
    None
  },
)

let callAt = (blockNumber): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 0,
  handler: async args => {
    let symbol = await (args->contextOf).effect(tokenSymbol, "0xtoken")
    if !(args.context->(Utils.magic: Internal.handlerContext => {"isPreload": bool}))["isPreload"] {
      seen->Array.push(symbol)->ignore
    }
  },
}

describe("A cached effect with an optional output that resolved to undefined", () => {
  scenario->Scenario.it(
    "is served from its cache after a restart",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      await Scenario.resolveInitialHeight(~source, ~head=100)
      await source.expectItemsQueries([
        {coversBlock: 1, reply: Respond({items: [callAt(1)], latestFetchedBlockNumber: 1})},
      ])
      await indexer.getBatchWritePromise()
      let beforeRestart = runs->Array.copy
      runs->Utils.Array.clearInPlace

      source.setAutoHeight(100)
      let indexer = await indexer.restart()
      await source.expectItemsQueries([
        {coversBlock: 2, reply: Respond({items: [callAt(2)], latestFetchedBlockNumber: 2})},
      ])
      await indexer.getBatchWritePromise()

      t.expect((beforeRestart, runs, seen)).toEqual((["0xtoken"], [], [None, None]))
    },
  )
})
