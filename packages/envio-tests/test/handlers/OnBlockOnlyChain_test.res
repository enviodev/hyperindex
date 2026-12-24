open Vitest

// A chain with nothing but block handlers that select no fields: no query
// bounds how far it goes, so its end block and its lag have to.

let scenario = (~chainOptions, ~startBlock=0, ~rollbackOnReorg=false) =>
  Scenario.make(
    ~configYaml=`
name: on-block-only-chain
rollback_on_reorg: ${rollbackOnReorg ? "true" : "false"}
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: ${startBlock->Int.toString}
    max_reorg_depth: 20
    ${chainOptions}
`,
    ~schema=`
type Run {
  id: ID!
  number: Int!
  times: Int!
}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onBlock(
  { name: "every10", where: () => ({ block: { number: { _every: 10 } } }) },
  async ({ block, context }) => {
    const id = String(block.number);
    context.Run.set({ id, number: block.number, times: ((await context.Run.get(id))?.times ?? 0) + 1 });
  },
);
`,
  )

type run = {id: string, number: int, times: int}

// The blocks the handler ran on, each with how many times.
let runs = async (indexer: IndexerRunner.t) =>
  (await indexer.query("Run"): array<run>)
  ->Array.map(run => (run.number, run.times))
  ->Array.toSorted(((a, _), (b, _)) => Int.compare(a, b))

let onceEvery10 = (~upTo) => Array.fromInitializer(~length=upTo / 10 + 1, i => (i * 10, 1))

let progress = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_progress_block"))->Array.map(({value}) => value)

let bufferBlock = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_indexing_buffer_block"))->Array.map(({value}) => value)

let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
]

describe("A chain with only onBlock handlers", () => {
  scenario(~chainOptions="end_block: 55")->Scenario.it("stops at end_block", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    source(1).setAutoHeight(100)
    await indexer.advanceTime(5000)
    t.expect((await runs(indexer), await progress(indexer))).toEqual((
      onceEvery10(~upTo=55),
      ["55"],
    ))
  })

  scenario(
    ~chainOptions="end_block: 95",
    ~rollbackOnReorg=true,
  )->Scenario.it("reaches an end_block inside the reorg window", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    source(1).setAutoHeight(100)
    await indexer.advanceTime(5000)
    t.expect((await runs(indexer), await progress(indexer))).toEqual((
      onceEvery10(~upTo=95),
      ["95"],
    ))
  })

  // Nothing is fetched on the way in that would start its first batch.
  scenario(
    ~chainOptions="block_lag: 0",
    ~startBlock=90,
    ~rollbackOnReorg=true,
  )->Scenario.it(
    "runs the blocks up to the head when it starts inside the reorg window",
    ~sources,
    async (~t, ~indexer, ~source) => {
      source(1).setAutoHeight(100)
      await indexer.advanceTime(5000)
      t.expect((await runs(indexer), await progress(indexer))).toEqual((
        [(90, 1), (100, 1)],
        ["100"],
      ))
    },
  )

  scenario(
    ~chainOptions="block_lag: 30",
  )->Scenario.it("stays block_lag blocks behind the head, across a restart", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1)
    source.setAutoHeight(20)
    await indexer.advanceTime(5000)
    let beforeTheLag = (await runs(indexer), await bufferBlock(indexer))
    source.setAutoHeight(100)
    await indexer.advanceTime(5000)
    let atFirstHead = (await runs(indexer), await progress(indexer))

    let restarted = await indexer.restart()
    source.setAutoHeight(125)
    await restarted.advanceTime(5000)

    t.expect((
      beforeTheLag,
      atFirstHead,
      (await runs(restarted), await progress(restarted)),
    )).toEqual((([], ["-1"]), (onceEvery10(~upTo=70), ["70"]), (onceEvery10(~upTo=95), ["95"])))
  })

  // The backfill stops below the reorg window, and a restart begins below it
  // again: the progress stands past the block the lag then allows.
  scenario(
    ~chainOptions="block_lag: 0",
    ~rollbackOnReorg=true,
  )->Scenario.it("follows the head through a restart, running each block once", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let source = source(1)
    source.setAutoHeight(100)
    await indexer.advanceTime(5000)
    let restarted = await indexer.restart()
    source.setAutoHeight(110)
    await restarted.advanceTime(5000)

    t.expect((await runs(restarted), await progress(restarted))).toEqual((
      onceEvery10(~upTo=110),
      ["110"],
    ))
  })
})
