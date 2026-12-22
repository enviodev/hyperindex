open Vitest

// A realtime chain whose source can push heights: when it subscribes, when it
// trusts the stream, and when it polls behind it.
let scenario = Scenario.make(
  ~configYaml=`
name: height-subscription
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
let reachRealtime = reach

let streamMetrics = async (indexer: IndexerRunner.t) => {
  let samples = async name =>
    (await indexer.metric(name))->Array.map(({value, labels}: IndexerRunner.metric) => (
      labels->Dict.get("reason")->Option.getOr("-"),
      value,
    ))
  (
    await samples("envio_source_height_stream_connects_total"),
    await samples("envio_source_height_stream_disconnects_total"),
  )
}

describe("Height subscription", () => {
  scenario->Scenario.it(
    "Keeps the chain polling when the source's height subscription throws",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      mock.throwOnNextHeightSubscription("subscribe exploded")
      await reachRealtime(~sync=mock)
      await indexer.waitUntilIdle()
      mock.resolveGetHeightOrThrow(101)
      await mock.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
      // Never connected, so nothing connected or went down.
      t.expect(await streamMetrics(indexer)).toEqual(([("-", "0")], []))
    },
  )

  scenario->Scenario.it(
    "Subscribes once the chain reaches realtime and takes the height it pushes",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer as _, ~source) => {
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      let subscriptionsInBackfill = mock.heightSubscriptionCalls->Array.length
      await mock.drainPendingItemsQueries(~latestFetchedBlockNumber=100)
      await Scenario.waitUntil(
        () => mock.heightSubscriptionCalls->Array.length > 0,
        ~message="the height subscription",
      )
      // The backfill's head, then the poll its last wait leaves in flight.
      await mock.expectNewHeightCalls(2)
      mock.triggerHeightSubscription(101)
      await mock.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
      t.expect((subscriptionsInBackfill, mock.heightSubscriptionCalls->Array.length)).toEqual((
        0,
        1,
      ))
    },
  )

  scenario->Scenario.it(
    "Fetches up to a pushed height without polling for it again",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer as _, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      mock.resolveGetHeightOrThrow(100)
      mock.setHeightSubscriptionStatus(Live)
      mock.triggerHeightSubscription(105)
      await mock->answerQuery(~fromBlock=101, ~toBlock=101)
      await mock.expectItemsQueries([{fromBlock: 102, reply: upTo(105)}])
      await mock.expectNewHeightCalls(0)
    },
  )

  scenario->Scenario.it(
    "Waits for the next push, without polling, while the stream is live",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      // Short of half the 20s stall window, the earliest a poke can land.
      await indexer.advanceTime(9_999)
      await mock.expectNewHeightCalls(0)
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Polls in realtime when the source can't push heights",
    ~sources=[{chain: 1337, pollingInterval: 1}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(100)
      await mock->answerQuery(~fromBlock=1, ~toBlock=100)
      await mock.expectNewHeightCalls(2)
      mock.setAutoHeight(100)
      // The realtime wait's own first poll, then one a millisecond, each
      // answered with the head the chain has.
      await indexer.advanceTime(2)
      await mock.expectNewHeightCalls(3)
      mock.setAutoHeight(101)
      await indexer.advanceTime(1)
      await mock.expectNewHeightCalls(1)
      await mock.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
      // No stream to report on, so none of its metric families render.
      t.expect((mock.heightSubscriptionCalls, await indexer->streamMetrics)).toEqual(([], ([], [])))
    },
  )

  scenario->Scenario.it(
    "Polls behind a live stream that stays quiet for the stall timeout",
    ~sources=[{chain: 1337, methods: streaming}],
    ~sourceTiming={newBlockStallTimeoutRealtime: 20},
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      await indexer.advanceTime(20)
      await mock.expectNewHeightCalls(1)
      mock.resolveGetHeightOrThrow(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Spreads the first stall poke below the window it warns at",
    ~sources=[
      {chain: 1337, pollingInterval: 10_000},
      {chain: 1337, sourceFor: Realtime, methods: streaming, pollingInterval: 10_000},
    ],
    ~sourceTiming={newBlockStallTimeoutRealtime: 400},
    async (~t as _, ~indexer, ~source) => {
      let sync = source(1337)
      let live = source(1337, ~index=1)
      await reachRealtime(~sync, ~mock=live)
      live.resolveGetHeightOrThrow(100)
      live.setHeightSubscriptionStatus(Live)
      await live.expectNewHeightCalls(1)
      live.resolveGetHeightOrThrow(100)
      live.triggerHeightSubscription(101)
      // Answers the poll sync still has out from the backfill, so the poll the
      // stall recruits it for is a fresh one.
      sync.setAutoHeight(101)
      await live->answerQuery(~fromBlock=101, ~toBlock=101)

      // Timed from the reply, which is where the wait under test starts.
      await indexer.advanceTime(199)
      await live.expectNewHeightCalls(0)
      await indexer.advanceTime(200)
      await live.expectNewHeightCalls(1)
      await sync.expectNewHeightCalls(0)
      await indexer.advanceTime(1)
      await sync.expectNewHeightCalls(1)

      live.triggerHeightSubscription(102)
      await live.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1270
  scenario->Scenario.it(
    "Stale pushed heights do not multiply concurrent height polls",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 100}],
    ~sourceTiming={newBlockStallTimeoutRealtime: 200},
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)

      // What a flapping stream re-emits on each reconnect.
      for _ in 1 to 20 {
        mock.triggerHeightSubscription(101)
        await indexer.advanceTime(0)
      }
      await mock.expectNewHeightCalls(0)
      // The stall poke allows one poll, which nothing answers.
      await indexer.advanceTime(200)
      await mock.expectNewHeightCalls(1)

      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Closes the stream of a benched source and counts it as lost",
    ~sources=[
      {chain: 1337, methods: streaming},
      {chain: 1337, sourceFor: Fallback, pollingInterval: 1},
    ],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      let fallback = source(1337, ~index=1)
      await reachRealtime(~sync=mock)
      mock.resolveGetHeightOrThrow(100)
      mock.setHeightSubscriptionStatus(Live)
      mock.triggerHeightSubscription(101)
      // An unrecoverable selection error is what benches a source for good.
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Fail(Source.Unusable({message: "test disable"})),
        },
      ])
      await fallback->answerQuery(~fromBlock=101, ~toBlock=101)

      // The fallback is the only source left to find the next block.
      fallback.setAutoHeight(102)
      await fallback.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      await fallback.expectNewHeightCalls(1)
      // Later realtime waits never subscribe a benched source again.
      t.expect((
        mock.heightSubscriptionCalls->Array.length,
        mock.heightSubscriptionCloseCalls->Array.length,
        await indexer->streamMetrics,
      )).toEqual((
        1,
        1,
        // The connection was delivering until it was closed, so it is counted
        // as lost; otherwise the source would read as still pushing heights
        // for the rest of the process.
        ([("-", "1")], [("unsubscribed", "1")]),
      ))
    },
  )

  scenario->Scenario.it(
    "Polls immediately when the stream reports it went down",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      // Without any time passing: not on the stall the wait would otherwise
      // sit out.
      await mock.expectNewHeightCalls(1)
      mock.resolveGetHeightOrThrow(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Polls at the source's interval while the stream has never connected",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      mock.resolveGetHeightOrThrow(100)
      await indexer.advanceTime(9)
      await mock.expectNewHeightCalls(0)
      await indexer.advanceTime(1)
      await mock.expectNewHeightCalls(1)
      mock.resolveGetHeightOrThrow(101)
      await mock.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
      t.expect(mock.heightSubscriptionCalls->Array.length).toEqual(1)
    },
  )

  scenario->Scenario.it(
    "Runs a single poll loop no matter how often the stream reports down",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10_000}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      for _ in 1 to 5 {
        mock.setHeightSubscriptionStatus(Down({reason: Closed}))
        await indexer.advanceTime(0)
      }
      // A second loop would be a second call in flight.
      await mock.expectNewHeightCalls(1)
      mock.resolveGetHeightOrThrow(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Stops polling behind the stream once it reconnects",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10}],
    ~sourceTiming={newBlockStallTimeoutRealtime: 20_000},
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await mock.expectNewHeightCalls(1)
      mock.setHeightSubscriptionStatus(Live)

      // Unchanged heights keep a loop that hasn't stopped asking every polling
      // interval rather than blocking on one call. The poll in flight across
      // the reconnect was asked of the old connection, so the next one, a
      // cadence later, is what proves the new one.
      mock.setAutoHeight(101)
      await indexer.advanceTime(10)
      await mock.expectNewHeightCalls(1)
      await indexer.advanceTime(100)
      await mock.expectNewHeightCalls(0)
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Backs the polling off when the source keeps failing",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10}],
    ~sourceTiming={
      newBlockStallTimeoutRealtime: 5_000,
      heightRetry: retryEvery(300),
    },
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await mock.expectNewHeightCalls(1)
      // The endpoint whose stream just dropped fails this too. Asking again
      // every 10ms polling interval would issue 29 more before the retry.
      mock.rejectGetHeightOrThrow("height unavailable")
      await indexer.advanceTime(299)
      await mock.expectNewHeightCalls(0)
      await indexer.advanceTime(1)
      await mock.expectNewHeightCalls(1)
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Polls once on reconnect to pick up a height missed while down",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await indexer.advanceTime(0)
      mock.setHeightSubscriptionStatus(Live)
      // The chain moved to 102 while the stream was down. A newHeads
      // subscription would only deliver 103.
      mock.resolveGetHeightOrThrow(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      await mock.expectNewHeightCalls(1)
    },
  )

  scenario->Scenario.it(
    "Catches up on the stream's first connect too",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      mock.resolveGetHeightOrThrow(100)
      // Lets the loop take that answer: a connect arriving while it still holds
      // one leaves the catch-up to its next cadence.
      await indexer.waitUntilIdle()
      mock.setHeightSubscriptionStatus(Live)
      await mock.expectNewHeightCalls(1)
      // A block mined between subscribing and the node accepting it.
      mock.resolveGetHeightOrThrow(101)
      await mock.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Catches up on reconnect even with nobody waiting",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      // The chain is fetching 102, not waiting, when the stream reconnects.
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.setHeightSubscriptionStatus(Live)
      await mock.expectNewHeightCalls(1)
      mock.resolveGetHeightOrThrow(105)
      await indexer.waitUntilIdle()

      // The next wait already knows the height the catch-up found.
      await mock.drainPendingItemsQueries(~latestFetchedBlockNumber=102)
      await mock.expectItemsQueries([{fromBlock: 103, reply: LeavePending}])
      await mock.expectNewHeightCalls(0)
    },
  )

  scenario->Scenario.it(
    "Polls afresh for the next wait while a reconnect catch-up hangs",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.setHeightSubscriptionStatus(Live)
      // The catch-up goes out and is answered by nothing, ever.
      await mock.expectNewHeightCalls(1)

      await mock.drainPendingItemsQueries(~latestFetchedBlockNumber=102)
      await mock.expectNewHeightCalls(1)
      // Answers the wait's own poll, the latest call, and not the catch-up.
      mock.resolveGetHeightOrThrowAt(~index=mock.getHeightOrThrowCalls->Array.length - 1, 103)
      await mock.expectItemsQueries([{fromBlock: 103, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Keeps waiting when the reconnect catch-up brings no new height",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await mock.expectNewHeightCalls(1)
      mock.setHeightSubscriptionStatus(Live)
      mock.resolveGetHeightOrThrow(101)
      await indexer.waitUntilIdle()
      let queriedEarly = mock.pendingItemsQueries->Array.length
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      t.expect(queriedEarly).toEqual(0)
    },
  )

  scenario->Scenario.it(
    "Keeps polling when the reconnect catch-up fails",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 20}],
    ~sourceTiming={
      newBlockStallTimeoutRealtime: 5_000,
      // Retry at the polling cadence, so this stays about whether the loop is
      // still running rather than about how far it backs off.
      heightRetry: retryEvery(20),
    },
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await mock.expectNewHeightCalls(1)
      mock.setHeightSubscriptionStatus(Live)
      // Nothing took the polling's job over, so it carries on rather than
      // leave the chain with no height until the stall timeout.
      for _ in 1 to 4 {
        mock.rejectGetHeightOrThrow("catch-up failed")
        await indexer.advanceTime(20)
        await mock.expectNewHeightCalls(1)
      }
      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Takes a head the catch-up recorded while the race was settling",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.triggerHeightSubscription(104)
      await mock->answerQuery(~fromBlock=102, ~toBlock=104)
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await indexer.advanceTime(0)
      mock.setHeightSubscriptionStatus(Live)
      // The catch-up's 105 lands with nobody left to hand it to, while the
      // race settles on the push's 103, which isn't enough to end the wait.
      mock.resolveGetHeightOrThrow(105)
      mock.triggerHeightSubscription(103)
      await mock.expectItemsQueries([{fromBlock: 105, reply: LeavePending}])
      await mock.expectNewHeightCalls(1)
    },
  )

  scenario->Scenario.it(
    "Runs one poll loop when a push settles a wait without advancing it",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 20}],
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      // Waiting well above the head, so a poll that finds a higher one keeps
      // the wait going instead of ending it.
      mock.triggerHeightSubscription(110)
      await mock->answerQuery(~fromBlock=102, ~toBlock=110)

      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.resolveGetHeightOrThrow(105)
      await indexer.advanceTime(0)
      mock.setHeightSubscriptionStatus(Live)
      await indexer.advanceTime(40)

      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      await indexer.advanceTime(0)
      // A load-balanced backend can report a head behind the one a poll saw.
      // It settles the wait without moving it forward, which must still retire
      // the poll loop the wait started.
      mock.triggerHeightSubscription(103)
      await mock.expectNewHeightCalls(2)

      mock.resolveGetHeightOrThrow(104)
      await indexer.advanceTime(40)
      await mock.expectNewHeightCalls(1)
      mock.triggerHeightSubscription(111)
      await mock.expectItemsQueries([{fromBlock: 111, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Leaves no stall timer behind when recruiting a fallback answers the wait",
    ~sources=[
      {chain: 1337, pollingInterval: 10_000},
      {chain: 1337, sourceFor: Fallback, pollingInterval: 10_000},
    ],
    ~sourceTiming={newBlockStallTimeoutRealtime: 50},
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      let fallback = source(1337, ~index=1)
      sync.resolveGetHeightOrThrow(100)
      await sync->answerQuery(~fromBlock=1, ~toBlock=100)
      sync.resolveGetHeightOrThrow(100)
      await sync.expectNewHeightCalls(3)
      await indexer.advanceTime(50)
      await fallback.expectNewHeightCalls(1)
      // Sync settles the wait; the fallback's answer arrives after it, so the
      // fallback knows a head the chain doesn't.
      sync.resolveGetHeightOrThrow(101)
      fallback.resolveGetHeightOrThrow(105)
      await sync->answerQuery(~fromBlock=101, ~toBlock=101)

      // Recruiting the fallback answers this wait inside the stall callback
      // that recruited it, four blocks past sync, which is held for it.
      await indexer.advanceTime(50)
      await fallback.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
      await sync.expectNewHeightCalls(1)
      let stallWarnings = () =>
        indexer.infoAndAboveLogs()
        ->Array.filter(({msg}) => msg->String.startsWith("No new blocks detected"))
        ->Array.length
      let warningsAtAnswer = stallWarnings()
      await indexer.advanceTime(200)
      await fallback.expectNewHeightCalls(0)
      t.expect((warningsAtAnswer, stallWarnings())).toEqual((2, 2))
    },
  )

  scenario->Scenario.it(
    "Keeps covering a stream that goes quiet again after the stall",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10_000}],
    ~sourceTiming={newBlockStallTimeoutRealtime: 100},
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      // Every poll is answered on the spot, so none is left in flight to
      // swallow the next poke.
      mock.setAutoHeight(101)
      await indexer.advanceTime(100)
      await mock.expectNewHeightCalls(1)

      // A reconnect whose catch-up succeeds takes the stream at its word again,
      // and it goes quiet in exactly the same way.
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.setHeightSubscriptionStatus(Live)
      await mock.expectNewHeightCalls(1)
      await indexer.advanceTime(100)
      await mock.expectNewHeightCalls(1)

      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Keeps covering a stream that a known height took back at its word",
    ~sources=[{chain: 1337, methods: streaming, pollingInterval: 10_000}],
    ~sourceTiming={newBlockStallTimeoutRealtime: 100},
    async (~t as _, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.setAutoHeight(101)
      await indexer.advanceTime(100)
      await mock.expectNewHeightCalls(1)

      // Any push takes the stream back at its word, even one of a height the
      // chain already had, and then it goes quiet again. Only a poke armed
      // again after the first is left to notice.
      mock.triggerHeightSubscription(101)
      await indexer.advanceTime(100)
      await mock.expectNewHeightCallsAtLeast(1)

      mock.triggerHeightSubscription(102)
      await mock.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])
    },
  )

  scenario->Scenario.it(
    "Recruits a stalled wait's fallback to poll, without opening its stream",
    ~sources=[
      {chain: 1337, pollingInterval: 10_000},
      {chain: 1337, sourceFor: Fallback, methods: streaming, pollingInterval: 10_000},
    ],
    ~sourceTiming={newBlockStallTimeoutRealtime: 50},
    async (~t, ~indexer, ~source) => {
      let sync = source(1337)
      let fallback = source(1337, ~index=1)
      sync.resolveGetHeightOrThrow(100)
      await sync->answerQuery(~fromBlock=1, ~toBlock=100)
      sync.resolveGetHeightOrThrow(100)
      await sync.expectNewHeightCalls(3)
      await indexer.advanceTime(50)
      await fallback.expectNewHeightCalls(1)
      fallback.resolveGetHeightOrThrow(101)
      await sync.expectItemsQueries([{fromBlock: 101, reply: LeavePending}])
      t.expect(fallback.heightSubscriptionCalls).toEqual([])
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1829
  scenario->Scenario.it(
    "Polls a held source behind its quiet stream, so it is used again once its height moves",
    ~sources=[
      {chain: 1337, methods: streaming},
      {chain: 1337, sourceFor: Fallback, pollingInterval: 5},
    ],
    ~sourceTiming={
      newBlockStallTimeoutRealtime: 20,
      stalledPollingInterval: 50,
      reducedPollingInterval: 10,
    },
    async (~t as _, ~indexer, ~source) => {
      let sync = source(1337)
      let fallback = source(1337, ~index=1)
      await reachRealtime(~sync)
      await sync->goLive(~indexer)
      // Sync stops at 101, its stream connected and silent. The stalled wait
      // recruits the fallback two blocks ahead, which holds sync.
      sync.setAutoHeight(101)
      fallback.setAutoHeight(103)
      await indexer.advanceTime(20)
      await fallback->answerQuery(~fromBlock=102, ~toBlock=103)
      await sync.expectNewHeightCallsAtLeast(1)

      // Sync moves on without a word from its stream, and the next wait is
      // still inside its stall window, so only the hold's own poll asks it.
      sync.setAutoHeight(150)
      await indexer.advanceTime(10)
      await sync.expectNewHeightCalls(1)
      fallback.setAutoHeight(104)
      await indexer.advanceTime(5)
      await sync.expectItemsQueries([{fromBlock: 104, reply: LeavePending}])
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1829
  scenario->Scenario.it(
    "Keeps polling a held source after its stream reconnects and goes quiet again",
    ~sources=[
      {chain: 1337, methods: streaming},
      {chain: 1337, sourceFor: Fallback, pollingInterval: 5},
    ],
    ~sourceTiming={
      newBlockStallTimeoutRealtime: 20,
      stalledPollingInterval: 50,
      reducedPollingInterval: 10,
    },
    async (~t as _, ~indexer, ~source) => {
      let sync = source(1337)
      let fallback = source(1337, ~index=1)
      await reachRealtime(~sync)
      await sync->goLive(~indexer)
      sync.setAutoHeight(101)
      fallback.setAutoHeight(103)
      await indexer.advanceTime(20)
      await fallback->answerQuery(~fromBlock=102, ~toBlock=103)

      // The held source's stream drops and comes back. The catch-up poll on
      // reconnect answers the same height, which proves the new connection.
      sync.setHeightSubscriptionStatus(Down({reason: Closed}))
      sync.setHeightSubscriptionStatus(Live)
      await indexer.advanceTime(0)
      await sync.expectNewHeightCallsAtLeast(1)

      // Sync moves on without a word from its stream.
      sync.setAutoHeight(150)
      await indexer.advanceTime(10)
      await sync.expectNewHeightCallsAtLeast(1)
      fallback.setAutoHeight(104)
      await indexer.advanceTime(5)
      await sync.expectItemsQueries([{fromBlock: 104, reply: LeavePending}])
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1829
  scenario->Scenario.it(
    "Doesn't poll a held source for each height its stream pushes",
    ~sources=[
      {chain: 1337, methods: streaming},
      {chain: 1337, sourceFor: Fallback, pollingInterval: 5},
    ],
    ~sourceTiming={
      newBlockStallTimeoutRealtime: 20,
      stalledPollingInterval: 50,
      reducedPollingInterval: 1_000,
    },
    async (~t as _, ~indexer, ~source) => {
      let sync = source(1337)
      let fallback = source(1337, ~index=1)
      await reachRealtime(~sync)
      await sync->goLive(~indexer)
      // Sync stops at 101, far behind the fallback's 1000, which holds it.
      sync.setAutoHeight(101)
      fallback.setAutoHeight(1000)
      await indexer.advanceTime(20)
      await fallback->answerQuery(~fromBlock=102, ~toBlock=1000)
      await sync.expectNewHeightCallsAtLeast(1)

      // Resyncing: its stream pushes every height it reaches, all still far
      // behind. Each push is a height already, so none should cost a poll.
      for height in 102 to 106 {
        sync.triggerHeightSubscription(height)
        await indexer.advanceTime(1)
      }
      await sync.expectNewHeightCalls(0)
    },
  )

  scenario->Scenario.it(
    "Reports height stream connects and disconnects as metrics",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      // Nothing until a wait asks for a stream: a source that can subscribe
      // but hasn't been asked to is no stream failing to connect.
      let beforeSubscribing = await indexer->streamMetrics
      await mock.drainPendingItemsQueries(~latestFetchedBlockNumber=100)
      await Scenario.waitUntil(
        () => mock.heightSubscriptionCalls->Array.length > 0,
        ~message="the height subscription",
      )
      // The backfill's head, then the poll its last wait leaves in flight.
      await mock.expectNewHeightCalls(2)
      await mock->goLive(~indexer)
      let whileHealthy = await indexer->streamMetrics

      // One outage per connection lost, whatever the stream does while down:
      // the 401 and the second `closed` are retries that failed.
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.setHeightSubscriptionStatus(Down({reason: Http(401)}))
      mock.setHeightSubscriptionStatus(Down({reason: Closed}))
      mock.setHeightSubscriptionStatus(Live)
      await indexer.advanceTime(0)
      mock.setHeightSubscriptionStatus(Down({reason: Rotated}))
      mock.setHeightSubscriptionStatus(Live)
      // The one poll loop the first outage started.
      await mock.expectNewHeightCalls(1)

      t.expect((beforeSubscribing, whileHealthy, await indexer->streamMetrics)).toEqual((
        ([], []),
        ([("-", "1")], []),
        // Three connects against two disconnects: the stream is up.
        ([("-", "3")], [("rotated", "1"), ("closed", "1")]),
      ))
    },
  )

  scenario->Scenario.it(
    "Reports a stream that has never connected as zero connects",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      // Retries at a connection that never existed: nothing disconnected.
      mock.setHeightSubscriptionStatus(Down({reason: ConnectFailed}))
      mock.setHeightSubscriptionStatus(Down({reason: ConnectFailed}))
      await indexer.advanceTime(0)
      let whileDown = await indexer->streamMetrics
      mock.setHeightSubscriptionStatus(Live)
      t.expect((whileDown, await indexer->streamMetrics)).toEqual((
        ([("-", "0")], []),
        ([("-", "1")], []),
      ))
    },
  )

  scenario->Scenario.it(
    "Stops polling a source once the wait has been decided by another",
    ~sources=[
      {chain: 1337, methods: streaming, pollingInterval: 10},
      {chain: 1337, pollingInterval: 10},
    ],
    ~sourceTiming={newBlockStallTimeoutRealtime: 2_000},
    async (~t as _, ~indexer, ~source) => {
      let stuck = source(1337)
      let fast = source(1337, ~index=1)
      await reachRealtime(~sync=stuck)
      await stuck->goLive(~indexer)
      await fast.expectNewHeightCalls(1)
      stuck.setHeightSubscriptionStatus(Down({reason: Closed}))
      await stuck.expectNewHeightCalls(1)
      // The other source decides the wait while the stuck one is mid-poll.
      fast.resolveGetHeightOrThrow(102)
      await fast.expectItemsQueries([{fromBlock: 102, reply: LeavePending}])

      stuck.resolveGetHeightOrThrow(101)
      // Eight of its polling intervals.
      await indexer.advanceTime(80)
      await stuck.expectNewHeightCalls(0)
    },
  )

  scenario->Scenario.it(
    "Ignores pushed heights at or below the chain's head",
    ~sources=[{chain: 1337, methods: streaming}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await reachRealtime(~sync=mock)
      await mock->goLive(~indexer)
      mock.triggerHeightSubscription(105)
      await mock->answerQuery(~fromBlock=102, ~toBlock=105)
      mock.triggerHeightSubscription(102)
      mock.triggerHeightSubscription(103)
      mock.triggerHeightSubscription(105)
      await indexer.waitUntilIdle()
      let queriedEarly = mock.pendingItemsQueries->Array.length
      mock.triggerHeightSubscription(106)
      await mock.expectItemsQueries([{fromBlock: 106, reply: LeavePending}])
      t.expect(queriedEarly).toEqual(0)
    },
  )
})
