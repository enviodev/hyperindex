open Vitest

// A handler thread with nothing left to run takes a chain over from one with
// several busy chains. Two threads start with chains 1 and 3, and with chain 2.
let chainYaml = id =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let scenario = Scenario.make(
  ~configYaml=`
name: moved-chain
rollback_on_reorg: false
disable_default_cross_chain: true
full_batch_size: 2
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${[1, 2, 3]->Array.map(chainYaml)->Array.join("")}
`,
  ~schema=`
type Counter {
  id: ID!
  count: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ context }) => {
  const counter = await context.Counter.getOrCreate({ id: "transfers", count: 0 });
  context.Counter.set({ ...counter, count: counter.count + 1 });
});
`,
)

type counter = {id: string, count: int, chainId: int}

let transfersFrom = (blockNumber, ~count): array<ScriptedSource.itemMock> =>
  Array.fromInitializer(~length=count, index => {
    ScriptedSource.event: "Token.Transfer",
    blockNumber: blockNumber + index,
    logIndex: 0,
  })

// Both chains' events wait while `held` holds the thread, so it goes on with
// a batch ready in each. `sibling` has too few to be worth a move.
let runTogether = async (
  ~held: ScriptedSource.t,
  ~sibling: ScriptedSource.t,
  ~fromBlock,
  ~upTo,
  ~indexer: IndexerRunner.t,
) => {
  let gate = ScriptedSource.Gate.make()
  let holding: ScriptedSource.itemMock = {
    blockNumber: fromBlock,
    logIndex: 0,
    handler: _ => gate.wait(),
  }
  await held.expectItemsQueries([
    {
      fromBlock,
      reply: Respond({
        items: [holding]->Array.concat(transfersFrom(fromBlock + 1, ~count=60)),
        latestFetchedBlockNumber: upTo,
      }),
    },
  ])
  // Real time: handlers run off the clock.
  await Scenario.waitUntil(() => gate.entered.contents > 0, ~message="the thread to be held")
  await sibling.expectItemsQueries([
    {
      fromBlock,
      reply: Respond({
        items: transfersFrom(fromBlock, ~count=3),
        latestFetchedBlockNumber: upTo,
      }),
    },
  ])
  gate.release()
  await indexer.waitUntilIdle()
}

describe("A chain moving between handler threads", () => {
  scenario->Scenario.it(
    "reads what the other thread wrote, on the way there and on the way back",
    ~sources=[{chain: 1}, {chain: 2}, {chain: 3}],
    async (~t, ~indexer, ~source) => {
      [1, 2, 3]->Array.forEach(chain => source(chain).resolveGetHeightOrThrow(1000))

      // Chain 1 moves to chain 2's thread, and back once chain 3 is done.
      await runTogether(~held=source(1), ~sibling=source(3), ~fromBlock=1, ~upTo=100, ~indexer)
      await source(3).respondUpTo(1000)
      await source(2).expectItemsQueries([
        {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
      ])
      await indexer.waitUntilIdle()
      await runTogether(~held=source(1), ~sibling=source(2), ~fromBlock=101, ~upTo=200, ~indexer)

      let counters: array<counter> = await indexer.query("Counter")
      let movedChains =
        indexer.allLogsAsJson()->Array.filterMap(
          line =>
            line->Dict.get("msg") ===
              Some(JSON.String("Its handlers run on another thread from now on."))
              ? line->Dict.get("chainId")
              : None,
        )
      t.expect((
        movedChains,
        counters->Array.toSorted((a, b) => Int.compare(a.chainId, b.chainId)),
      )).toEqual((
        indexer.handlerThreads === 1 ? [] : [JSON.Number(1.), JSON.Number(1.)],
        [
          {id: "transfers", count: 120, chainId: 1},
          {id: "transfers", count: 3, chainId: 2},
          {id: "transfers", count: 3, chainId: 3},
        ],
      ))
    },
  )
})
