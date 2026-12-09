open Vitest

// What `getBatchWritePromise` waits for: a batch the test's step started, not
// one already running when the test calls it. A batch fetches its successor's
// range before its handlers run, so a test can answer that query while the
// batch is still running.
let scenario = Scenario.make(
  ~configYaml=`
name: batch-write-wait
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
type Seen {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ event, context }) => {
  const id = String(event.block.number);
  await context.Seen.get(id);
  if (!context.isPreload && event.block.number === 10) {
    await (globalThis as any).holdFirstBatch();
  }
  context.Seen.set({ id });
});
`,
)

// Holds the handler on `gate`, and resolves once the handler is held.
let holdFirstBatchOn: MockSource.Gate.t => promise<unit> = %raw(`gate =>
  new Promise(held => {
    globalThis.holdFirstBatch = () => {
      held();
      return gate.wait();
    };
  })`)

// Every entity read answers this much later than it would, the way a loaded
// runner's database does, so the next batch is still loading after the one
// before it is written.
let slowReads: Persistence.storage => Persistence.storage = %raw(`storage =>
  new Proxy(storage, {
    get: (target, key) => {
      const value = target[key];
      if (key !== "loadOrThrow") return typeof value === "function" ? value.bind(target) : value;
      return (...args) => new Promise(resolve => setTimeout(resolve, 25)).then(() => value.apply(target, args));
    },
  })`)

type seen = {id: string}

describe("getBatchWritePromise", () => {
  // https://github.com/enviodev/hyperindex/actions/runs/48309795685/job/148325129939
  scenario->Scenario.it(
    "waits for the batch a step starts, not the batch already running",
    ~sources=[{chain: 1337}],
    ~mapStorage=slowReads,
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      let firstBatch = MockSource.Gate.make()
      let firstBatchHeld = holdFirstBatchOn(firstBatch)
      mock.resolveGetHeightOrThrow(1000)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 10, logIndex: 0}],
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await firstBatchHeld
      // Answered while the first batch's handler is held.
      await mock.expectItemsQueries([
        {
          fromBlock: 11,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 20, logIndex: 0}],
            latestFetchedBlockNumber: 20,
          }),
        },
      ])
      let written = indexer.getBatchWritePromise()
      firstBatch.release()
      await written
      t.expect(
        (await indexer.query("Seen"): array<seen>)->Array.toSorted(
          (a, b) => String.compare(a.id, b.id),
        ),
      ).toEqual([{id: "10"}, {id: "20"}])
    },
  )
})
