open Vitest

// Storage keeps block numbers in 32-bit columns: a chain whose height passes
// 2,147,483,647 stops the indexer before any such block is processed.
let scenario = Scenario.make(
  ~configYaml=`
name: block-number-limit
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
type Gravatar {
  id: ID!
  owner: String!
}
`,
)

// A JavaScript number, as a source reports it; ReScript's int stops at 2^31 - 1.
let pastLimit = 3e9->(Utils.magic: float => int)
let limitMessage = "Chain 1337 is at block 3000000000, past 2147483647, the highest block number envio's storage keeps. Indexing this chain isn't supported yet: report it at https://github.com/enviodev/hyperindex/issues."

let messages = stopped =>
  stopped->Array.map(exn => (exn->(Utils.magic: exn => {"message": string}))["message"])

describe("Block number limit", () => {
  let stoppedAtStart = []
  scenario->Scenario.it(
    "Stops the indexer when the first height is past the limit",
    ~sources=[{chain: 1337}],
    ~onError=errHandler => stoppedAtStart->Array.push(errHandler.exn)->ignore,
    async (~t, ~indexer as _, ~source) => {
      source(1337).resolveGetHeightOrThrow(pastLimit)
      await Scenario.waitUntil(
        () => stoppedAtStart->Array.length > 0,
        ~message="the indexer to stop",
      )
      t.expect(stoppedAtStart->messages).toEqual([limitMessage])
    },
  )

  let stoppedLater = []
  scenario->Scenario.it(
    "Stops the indexer when a query reports a height past the limit",
    ~sources=[{chain: 1337}],
    ~onError=errHandler => stoppedLater->Array.push(errHandler.exn)->ignore,
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      sync.resolveGetHeightOrThrow(100)
      await sync.expectItemsQueries([
        {fromBlock: 1, reply: Respond({items: [], knownHeight: pastLimit})},
      ])
      await Scenario.waitUntil(() => stoppedLater->Array.length > 0, ~message="the indexer to stop")
      // No progress was stored: -1 is the chain's progress before its first batch.
      t.expect((
        stoppedLater->messages,
        (await indexer.queryChains())->Array.map(chain => chain.progressBlock),
      )).toEqual(([limitMessage], [-1]))
    },
  )
})
