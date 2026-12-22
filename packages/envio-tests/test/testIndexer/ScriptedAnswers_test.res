open Vitest

// The mock's replies are the test's only lever on the indexer's inputs.
// `expectItemsQueries` waits for the queries a test names instead of guessing
// how many ticks the indexer needs, and refuses to guess which query a reply
// belongs to.
let scenario = Scenario.make(
  ~configYaml=`
name: mock-answers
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

let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]},
]

let reorgScenario = Scenario.make(
  ~configYaml=`
name: mock-answers-reorg
rollback_on_reorg: true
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
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
)

let reorgSources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
]

// Stops at block 200 on the way to the head, so the rollback has a stored block
// inside the reorg threshold to look up, then reports block 300 re-orged.
let reorgAtHead = async (~indexer: IndexerRunner.t, ~mock: ScriptedSource.t) => {
  mock.resolveGetHeightOrThrow(300)
  await mock.expectItemsQueries([
    {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
  ])
  await indexer.getBatchWritePromise()
  await mock.expectItemsQueries([
    {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 200})},
  ])
  await mock.expectItemsQueries([
    {fromBlock: 201, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
  ])
  await indexer.getBatchWritePromise()
  mock.resolveGetHeightOrThrow(301)
  await mock.expectItemsQueries([
    {
      fromBlock: 301,
      reply: Respond({
        items: [],
        latestFetchedBlockNumber: 301,
        prevRangeLastBlock: {blockNumber: 300, blockHash: "0x300a"},
      }),
    },
  ])
}

let failureOf = async promise =>
  try {
    await promise
    None
  } catch {
  | JsExn(exn) => exn->JsExn.message
  }

