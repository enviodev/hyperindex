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

// A chain indexed right up to the limit, so blocks inside its reorg threshold
// keep hashes a height just past the limit still compares.
let nearLimitScenario = Scenario.make(
  ~configYaml=`
name: block-number-limit
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 2147483300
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

  // https://github.com/enviodev/hyperindex/pull/1937#discussion_r4869986679
  let stoppedOnReorg = []
  nearLimitScenario->Scenario.it(
    "Stops the indexer when a query that reports a reorg also reports a height past the limit",
    ~sources=[{chain: 1337}],
    ~onError=errHandler => stoppedOnReorg->Array.push(errHandler.exn)->ignore,
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      // The limit itself is a height storage keeps.
      await Scenario.enterReorgThreshold(
        ~indexer,
        ~source=sync,
        ~head=2147483647,
        ~fromBlock=2147483300,
        ~preThresholdTo=2147483447,
      )
      await sync.expectItemsQueries([
        {
          fromBlock: 2147483448,
          reply: Respond({items: [], latestFetchedBlockNumber: 2147483500}),
        },
      ])
      // Block 2147483500 is within the reorg depth of the reported height, so
      // its hash is compared.
      await sync.expectItemsQueries([
        {
          fromBlock: 2147483501,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 2147483500, blockHash: "0x2147483500a"},
            knownHeight: 2147483648.->(Utils.magic: float => int),
          }),
        },
      ])
      await Scenario.waitUntil(
        () => stoppedOnReorg->Array.length > 0,
        ~message="the indexer to stop",
      )
      // Stopped before the reorg's rollback started.
      t.expect((stoppedOnReorg->messages, sync.reorgCallCount())).toEqual((
        [
          "Chain 1337 is at block 2147483648, past 2147483647, the highest block number envio's storage keeps. Indexing this chain isn't supported yet: report it at https://github.com/enviodev/hyperindex/issues.",
        ],
        0,
      ))
    },
  )
})
