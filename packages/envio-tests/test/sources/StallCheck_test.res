open Vitest

// What a realtime chain on a live height stream does when no block arrives for
// a whole stall window: it asks every source for its height once, and warns
// only when one of them proves the stream or its source fell behind. A 12s
// chain skips slots, so 24s without a block is normal and must stay quiet.
let scenario = Scenario.make(
  ~configYaml=`
name: stall-check
rollback_on_reorg: false
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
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

open RealtimeChain

// What the console shows about the wait: every warning, and the lines saying
// newer blocks were found. Each is checked with its level and fields.
let waitLogs = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("info")), Some(String(msg)))
      if !(msg->String.startsWith("Found newer blocks")) =>
      None
    | (Some(String("info" | "warn" | "error" | "fatal")), _) =>
      let line = line->Dict.copy
      line->Dict.delete("time")
      Some(line)
    | _ => None
    }
  )

// The main source streams heights, as HyperSync does; the fallback is an RPC.
let withFallback: array<Scenario.sourceMock> = [
  {chain: 1337, methods: streaming},
  {chain: 1337, sourceFor: Fallback},
]

let fallbackAhead = dict{
  "level": JSON.String("info"),
  "msg": JSON.String(
    "Found newer blocks on the fallback data source. Indexing continues as normal.",
  ),
  "chainId": JSON.Number(1337.),
  "knownHeight": JSON.Number(101.),
  "source": JSON.String("ScriptedSource"),
  "sourceHeight": JSON.Number(101.),
  "fallback": JSON.String("ScriptedSource"),
  "fallbackHeight": JSON.Number(103.),
  "waitedSeconds": JSON.Number(20.),
}
let streamBehind = dict{
  "level": JSON.String("info"),
  "msg": JSON.String(
    "Found newer blocks by asking the data source directly. Indexing continues as normal.",
  ),
  "chainId": JSON.Number(1337.),
  "source": JSON.String("ScriptedSource"),
  "previousHeight": JSON.Number(101.),
  "newHeight": JSON.Number(103.),
}
let noNewBlock = dict{
  "level": JSON.String("warn"),
  "msg": JSON.String(
    "No new block for a while. This can be normal on a quiet chain, and indexing continues with the next block. To also check a second data source, add a fallback RPC: https://docs.envio.dev/docs/HyperIndex/rpc-sync",
  ),
  "chainId": JSON.Number(1337.),
  "knownHeight": JSON.Number(101.),
  "waitedSeconds": JSON.Number(60.),
}

let checkedForBlocks = "Checked the data sources for new blocks and found none yet."
let checkLogs = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    if line->Dict.get("msg") == Some(String(checkedForBlocks)) {
      let line = line->Dict.copy
      line->Dict.delete("time")
      Some(line)
    } else {
      None
    }
  )
let foundNone = (~waitedSeconds, ~sourcesAnswered) =>
  dict{
    "level": JSON.String("debug"),
    "msg": JSON.String(checkedForBlocks),
    "chainId": JSON.Number(1337.),
    "knownHeight": JSON.Number(101.),
    "waitedSeconds": JSON.Number(waitedSeconds),
    "sourcesChecked": JSON.Number(2.),
    "sourcesAnswered": JSON.Number(sourcesAnswered),
  }

describe("Stall check on a live height stream", () => {
  scenario->Scenario.it(
    "Stays quiet through an empty slot, asking each source for its height once",
    ~sources=withFallback,
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let fallback = source(1337, ~index=1)
      await reach(~sync=main)
      await main->goLive(~indexer)

      // Nothing polls a live stream before the window ends.
      await indexer.advanceTime(19_999)
      await main.expectNewHeightCalls(0)
      await fallback.expectNewHeightCalls(0)

      await indexer.advanceTime(1)
      await main.expectNewHeightCalls(1)
      await fallback.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)
      fallback.resolveGetHeightOrThrow(101)

      // The next slot's block lands at 24s, pushed by the stream.
      await indexer.advanceTime(4_000)
      await main.expectNewHeightCalls(0)
      await fallback.expectNewHeightCalls(0)
      main.triggerHeightSubscription(102)
      await main.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect((indexer->waitLogs, indexer->checkLogs)).toEqual((
        [],
        [foundNone(~waitedSeconds=20., ~sourcesAnswered=2.)],
      ))
    },
  )

  scenario->Scenario.it(
    "Tells a source that didn't answer the check from one with no new block",
    ~sources=withFallback,
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let fallback = source(1337, ~index=1)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      await fallback.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)

      // The fallback's check gives up after its 60s request timeout.
      await indexer.advanceTime(59_999)
      let whileWaiting = indexer->checkLogs
      await indexer.advanceTime(1)
      t.expect((whileWaiting, indexer->checkLogs)).toEqual((
        [],
        [foundNone(~waitedSeconds=80., ~sourcesAnswered=1.)],
      ))
    },
  )

  scenario->Scenario.it(
    "Asks again a window later while every source stays at the same height",
    ~sources=withFallback,
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let fallback = source(1337, ~index=1)
      await reach(~sync=main)
      await main->goLive(~indexer)
      for _ in 1 to 3 {
        await indexer.advanceTime(20_000)
        await main.expectNewHeightCalls(1)
        await fallback.expectNewHeightCalls(1)
        main.resolveGetHeightOrThrow(101)
        fallback.resolveGetHeightOrThrow(101)
      }
      main.triggerHeightSubscription(102)
      await main.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect(indexer->waitLogs).toEqual([])
    },
  )

  scenario->Scenario.it(
    "Takes a fallback's height one block ahead without warning, and keeps querying the main source",
    ~sources=withFallback,
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let fallback = source(1337, ~index=1)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      await fallback.expectNewHeightCalls(1)
      // The fallback saw the block a moment before the stream pushed it.
      main.resolveGetHeightOrThrow(101)
      fallback.resolveGetHeightOrThrow(102)
      await main.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect((indexer->waitLogs, fallback.pendingItemsQueries)).toEqual(([], []))
    },
  )

  scenario->Scenario.it(
    "Switches to a fallback more than a block ahead of the main source",
    ~sources=withFallback,
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let fallback = source(1337, ~index=1)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      await fallback.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)
      fallback.resolveGetHeightOrThrow(103)
      await fallback.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect(indexer->waitLogs).toEqual([fallbackAhead])
    },
  )

  scenario->Scenario.it(
    "Switches to the first fallback found ahead while another one's check hangs",
    ~sources=[
      {chain: 1337, methods: streaming},
      {chain: 1337, sourceFor: Fallback},
      {chain: 1337, sourceFor: Fallback},
    ],
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      let hanging = source(1337, ~index=1)
      let fallback = source(1337, ~index=2)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      await hanging.expectNewHeightCalls(1)
      await fallback.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)
      fallback.resolveGetHeightOrThrow(103)
      await fallback.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect(indexer->waitLogs).toEqual([fallbackAhead])
    },
  )

  scenario->Scenario.it(
    "Polls a stream that stays connected but stops pushing heights, with no fallback to compare",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(19_999)
      await main.expectNewHeightCalls(0)
      await indexer.advanceTime(1)
      await main.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(103)
      await main.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect(indexer->waitLogs).toEqual([streamBehind])
    },
  )

  scenario->Scenario.it(
    "Warns after 60s, not 20s, when there is no fallback to check against",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      await reach(~sync=main)
      await main->goLive(~indexer)
      for _ in 1 to 2 {
        await indexer.advanceTime(20_000)
        await main.expectNewHeightCalls(1)
        main.resolveGetHeightOrThrow(101)
      }
      let warnedEarly = indexer->waitLogs
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)
      await indexer.advanceTime(0)
      t.expect((warnedEarly, indexer->waitLogs)).toEqual(([], [noNewBlock]))
    },
  )

  // https://github.com/enviodev/hyperindex/pull/2006#discussion_r5014903099
  scenario->Scenario.it(
    "Warns after 60s with no fallback even while the source's own height check hangs",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let main = source(1337)
      await reach(~sync=main)
      await main->goLive(~indexer)
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      await indexer.advanceTime(39_999)
      let warnedEarly = indexer->waitLogs
      await indexer.advanceTime(1)
      t.expect((warnedEarly, indexer->waitLogs)).toEqual(([], [noNewBlock]))
    },
  )
})