describe("ScriptedSource.expectItemsQueries", () => {
  scenario->Scenario.it("waits for the query it names and replies to it", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    await mock.expectItemsQueries([
      {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
    ])
    await indexer.getBatchWritePromise()
    await mock.expectItemsQueries([
      {
        fromBlock: 101,
        toBlock: Unbounded,
        reply: Respond({items: [], latestFetchedBlockNumber: 300}),
      },
    ])
    await indexer.getBatchWritePromise()
    t.expect(await indexer.metric("envio_progress_block")).toEqual([
      {value: "300", labels: dict{"chainId": "1"}},
    ])
  })

  // Two addresses on one contract with `maxAddrInPartition=1` give the chain two
  // partitions, so two item queries are pending at once.
  scenario->Scenario.it(
    "refuses a reply two pending queries could take, naming the field that tells them apart",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      t.expect(
        await failureOf(
          mock.expectItemsQueries([{reply: Respond({items: []})}, {reply: Respond({items: []})}]),
        ),
      ).toEqual(
        Some(`expectItemsQueries can reply to more than one pending query with entry #0 {reply: Respond(…)}, entry #1 {reply: Respond(…)}:
  {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}
  {partitionId: "1", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}
Give each query its own entry, told apart by partitionId:
  {partitionId: "0", reply: …}
  {partitionId: "1", reply: …}`),
      )
      await mock.expectItemsQueries([
        {partitionId: "0", reply: Respond({items: []})},
        {partitionId: "1", reply: Respond({items: []})},
      ])
      await indexer.getBatchWritePromise()
    },
  )

  // A predicate is free to assume what the entry's other fields guarantee.
  scenario->Scenario.it(
    "runs `where` only on the queries an entry's other fields match",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      let askedAbout = []
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          where: query => {
            askedAbout->Array.push(query.partitionId)
            true
          },
          reply: Respond({items: []}),
        },
        {partitionId: "1", reply: Respond({items: []})},
      ])
      await indexer.getBatchWritePromise()
      t.expect((
        askedAbout->Array.length > 0,
        askedAbout->Array.every(partitionId => partitionId === "0"),
      )).toEqual((true, true))
    },
  )

  scenario->Scenario.it(
    "refuses to reply while a pending query is in no entry, then answers one left pending",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      t.expect(
        await failureOf(mock.expectItemsQueries([{partitionId: "1", reply: Respond({items: []})}])),
      ).toEqual(
        Some(`expectItemsQueries matched every entry, but these pending queries are in none:
  {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}
Reply to them in this list, or keep them pending:
  {partitionId: "0", reply: LeavePending}`),
      )

      await mock.expectItemsQueries([
        {partitionId: "1", reply: Respond({items: []})},
        {partitionId: "0", reply: LeavePending},
      ])
      t.expect(
        mock.pendingItemsQueries,
        ~message="partition 0 was checked and left pending",
      ).toEqual([{partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}])
      await mock.expectItemsQueries([
        {partitionId: "0", reply: Respond({items: []})},
        {partitionId: "1", fromBlock: 101, reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()
    },
  )

  // The unlisted check runs once the list matches. A sibling's follow-up that
  // landed after it would move the failure to whichever later list ran first.
  scenario->Scenario.it(
    "sees every partition's follow-up before checking for unlisted queries",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {partitionId: "0", reply: Respond({items: [], latestFetchedBlockNumber: 50})},
        {partitionId: "1", reply: Respond({items: [], latestFetchedBlockNumber: 50})},
      ])
      t.expect(
        await failureOf(
          mock.expectItemsQueries([{partitionId: "0", fromBlock: 51, reply: LeavePending}]),
        ),
      ).toEqual(
        Some(`expectItemsQueries matched every entry, but these pending queries are in none:
  {partitionId: "1", fromBlock: 51, toBlock: Unbounded, retryCount: 0}
Reply to them in this list, or keep them pending:
  {partitionId: "1", reply: LeavePending}`),
      )
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )

  scenario->Scenario.it("times out saying why each entry is unmatched", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    t.expect(
      await failureOf(
        mock.expectItemsQueries(
          [{partitionId: "0", toBlock: Unbounded, reply: LeavePending}],
          ~within=50.,
        ),
      ),
      ~message="nothing is pending before the chain knows the head",
    ).toEqual(
      Some(`expectItemsQueries timed out. Expected:
  #0 {partitionId: "0", toBlock: Unbounded, reply: LeavePending} (matches no pending query)
Pending:
  none`),
    )

    mock.resolveGetHeightOrThrow(300)
    // The query is in before the deadline starts, so the report names it.
    await mock.expectItemsQueries([{partitionId: "0", reply: LeavePending}])
    t.expect(
      await failureOf(
        mock.expectItemsQueries(
          [{fromBlock: 1, reply: Respond({items: []})}, {partitionId: "0", reply: LeavePending}],
          ~within=50.,
        ),
      ),
      ~message="a single pending query can't be both replied to and left pending",
    ).toEqual(
      Some(`expectItemsQueries timed out. Expected:
  #0 {fromBlock: 1, reply: Respond(…)}
  #1 {partitionId: "0", reply: LeavePending} (every query it matches is taken by a reply)
Pending:
  {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}`),
    )
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
  })

  // A partition asks for its next range only once its last one is answered, so a
  // list naming both waits for a query that can't come yet.
  scenario->Scenario.it(
    "times out naming a query that may only follow an earlier reply",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      t.expect(
        await failureOf(
          mock.expectItemsQueries([
            {partitionId: "0", fromBlock: 1, reply: Respond({items: []})},
            {partitionId: "1", reply: LeavePending},
            {partitionId: "0", fromBlock: 101, reply: Respond({items: []})},
          ]),
        ),
      ).toEqual(
        Some(`expectItemsQueries timed out. Expected:
  #0 {partitionId: "0", fromBlock: 1, reply: Respond(…)}
  #1 {partitionId: "1", reply: LeavePending}
  #2 {partitionId: "0", fromBlock: 101, reply: Respond(…)} (matches no pending query)
Pending:
  {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}
  {partitionId: "1", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}
The list replies only once every entry matches, but the indexer may send a query only after an earlier one is answered. If an unmatched entry is such a follow-up, expect it in a later expectItemsQueries call.`),
      )
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )

  scenario->Scenario.it(
    "keeps the queries it replied to, in entry order",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {partitionId: "1", reply: Respond({items: []})},
        {partitionId: "0", reply: LeavePending},
      ])
      await mock.expectItemsQueries([
        {partitionId: "0", reply: Respond({items: []})},
        {partitionId: "1", fromBlock: 101, reply: LeavePending},
      ])
      let replied = mock.repliedItemsQueries->Array.copy
      let _ = await failureOf(
        mock.expectItemsQueries([
          {
            partitionId: "0",
            fromBlock: 101,
            reply: Respond({items: [{blockNumber: 50, logIndex: 0}]}),
          },
          {partitionId: "1", reply: LeavePending},
        ]),
      )
      t.expect(
        (replied, mock.repliedItemsQueries),
        ~message="a call that replied to nothing leaves nothing behind from the one before",
      ).toEqual(([{partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}], []))
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )

  scenario->Scenario.it(
    "matches a query by an address it covers, in any letter case",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {address: "0X0000000000000000000000000000000000000002", reply: Respond({items: []})},
        {partitionId: "0", reply: LeavePending},
      ])
      t.expect(mock.repliedItemsQueries->Array.map(query => query.partitionId)).toEqual(["1"])
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )

  scenario->Scenario.it(
    "says how far to reply when an unbounded query can't take an item",
    ~sources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([{fromBlock: 1, reply: Respond({items: []})}])
      await indexer.getBatchWritePromise()
      let refusalFor = async blockNumber =>
        await failureOf(
          mock.expectItemsQueries([
            {fromBlock: 101, reply: Respond({items: [{blockNumber, logIndex: 0}]})},
          ]),
        )
      let pastFromBlock = await refusalFor(150)
      let beforeFromBlock = await refusalFor(100)
      t.expect(
        (pastFromBlock, beforeFromBlock),
        ~message="only an item past the reply's end is fixed by fetching further",
      ).toEqual((
        Some(`expectItemsQueries can't reply an item at block 150 to {partitionId: "0", fromBlock: 101, toBlock: Unbounded, retryCount: 0}: a source only returns items between the query's fromBlock and the latestFetchedBlockNumber it replies (101). The query is unbounded, so a reply without latestFetchedBlockNumber stops at its fromBlock. To fetch up to the height the indexer knew, reply latestFetchedBlockNumber: 300`),
        Some(`expectItemsQueries can't reply an item at block 100 to {partitionId: "0", fromBlock: 101, toBlock: Unbounded, retryCount: 0}: a source only returns items between the query's fromBlock and the latestFetchedBlockNumber it replies (101)`),
      ))
      await mock.expectItemsQueries([
        {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await indexer.getBatchWritePromise()
    },
  )

  // A real source never reports having fetched past the range it was asked for,
  // so a reply that does describes a source that doesn't exist.
  scenario->Scenario.it("refuses a reply past the query's toBlock", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    t.expect(
      await failureOf(
        mock.expectItemsQueries([
          {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
        ]),
      ),
    ).toEqual(
      Some(`expectItemsQueries can't reply latestFetchedBlockNumber 300 to {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}: a source never fetches past the toBlock it was asked for`),
    )
    await mock.drainPendingItemsQueries()
    await indexer.getBatchWritePromise()
  })

  scenario->Scenario.it("refuses an item outside the range the reply covers", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    t.expect(
      await failureOf(
        mock.expectItemsQueries([
          {fromBlock: 1, reply: Respond({items: [{blockNumber: 250, logIndex: 0}]})},
        ]),
      ),
    ).toEqual(
      Some(`expectItemsQueries can't reply an item at block 250 to {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 0}: a source only returns items between the query's fromBlock and the latestFetchedBlockNumber it replies (100)`),
    )
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
  })

  // What vitest prints for a pending query in a failed whole-value assert.
  scenario->Scenario.it("serializes a pending query the way a test writes it", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    await mock.expectItemsQueries([{reply: LeavePending}])
    t.expect(mock.pendingItemsQueries->JSON.stringifyAny).toEqual(
      Some(`[{"partitionId":"0","fromBlock":1,"toBlock":100,"retryCount":0}]`),
    )
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
  })

  scenario->Scenario.it("fails a query, and waits for the chain to retry it", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    await mock.expectItemsQueries([
      {fromBlock: 1, reply: Fail(Source.BehindHead({blockNumber: 50}))},
    ])
    await indexer.advanceTime(100)
    await mock.expectItemsQueries([{retryCount: 1, reply: LeavePending}])
    t.expect(mock.pendingItemsQueries).toEqual([
      {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), retryCount: 1},
    ])
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
  })

  // One partition reaching the block doesn't carry a partition still behind it.
  scenario->Scenario.it(
    "fetches every partition up to the block, not just the first to reach it",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {partitionId: "0", reply: Respond({items: []})},
        {partitionId: "1", reply: Respond({items: [], latestFetchedBlockNumber: 50})},
      ])
      await indexer.getBatchWritePromise()
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
      t.expect((await indexer.metric("envio_progress_block"), mock.pendingItemsQueries)).toEqual((
        [{value: "300", labels: dict{"chainId": "1"}}],
        [],
      ))
    },
  )

  scenario->Scenario.it(
    "fetches empty ranges up to a block, one realistic wave at a time",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
      t.expect((await indexer.metric("envio_progress_block"), mock.pendingItemsQueries)).toEqual((
        [{value: "300", labels: dict{"chainId": "1"}}],
        [],
      ))
    },
  )

  scenario->Scenario.it(
    "builds a reply from the query it matched",
    ~sources,
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      let halfway = ScriptedSource.RespondWith(
        query => {items: [], latestFetchedBlockNumber: query.fromBlock + 49},
      )
      await mock.expectItemsQueries([
        {partitionId: "0", reply: halfway},
        {partitionId: "1", reply: halfway},
      ])
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 51, reply: LeavePending},
        {partitionId: "1", fromBlock: 51, reply: LeavePending},
      ])
      t.expect(mock.pendingItemsQueries->Array.map(query => query.fromBlock)).toEqual([51, 51])
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )

  scenario->Scenario.it("voids the stopped indexer's pending query on restart", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    mock.resolveGetHeightOrThrow(300)
    await mock.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
    let stale = mock.pendingItemsQueries->Array.copy

    let restarted = await indexer.restart()
    mock.resolveGetHeightOrThrow(300)
    // Without the drop the stale query is still pending with the same payload,
    // and this reply can't tell which of the two it is for.
    await mock.expectItemsQueries([{fromBlock: 1, reply: Respond({items: []})}])
    await restarted.getBatchWritePromise()
    t.expect(
      mock.pendingItemsQueries->Array.some(query => stale->Array.includes(query)),
      ~message="the stopped indexer's query is gone",
    ).toBe(false)
  })
})

