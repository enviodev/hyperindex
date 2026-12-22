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

let warnings = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("warn" | "error" | "fatal")), Some(String(msg))) => Some(msg)
    | _ => None
    }
  )

// The main source streams heights, as HyperSync does; the fallback is an RPC.
let withFallback: array<Scenario.sourceMock> = [
  {chain: 1337, methods: streaming},
  {chain: 1337, sourceFor: Fallback},
]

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
      t.expect(indexer->warnings).toEqual([])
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
      t.expect(indexer->warnings).toEqual([])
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
      t.expect((indexer->warnings, fallback.pendingItemsQueries)).toEqual(([], []))
    },
  )

  scenario->Scenario.it(
    "Warns and switches to a fallback more than a block ahead of the main source",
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
      t.expect(indexer->warnings).toEqual([
        "No new block for 20s: ScriptedSource is at block 101 while the fallback ScriptedSource is at block 103. Fetching from the fallback until ScriptedSource catches up.",
      ])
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
      t.expect(indexer->warnings).toEqual([
        "No new block for 20s: ScriptedSource is at block 101 while the fallback ScriptedSource is at block 103. Fetching from the fallback until ScriptedSource catches up.",
      ])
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
      t.expect(indexer->warnings).toEqual([
        "The height stream of ScriptedSource is connected but stopped delivering new blocks: it last delivered block 101, while ScriptedSource reports block 103. Polling ScriptedSource for new blocks until the stream delivers again.",
      ])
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
      let warnedEarly = indexer->warnings
      await indexer.advanceTime(20_000)
      await main.expectNewHeightCalls(1)
      main.resolveGetHeightOrThrow(101)
      await indexer.advanceTime(0)
      t.expect((warnedEarly, indexer->warnings)).toEqual((
        [],
        [
          "No new blocks detected within 60s. Polling will continue at a reduced rate. For better reliability, refer to our RPC fallback guide: https://docs.envio.dev/docs/HyperIndex/rpc-sync",
        ],
      ))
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
      let warnedEarly = indexer->warnings
      await indexer.advanceTime(1)
      t.expect((warnedEarly, indexer->warnings)).toEqual((
        [],
        [
          "No new blocks detected within 60s. Polling will continue at a reduced rate. For better reliability, refer to our RPC fallback guide: https://docs.envio.dev/docs/HyperIndex/rpc-sync",
        ],
      ))
    },
  )
})
