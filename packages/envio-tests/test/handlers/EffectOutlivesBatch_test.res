open Vitest

// An effect nobody awaits can land once its batch is written and its outputs
// are freed from memory. What it returned is stored all the same, and a later
// call that joined it gets its own output.
let scenario = Scenario.make(
  ~configYaml=`
name: effect-outlives-batch
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
)

type handlerContext = {
  effect: 'input 'output. (Envio.effect<'input, 'output>, 'input) => promise<'output>,
}
let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

describe("An effect nobody awaits", () => {
  Async.it("keeps its output past its batch", async t => {
    let releaseSlow = ref(() => ())
    let slowRuns = Promise.make((resolve, _) => releaseSlow := (() => resolve()))
    let echo = Envio.createEffect(
      {name: "echo", input: S.string, output: S.string, rateLimit: Disable, cache: true},
      async ({input}) => {
        if input === "slow" {
          await slowRuns
        }
        input ++ " output"
      },
    )
    let joined = ref(None)
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      // Outputs are freed as soon as their batch is written.
      ~inMemoryObjectsTarget=0,
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 0,
                  handler: async args => {
                    let context = args->contextOf
                    ["fast", "slow"]->Array.forEach(
                      input => context.effect(echo, input)->Promise.ignore,
                    )
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        await mock.expectItemsQueries([
          {
            fromBlock: 101,
            reply: Respond({
              items: [
                {
                  blockNumber: 105,
                  logIndex: 0,
                  handler: async args => {
                    let output = (args->contextOf).effect(echo, "fast")
                    releaseSlow.contents()
                    joined := Some(await output)
                  },
                },
              ],
              latestFetchedBlockNumber: 200,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        await mock.expectItemsQueries([
          {
            fromBlock: 201,
            reply: Respond({
              items: [{blockNumber: 205, logIndex: 0, handler: async _ => ()}],
              latestFetchedBlockNumber: 300,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        let stored = await indexer.queryEffectCache(echo, ~scope=CrossChain)
        t.expect((
          joined.contents,
          stored->Array.map(row => row["id"])->Array.toSorted(String.compare),
        )).toEqual((Some("fast output"), [`"fast"`, `"slow"`]))
      },
    )
  })
})

let perChainScenario = Scenario.make(
  ~configYaml=`
name: effect-outputs-per-chain
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
)

describe("An output of a cross-chain effect that isn't cached", () => {
  perChainScenario->Scenario.it(
    "is let go of once the chain that used it wrote its batch, whatever the others wrote",
    ~sources=[{chain: 1}, {chain: 1337}],
    ~inMemoryObjectsTarget=0,
    async (~t, ~indexer, ~source) => {
      let calls = ref(0)
      let echo = Envio.createEffect(
        {name: "echo", input: S.string, output: S.string, rateLimit: Disable, crossChain: true},
        async ({input}) => {
          calls := calls.contents + 1
          input ++ " output"
        },
      )
      let callsAfterBatches = []
      // Chain 1 never gets an answer to its query for items.
      source(1).resolveGetHeightOrThrow(10_000)
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(10_000)
      for batch in 0 to 1 {
        let item = (logIndex): ScriptedSource.itemMock => {
          blockNumber: batch * 100 + 5,
          logIndex,
          handler: async args => {
            let _ = await (args->contextOf).effect(echo, "a")
          },
        }
        await mock.expectItemsQueries([
          {
            fromBlock: batch * 100 + 1,
            reply: Respond({
              items: [item(0), item(1)],
              latestFetchedBlockNumber: batch * 100 + 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        callsAfterBatches->Array.push(calls.contents)->ignore
      }
      t.expect(callsAfterBatches).toEqual([1, 2])
    },
  )
})
