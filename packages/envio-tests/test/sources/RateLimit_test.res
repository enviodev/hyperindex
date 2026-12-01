open Vitest

// Time a chain spent waiting out rate limits, as the metric reports it.
let scenario = Scenario.make(
  ~configYaml=`
name: rate-limit
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address:
          - "0x0000000000000000000000000000000000000001"
          - "0x0000000000000000000000000000000000000002"
`,
  ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
)

let token1 = "0x0000000000000000000000000000000000000001"
let token2 = "0x0000000000000000000000000000000000000002"

let rateLimited = resetMs => MockSource.Fail(Source.RateLimited({resetMs: resetMs}))

let rateLimitedSeconds = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_indexing_source_rate_limited_seconds"))->Array.map((
    {value, labels}: IndexerRunner.metric,
  ) => (labels->Dict.get("chainId"), value->Float.fromString))

describe("Rate-limit time", () => {
  scenario->Scenario.it(
    "Reports no rate-limited time for a chain that was never throttled",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      t.expect(await indexer->rateLimitedSeconds).toEqual([(Some("1"), Some(0.))])
    },
  )

  scenario->Scenario.it(
    "Counts the time a query waited out a rate limit",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([{fromBlock: 1, retryCount: 0, reply: rateLimited(200)}])
      await indexer.advanceTime(200)
      await mock.expectItemsQueries([{fromBlock: 1, retryCount: 1, reply: LeavePending}])
      t.expect(await indexer->rateLimitedSeconds).toEqual([(Some("1"), Some(0.2))])
    },
  )

  scenario->Scenario.it(
    "Counts rate limits that overlap in time only once",
    ~sources=[{chain: 1}],
    // One group per address, and far enough from the head to stay in backfill,
    // so two queries are throttled at once.
    ~maxAddressesPerGroup=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {address: token1, retryCount: 0, reply: rateLimited(300)},
        {address: token2, retryCount: 0, reply: rateLimited(300)},
      ])
      await indexer.advanceTime(300)
      await mock.expectItemsQueries([
        {address: token1, retryCount: 1, reply: LeavePending},
        {address: token2, retryCount: 1, reply: LeavePending},
      ])
      // Two 300ms waits side by side are 300ms of the chain being throttled.
      t.expect(await indexer->rateLimitedSeconds).toEqual([(Some("1"), Some(0.3))])
    },
  )
})

describe("Rate-limited source", () => {
  scenario->Scenario.it(
    "Moves a query off a rate-limited source to another one instead of waiting out its window",
    ~sources=[{chain: 1}, {chain: 1}],
    async (~t, ~indexer, ~source) => {
      let sync0 = source(1)
      let sync1 = source(1, ~index=1)
      sync0.resolveGetHeightOrThrow(100)
      await sync0.expectItemsQueries([{fromBlock: 1, retryCount: 0, reply: rateLimited(10_000)}])
      await sync1.expectItemsQueries([{fromBlock: 1, retryCount: 1, reply: LeavePending}])
      t.expect((sync0.pendingItemsQueries, await indexer->rateLimitedSeconds)).toEqual((
        [],
        [(Some("1"), Some(0.))],
      ))
    },
  )

  scenario->Scenario.it(
    "Takes a rate-limited source back once its window has reset",
    ~sources=[{chain: 1}, {chain: 1}],
    async (~t, ~indexer, ~source) => {
      let sync0 = source(1)
      let sync1 = source(1, ~index=1)
      sync0.resolveGetHeightOrThrow(100)
      await sync0.expectItemsQueries([{fromBlock: 1, retryCount: 0, reply: rateLimited(1_000)}])
      await sync1.expectItemsQueries([{fromBlock: 1, retryCount: 1, reply: rateLimited(10_000)}])
      await indexer.advanceTime(1_000)
      await sync0.expectItemsQueries([{fromBlock: 1, retryCount: 2, reply: LeavePending}])
      t.expect(sync1.pendingItemsQueries).toEqual([])
    },
  )
})

describe("Rate-limit window", () => {
  scenario->Scenario.it(
    "Starts no query on a source that is waiting out its rate limit until the window resets",
    ~sources=[{chain: 1}],
    // One group per address, and far enough from the head to stay in backfill,
    // so the second address's query goes on while the first waits.
    ~maxAddressesPerGroup=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {address: token1, retryCount: 0, reply: rateLimited(1_000)},
        {address: token2, retryCount: 0, reply: Respond({items: [], latestFetchedBlockNumber: 5})},
      ])
      await indexer.waitUntilIdle()
      let duringWindow = mock.pendingItemsQueries->Array.length
      await indexer.advanceTime(1_000)
      await mock.expectItemsQueries([
        {address: token1, retryCount: 1, reply: LeavePending},
        {address: token2, fromBlock: 6, reply: LeavePending},
      ])
      t.expect(duringWindow).toEqual(0)
    },
  )
})

describe("Used-up quota", () => {
  scenario->Scenario.it(
    "Starts no query on a source whose page used up its quota until the quota resets",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({items: [], latestFetchedBlockNumber: 5, quotaResetsInMs: 1_000}),
        },
      ])
      await indexer.waitUntilIdle()
      let beforeReset = mock.pendingItemsQueries->Array.length
      await indexer.advanceTime(1_000)
      await mock.expectItemsQueries([{fromBlock: 6, retryCount: 0, reply: LeavePending}])
      t.expect(beforeReset).toEqual(0)
    },
  )
})