let handlersScenario = Scenario.make(
  ~configYaml=`
name: mock-answers-handlers
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  total: BigInt!
}

type Sender {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const existing = await context.Counter.get("c");
  context.Counter.set({ id: "c", total: (existing?.total ?? 0n) + event.params.value });
});

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Sender.set({ id: event.srcAddress });
});
`,
)

type counterTotal = {id: string, total: bigint}
type sender = {id: string}

describe("ScriptedSource items naming an event", () => {
  handlersScenario->Scenario.it(
    "run every handler the scenario registered for it, with the params and address given",
    ~sources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                event: "Token.Transfer",
                blockNumber: 5,
                logIndex: 0,
                params: dict{"value": 7n->(Utils.magic: bigint => unknown)},
              },
              {
                event: "Token.Transfer",
                blockNumber: 6,
                logIndex: 0,
                srcAddress: "0x0000000000000000000000000000000000000001",
                params: dict{"value": 5n->(Utils.magic: bigint => unknown)},
              },
            ],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect((
        await (indexer.query("Counter"): promise<array<counterTotal>>),
        (await (indexer.query("Sender"): promise<array<sender>>))
        ->Array.map(sender => sender.id)
        ->Array.toSorted(String.compare),
      )).toEqual((
        [{id: "c", total: 12n}],
        [
          "0x0000000000000000000000000000000000000000",
          "0x0000000000000000000000000000000000000001",
        ],
      ))
    },
  )

  handlersScenario->Scenario.it(
    "refuse an event the scenario has no handler for, naming the ones it has",
    ~sources,
    async (~t, ~indexer as _, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      let failure = await failureOf(
        mock.expectItemsQueries([
          {
            fromBlock: 1,
            reply: Respond({items: [{event: "Token.Approval", blockNumber: 5, logIndex: 0}]}),
          },
        ]),
      )
      t.expect(
        (failure, mock.repliedItemsQueries),
        ~message="a reply that can't be built answers nothing",
      ).toEqual((
        Some(`An item names event "Token.Approval", but chain 1 has no handler registered for it. Registered: "Token.Transfer"`),
        [],
      ))
    },
  )
})

