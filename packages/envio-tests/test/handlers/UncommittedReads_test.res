open Vitest

// A handler reads what earlier batches wrote, whether storage holds it yet or
// not: a row set in one batch reads back by id and by getWhere in the next
// while the first batch's write is still held, and a row a rollback restored
// reads back in the batch carrying the rollback, before it is written.

let configYaml = `
name: uncommitted-reads
rollback_on_reorg: true
contracts:
  - name: Registry
    events:
      - event: Set(string id, uint256 value)
      - event: Remove(string id)
      - event: Read(string id, uint256 value)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"
`

let scenario = Scenario.make(
  ~configYaml,
  ~schema=`
type Pool {
  id: ID!
  value: BigInt! @index
}
`,
  ~handlers=`
import { indexer } from "envio";

const log = () => ((globalThis as unknown as { uncommittedReadsLog: unknown[] }).uncommittedReadsLog ??= []);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Pool.set({ id: event.params.id, value: event.params.value });
});

indexer.onEvent({ contract: "Registry", event: "Remove" }, async ({ event, context }) => {
  context.Pool.deleteUnsafe(event.params.id);
});

indexer.onEvent({ contract: "Registry", event: "Read" }, async ({ event, context }) => {
  const pool = await context.Pool.get(event.params.id);
  const matching = await context.Pool.getWhere({ value: { _eq: event.params.value } });
  if (!context.isPreload) {
    log().push([
      event.params.id,
      pool === undefined ? null : pool.value.toString(),
      event.params.value.toString(),
      matching.map((pool) => pool.id).sort(),
    ]);
  }
});
`,
)

let resetLog: unit => unit = %raw(`() => { globalThis.uncommittedReadsLog = []; }`)
let readLog: unit => array<
  JSON.t,
> = %raw(`() => JSON.parse(JSON.stringify(globalThis.uncommittedReadsLog))`)

external toUnknown: 'a => unknown = "%identity"

let set = (~block, ~logIndex=0, ~id, ~value): ScriptedSource.itemMock => {
  event: "Registry.Set",
  blockNumber: block,
  logIndex,
  params: dict{"id": id->toUnknown, "value": value->toUnknown},
}

let remove = (~block, ~logIndex=0, ~id): ScriptedSource.itemMock => {
  event: "Registry.Remove",
  blockNumber: block,
  logIndex,
  params: dict{"id": id->toUnknown},
}

let read = (~block, ~logIndex=0, ~id, ~value): ScriptedSource.itemMock => {
  event: "Registry.Read",
  blockNumber: block,
  logIndex,
  params: dict{"id": id->toUnknown, "value": value->toUnknown},
}

