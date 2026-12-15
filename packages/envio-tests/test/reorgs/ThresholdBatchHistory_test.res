open Vitest

// Whether a batch's rows get history is decided when the batch is created, from
// the chain states it was created against, and is carried on the batch: the
// checkpoints it writes follow it. Re-deriving the same decision at write time
// reads a threshold flag that may have flipped since, so a batch created below
// the reorg threshold and flushed after the indexer entered it writes entity
// history rows anchored on checkpoints its own decision keeps out of the
// database.

let scenario = Scenario.make(
  ~configYaml=`
name: threshold-batch-history
rollback_on_reorg: true
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type SimpleEntity {
  id: ID!
  value: String!
}
`,
)

type simpleEntity = {id: string, value: string}
type simpleEntityOps = {set: simpleEntity => unit}
type handlerContext = {@as("SimpleEntity") simpleEntity: simpleEntityOps}

let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let setEntity = (~block, ~value, ~onHandled=() => ()): MockSource.itemMock => {
  blockNumber: block,
  logIndex: 0,
  handler: async args => {
    (args->contextOf).simpleEntity.set({id: "1", value})
    onHandled()
  },
}

let showKeep = keeps => keeps ? "keep" : "skip"

let showPolicy = (history: array<Runtime.chainHistory>) =>
  history
  ->Array.map(({chainId, shouldSaveHistory}) =>
    `${chainId->ChainId.toString}:${shouldSaveHistory->showKeep}`
  )
  ->Array.join(",")

// The stall is driven from the test body but installed by `onStorageCall`, which
// is an argument to the test rather than part of its body, so the handles live
// out here, where both can reach them.
let stallWriteBatch: ref<option<promise<unit>>> = ref(None)
let writes: array<string> = []

// The threshold metric is read asynchronously, so it can't be polled through
// `Scenario.waitUntil`, whose predicate is synchronous.
let waitForThreshold = async (indexer: IndexerRunner.t) => {
  let entered = ref(false)
  let attempts = ref(0)
  while !entered.contents && attempts.contents < 1000 {
    attempts := attempts.contents + 1
    entered :=
      (await indexer.metric("envio_reorg_threshold"))->Array.some(metric => metric.value === "1")
    if !entered.contents {
      await Utils.delay(1)
    }
  }
  if !entered.contents {
    JsError.throwWithMessage("Timed out waiting for the indexer to enter the reorg threshold")
  }
}

describe("A batch keeps the history decision it was created with", () => {
  scenario->Scenario.it(
    "Writes a below-threshold batch's entity rows on the batch's own decision, not the live threshold",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~reorgThresholdReadyTolerance=0,
    ~onStorageCall=async call => {
      if call.operation === WriteBatch && call.phase === Before {
        writes
        ->Array.push(
          `${call.history->showPolicy}/${call.changeSetKeepsHistory
            ->Array.map(showKeep)
            ->Array.join(",")}`,
        )
        ->ignore
        switch stallWriteBatch.contents {
        | Some(gate) => await gate
        | None => ()
        }
      }
      None
    },
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      // max_reorg_depth holds the chain one block below its 199-block window
      // under the head of 300, so everything up to block 100 is fetched and
      // processed below the threshold.
      await Scenario.resolveInitialHeight(~source=sourceMock, ~head=300)

      // Stall the first write so the batches behind it stay queued.
      let resolveStall = ref(() => ())
      stallWriteBatch := Some(Promise.make((resolve, _reject) => resolveStall := (() => resolve())))
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({
            items: [setEntity(~block=10, ~value="first")],
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => writes->Utils.Array.notEmpty,
        ~message="the first batch's write to start",
      )

      // Queued behind the stalled write, and still created below the threshold.
      let queuedProcessed = ref(false)
      await sourceMock.expectItemsQueries([
        {
          coversBlock: 11,
          reply: Respond({
            items: [
              setEntity(~block=50, ~value="queued", ~onHandled=() => queuedProcessed := true),
            ],
            latestFetchedBlockNumber: 50,
          }),
        },
      ])
      await Scenario.waitUntil(
        () => queuedProcessed.contents,
        ~message="the queued batch's handler to run",
      )

      // Reaching the pre-threshold head is what makes the indexer enter the
      // threshold, while the batches below it are still unwritten.
      await sourceMock.expectItemsQueries([
        {fromBlock: 51, toBlock: Bounded(68), reply: Respond({items: []})},
        {fromBlock: 69, toBlock: Bounded(86), reply: Respond({items: []})},
        {fromBlock: 87, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await waitForThreshold(indexer)

      // Created inside the threshold, so it keeps history, and queued behind
      // the below-threshold batch: a write never mixes the two decisions.
      let insideProcessed = ref(false)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 101,
          toBlock: Bounded(133),
          reply: Respond({
            items: [
              setEntity(~block=120, ~value="inside", ~onHandled=() => insideProcessed := true),
            ],
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await Scenario.waitUntil(
        () => insideProcessed.contents,
        ~message="the batch created inside the threshold to run its handler",
      )

      stallWriteBatch := None
      resolveStall.contents()
      await indexer.getBatchWritePromise()

      t.expect(
        writes->Array.join(" | "),
        ~message="A batch that keeps no checkpoints writes no entity history either, whatever the threshold has since become, and shares no write with one that keeps them",
      ).toEqual("1337:skip/skip | 1337:skip/skip | 1337:keep/keep")
    },
  )
})
