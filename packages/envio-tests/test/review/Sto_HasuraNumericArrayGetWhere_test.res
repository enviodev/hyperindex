open Vitest

// With Hasura on (the default), a `[BigInt!]!` or `[BigDecimal!]!` column is
// stored as TEXT[] because Hasura can't read NUMERIC[]. A getWhere on such a
// field is answered by Postgres comparing the texts: "10" sorts below "9", and
// "0.00000001" is not the "1e-8" the filter value is spelled as. The same
// filter over rows still in memory compares numbers, so what a handler gets
// depends on whether the rows were written by an earlier batch.

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: sto-hasura-numeric-array-get-where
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
  reserves: [BigInt!]!
  prices: [BigDecimal!]!
}
`,
)

type pool = {id: string, reserves: array<bigint>, prices: array<BigDecimal.t>}
type poolOps = {
  set: pool => unit,
  getWhere: dict<dict<unknown>> => promise<array<pool>>,
}
type handlerContext = {@as("Pool") pool: poolOps}

let inHandler = (~block, run: handlerContext => promise<unit>): ScriptedSource.itemMock => {
  blockNumber: block,
  logIndex: 0,
  handler: async args =>
    await args.context->(Utils.magic: Internal.handlerContext => handlerContext)->run,
}

external u: 'a => unknown = "%identity"

let hasura = await MockHasura.start()
afterAll(() => hasura.close()->ignore)

let withHasura = (scenario: Scenario.t): Scenario.t => {
  let env = scenario.config.env
  {
    ...scenario,
    config: {
      ...scenario.config,
      env: {
        ...env,
        hasura: {...env.hasura, enabled: true, graphqlEndpoint: hasura.endpoint},
      },
    },
  }
}

let small = BigDecimal.fromStringUnsafe("0.00000001")
let filters = [
  ("reserves > [9]", dict{"reserves": dict{"_gt": [9n]->u}}),
  ("reserves < [9]", dict{"reserves": dict{"_lt": [9n]->u}}),
  ("prices = [1e-8]", dict{"prices": dict{"_eq": [small]->u}}),
  ("prices in [[1e-8]]", dict{"prices": dict{"_in": [[small]]->u}}),
]

let ask = async (context: handlerContext) => {
  let answers = []
  for at in 0 to filters->Array.length - 1 {
    let (name, filter) = filters->Array.getUnsafe(at)
    let found = await context.pool.getWhere(filter)
    answers->Array.push((name, found->Array.map(pool => pool.id)->Array.toSorted(String.compare)))
  }
  answers
}

describe("A getWhere on a numeric list field with Hasura on", () => {
  scenario
  ->withHasura
  ->Scenario.it("answers the same from Postgres as from memory", ~sources=[{chain: 1337}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1337)
    await Scenario.resolveInitialHeight(~source, ~head=100)
    let fromMemory = ref([])
    await source.expectItemsQueries([
      {
        coversBlock: 1,
        reply: Respond({
          items: [
            inHandler(
              ~block=1,
              async context => {
                context.pool.set({id: "ten", reserves: [10n], prices: [small]})
                context.pool.set({
                  id: "two",
                  reserves: [2n],
                  prices: [BigDecimal.fromStringUnsafe("5")],
                })
                fromMemory := (await ask(context))
              },
            ),
          ],
          latestFetchedBlockNumber: 1,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    // Restarted, so the getWhere is answered by Postgres rather than memory.
    source.setAutoHeight(100)
    let indexer = await indexer.restart()
    let fromPostgres = ref([])
    await source.expectItemsQueries([
      {
        coversBlock: 2,
        reply: Respond({
          items: [inHandler(~block=2, async context => fromPostgres := (await ask(context)))],
          latestFetchedBlockNumber: 2,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    let expected = [
      ("reserves > [9]", ["ten"]),
      ("reserves < [9]", ["two"]),
      ("prices = [1e-8]", ["ten"]),
      ("prices in [[1e-8]]", ["ten"]),
    ]
    t.expect((fromMemory.contents, fromPostgres.contents)).toEqual((expected, expected))
  })
})
