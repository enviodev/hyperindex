open Vitest

// With a cross-chain entity, one chain's reorg rolls the other back too. Here
// that sibling has reorged as well, which nothing has told the indexer yet: what
// is stored at the end has to come from the chain it is on now.
let makeScenario = (~name, ~startBlock) => {
  let chainYaml = id =>
    `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: ${startBlock->Int.toString}
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`
  Scenario.make(
    ~configYaml=`
name: ${name}
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:${chainYaml(100)}${chainYaml(1337)}
`,
    ~schema=`
type Seen {
  id: ID!
  value: BigInt!
}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: context.chain.id + "-" + event.block.number, value: event.params.value });
});
`,
  )
}

type seen = {id: string, value: bigint}

let seen = async (indexer: IndexerRunner.t): array<seen> =>
  (await indexer.query("Seen"))->Array.toSorted((a: seen, b: seen) => String.compare(a.id, b.id))

let transfer = (block, value: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": value->(Utils.magic: bigint => unknown)},
}

let sources: array<Scenario.sourceMock> = [
  {chain: 100, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
  {chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
]

// Answers both chains from what they hold now, up to block 300, until neither
// asks for more.
let answerFromBothChains = async (~indexer, ~source100, ~source1337, ~chain100, ~chain1337) => {
  let answer = (source: ScriptedSource.t, transfers) => {
    if source.hasPendingBlockHashLookups() {
      source.answerBlockHashLookups()
    }
    source.pendingItemsQueries
    ->Array.copy
    ->Array.forEach(query => {
      let toBlock = switch query.toBlock {
      | Bounded(toBlock) => Pervasives.min(toBlock, 300)
      | Unbounded => 300
      }
      (query->ScriptedSource.control).respond({
        items: transfers->Array.filter((item: ScriptedSource.itemMock) =>
          item.blockNumber >= query.fromBlock && item.blockNumber <= toBlock
        ),
        latestFetchedBlockNumber: toBlock,
      })
    })
  }
  await Scenario.answerUntilSettled(~indexer, ~source=source100, ~sibling=source1337, () => {
    source100->answer(chain100)
    source1337->answer(chain1337)
  })
  await indexer.waitUntilIdle()
}

let scenario = makeScenario(~name="sibling-own-reorg", ~startBlock=1)

let startsInWindowScenario = makeScenario(
  ~name="sibling-own-reorg-starts-in-window",
  ~startBlock=120,
)

describe("A chain with its own reorg, rolled back by a sibling's", () => {
  [
    ("below where the sibling's rollback took it", 105, [transfer(120, 3n)], []),
    (
      "above where the sibling's rollback took it",
      111,
      [transfer(110, 1n), transfer(120, 3n)],
      [{id: "1337-110", value: 1n}],
    ),
  ]->Array.forEach(((where, reorgedFrom, chain1337, keptBelow)) =>
    scenario->Scenario.it(
      `ends on its new chain's events, reorged ${where}`,
      ~sources,
      ~reorgThresholdReadyTolerance=0,
      async (~t, ~indexer, ~source) => {
        let source100 = source(100)
        let source1337 = source(1337)
        let _ = await Promise.all2((
          Scenario.enterReorgThreshold(~indexer, ~source=source100),
          Scenario.enterReorgThreshold(~indexer, ~source=source1337),
        ))
        // Chain 1337 writes its block 150 after chain 100 does, so chain 100's
        // reorg above block 110 removes it and keeps what it wrote before.
        for index in 0 to 1 {
          let (fromBlock, toBlock) = index === 0 ? (101, 110) : (111, 150)
          let query: ScriptedSource.expectedItemsQuery = {
            fromBlock,
            reply: Respond({items: [transfer(toBlock, 1n)], latestFetchedBlockNumber: toBlock}),
          }
          await source100.expectItemsQueries([query])
          await source1337.expectItemsQueries([query])
          await indexer.waitUntilIdle()
        }

        source1337.dropPendingCalls()
        source1337.reorg(~fromBlock=reorgedFrom)
        source100.reorg(~fromBlock=111)
        await answerFromBothChains(
          ~indexer,
          ~source100,
          ~source1337,
          ~chain100=[transfer(110, 1n), transfer(150, 2n)],
          ~chain1337,
        )

        t.expect(await seen(indexer)).toEqual(
          [
            {id: "100-110", value: 1n},
            {id: "100-150", value: 2n},
            ...keptBelow,
            {id: "1337-120", value: 3n},
          ],
        )
      },
    )
  )

  startsInWindowScenario->Scenario.it(
    "goes back no further than the chains' start",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)
      await Scenario.resolveInitialHeight(~source=source1337, ~head=300)
      await Scenario.resolveInitialHeight(~source=source100, ~head=300)
      let query: ScriptedSource.expectedItemsQuery = {
        fromBlock: 120,
        reply: Respond({items: [transfer(150, 1n)], latestFetchedBlockNumber: 150}),
      }
      await source100.expectItemsQueries([query])
      await source1337.expectItemsQueries([query])
      await indexer.getBatchWritePromise()

      source1337.dropPendingCalls()
      source100.reorg(~fromBlock=105)
      source1337.reorg(~fromBlock=105)
      // Block 110 is before the chains' start.
      let transfers = [transfer(110, 5n), transfer(150, 2n)]
      await answerFromBothChains(
        ~indexer,
        ~source100,
        ~source1337,
        ~chain100=transfers,
        ~chain1337=transfers,
      )

      let rolledBackTo =
        indexer.allLogsAsJson()
        ->Array.filter(line => line->Dict.get("msg") == Some(JSON.String("Rollbacked")))
        ->Array.map(line => (line->Dict.get("chainId"), line->Dict.get("toBlock")))
      t.expect((rolledBackTo, await seen(indexer))).toEqual((
        [
          (Some(JSON.Number(100.)), Some(JSON.Number(119.))),
          (Some(JSON.Number(1337.)), Some(JSON.Number(119.))),
        ],
        [{id: "100-150", value: 2n}, {id: "1337-150", value: 2n}],
      ))
    },
  )
})
