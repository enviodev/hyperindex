open Vitest

// Entities are cross-chain by default, so a reorg on either chain takes both
// back to one checkpoint: the one just before what the reorged chain wrote
// above its fork. Going by its last checkpoint below the fork instead reaches
// past history already pruned, or further than any chain keeps, and what the
// chains wrote down there is gone.

let chainYaml = chainId =>
  `
  - id: ${chainId->Int.toString}
    rpc:
      url: https://rpc${chainId->Int.toString}.example.test
      for: sync
    start_block: 60
    max_reorg_depth: 15
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let scenario = Scenario.make(
  ~supervised=false,
  ~schema=`
type Total {
  id: ID!
  count: BigInt!
}
`,
  ~configYaml=`
name: sibling-reorg-after-prune
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100)}${chainYaml(1337)}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  if (event.params.count === 5000n) {
    await (globalThis as any).slowHandler;
  }
  const total = await context.Total.get("total");
  context.Total.set({ id: "total", count: (total?.count ?? 0n) + event.params.count });
});
`,
)

// Answers with what lets the handler of the event counting 5000 end.
let holdSlowHandler: unit => unit => unit = %raw(`() => {
  let release;
  globalThis.slowHandler = new Promise((resolve) => { release = resolve; });
  return () => release();
}`)

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

type total = {id: string, count: bigint}

let add = (~block, ~count: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"count": count->(Utils.magic: bigint => unknown)},
}

describe("A reorg on a chain its sibling's reorg already took back", () => {
  scenario->Scenario.it(
    "counts every event of both chains once",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let finishSlowHandler = holdSlowHandler()
      let source100 = source(100)
      let source1337 = source(1337)
      let events100 = [add(~block=61, ~count=1n), add(~block=64, ~count=600n)]
      let events1337 = [
        add(~block=61, ~count=10n),
        add(~block=64, ~count=20n),
        add(~block=65, ~count=1000n),
        add(~block=66, ~count=5000n),
      ]
      let settle = async () => {
        await indexer.waitUntilIdle()
        await indexer.advanceTime(0)
      }
      // Answers the chain's earliest query with the events in its range, up to
      // block `latest`. How the range is split into queries is not the point.
      let answer = async (
        source: ScriptedSource.t,
        events: array<ScriptedSource.itemMock>,
        ~latest,
        ~head,
        ~isPreviousBlockReorged=false,
      ) => {
        await indexer.advanceTime(0)
        let queries = source.pendingItemsQueries->Array.copy
        let {fromBlock, toBlock} = queries->Array.getUnsafe(0)
        let latest = switch toBlock {
        | Bounded(toBlock) => Math.Int.min(toBlock, latest)
        | Unbounded => latest
        }
        let reply: ScriptedSource.expectedItemsQuery = {
          fromBlock,
          reply: Respond({
            items: events->Array.filter(
              item => item.blockNumber >= fromBlock && item.blockNumber <= latest,
            ),
            latestFetchedBlockNumber: latest,
            knownHeight: head,
            prevRangeLastBlock: ?(
              isPreviousBlockReorged
                ? Some({
                    blockNumber: fromBlock - 1,
                    blockHash: `0x${(fromBlock - 1)->Int.toString}a`,
                  })
                : None
            ),
          }),
        }
        await source.expectItemsQueries(
          queries->Array.length === 1 ? [reply] : [reply, {partitionId: "0", reply: LeavePending}],
        )
      }
      let _ = await Promise.all2((
        Scenario.resolveInitialHeight(~source=source100, ~head=75),
        Scenario.resolveInitialHeight(~source=source1337, ~head=75),
      ))
      await source100->answer(events100, ~latest=63, ~head=75)
      await settle()
      await source1337->answer(events1337, ~latest=64, ~head=80)
      await settle()
      await source100->answer(events100, ~latest=64, ~head=75)
      await settle()
      // Only now does either chain know blocks up to 64 are safe from a reorg,
      // so the next write prunes history to the total chain 1337 wrote at 64.
      source100.setAutoHeight(80)
      source1337.setAutoHeight(80)
      await source100->answer(events100, ~latest=66, ~head=80)
      await settle()
      await source1337->answer(events1337, ~latest=65, ~head=80)
      await settle()
      await source100->answer(events100, ~latest=68, ~head=80)
      await settle()

      // The first reorg: chain 1337's block 65, back to 64.
      await source1337->answer(events1337, ~latest=66, ~head=80, ~isPreviousBlockReorged=true)
      source100.dropPendingCalls()
      source1337.dropPendingCalls()
      await indexer.getRollbackReadyPromise()
      await settle()
      await source1337->answer(events1337, ~latest=65, ~head=80)
      await settle()

      // Chain 100 finds the second one while the slow handler keeps what it
      // fetched again from being processed.
      await source1337->answer(events1337, ~latest=67, ~head=80)
      await source100->answer(events100, ~latest=70, ~head=80)
      await source100->answer(events100, ~latest=71, ~head=80, ~isPreviousBlockReorged=true)
      source1337.dropPendingCalls()
      await indexer.advanceTime(0)
      if source100.getBlockHashesCalls->Utils.Array.notEmpty {
        source100.resolveGetBlockHashes(
          source100.getBlockHashesCalls
          ->Array.flat
          ->Array.map(
            (blockNumber): ScriptedSource.blockData => {
              blockNumber,
              blockHash: `0x${blockNumber->Int.toString}`,
            },
          ),
        )
      }
      finishSlowHandler()
      await indexer.getRollbackReadyPromise()
      await settle()
      let rec serveToHead = async () => {
        let asked =
          [(source100, events100), (source1337, events1337)]->Array.find(
            ((source, _)) => source.pendingItemsQueries->Utils.Array.notEmpty,
          )
        switch asked {
        | None => ()
        | Some((source, events)) =>
          await source->answer(events, ~latest=80, ~head=80)
          await settle()
          await serveToHead()
        }
      }
      await serveToHead()

      // Every event of both chains counted once.
      t.expect(await (indexer.query("Total"): promise<array<total>>)).toEqual([
        {id: "total", count: 6631n},
      ])
    },
  )
})
