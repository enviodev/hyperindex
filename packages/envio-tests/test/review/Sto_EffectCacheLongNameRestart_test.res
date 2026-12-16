open Vitest

// An effect's cache table is `envio_effect_<name>`, and Postgres cuts an
// identifier at 63 bytes. On a restart the indexer lists the caches the schema
// holds by the names Postgres kept, and looks an effect's cache up among them
// by the full name, so an effect whose name is over 50 characters finds none:
// every input it already cached is computed again after every restart. A
// shorter name is served from the cache.

let scenario = Scenario.make(
  ~configYaml=`
name: sto-effect-cache-long-name-restart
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
let makeEffect = name =>
  Envio.createEffect(
    {name, input: S.string, output: S.string, rateLimit: Disable, cache: true},
    async ({input}) => {
      runs->Array.push(`${name}(${input})`)->ignore
      `output of ${input}`
    },
  )
let shortName = "positionToken0Symbol"
// 56 characters: 6 more than fit beside `envio_effect_`.
let longName = "uniswapV3NonfungiblePositionManager.positionToken0Symbol"
let shortEffect = makeEffect(shortName)
let longEffect = makeEffect(longName)

describe("A cached effect with a name over 50 characters", () => {
  scenario->Scenario.it(
    "is served from its cache after a restart",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      await Scenario.resolveInitialHeight(~source, ~head=100)
      let callBoth: ScriptedSource.scriptedHandler = async args => {
        let _ = await (args->contextOf).effect(shortEffect, "0xtoken")
        let _ = await (args->contextOf).effect(longEffect, "0xtoken")
      }
      await source.expectItemsQueries([
        {
          coversBlock: 1,
          reply: Respond({
            items: [{blockNumber: 1, logIndex: 0, handler: callBoth}],
            latestFetchedBlockNumber: 1,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      let beforeRestart = runs->Array.copy
      runs->Utils.Array.clearInPlace

      source.setAutoHeight(100)
      let indexer = await indexer.restart()
      await source.expectItemsQueries([
        {
          coversBlock: 2,
          reply: Respond({
            items: [{blockNumber: 2, logIndex: 0, handler: callBoth}],
            latestFetchedBlockNumber: 2,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      t.expect((beforeRestart, runs)).toEqual((
        [`${shortName}(0xtoken)`, `${longName}(0xtoken)`],
        [],
      ))
    },
  )
})
