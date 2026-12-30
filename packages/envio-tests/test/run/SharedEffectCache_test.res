open Vitest

// Handler threads keep effect outputs in memory each on their own, and share
// the tables they are cached in. Two threads start with chains
// 1 and 3, and with chain 2.
let chainYaml = (~id) =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let scenario = Scenario.make(
  ~configYaml=`
name: shared-effect-cache
rollback_on_reorg: false
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${chainYaml(~id=1)}${chainYaml(~id=2)}${chainYaml(~id=3)}
`,
  ~schema=`
type Note {
  id: ID!
}
`,
)

type handlerContext = {
  isPreload: bool,
  effect: 'input 'output. (Envio.effect<'input, 'output>, 'input) => promise<'output>,
}

let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let calls = ref(0)

let price = Envio.createEffect(
  {
    name: "sharedPrice",
    input: S.string,
    output: S.string,
    rateLimit: Disable,
    cache: true,
    crossChain: true,
  },
  async ({input}) => {
    calls := calls.contents + 1
    `price of ${input}`
  },
)

// Resolves once the handler has run.
let runHandler = async (~source: ScriptedSource.t, ~block, ~asks) => {
  let hasRun = ref(false)
  let answered: ScriptedSource.expectedItemsQuery = {
    coversBlock: block,
    reply: Respond({
      items: [
        {
          blockNumber: block,
          logIndex: 0,
          handler: async args => {
            switch asks {
            | Some(token) =>
              let _ = await (args->contextOf).effect(price, token)
            | None => ()
            }

            // The preload run comes before what a batch writes.
            if !(args->contextOf).isPreload {
              hasRun := true
            }
          },
        },
      ],
      latestFetchedBlockNumber: block,
    }),
  }
  // A chain asks for several ranges ahead once it knows how dense its events are.
  await source.expectItemsQueries([{partitionId: "0", reply: LeavePending}])
  await source.expectItemsQueries(
    source.pendingItemsQueries->Array.length > 1
      ? [answered, {partitionId: "0", reply: LeavePending}]
      : [answered],
  )
  await Scenario.waitUntil(() => hasRun.contents, ~message="the handler to run")
}

let cachedPrices = async (indexer: IndexerRunner.t) =>
  (await indexer.queryEffectCache(price, ~scope=CrossChain))
  ->Array.map(row => row["id"])
  ->Array.toSorted(String.compare)

let isWriteHeld = ref(false)
let writesStarted = ref(0)
let releaseWrites = ref(() => ())

describe("An effect cache that several handler threads fill", () => {
  scenario->Scenario.it(
    "takes the same call from two of them in one write",
    ~sources=[{chain: 1}, {chain: 2}, {chain: 3}],
    ~interceptStorage=call =>
      switch call {
      | {operation: "writeBatch", phase: #start} if isWriteHeld.contents =>
        writesStarted := writesStarted.contents + 1
        Promise.make((resolve, _) => releaseWrites := (() => resolve()))
      | _ => Promise.resolve()
      },
    async (~t, ~indexer, ~source) => {
      [1, 2, 3]->Array.forEach(chain => source(chain).resolveGetHeightOrThrow(1000))

      isWriteHeld := true
      writesStarted := 0
      await runHandler(~source=source(1), ~block=1, ~asks=None)
      await Scenario.waitUntil(() => writesStarted.contents === 1, ~message="the write to start")
      // These three wait for it, and are written at once.
      await runHandler(~source=source(1), ~block=2, ~asks=None)
      await runHandler(~source=source(2), ~block=1, ~asks=Some("A"))
      await runHandler(~source=source(1), ~block=3, ~asks=Some("A"))
      isWriteHeld := false
      releaseWrites.contents()
      await indexer.waitUntilIdle()

      t.expect(await cachedPrices(indexer)).toEqual([`"A"`])
    },
  )

  scenario->Scenario.it(
    "saves one a call that another made since the start",
    ~sources=[{chain: 1}, {chain: 2}, {chain: 3}],
    async (~t, ~indexer, ~source) => {
      [1, 2, 3]->Array.forEach(chain => source(chain).resolveGetHeightOrThrow(1000))
      calls := 0

      await runHandler(~source=source(1), ~block=1, ~asks=Some("A"))
      await indexer.waitUntilIdle()
      await runHandler(~source=source(2), ~block=1, ~asks=Some("A"))
      await indexer.waitUntilIdle()

      t.expect((calls.contents, await cachedPrices(indexer))).toEqual((1, [`"A"`]))
    },
  )
})
