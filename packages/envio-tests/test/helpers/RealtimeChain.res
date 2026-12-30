// Steps that take a single-chain scenario to its realtime wait, where height
// streams open, so the height tests can start from a known state.

let streaming: array<ScriptedSource.method> = [
  #getHeightOrThrow,
  #getItemsOrThrow,
  #createHeightSubscription,
]

// A failing height poll retried after the same wait every time: the ramp's cap
// is its first wait.
let retryEvery = (millis): Runtime.retrySchedule => {
  initialMillis: millis,
  maxMillis: millis,
}

let upTo = toBlock => ScriptedSource.Respond({items: [], latestFetchedBlockNumber: toBlock})

// Answers the query a new head starts, which puts the chain back to waiting.
let answerQuery = async (mock: ScriptedSource.t, ~fromBlock, ~toBlock) =>
  await mock.expectItemsQueries([{fromBlock, reply: upTo(toBlock)}])

// Backfills to `head` on `sync`, after which the chain's realtime wait
// subscribes `mock`. The poll the last backfill wait left in flight is still
// out, and the realtime wait takes it over rather than asking again.
let reach = async (~sync: ScriptedSource.t, ~mock=sync, ~head=100) => {
  sync.resolveGetHeightOrThrow(head)
  await sync->answerQuery(~fromBlock=1, ~toBlock=head)
  // The backfill's head, then the poll its last wait leaves in flight.
  await sync.expectNewHeightCalls(2)
  await Scenario.waitUntil(
    () => mock.heightSubscriptionCalls->Array.length > 0,
    ~message="the height subscription",
  )
  // The wait subscribes first and takes the poll over right after.
  await sync.expectNewHeightCalls(0)
}

// Takes a freshly subscribed source to a live stream that has delivered: the
// catch-up poll its connect fires is answered, the stream pushes `head + 1`,
// and the query for it is answered. The chain is left waiting above `head + 1`
// with no poll in flight, the stream carrying the wait on its own. It returns
// once that wait has started: one the chain hasn't started yet can't see what a
// test does to the stream next, which would leave the test to a race.
let goLive = async (mock: ScriptedSource.t, ~indexer: IndexerRunner.t, ~head=100) => {
  mock.resolveGetHeightOrThrow(head)
  // Lets the poll loop take that answer before the stream comes up. A loop
  // still holding it sends no catch-up for the connect, and leaves the
  // connection unproven until its next cadence.
  await indexer.advanceTime(0)
  mock.setHeightSubscriptionStatus(Live)
  await mock.expectNewHeightCalls(1)
  mock.resolveGetHeightOrThrow(head)
  mock.triggerHeightSubscription(head + 1)
  await mock->answerQuery(~fromBlock=head + 1, ~toBlock=head + 1)
  await indexer.waitUntilIdle()
}

// The intervals the height polling logged it would back off for, in order.
let heightRetryIntervals = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch line->Dict.get("msg") {
    | Some(String(msg)) =>
      msg
      ->String.match(/^Height retrieval from ScriptedSource source .*Retrying in (\d+)ms\.$/)
      ->Option.flatMap(match => match->Array.get(1)->Option.flatMap(x => x))
    | _ => None
    }
  )
