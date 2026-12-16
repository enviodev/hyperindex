open Vitest

// Review: effects against Postgres. What a cached effect's input and name may be,
// and how long a cache: false output is reused.

let scenario = Scenario.make(
  ~configYaml=`
name: hnd-effect-cache-pg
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

let mk = name =>
  Envio.createEffect(
    {
      name,
      input: S.string,
      output: S.string,
      rateLimit: Disable,
      cache: true,
    },
    async ({input}) => name ++ ":" ++ input->String.length->Int.toString,
  )

let longInput: string = %raw(`Array.from({length: 2500}, (_, i) => ((i * 2654435761) >>> 0).toString(16).padStart(8, "0")).join("")`)
let fetchMetadata = mk("fetchMetadata")
let longNameA = mk("getTokenMetadataFromTheOffchainRegistryServiceVersionOneAlpha")
let longNameB = mk("getTokenMetadataFromTheOffchainRegistryServiceVersionOneBeta")

let outputs = ref([])

let item = (effects, input): ScriptedSource.itemMock => {
  blockNumber: 1,
  logIndex: 0,
  handler: async args => {
    let context = args->contextOf
    let results = []
    for i in 0 to effects->Array.length - 1 {
      results->Array.push(await context.effect(effects->Array.getUnsafe(i), input))->ignore
    }
    outputs := results
  },
}

let run = async (
  ~indexer: IndexerRunner.t,
  ~source: (int, ~index: int=?) => ScriptedSource.t,
  item,
) => {
  let sourceMock = source(1337)
  await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
  await sourceMock.expectItemsQueries([
    {fromBlock: 1, toBlock: Unbounded, reply: Respond({items: [item]})},
  ])
  await indexer.getBatchWritePromise()
}

let latestCalls = ref(0)
let readLatest = Envio.createEffect(
  {
    name: "readLatest",
    input: S.string,
    output: S.int,
    rateLimit: Disable,
    cache: false,
  },
  async _ => {
    latestCalls := latestCalls.contents + 1
    latestCalls.contents
  },
)
let latestSeen = []
let readLatestAt = (blockNumber): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 0,
  handler: async args => {
    let context = args->contextOf
    let value = await context.effect(readLatest, "account")
    if !(args.context->(Utils.magic: Internal.handlerContext => {"isPreload": bool}))["isPreload"] {
      latestSeen->Array.push(value)->ignore
    }
  },
}

describe("Cached effects in Postgres", () => {
  scenario->Scenario.it(
    "calls a cache: false effect again for a block of a later, already committed batch",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=100)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Unbounded,
          reply: Respond({items: [readLatestAt(1)], latestFetchedBlockNumber: 10}),
        },
      ])
      await indexer.getBatchWritePromise()
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 11,
          toBlock: Unbounded,
          reply: Respond({items: [readLatestAt(50)], latestFetchedBlockNumber: 60}),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect(latestSeen).toEqual([1, 2])
    },
  )

  scenario->Scenario.it(
    "stores the output of a call whose input is a long string",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    async (~t, ~indexer, ~source) => {
      await run(~indexer, ~source, item([fetchMetadata], longInput))
      let cached = await indexer.queryEffectCache(fetchMetadata, ~scope=CrossChain)
      t.expect(cached->Array.map(row => row["output"])).toEqual([%raw(`"fetchMetadata:20000"`)])
    },
  )

  scenario->Scenario.it(
    "keeps two effects with long names apart",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    async (~t, ~indexer, ~source) => {
      await run(~indexer, ~source, item([longNameA, longNameB], "k"))
      let a = await indexer.queryEffectCache(longNameA, ~scope=CrossChain)
      let b = await indexer.queryEffectCache(longNameB, ~scope=CrossChain)
      t.expect((a->Array.map(row => row["output"]), b->Array.map(row => row["output"]))).toEqual((
        [%raw(`"getTokenMetadataFromTheOffchainRegistryServiceVersionOneAlpha:1"`)],
        [%raw(`"getTokenMetadataFromTheOffchainRegistryServiceVersionOneBeta:1"`)],
      ))
    },
  )
})