// A chain without contracts has no scripted event to deliver an item that
// names no event through.
let noContractsScenario = Scenario.make(
  ~configYaml=`
name: scripted-answers-no-contracts
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
  ~schema=`
type Run {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock({ name: "headers", fields: { block: ["timestamp"] } }, async () => {});
`,
)

describe("ScriptedSource items naming no event", () => {
  noContractsScenario->Scenario.it(
    "refuse a chain without contracts, which has nothing to deliver them through",
    ~sources,
    async (~t, ~indexer as _, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      let failure = await failureOf(
        mock.expectItemsQueries([
          {fromBlock: 1, reply: Respond({items: [{blockNumber: 5, logIndex: 0}]})},
        ]),
      )
      t.expect(
        (failure, mock.repliedItemsQueries),
        ~message="a reply that can't be built answers nothing",
      ).toEqual((
        Some(
          "An item names no event, so it goes to the chain's scripted event, but chain 1 has none, as it has no contracts. Name the item's event, or give the chain a contract.",
        ),
        [],
      ))
    },
  )
})

// A block handler every 2 blocks, from the chain's start block, that selects
// a field, so its blocks come from the source.
let everyOtherBlockScenario = Scenario.make(
  ~configYaml=`
name: scripted-answers-every-other-block
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
  ~schema=`
type Ran {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onBlock(
  {
    name: "everyOther",
    where: () => ({ block: { number: { _every: 2 } } }),
    fields: { block: ["timestamp"] },
  },
  async ({ block, context }) => {
    context.Ran.set({ id: String(block.number) });
  },
);
`,
)

type ran = {id: string}

describe("ScriptedSource blocks", () => {
  everyOtherBlockScenario->Scenario.it(
    "reach a block handler only on the blocks its interval runs on, counted from the chain's start",
    ~sources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(6)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [],
            blocks: [1, 2, 3, 4, 5, 6]->Array.map(
              blockNumber => {ScriptedSource.blockNumber: blockNumber},
            ),
            latestFetchedBlockNumber: 6,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect(
        (await (indexer.query("Ran"): promise<array<ran>>))
        ->Array.map(ran => ran.id)
        ->Array.toSorted(String.compare),
      ).toEqual(["1", "3", "5"])
    },
  )
})

