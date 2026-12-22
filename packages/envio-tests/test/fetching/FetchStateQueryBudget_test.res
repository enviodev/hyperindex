open Vitest

// Two single-address partitions. Holding partition "1"'s first probe in flight
// keeps the chain's buffer frontier at block 0, so nothing becomes ready and the
// chain stays cold: each tick hands it targetBufferSize / 10 fresh items aimed
// at block 20000 (or the head when it's closer). A partition that hasn't
// answered yet on such a chain reserves a page, 5000 items, so a pool of
// 100_000 is what lets both first probes out at once.
let scenario = Scenario.make(
  ~configYaml=`
name: fetch-state-query-budget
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
)

let makeStaggeredScenario = (~vaultStartBlock) =>
  Scenario.make(
    ~configYaml=`
name: fetch-state-query-budget-staggered
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer()
  - name: Vault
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
        address: "0x0000000000000000000000000000000000000001"
      - name: Vault
        address: "0x0000000000000000000000000000000000000002"
        start_block: ${vaultStartBlock->Int.toString}
`,
    ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async () => {});
indexer.onEvent({ contract: "Vault", event: "Transfer" }, async () => {});
`,
  )

// Two chains of one address each, sharing one buffer pool.
let twoChainScenario = Scenario.make(
  ~configYaml=`
name: fetch-state-query-budget-two-chains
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
        address: "0x0000000000000000000000000000000000000001"
  - id: 2
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
)

let sources: array<Scenario.sourceMock> = [{chain: 1}]

type issuedQuery = {
  partitionId: string,
  fromBlock: int,
  toBlock: ScriptedSource.toBlock,
  reservedItems: option<int>,
}

// The queries issued since the last call, in arrival order, each probe with
// the buffer items it reserved.
let takeNewQueries = (
  mock: ScriptedSource.t,
  ~indexer: IndexerRunner.t,
  ~seen: array<ScriptedSource.pendingItemsQuery>,
) => {
  mock
  ->ScriptedSource.takeNewPendingItemsQueries(~seen)
  ->Array.map((query): issuedQuery => {
    partitionId: query.partitionId,
    fromBlock: query.fromBlock,
    toBlock: query.toBlock,
    reservedItems: indexer->QueryReservations.probeReservation(
      ~partitionId=query.partitionId,
      ~fromBlock=query.fromBlock,
    ),
  })
}

let itemsAt = (~blockNumber, ~count) =>
  Array.fromInitializer(~length=count, logIndex => {ScriptedSource.blockNumber, logIndex})

let probe = (~partitionId, ~fromBlock, ~reservedItems) => {
  partitionId,
  fromBlock,
  toBlock: Unbounded,
  reservedItems: Some(reservedItems),
}

let chunk = (~partitionId, ~fromBlock, ~toBlock) => {
  partitionId,
  fromBlock,
  toBlock: Bounded(toBlock),
  reservedItems: None,
}

// Two probe responses of 1000 items over 10 blocks each give partition "0" a
// density of 100 items/block and a source range capacity of 10 blocks, so it
// chunks in ceil(10 * 1.8) = 18-block chunks priced at 1800 items.
let givePartitionZeroDensity = async (mock: ScriptedSource.t) => {
  await mock.expectItemsQueries([
    {
      partitionId: "0",
      fromBlock: 1,
      reply: Respond({items: itemsAt(~blockNumber=10, ~count=1000), latestFetchedBlockNumber: 10}),
    },
    {partitionId: "1", fromBlock: 1, reply: LeavePending},
  ])
  await mock.expectItemsQueries([
    {
      partitionId: "0",
      fromBlock: 11,
      reply: Respond({items: itemsAt(~blockNumber=15, ~count=1000), latestFetchedBlockNumber: 20}),
    },
  ])
}

describe("FetchState query budget over the indexer loop", () => {
  makeStaggeredScenario(
    ~vaultStartBlock=10001,
  )->Scenario.it(
    "reserves a page for each probe on a chain with no density, whatever range it covers",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      let seen = []
      mock.resolveGetHeightOrThrow(100_000)
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 1, reply: LeavePending},
        {partitionId: "1", fromBlock: 10_001, reply: LeavePending},
      ])
      // Sending no row limit, a probe that knows nothing may bring back a full
      // page, so the one starting at 10001 reserves as much as the frontier
      // probe: the 10000-item cold budget holds the two pages.
      t.expect(mock->takeNewQueries(~indexer, ~seen)).toEqual([
        probe(~partitionId="0", ~fromBlock=1, ~reservedItems=5000),
        probe(~partitionId="1", ~fromBlock=10_001, ~reservedItems=5000),
      ])
    },
  )

  scenario->Scenario.it(
    "reserves the whole cold budget, not a page, when the budget holds less than one",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=10_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100_000)
      // The 1000-item cold budget holds less than a page, so one probe goes
      // out alone and reserves the budget: the rest of a page would only hold
      // other chains out of the shared pool until it answers.
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: itemsAt(~blockNumber=10, ~count=10),
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      // Partition "1" hasn't answered, so the frontier stays at block 0 and the
      // chain still has no density: its probe goes out once the first lands.
      await mock.expectItemsQueries([{partitionId: "1", fromBlock: 1, reply: LeavePending}])
      t.expect(indexer->QueryReservations.startedTicks).toEqual([
        [
          {
            QueryReservations.partitionId: "0",
            fromBlock: 1,
            targetBlock: None,
            reservedItems: 1000,
          },
        ],
        [{partitionId: "1", fromBlock: 1, targetBlock: None, reservedItems: 1000}],
      ])
    },
  )

  scenario->Scenario.it(
    "spends only the fresh budget beside in-flight reservations, lowest block first, overshooting by one query",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      let seen = []
      mock.resolveGetHeightOrThrow(100_000)
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 1, reply: LeavePending},
        {partitionId: "1", fromBlock: 1, reply: LeavePending},
      ])
      let coldProbes = mock->takeNewQueries(~indexer, ~seen)
      await mock->givePartitionZeroDensity
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 111, toBlock: Bounded(128), reply: LeavePending},
        {partitionId: "0", reply: LeavePending},
      ])
      let chunksBesideReservation = mock->takeNewQueries(~indexer, ~seen)
      await mock.expectItemsQueries([
        {partitionId: "1", fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 5})},
      ])
      await mock.expectItemsQueries([
        {partitionId: "1", fromBlock: 6, reply: LeavePending},
        {partitionId: "0", fromBlock: 165, reply: LeavePending},
        {partitionId: "0", reply: LeavePending},
      ])
      let probeThenChunks = mock->takeNewQueries(~indexer, ~seen)
      t.expect({
        "coldProbes": coldProbes,
        "chunksBesideReservation": chunksBesideReservation,
        "probeThenChunks": probeThenChunks,
      }).toEqual({
        // A page each, which the 10000-item cold budget holds twice.
        "coldProbes": [
          probe(~partitionId="0", ~fromBlock=1, ~reservedItems=5000),
          probe(~partitionId="1", ~fromBlock=1, ~reservedItems=5000),
        ],
        // Partition "1"'s 5000-item probe stays reserved, so partition "0" gets
        // the 10000 fresh items, not 15000: five 1800-item chunks fit and a
        // sixth overshoots.
        "chunksBesideReservation": [
          chunk(~partitionId="0", ~fromBlock=21, ~toBlock=38),
          chunk(~partitionId="0", ~fromBlock=39, ~toBlock=56),
          chunk(~partitionId="0", ~fromBlock=57, ~toBlock=74),
          chunk(~partitionId="0", ~fromBlock=75, ~toBlock=92),
          chunk(~partitionId="0", ~fromBlock=93, ~toBlock=110),
          chunk(~partitionId="0", ~fromBlock=111, ~toBlock=128),
        ],
        // Partition "1"'s empty response gives it a zero density, so it probes
        // with half the fresh budget and, starting lowest, is funded first;
        // partition "0"'s 10800 in flight are charged next, leaving room for
        // two more chunks and an overshoot. The batch that takes progress to
        // block 5 ticks once more, with a slice of its own.
        "probeThenChunks": [
          probe(~partitionId="1", ~fromBlock=6, ~reservedItems=5000),
          chunk(~partitionId="0", ~fromBlock=129, ~toBlock=146),
          chunk(~partitionId="0", ~fromBlock=147, ~toBlock=164),
          chunk(~partitionId="0", ~fromBlock=165, ~toBlock=182),
          chunk(~partitionId="0", ~fromBlock=183, ~toBlock=200),
          chunk(~partitionId="0", ~fromBlock=201, ~toBlock=218),
          chunk(~partitionId="0", ~fromBlock=219, ~toBlock=236),
        ],
      })
    },
  )

  // The chain's density used to become 0 rather than unknown, and the first
  // partition to ask then reserved about half the pool.
  scenario->Scenario.it(
    "probes from the cold slice again past a long stretch without events",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1_000_000)
      let answerBoth = async (~fromBlock, ~toBlock, ~items=[]) => {
        await mock.expectItemsQueries(
          ["0", "1"]->Array.map(
            partitionId => {
              ScriptedSource.partitionId,
              fromBlock,
              reply: Respond({
                items: partitionId === "0" ? items : [],
                latestFetchedBlockNumber: toBlock,
              }),
            },
          ),
        )
        await indexer.waitUntilIdle()
      }
      await answerBoth(~fromBlock=1, ~toBlock=1000, ~items=itemsAt(~blockNumber=10, ~count=1))
      await answerBoth(~fromBlock=1001, ~toBlock=2000)
      await mock.respondUpTo(700_000)
      await indexer.waitUntilIdle()
      t.expect(
        mock
        ->takeNewQueries(~indexer, ~seen=[])
        ->Array.filter(query => query.partitionId === "1")
        ->Array.map(query => (query.fromBlock, query.reservedItems)),
      ).toEqual([(700_001, Some(4_691))])
    },
  )

  twoChainScenario->Scenario.it(
    "frees an answered chunk's reservation while it waits behind an earlier chunk",
    ~sources=[{chain: 1}, {chain: 2}],
    ~targetBufferSize=20_000,
    // Chain 2's items stay in the pool while chain 1 holds the one thread.
    ~onTwoHandlerThreads=false,
    async (~t, ~indexer, ~source) => {
      let filling = source(1)
      let waiting = source(2)
      let fillingSeen = []
      let waitingSeen = []
      let holdProcessing = ScriptedSource.Gate.make()
      filling.resolveGetHeightOrThrow(100_000)
      waiting.resolveGetHeightOrThrow(100_000)
      await waiting.expectItemsQueries([{fromBlock: 1, reply: LeavePending}])
      await filling.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: itemsAt(~blockNumber=10, ~count=1000),
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await filling.expectItemsQueries([
        {
          fromBlock: 11,
          reply: Respond({
            items: itemsAt(~blockNumber=15, ~count=1000)->Array.mapWithIndex(
              (item, index) => index === 0 ? {...item, handler: _ => holdProcessing.wait()} : item,
            ),
            latestFetchedBlockNumber: 20,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => holdProcessing.entered.contents > 0,
        ~message="chain 1 to hold processing",
      )
      await indexer.advanceTime(0)
      let filled = filling->takeNewQueries(~indexer, ~seen=fillingSeen)
      // Behind chain 1, so the cross-chain alignment never clamps it: only the
      // pool holds it back.
      await waiting.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: itemsAt(~blockNumber=5, ~count=2000),
            latestFetchedBlockNumber: 5,
          }),
        },
      ])
      await indexer.advanceTime(0)
      let startedWhilePoolFull =
        waiting->ScriptedSource.takeNewPendingItemsQueries(~seen=waitingSeen)
      // Two chunks answer ahead of the one at 21: they wait behind it, owe
      // nothing more, and free 3600 items of the pool.
      await filling.expectItemsQueries([
        {fromBlock: 39, reply: Respond({items: [], latestFetchedBlockNumber: 56})},
        {fromBlock: 57, reply: Respond({items: [], latestFetchedBlockNumber: 74})},
        {reply: LeavePending},
      ])
      await indexer.advanceTime(0)
      t.expect((
        filled->Array.map(query => (query.fromBlock, query.toBlock)),
        startedWhilePoolFull,
        waiting
        ->ScriptedSource.takeNewPendingItemsQueries(~seen=waitingSeen)
        ->Array.map(query => (query.fromBlock, query.toBlock)),
      )).toEqual((
        // 18-block chunks of 1800 items and one trimmed to the 800 left: with
        // the 1000 items being processed and chain 2's 2000-item probe, all of
        // the 20000 pool. The probe comes back as 2000 items, freeing none.
        [
          (21, ScriptedSource.Bounded(38)),
          (39, Bounded(56)),
          (57, Bounded(74)),
          (75, Bounded(92)),
          (93, Bounded(110)),
          (111, Bounded(128)),
          (129, Bounded(146)),
          (147, Bounded(164)),
          (165, Bounded(182)),
          (183, Bounded(190)),
        ],
        [],
        [(6, ScriptedSource.Unbounded)],
      ))
    },
  )

  scenario->Scenario.it(
    "emits one full chunk when the budget is smaller than a chunk",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      let seen = []
      mock.resolveGetHeightOrThrow(100_000)
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 1, reply: LeavePending},
        {partitionId: "1", fromBlock: 1, reply: LeavePending},
      ])
      let coldProbes = mock->takeNewQueries(~indexer, ~seen)
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: itemsAt(~blockNumber=10, ~count=5000),
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 11,
          reply: Respond({
            items: itemsAt(~blockNumber=15, ~count=10_000),
            latestFetchedBlockNumber: 20,
          }),
        },
      ])
      await mock.expectItemsQueries([{partitionId: "0", fromBlock: 21, reply: LeavePending}])
      let chunks = mock->takeNewQueries(~indexer, ~seen)
      t.expect((coldProbes, chunks)).toEqual((
        [
          probe(~partitionId="0", ~fromBlock=1, ~reservedItems=5000),
          probe(~partitionId="1", ~fromBlock=1, ~reservedItems=5000),
        ],
        // Density (500 + 1000) / 2 prices an 18-block chunk at 13500 items,
        // past the 10000-item budget, yet the first chunk still goes out whole.
        [chunk(~partitionId="0", ~fromBlock=21, ~toBlock=38)],
      ))
    },
  )

  scenario->Scenario.it(
    "starts no chunk past the target block and trims the last one to it",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      let seen = []
      // The head at 60 is the target: well short of what the budget affords.
      mock.resolveGetHeightOrThrow(60)
      await mock->givePartitionZeroDensity
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 57, reply: LeavePending},
        {partitionId: "0", reply: LeavePending},
      ])
      t.expect(
        mock->takeNewQueries(~indexer, ~seen)->Array.filter(query => query.partitionId === "0"),
      ).toEqual([
        chunk(~partitionId="0", ~fromBlock=21, ~toBlock=38),
        chunk(~partitionId="0", ~fromBlock=39, ~toBlock=56),
        chunk(~partitionId="0", ~fromBlock=57, ~toBlock=60),
      ])
    },
  )

  // Token alone up to Vault's start, more than 20000 blocks later, gets a
  // partition of its own that merges into the shared one at block 30000.
  makeStaggeredScenario(
    ~vaultStartBlock=30_001,
  )->Scenario.it(
    "gates chunk starts at the target block but keeps the last chunk's span up to a far merge block",
    ~sources,
    ~maxAddrInPartition=2,
    ~targetBufferSize=10_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(60)
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: itemsAt(~blockNumber=10, ~count=100),
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 11,
          reply: Respond({
            items: itemsAt(~blockNumber=15, ~count=100),
            latestFetchedBlockNumber: 20,
          }),
        },
      ])
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 57, reply: LeavePending},
        {partitionId: "0", reply: LeavePending},
      ])
      t.expect(mock->takeNewQueries(~indexer, ~seen=[])).toEqual([
        chunk(~partitionId="0", ~fromBlock=21, ~toBlock=38),
        chunk(~partitionId="0", ~fromBlock=39, ~toBlock=56),
        chunk(~partitionId="0", ~fromBlock=57, ~toBlock=74),
      ])
    },
  )

  scenario->Scenario.it(
    "fills the gap behind a returned chunk even when that chunk holds more items than the budget",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100_000)
      await mock->givePartitionZeroDensity
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 111, reply: LeavePending},
        {partitionId: "0", reply: LeavePending},
      ])
      let seen = mock.pendingItemsQueries->Array.copy
      // The chunk at 39 lands with 120000 items it can't release until the
      // chunk at 21, which stops short at block 30, is filled in.
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 39,
          reply: Respond({
            items: itemsAt(~blockNumber=40, ~count=120_000),
            latestFetchedBlockNumber: 56,
          }),
        },
      ])
      await mock.expectItemsQueries([{partitionId: "0", fromBlock: 129, reply: LeavePending}])
      let afterDenseChunk = mock->takeNewQueries(~indexer, ~seen)
      await mock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 21,
          reply: Respond({items: [], latestFetchedBlockNumber: 30}),
        },
      ])
      await mock.expectItemsQueries([{partitionId: "0", fromBlock: 31, reply: LeavePending}])
      t.expect((afterDenseChunk, mock->takeNewQueries(~indexer, ~seen))).toEqual((
        // The 1800 items it released buy one chunk, now priced at the new density.
        [chunk(~partitionId="0", ~fromBlock=129, ~toBlock=146)],
        [chunk(~partitionId="0", ~fromBlock=31, ~toBlock=38)],
      ))
    },
  )

  // A response is applied the moment it lands and the next fetch tick follows
  // it, so the partition answering first probes before the other has answered:
  // from the cold chain's slice, the other from what is left once it answers.
  let respondInOrder = (~denseFirst) =>
    async (
      ~t: Vitest.testContext,
      ~indexer: IndexerRunner.t,
      ~source: (int, ~index: int=?) => ScriptedSource.t,
    ) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100_000)
      let dense: ScriptedSource.expectedItemsQuery = {
        partitionId: "0",
        reply: Respond({
          items: itemsAt(~blockNumber=10, ~count=1000),
          latestFetchedBlockNumber: 10,
        }),
      }
      let empty: ScriptedSource.expectedItemsQuery = {
        partitionId: "1",
        reply: Respond({items: [], latestFetchedBlockNumber: 10}),
      }
      let (first, second) = denseFirst ? ((dense, "0"), (empty, "1")) : ((empty, "1"), (dense, "0"))
      await mock.expectItemsQueries([
        first->Pair.first,
        {partitionId: second->Pair.second, fromBlock: 1, reply: LeavePending},
      ])
      await mock.expectItemsQueries([
        {partitionId: first->Pair.second, fromBlock: 11, reply: LeavePending},
        second->Pair.first,
      ])
      await mock.expectItemsQueries([
        {partitionId: "0", fromBlock: 11, reply: LeavePending},
        {partitionId: "1", fromBlock: 11, reply: LeavePending},
      ])
      t.expect(mock->takeNewQueries(~indexer, ~seen=[])).toEqual([
        probe(~partitionId=first->Pair.second, ~fromBlock=11, ~reservedItems=10_000),
        probe(~partitionId=second->Pair.second, ~fromBlock=11, ~reservedItems=89_000),
      ])
    }

  scenario->Scenario.it(
    "probes from the cold slice for the response landing first, dense first",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    respondInOrder(~denseFirst=true),
  )

  scenario->Scenario.it(
    "probes from the cold slice for the response landing first, dense last",
    ~sources,
    ~maxAddrInPartition=1,
    ~targetBufferSize=100_000,
    respondInOrder(~denseFirst=false),
  )
})
