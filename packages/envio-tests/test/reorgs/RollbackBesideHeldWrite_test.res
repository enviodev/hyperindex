open Vitest

// A chain's rollback takes only that chain's rows out of memory, while a write
// of other chains is still on its way. Each handler adds to what it reads, so a
// row lost from memory shows as a sum started from what storage held.
let chainYaml = (~id) =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let scenario = Scenario.make(
  ~configYaml=`
name: rollback-beside-held-write
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:${chainYaml(~id=1)}${chainYaml(~id=2)}${chainYaml(~id=3)}
`,
  ~schema=`
type Tally {
  id: ID!
  sum: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const tally = await context.Tally.get("total");
  context.Tally.set({ id: "total", sum: (tally?.sum ?? 0n) + event.params.value });
});
`,
)

type tally = {id: string, sum: bigint, chainId: int}

external toUnknown: bigint => unknown = "%identity"

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]
let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods},
  {chain: 2, methods},
  {chain: 3, methods},
]

// Installed by `interceptStorage`, an argument to the test rather than part of
// its body, so the handles live out here where both reach them.
type heldWrite = {started: ref<bool>, gate: promise<unit>, release: unit => unit}
let nextWrite: ref<option<heldWrite>> = ref(None)
let interceptStorage = (call: IndexerForTests.storageCall) =>
  switch (call, nextWrite.contents) {
  | ({operation: "writeBatch", phase: #start}, Some(held)) =>
    held.started := true
    held.gate
  | _ => Promise.resolve()
  }

let holdNextWrite = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := (() => resolve()))
  let held = {started: ref(false), gate, release: () => release.contents()}
  nextWrite := Some(held)
  held
}

let releaseWrite = async (~indexer: IndexerRunner.t, held) => {
  nextWrite := None
  let written = indexer.getBatchWritePromise()
  held.release()
  await written
}

// Answers the query that covers `block`, leaving out those for later blocks: a
// chain asks for several ranges ahead once it knows how dense its events are.
let answerQuery = async (~source: ScriptedSource.t, ~block, ~reply) => {
  await source.expectItemsQueries([{partitionId: "0", reply: LeavePending}])
  let answered: ScriptedSource.expectedItemsQuery = {coversBlock: block, reply}
  await source.expectItemsQueries(
    source.pendingItemsQueries->Array.length > 1
      ? [answered, {partitionId: "0", reply: LeavePending}]
      : [answered],
  )
}

// One event of `value` at `block`.
let deliver = (~source, ~block, ~value) =>
  answerQuery(
    ~source,
    ~block,
    ~reply=Respond({
      items: [
        {
          event: "Token.Transfer",
          blockNumber: block,
          logIndex: 0,
          params: dict{"value": value->toUnknown},
        },
      ],
      latestFetchedBlockNumber: block,
    }),
  )

// 1 at block 101 and 2 at block 102 of every chain.
let indexEveryChainTo102 = async (~indexer: IndexerRunner.t, ~chains) => {
  let _ = await chains
  ->Array.map(source => Scenario.enterReorgThreshold(~indexer, ~source))
  ->Promise.all
  for step in 1 to 2 {
    for chain in 0 to chains->Array.length - 1 {
      await deliver(
        ~source=chains->Array.getUnsafe(chain),
        ~block=100 + step,
        ~value=step->BigInt.fromInt,
      )
      await indexer.getBatchWritePromise()
    }
  }
}

// The chain's `block` turns out reorged.
let findReorg = async (~source: ScriptedSource.t, ~block) => {
  let reorgsBefore = source.reorgCallCount()
  await answerQuery(
    ~source,
    ~block=block + 1,
    ~reply=Respond({
      items: [],
      prevRangeLastBlock: {blockNumber: block, blockHash: `0x${block->Int.toString}a`},
    }),
  )
  await Scenario.waitUntil(
    () => source.reorgCallCount() > reorgsBefore,
    ~message="the rollback's depth search to start",
  )
}

// The chain's block 102 turns out reorged, and its rollback back to block 101
// is loaded.
let rollBackTo101 = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t) => {
  await findReorg(~source, ~block=102)
  await source.expectBlockHashLookup({
    blockNumbers: [101],
    reply: [{blockNumber: 101, blockHash: "0x101", blockTimestamp: 101}],
  })
  await indexer.getRollbackReadyPromise()
}

let sums = async (indexer: IndexerRunner.t) => {
  let tallies: array<tally> = await indexer.query("Tally")
  tallies
  ->Array.toSorted((a, b) => Int.compare(a.chainId, b.chainId))
  ->Array.map(({chainId, sum}) => (chainId, sum))
}

describe("A rollback while another chain's write is on its way", () => {
  scenario->Scenario.it(
    "leaves the other chain what it hasn't written yet",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    ~interceptStorage,
    async (~t, ~indexer, ~source) => {
      let (one, two, three) = (source(1), source(2), source(3))
      await indexEveryChainTo102(~indexer, ~chains=[one, two, three])

      let held = holdNextWrite()
      await deliver(~source=one, ~block=103, ~value=10n)
      await Scenario.waitUntil(() => held.started.contents, ~message="the write to start")
      await rollBackTo101(~indexer, ~source=two)
      await deliver(~source=one, ~block=104, ~value=100n)
      await deliver(~source=two, ~block=102, ~value=5n)
      await releaseWrite(~indexer, held)
      await indexer.waitUntilIdle()

      t.expect(await indexer->sums).toEqual([(1, 113n), (2, 6n), (3, 3n)])
    },
  )

  scenario->Scenario.it(
    "keeps what it restores when that write carries a third chain's rollback",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    // Frees everything written after each write.
    ~inMemoryObjectsTarget=1,
    ~interceptStorage,
    async (~t, ~indexer, ~source) => {
      let (one, two, three) = (source(1), source(2), source(3))
      await indexEveryChainTo102(~indexer, ~chains=[one, two, three])

      await rollBackTo101(~indexer, ~source=two)
      let held = holdNextWrite()
      await deliver(~source=one, ~block=103, ~value=10n)
      await Scenario.waitUntil(() => held.started.contents, ~message="the write to start")
      await rollBackTo101(~indexer, ~source=three)
      await releaseWrite(~indexer, held)
      await deliver(~source=three, ~block=102, ~value=7n)
      await deliver(~source=two, ~block=102, ~value=5n)
      await indexer.waitUntilIdle()

      t.expect(await indexer->sums).toEqual([(1, 13n), (2, 6n), (3, 8n)])
    },
  )

  scenario->Scenario.it(
    "keeps what it restores when an earlier rollback of the chain is written",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    ~inMemoryObjectsTarget=1,
    ~interceptStorage,
    async (~t, ~indexer, ~source) => {
      let (one, two, three) = (source(1), source(2), source(3))
      await indexEveryChainTo102(~indexer, ~chains=[one, two, three])

      await rollBackTo101(~indexer, ~source=two)
      await deliver(~source=two, ~block=102, ~value=5n)
      await indexer.getBatchWritePromise()
      let held = holdNextWrite()
      await deliver(~source=one, ~block=103, ~value=10n)
      await Scenario.waitUntil(() => held.started.contents, ~message="the write to start")
      await rollBackTo101(~indexer, ~source=two)
      await releaseWrite(~indexer, held)
      await deliver(~source=two, ~block=102, ~value=7n)
      await indexer.waitUntilIdle()

      t.expect(await indexer->sums).toEqual([(1, 13n), (2, 8n), (3, 3n)])
    },
  )
})