describe("ScriptedSource.expectNewHeightCalls", () => {
  scenario->Scenario.it("waits for the chain's first height call", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    await mock.expectNewHeightCalls(1)
    // Counted from the call it just accounted for, not from the start.
    t.expect(await failureOf(mock.expectNewHeightCalls(0))).toEqual(None)
    mock.resolveGetHeightOrThrow(300)
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
    // Back at the head, it waits for the next block.
    await mock.expectNewHeightCalls(1)
  })

  scenario->Scenario.it("times out naming the count it waited for", ~sources, async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let mock = source(1)
    await mock.expectNewHeightCalls(1)
    t.expect(await failureOf(mock.expectNewHeightCalls(1, ~within=50.))).toEqual(
      Some(
        "expectNewHeightCalls timed out waiting for 1 new height calls; source for chain 1 has taken 0 since the last expectation (1 in all)",
      ),
    )
    mock.resolveGetHeightOrThrow(300)
    await mock.respondUpTo(300)
    await indexer.getBatchWritePromise()
    // Back at the head, it waits for the next block.
    await mock.expectNewHeightCalls(1)
  })
})

describe("ScriptedSource.expectBlockHashLookup", () => {
  reorgScenario->Scenario.it(
    "waits for the rollback's lookup and replies with the hashes it gives",
    ~sources=reorgSources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      await reorgAtHead(~indexer, ~mock)
      await mock.expectBlockHashLookup({
        blockNumbers: [200],
        reply: [{blockNumber: 200, blockHash: "0x200", blockTimestamp: 200}],
      })
      await mock.expectItemsQueries([
        {
          fromBlock: 201,
          toBlock: Unbounded,
          reply: Respond({items: [], latestFetchedBlockNumber: 301}),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect(await indexer.metric("envio_progress_block")).toEqual([
        {value: "301", labels: dict{"chainId": "1"}},
      ])
    },
  )

  reorgScenario->Scenario.it(
    "refuses to reply to a lookup of other blocks, naming the one asked",
    ~sources=reorgSources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      await reorgAtHead(~indexer, ~mock)
      t.expect(
        await failureOf(
          mock.expectBlockHashLookup({
            blockNumbers: [100],
            reply: [{blockNumber: 100, blockHash: "0x100", blockTimestamp: 100}],
          }),
        ),
      ).toEqual(
        Some(`expectBlockHashLookup expected a lookup of [100], but the pending lookup asks for [200]`),
      )
      await mock.expectBlockHashLookup({
        blockNumbers: [200],
        reply: [{blockNumber: 200, blockHash: "0x200", blockTimestamp: 200}],
      })
      await mock.expectItemsQueries([
        {fromBlock: 201, reply: Respond({items: [], latestFetchedBlockNumber: 301})},
      ])
      await indexer.getBatchWritePromise()
    },
  )

  reorgScenario->Scenario.it(
    "times out naming the lookup it waited for",
    ~sources=reorgSources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      t.expect(
        await failureOf(
          mock.expectBlockHashLookup(
            {
              blockNumbers: [200],
              reply: [{blockNumber: 200, blockHash: "0x200", blockTimestamp: 200}],
            },
            ~within=50.,
          ),
        ),
      ).toEqual(
        Some(`expectBlockHashLookup timed out waiting for a lookup of [200]. No lookup is pending.`),
      )
      await mock.respondUpTo(300)
      await indexer.getBatchWritePromise()
    },
  )
})