// Every write waits at its start while `holdsWrites` is set, until the test
// lets the held ones go. Out here because `interceptStorage` is an argument
// to the test rather than part of its body.
let holdsWrites = ref(false)
let heldWrites = ref(0)
let releaseHeld = ref([])
let holdWrites = call =>
  switch call {
  | {IndexerForTests.operation: "writeBatch", phase: #start} if holdsWrites.contents =>
    heldWrites := heldWrites.contents + 1
    Promise.make((resolve, _) => releaseHeld.contents->Array.push(resolve))
  | _ => Promise.resolve()
  }
let releaseWrites = () => {
  holdsWrites := false
  let held = releaseHeld.contents
  releaseHeld := []
  held->Array.forEach(resolve => resolve())
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

describe("A handler reading rows earlier batches wrote", () => {
  scenario->Scenario.it(
    "sees them by id and by getWhere while their writes are held",
    ~sources=[{chain: 1, methods}],
    ~interceptStorage=holdWrites,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      resetLog()
      holdsWrites := true
      heldWrites := 0
      source.resolveGetHeightOrThrow(1000)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [set(~block=5, ~id="a", ~value=2n), set(~block=6, ~id="b", ~value=7n)],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => heldWrites.contents === 1,
        ~message="the first write to be held",
      )

      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              read(~block=110, ~id="a", ~value=2n),
              set(~block=120, ~id="a", ~value=3n),
              remove(~block=130, ~id="b"),
            ],
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => readLog()->Array.length === 1,
        ~message="the second batch's read",
      )

      await source.expectItemsQueries([
        {
          fromBlock: 201,
          reply: Respond({
            items: [
              read(~block=210, ~id="a", ~value=2n),
              read(~block=210, ~logIndex=1, ~id="a", ~value=3n),
              read(~block=210, ~logIndex=2, ~id="b", ~value=7n),
            ],
            latestFetchedBlockNumber: 300,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await Scenario.waitUntil(
        () => readLog()->Array.length === 4,
        ~message="the third batch's reads",
      )
      // Nothing above is written yet: the first write is still held.
      let heldWhileRead = heldWrites.contents

      releaseWrites()
      await indexer.waitUntilIdle()

      await source.expectItemsQueries([
        {
          fromBlock: 301,
          reply: Respond({
            items: [
              read(~block=310, ~id="a", ~value=3n),
              read(~block=310, ~logIndex=1, ~id="b", ~value=7n),
            ],
            latestFetchedBlockNumber: 380,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      t.expect((heldWhileRead, readLog()->(Utils.magic: array<JSON.t> => array<unknown>))).toEqual((
        1,
        [
          ("a", Nullable.make("2"), "2", ["a"])->toUnknown,
          ("a", Nullable.make("3"), "2", [])->toUnknown,
          ("a", Nullable.make("3"), "3", ["a"])->toUnknown,
          ("b", Nullable.null, "7", [])->toUnknown,
          ("a", Nullable.make("3"), "3", ["a"])->toUnknown,
          ("b", Nullable.null, "7", [])->toUnknown,
        ],
      ))
    },
  )

  scenario->Scenario.it(
    "sees them while their writes are held, with no memory to spare",
    ~sources=[{chain: 1, methods}],
    ~interceptStorage=holdWrites,
    ~inMemoryObjectsTarget=0,
    async (~t, ~indexer as _, ~source) => {
      let source = source(1)
      resetLog()
      holdsWrites := true
      heldWrites := 0
      source.resolveGetHeightOrThrow(1000)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              // From here on the table is looked up in memory first.
              read(~block=4, ~id="a", ~value=7n),
              set(~block=5, ~id="a", ~value=2n),
              set(~block=6, ~id="b", ~value=7n),
            ],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => heldWrites.contents === 1,
        ~message="the first write to be held",
      )
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [read(~block=110, ~id="a", ~value=7n)],
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => readLog()->Array.length === 2,
        ~message="the second batch's read",
      )
      releaseWrites()

      t.expect(readLog()->(Utils.magic: array<JSON.t> => array<unknown>)).toEqual([
        ("a", Nullable.null, "7", [])->toUnknown,
        ("a", Nullable.make("2"), "7", ["b"])->toUnknown,
      ])
    },
  )

  scenario->Scenario.it(
    "sees what a rollback restored before the batch carrying it is written",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({
            items: [set(~block=50, ~id="a", ~value=1n), set(~block=60, ~id="d", ~value=1n)],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              set(~block=200, ~id="a", ~value=2n),
              set(~block=210, ~id="b", ~value=1n),
              remove(~block=220, ~id="d"),
            ],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      resetLog()

      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[
          read(~block=150, ~id="a", ~value=1n),
          read(~block=150, ~logIndex=1, ~id="b", ~value=1n),
          read(~block=150, ~logIndex=2, ~id="d", ~value=1n),
        ],
      )
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({
            items: [
              read(~block=302, ~id="a", ~value=1n),
              read(~block=302, ~logIndex=1, ~id="d", ~value=1n),
            ],
            latestFetchedBlockNumber: 302,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      t.expect(readLog()->(Utils.magic: array<JSON.t> => array<unknown>)).toEqual([
        ("a", Nullable.make("1"), "1", ["a", "d"])->toUnknown,
        ("b", Nullable.null, "1", ["a", "d"])->toUnknown,
        ("d", Nullable.make("1"), "1", ["a", "d"])->toUnknown,
        ("a", Nullable.make("1"), "1", ["a", "d"])->toUnknown,
        ("d", Nullable.make("1"), "1", ["a", "d"])->toUnknown,
      ])
    },
  )

  scenario->Scenario.it(
    "sees what later batches wrote over a row a rollback restored, not what it restored",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({
            items: [set(~block=50, ~id="a", ~value=1n), set(~block=60, ~id="b", ~value=1n)],
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              set(~block=200, ~id="a", ~value=2n),
              set(~block=200, ~logIndex=1, ~id="c", ~value=2n),
            ],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      resetLog()

      // Restores a=1 and removes c, which the refetched blocks write again.
      // Nothing read a Pool by then.
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[
          set(~block=150, ~id="a", ~value=3n),
          set(~block=150, ~logIndex=1, ~id="c", ~value=3n),
        ],
      )
      await indexer.getBatchWritePromise()
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({
            items: [
              read(~block=302, ~id="a", ~value=3n),
              read(~block=302, ~logIndex=1, ~id="c", ~value=3n),
            ],
            latestFetchedBlockNumber: 302,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      t.expect(readLog()->(Utils.magic: array<JSON.t> => array<unknown>)).toEqual([
        ("a", Nullable.make("3"), "3", ["a", "c"])->toUnknown,
        ("c", Nullable.make("3"), "3", ["a", "c"])->toUnknown,
      ])
    },
  )
})