// A test that starts expecting while a burst is still landing has to see the
// whole burst, not match whichever call happened to arrive first.
describe("ScriptedSource waits for a burst to fully arrive", () => {
  Async.it("matches a fan-out of item queries only once all of it is pending", async t => {
    let mock = ScriptedSource.make([#getItemsOrThrow])
    let query = partitionId => mock.arrive.itemsQuery(~partitionId)
    query("0")
    let expectation = mock.expectItemsQueries([{reply: Respond({items: []})}])
    query("1")
    t.expect(await failureOf(expectation)).toEqual(
      Some(`expectItemsQueries can reply to more than one pending query with entry #0 {reply: Respond(…)}:
  {partitionId: "0", fromBlock: 0, toBlock: Unbounded, retryCount: 0}
  {partitionId: "1", fromBlock: 0, toBlock: Unbounded, retryCount: 0}
Give each query its own entry, told apart by partitionId:
  {partitionId: "0", reply: …}
  {partitionId: "1", reply: …}`),
    )
    await mock.drainPendingItemsQueries()
  })

  Async.it("counts height calls only once all of them have arrived", async t => {
    let mock = ScriptedSource.make([#getHeightOrThrow])
    mock.arrive.height()
    let expectation = mock.expectNewHeightCalls(1)
    mock.arrive.height()
    t.expect(await failureOf(expectation)).toEqual(
      Some(
        "expectNewHeightCalls expected 1 new height calls, but source for chain 1 has taken 2 since the last expectation (2 in all)",
      ),
    )
  })

  Async.it("answers a block-hash lookup only once all of them have arrived", async t => {
    let mock = ScriptedSource.make([#getBlockHashes])
    let lookUp = mock.arrive.blockHashLookup
    lookUp([10])
    let expectation = mock.expectBlockHashLookup({blockNumbers: [10], reply: []})
    lookUp([20])
    t.expect(await failureOf(expectation)).toEqual(
      Some("expectBlockHashLookup can't tell which of 2 pending lookups to answer: [10], [20]"),
    )
  })
})

// A contractRegister handler that awaits I/O finishes after the batch that ran
// it, so the query its registration adds arrives late. The drain must still
// answer it: answering only what was pending left the chain stuck below the
// registering block, with nothing written.
let registeringScenario = Scenario.make(
  ~configYaml=`
name: mock-answers-registering
contracts:
  - name: Factory
    events:
      - event: Created(address child)
  - name: Child
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Factory
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
indexer.onEvent({ contract: "Child", event: "Transfer" }, async () => {});
indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
  // Real time: the point of the test, I/O that outlasts the batch that ran this handler.
  await new Promise((resolve) => setTimeout(resolve, 100));
  context.chain.Child.add(event.params.child);
});
`,
)

let child = "0x2222222222222222222222222222222222222222"->Address.unsafeFromString

describe("ScriptedSource.drainPendingItemsQueries", () => {
  registeringScenario->Scenario.it(
    "answers the query a slow contractRegister adds after the batch that ran it",
    ~sources,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                event: "Factory.Created",
                blockNumber: 10,
                logIndex: 0,
                params: dict{"child": child->(Utils.magic: Address.t => unknown)},
              },
            ],
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await mock.drainPendingItemsQueries(~latestFetchedBlockNumber=200)
      await indexer.getBatchWritePromise()

      let rows = await indexer.queryAddresses()
      t.expect(
        rows
        ->Array.filter(row => row.registrationBlock !== -1)
        ->Array.map(row => (row.address, row.contractName, row.registrationBlock)),
      ).toEqual([(child, "Child", 10)])
    },
  )
})
