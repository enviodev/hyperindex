open Vitest

// Deliveries across a reorg: one saved for a block the rollback removes is
// never sent, an attempt already running finishes and is not tried again, and
// a delivery called from `indexer.onRollback` is sent after those attempts end
// and before any delivery of the replayed blocks.

let registryYaml = `
  - name: Registry
    events:
      - event: Set(string id, uint256 value)
`

let chainYaml = (~id) =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"
`

// `notifyRateLimit` is the "rateLimit" option of `notify`. `callsPerEvent`:
// the handler calls `notify` as many times as the event's value says.
let handlersWith = (~notifyRateLimit, ~callsPerEvent=false) =>
  `
import { indexer, createEffect, S } from "envio";

type State = {
  // Keys ("notify:<id>@<block>" or "rollback:<block>") whose attempts hang
  // until the test settles them, or throw until the count runs out.
  hang: string[];
  failures: Record<string, number>;
  attempts: string[];
  sent: string[];
  hung: Record<string, { resolve: () => void; reject: (error: Error) => void }>;
};
const state = () => (globalThis as unknown as { deliveryRollback: State }).deliveryRollback;

const attempt = (key: string): Promise<void> => {
  const s = state();
  s.attempts.push(key);
  if (s.hang.includes(key)) {
    s.hang = s.hang.filter((k) => k !== key);
    return new Promise((resolve, reject) => {
      s.hung[key] = {
        resolve: () => {
          s.sent.push(key);
          resolve();
        },
        reject,
      };
    });
  }
  const left = s.failures[key] ?? 0;
  if (left > 0) {
    s.failures[key] = left - 1;
    return Promise.reject(new Error(key + " failed"));
  }
  s.sent.push(key);
  return Promise.resolve();
};

const options = {
  mode: "durableDeliveryAfterCommit",
  crossChain: false,
  ordering: "unordered",
  rateLimit: false,
  timeout: { minutes: 10 },
  retry: { backoff: { initial: { seconds: 1 }, factor: 1, max: { seconds: 1 } }, giveUpAfter: "never" },
} as const;

const notify = createEffect(
  { ...options, name: "notify", rateLimit: ${notifyRateLimit}, input: { id: S.string, block: S.number, chain: S.number } },
  async ({ input }) => attempt("notify:" + input.id + "@" + input.block + (input.chain === 1 ? "" : " on " + input.chain)),
);

const notifyRollback = createEffect(
  { ...options, name: "notifyRollback", input: { toBlock: S.number, chain: S.number } },
  async ({ input }) => attempt("rollback:" + input.toBlock + (input.chain === 1 ? "" : " on " + input.chain)),
);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Pool.set({ id: event.params.id, value: event.params.value });
  const calls = ${callsPerEvent ? "Number(event.params.value)" : "1"};
  for (let call = 0; call < calls; call++) {
    context.effect(notify, { id: event.params.id, block: event.block.number, chain: context.chain.id });
  }
});

indexer.onRollback(async ({ rollback, context }) => {
  context.effect(notifyRollback, { toBlock: rollback.progressBlockAfter.number, chain: context.chain.id });
});
`

let handlers = handlersWith(~notifyRateLimit="false")

let schema = `
type Pool {
  id: ID!
  value: BigInt!
}
`

let singleChainScenario = Scenario.make(
  ~configYaml=`
name: delivery-rollback
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema,
  ~handlers,
)

// `notify` sends one delivery a second, so the later ones wait for a slot.
let rateLimitedScenario = Scenario.make(
  ~configYaml=`
name: delivery-rollback-rate-limited
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema,
  ~handlers=handlersWith(~notifyRateLimit=`{ calls: 1, per: "second" }`),
)

// `notify` is called as many times as the event's value says, one a second.
let manyCallsScenario = Scenario.make(
  ~configYaml=`
name: delivery-rollback-many-calls
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema,
  ~handlers=handlersWith(~notifyRateLimit=`{ calls: 1, per: "second" }`, ~callsPerEvent=true),
)

// No cross-chain entity, so each chain counts its own checkpoints and a reorg
// on one leaves the other alone.
let twoChainScenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: delivery-rollback-two-chains
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}${chainYaml(~id=10)}`,
  ~schema,
  ~handlers,
)

// A cross-chain entity, so both chains share one checkpoint sequence and a
// reorg on one takes both back.
let sharedTwoChainScenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: delivery-rollback-shared-two-chains
rollback_on_reorg: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}${chainYaml(~id=10)}`,
  ~schema,
  ~handlers,
)

type state = {attempts: array<string>, sent: array<string>}

let setState: (~hang: array<string>, ~failures: dict<int>) => unit = %raw(`(hang, failures) => {
  globalThis.deliveryRollback = { hang, failures, attempts: [], sent: [], hung: {} };
}`)
let readState: unit => state = %raw(`() => globalThis.deliveryRollback`)
let resolveHung: string => unit = %raw(`(key) => globalThis.deliveryRollback.hung[key].resolve()`)
let rejectHung: string => unit = %raw(`(key) => globalThis.deliveryRollback.hung[key].reject(new Error(key + " failed"))`)

// Resolves once the callbacks already queued have run, promise ones included.
let afterPendingCallbacks: unit => promise<
  unit,
> = %raw(`() => new Promise((resolve) => setImmediate(resolve))`)

let start = (~hang=[], ~failures=[]) => setState(~hang, ~failures=Dict.fromArray(failures))

external toUnknown: 'a => unknown = "%identity"

let set = (~block, ~id, ~value): ScriptedSource.itemMock => {
  event: "Registry.Set",
  blockNumber: block,
  logIndex: 0,
  params: dict{"id": id->toUnknown, "value": value->toUnknown},
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// Block 50 below the reorg threshold, blocks 200 and 210 inside it.
let indexToHead = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t) => {
  source.resolveGetHeightOrThrow(300)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      toBlock: Bounded(100),
      reply: Respond({items: [set(~block=50, ~id="a", ~value=1n)]}),
    },
  ])
  await indexer.getBatchWritePromise()
  await source.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({
        items: [set(~block=200, ~id="a", ~value=2n), set(~block=210, ~id="b", ~value=1n)],
        latestFetchedBlockNumber: 300,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
}

let statuses = async (indexer: IndexerRunner.t) =>
  (await indexer.queryDeliveries())->Array.map(row => (
    row.effect,
    row.input,
    row.isRollbackBoundary,
    row.status,
  ))

let notifyRow = (~id, ~block, status) => (
  "notify",
  `{"id":"${id}","block":${block->Int.toString},"chain":1}`,
  false,
  status,
)
let rollbackRow = (~toBlock, status) => (
  "notifyRollback",
  `{"toBlock":${toBlock->Int.toString},"chain":1}`,
  true,
  status,
)

describe("A reorg", () => {
  // https://github.com/enviodev/hyperindex/issues/1979
  // The onRollback deliveries are read apart from the others, so their effect
  // is checked apart too.
  let removedEffectErrors = []
  singleChainScenario->Scenario.it(
    "whose onRollback delivery is all an effect the code no longer creates left stops the indexer at start",
    ~sources=[{chain: 1, methods}],
    ~onError=error => removedEffectErrors->Array.push(error.msg)->ignore,
    async (~t, ~indexer, ~source) => {
      start(~failures=[("rollback:101", 1000)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(0)
      await indexer.stop()
      // As an earlier version of the code, which named the effect differently,
      // would have left it.
      await indexer.queryInternalTables(
        `UPDATE "${indexer.pgSchema}"."envio_effects" SET "effect_name" = 'oldNotifyRollback' WHERE "effect_name" = 'notifyRollback'`,
      )
      start()
      let _ = await indexer.restart()
      await Scenario.waitUntil(
        () => removedEffectErrors->Utils.Array.notEmpty,
        ~message="the start to fail",
      )
      t.expect(removedEffectErrors).toEqual([
        Some(`1 saved delivery belongs to "oldNotifyRollback", an effect this code no longer creates with mode "durableDeliveryAfterCommit", so it can't be sent. Create "oldNotifyRollback" again so it sends it, and remove the effect only once it has no saved deliveries left. To drop it instead, give "oldNotifyRollback" a function that does nothing.`),
      ])
    },
  )

  singleChainScenario->Scenario.it(
    "never sends a delivery of a removed block that was still waiting to be sent",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:b@210", 1)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((readState().attempts, await indexer->statuses)).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "rolled_back"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  singleChainScenario->Scenario.it(
    "keeps sending a delivery of a block below the reorg threshold",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:a@50", 1)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((readState().sent, await indexer->statuses)).toEqual((
        ["notify:a@200", "notify:b@210", "rollback:101", "notify:a@50"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  singleChainScenario->Scenario.it(
    "keeps sending a delivery of a block below the reorg threshold when no block inside it had events",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:a@50", 1)])
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({items: [set(~block=50, ~id="a", ~value=1n)]}),
        },
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((readState().sent, await indexer->statuses)).toEqual((
        ["rollback:101", "notify:a@50"],
        [notifyRow(~id="a", ~block=50, "succeeded"), rollbackRow(~toBlock=101, "succeeded")],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  rateLimitedScenario->Scenario.it(
    "never sends a delivery of a removed block that was waiting for a rate-limit slot",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start()
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((readState().attempts, await indexer->statuses)).toEqual((
        ["notify:a@50", "rollback:101"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "rolled_back"),
          notifyRow(~id="b", ~block=210, "rolled_back"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  rateLimitedScenario->Scenario.it(
    "counts the deliveries waiting for a rate-limit slot in envio_effect_queue until they start or a rollback removes them",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start()
      let source = source(1)
      let notifyQueue = async () =>
        (await indexer.metric("envio_effect_queue"))->Array.filterMap(
          ({value, labels}) => labels->Dict.get("effect") === Some("notify") ? Some(value) : None,
        )
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      let afterCommit = await notifyQueue()
      await indexer.advanceTime(1000)
      let afterOneWindow = await notifyQueue()
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((afterCommit, afterOneWindow, await notifyQueue(), readState().attempts)).toEqual((
        ["2"],
        ["1"],
        ["0"],
        ["notify:a@50", "notify:a@200", "rollback:101"],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  manyCallsScenario->Scenario.it(
    "takes the deliveries of the removed blocks still in storage out of envio_effect_queue",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start()
      let source = source(1)
      let notifyQueue = async () =>
        (await indexer.metric("envio_effect_queue"))->Array.filterMap(
          ({value, labels}) => labels->Dict.get("effect") === Some("notify") ? Some(value) : None,
        )
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      // More than the 5000 a lane holds, so the next commit's deliveries wait
      // in storage.
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=150, ~id="a", ~value=5002n)],
            latestFetchedBlockNumber: 160,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {
          fromBlock: 161,
          reply: Respond({
            items: [set(~block=200, ~id="a", ~value=2n), set(~block=210, ~id="b", ~value=1n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let beforeReorg = await notifyQueue()
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=160)
      await indexer.advanceTime(0)
      t.expect((beforeReorg, await notifyQueue())).toEqual((["5004"], ["5001"]))
    },
  )

  // Holds the rollback's first storage read open until the test releases it.
  let rollbackHold: ref<option<promise<unit>>> = ref(None)
  let rollbackHeld = ref(false)
  // https://github.com/enviodev/hyperindex/issues/1979
  singleChainScenario->Scenario.it(
    "never retries a delivery while a rollback is on its way, so one of a removed block is not sent",
    ~sources=[{chain: 1, methods}],
    ~mapStorage=storage => {
      ...storage,
      getRollbackTargetCheckpoint: async (~reorgChainId, ~lastKnownValidBlockNumber) => {
        switch rollbackHold.contents {
        | Some(hold) =>
          rollbackHeld := true
          await hold
        | None => ()
        }
        await storage.getRollbackTargetCheckpoint(~reorgChainId, ~lastKnownValidBlockNumber)
      },
    },
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:a@200", 1)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      let release = ref(() => ())
      rollbackHold := Some(Promise.make((resolve, _) => release := resolve))
      let reorg = Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await Scenario.waitUntil(() => rollbackHeld.contents, ~message="the rollback to start")
      // The failed attempt's backoff passes while the rollback is on its way.
      await indexer.advanceTime(1000)
      let duringRollback = readState().attempts->Array.copy
      rollbackHold := None
      release.contents()
      await reorg
      await indexer.advanceTime(5000)
      t.expect((duringRollback, readState().attempts, await indexer->statuses)).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210"],
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "rolled_back"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // The read the restart starts is held until the rollback's write landed,
  // and the run hears of that write only once the read ended.
  let rollbackLanded: ref<option<(promise<unit>, unit => unit)>> = ref(None)
  let readEnded: ref<option<(promise<unit>, unit => unit)>> = ref(None)
  singleChainScenario->Scenario.it(
    "sends a replayed block's delivery that a read from storage saw while the rollback was on its way",
    ~sources=[{chain: 1, methods}],
    ~mapStorage=storage => {
      ...storage,
      readPendingDeliveries: async (~effectId, ~chainId, ~after, ~limit) => {
        switch rollbackLanded.contents {
        | Some((landed, _)) => await landed
        | None => ()
        }
        let rows = await storage.readPendingDeliveries(~effectId, ~chainId, ~after, ~limit)
        switch readEnded.contents {
        | Some((_, resolve)) => resolve()
        | None => ()
        }
        rows
      },
      writeBatch: async (
        ~batch,
        ~rollback,
        ~checkpoints,
        ~config,
        ~updatedEffectsCache,
        ~updatedEntities,
        ~registeredAddresses,
        ~deliveries,
        ~chainMetaData,
        ~onWrite,
      ) => {
        await storage.writeBatch(
          ~batch,
          ~rollback,
          ~checkpoints,
          ~config,
          ~updatedEffectsCache,
          ~updatedEntities,
          ~registeredAddresses,
          ~deliveries,
          ~chainMetaData,
          ~onWrite,
        )
        switch (rollbackLanded.contents, readEnded.contents, rollback) {
        | (Some((_, land)), Some((ended, _)), Some(_)) =>
          rollbackLanded := None
          land()
          await ended
          await afterPendingCallbacks()
        | _ => ()
        }
      },
    },
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:b@210", 100)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      start()
      let land = ref(() => ())
      rollbackLanded := Some((Promise.make((resolve, _) => land := resolve), () => land.contents()))
      let endRead = ref(() => ())
      readEnded :=
        Some((Promise.make((resolve, _) => endRead := resolve), () => endRead.contents()))
      let resumed = await indexer.restart()
      source.resolveGetHeightOrThrow(301)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
            prevRangeLastBlock: {blockNumber: 300, blockHash: `0x300a`},
          }),
        },
      ])
      // Driven by hand: the held read keeps the run from looking idle,
      // which `Scenario.driveRollback` waits for.
      let refetched = [set(~block=150, ~id="c", ~value=1n)]
      while rollbackLanded.contents->Option.isSome {
        await Scenario.waitUntil(
          () =>
            rollbackLanded.contents->Option.isNone ||
            source.getBlockHashesCalls->Utils.Array.notEmpty ||
            source.pendingItemsQueries->Array.some(query => query.fromBlock <= 301),
          ~message="the rollback to ask the source or write",
        )
        if source.getBlockHashesCalls->Utils.Array.notEmpty {
          let requested = source.getBlockHashesCalls->Array.copy->Array.flat
          source.getBlockHashesCalls->Utils.Array.clearInPlace
          source.resolveGetBlockHashes(
            requested->Array.map((blockNumber): ScriptedSource.blockData => {
              blockNumber,
              blockHash: blockNumber <= 101
                ? `0x${blockNumber->Int.toString}`
                : `0x${blockNumber->Int.toString}a`,
              blockTimestamp: blockNumber,
            }),
          )
        }
        source.pendingItemsQueries
        ->Array.filter(query => query.fromBlock <= 301)
        ->Array.forEach(query => {
          let latest = switch query.toBlock {
          | Bounded(toBlock) => Math.Int.min(toBlock, 301)
          | Unbounded => 301
          }
          (query->ScriptedSource.control).respond({
            items: refetched->Array.filter(
              (item: ScriptedSource.itemMock) =>
                item.blockNumber >= query.fromBlock && item.blockNumber <= latest,
            ),
            latestFetchedBlockNumber: latest,
          })
        })
      }
      await resumed.waitUntilIdle()
      await resumed.advanceTime(5000)
      t.expect((readState().attempts, await resumed->statuses)).toEqual((
        ["rollback:101", "notify:c@150"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "rolled_back"),
          rollbackRow(~toBlock=101, "succeeded"),
          notifyRow(~id="c", ~block=150, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // Holds the first rollback's write until the test releases it.
  let firstRollbackWrite: ref<option<promise<unit>>> = ref(None)
  let firstRollbackWriteHeld = ref(false)
  singleChainScenario->Scenario.it(
    "sends nothing a second rollback removes while the first one's write lands",
    ~sources=[{chain: 1, methods}],
    ~mapStorage=storage => {
      ...storage,
      writeBatch: async (
        ~batch,
        ~rollback,
        ~checkpoints,
        ~config,
        ~updatedEffectsCache,
        ~updatedEntities,
        ~registeredAddresses,
        ~deliveries,
        ~chainMetaData,
        ~onWrite,
      ) => {
        switch (firstRollbackWrite.contents, rollback) {
        | (Some(hold), Some(_)) =>
          firstRollbackWrite := None
          firstRollbackWriteHeld := true
          await hold
        | _ => ()
        }
        await storage.writeBatch(
          ~batch,
          ~rollback,
          ~checkpoints,
          ~config,
          ~updatedEffectsCache,
          ~updatedEntities,
          ~registeredAddresses,
          ~deliveries,
          ~chainMetaData,
          ~onWrite,
        )
      },
    },
    async (~t, ~indexer, ~source) => {
      start()
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      let release = ref(() => ())
      firstRollbackWrite := Some(Promise.make((resolve, _) => release := resolve))
      // Answers the source as a chain whose block hashes `hashOf` gives, until
      // `isDone`. By hand: the held write keeps the run from looking idle,
      // which `Scenario.driveRollback` waits for.
      let answer = async (~hashOf, ~head, ~refetched, ~isDone, ~message) =>
        while !isDone() {
          await Scenario.waitUntil(
            () =>
              isDone() ||
              source.getBlockHashesCalls->Utils.Array.notEmpty ||
              source.pendingItemsQueries->Array.some(query => query.fromBlock <= head),
            ~message,
          )
          if source.getBlockHashesCalls->Utils.Array.notEmpty {
            let requested = source.getBlockHashesCalls->Array.copy->Array.flat
            source.getBlockHashesCalls->Utils.Array.clearInPlace
            source.resolveGetBlockHashes(
              requested->Array.map((blockNumber): ScriptedSource.blockData => {
                blockNumber,
                blockHash: `0x${blockNumber->Int.toString}${hashOf(blockNumber)}`,
                blockTimestamp: blockNumber,
              }),
            )
          }
          source.pendingItemsQueries
          ->Array.filter(query => query.fromBlock <= head)
          ->Array.forEach(query => {
            let latest = switch query.toBlock {
            | Bounded(toBlock) => Math.Int.min(toBlock, head)
            | Unbounded => head
            }
            (query->ScriptedSource.control).respond({
              items: refetched->Array.filter(
                (item: ScriptedSource.itemMock) =>
                  item.blockNumber >= query.fromBlock && item.blockNumber <= latest,
              ),
              latestFetchedBlockNumber: latest,
            })
          })
        }
      // The first reorg replays block 150, whose delivery its write saves.
      source.resolveGetHeightOrThrow(301)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
            prevRangeLastBlock: {blockNumber: 300, blockHash: `0x300a`},
          }),
        },
      ])
      await answer(
        ~hashOf=block => block <= 101 ? "" : "a",
        ~head=301,
        ~refetched=[set(~block=150, ~id="c", ~value=1n)],
        ~isDone=() => firstRollbackWriteHeld.contents,
        ~message="the first rollback's write",
      )
      // A second reorg, past block 120, is found while that write is held. It
      // rolls back to block 102, the nearest one the run kept a hash for.
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 302,
            prevRangeLastBlock: {blockNumber: 301, blockHash: `0x301b`},
          }),
        },
      ])
      await answer(
        ~hashOf=block => block <= 120 ? "" : "b",
        ~head=302,
        ~refetched=[],
        ~isDone=() => indexer.isPreparingRollback(),
        ~message="the second rollback to start",
      )
      // The second rollback waits for the held write.
      release.contents()
      await answer(
        ~hashOf=block => block <= 120 ? "" : "b",
        ~head=302,
        ~refetched=[],
        ~isDone=() =>
          !indexer.isResolvingReorg() &&
          source.getBlockHashesCalls->Utils.Array.isEmpty &&
          !(source.pendingItemsQueries->Array.some(query => query.fromBlock <= 302)),
        ~message="the second rollback",
      )
      await indexer.waitUntilIdle()
      await indexer.advanceTime(5000)
      t.expect((readState().attempts, await indexer->statuses)).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101", "rollback:102"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
          notifyRow(~id="c", ~block=150, "rolled_back"),
          rollbackRow(~toBlock=102, "succeeded"),
        ],
      ))
    },
  )

  singleChainScenario->Scenario.it(
    "lets a running attempt finish, sends onRollback's delivery after it, then the replayed blocks'",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~hang=["notify:b@210", "rollback:101"])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[set(~block=150, ~id="c", ~value=1n)],
      )
      await indexer.advanceTime(0)
      let whileRunning = readState().attempts->Array.copy
      rejectHung("notify:b@210")
      await indexer.advanceTime(0)
      let afterItFailed = readState().attempts->Array.copy
      resolveHung("rollback:101")
      await indexer.advanceTime(5000)
      t.expect((
        whileRunning,
        afterItFailed,
        readState().attempts,
        await indexer->statuses,
      )).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210"],
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101"],
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101", "notify:c@150"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "rolled_back"),
          rollbackRow(~toBlock=101, "succeeded"),
          notifyRow(~id="c", ~block=150, "succeeded"),
        ],
      ))
    },
  )

  singleChainScenario->Scenario.it(
    "whose onRollback delivery is still unsent at a restart holds the replayed blocks' deliveries in the next run",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~hang=["rollback:101"])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[set(~block=150, ~id="c", ~value=1n)],
      )
      await indexer.advanceTime(0)
      await indexer.stop()
      // Fails once more, so a replayed delivery not held back would go first.
      start(~failures=[("rollback:101", 1)])
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      await resumed.advanceTime(5000)
      t.expect((readState().attempts, await resumed->statuses)).toEqual((
        ["rollback:101", "rollback:101", "notify:c@150"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
          notifyRow(~id="c", ~block=150, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // The wait for a removed block's running attempt ends at the effect's
  // timeout: JS can't cancel the function, so its request may still land
  // after onRollback's. A function that never settles can't hold the chain.
  singleChainScenario->Scenario.it(
    "sends onRollback's delivery once a removed block's running attempt outlasts its timeout, while that attempt may still finish",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~hang=["notify:b@210"])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(0)
      let sentBeforeTimeout = readState().sent->Array.copy
      await indexer.advanceTime(10 * 60 * 1000)
      let sentAfterTimeout = readState().sent->Array.copy
      resolveHung("notify:b@210")
      await indexer.advanceTime(0)
      t.expect((
        sentBeforeTimeout,
        sentAfterTimeout,
        readState().sent,
        await indexer->statuses,
      )).toEqual((
        ["notify:a@50", "notify:a@200"],
        ["notify:a@50", "notify:a@200", "rollback:101"],
        ["notify:a@50", "notify:a@200", "rollback:101", "notify:b@210"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "rolled_back"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // A process killed between finding a reorg and writing its rollback leaves
  // the removed blocks' deliveries in place. The next run sends them, and
  // onRollback's delivery follows them once it finds the reorg again.
  let rollbackHeld = ref(false)
  let runs = ref(0)
  singleChainScenario->Scenario.it(
    "cut short by a crash is found again after the restart, and onRollback's delivery follows the removed blocks'",
    ~sources=[{chain: 1, methods}],
    ~mapStorage=storage => {
      runs := runs.contents + 1
      let run = runs.contents
      {
        ...storage,
        getRollbackTargetCheckpoint: (~reorgChainId, ~lastKnownValidBlockNumber) =>
          if run === 1 {
            rollbackHeld := true
            Promise.make((_, _) => ())
          } else {
            storage.getRollbackTargetCheckpoint(~reorgChainId, ~lastKnownValidBlockNumber)
          },
      }
    },
    async (~t, ~indexer, ~source) => {
      start(~hang=["notify:a@200", "notify:b@210"])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      let _: promise<unit> = Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await Scenario.waitUntil(() => rollbackHeld.contents, ~message="the rollback to start")
      indexer.crash()
      start()
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      let attemptsBeforeReorgFound = readState().attempts->Array.copy
      await Scenario.reorgAbove(
        ~indexer=resumed,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[set(~block=150, ~id="c", ~value=1n)],
      )
      await resumed.advanceTime(0)
      t.expect((attemptsBeforeReorgFound, readState().attempts, await resumed->statuses)).toEqual((
        ["notify:a@200", "notify:b@210"],
        ["notify:a@200", "notify:b@210", "rollback:101", "notify:c@150"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
          notifyRow(~id="c", ~block=150, "succeeded"),
        ],
      ))
    },
  )

  singleChainScenario->Scenario.it(
    "records a removed block's delivery as sent when its running attempt succeeds",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~hang=["notify:b@210"])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)
      await indexer.advanceTime(0)
      resolveHung("notify:b@210")
      await indexer.advanceTime(0)
      t.expect((readState().sent, await indexer->statuses)).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:101"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=101, "succeeded"),
        ],
      ))
    },
  )

  singleChainScenario->Scenario.it(
    "deeper than one whose onRollback delivery is unsent sends both, in order",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("rollback:200", 1)])
      let source = source(1)
      await indexToHead(~indexer, ~source)
      await indexer.advanceTime(0)
      // Keeps block 200: onRollback is told the chain now ends there.
      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=205)
      await indexer.advanceTime(0)
      await Scenario.reorgAbove(~indexer, ~source, ~head=301, ~validUpTo=101)
      await indexer.advanceTime(5000)
      t.expect((readState().sent, await indexer->statuses)).toEqual((
        ["notify:a@50", "notify:a@200", "notify:b@210", "rollback:200", "rollback:102"],
        [
          notifyRow(~id="a", ~block=50, "succeeded"),
          notifyRow(~id="a", ~block=200, "succeeded"),
          notifyRow(~id="b", ~block=210, "succeeded"),
          rollbackRow(~toBlock=200, "succeeded"),
          rollbackRow(~toBlock=102, "succeeded"),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // With a checkpoint counter per chain, a rollback removes the reorg chain's
  // rows alone, so only that chain waits for its write.
  // https://github.com/enviodev/hyperindex/issues/1979
  // Under one shared checkpoint sequence the rollback takes the sibling back
  // too, so its rows wait for the write as well.
  sharedTwoChainScenario->Scenario.it(
    "of one chain holds a sibling's retry under a shared checkpoint sequence until the rollback is written",
    ~sources=[{chain: 1, methods}, {chain: 10, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:x@102 on 10", 1)])
      let source1 = source(1)
      let source10 = source(10)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=source1),
        Scenario.enterReorgThreshold(~indexer, ~source=source10),
      ))
      await source1.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=102, ~id="a", ~value=1n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await source10.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=102, ~id="x", ~value=1n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      // Chain 10's delivery failed and backs off for a second. Chain 1 reorgs
      // back to block 100, and its rollback waits for a batch to carry it.
      source10.dropPendingCalls()
      let reorgsBefore = source1.reorgCallCount()
      await source1.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 102, blockHash: "0x102a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source1.reorgCallCount() > reorgsBefore,
        ~message="the rollback's depth search to start",
      )
      await indexer.getRollbackReadyPromise()
      await indexer.advanceTime(1000)
      t.expect(readState().attempts).toEqual(["notify:a@102", "notify:x@102 on 10"])
    },
  )

  twoChainScenario->Scenario.it(
    "of one chain leaves a sibling's retry flowing while the rollback waits for its write",
    ~sources=[{chain: 1, methods}, {chain: 10, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notify:x@101 on 10", 1)])
      let source1 = source(1)
      let source10 = source(10)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=source1),
        Scenario.enterReorgThreshold(~indexer, ~source=source10),
      ))
      await source1.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=102, ~id="a", ~value=1n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await source10.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=101, ~id="x", ~value=1n)],
            latestFetchedBlockNumber: 101,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      // Chain 10's delivery failed and backs off for a second. Chain 1 reorgs
      // back to block 100, and its rollback waits for a batch to carry it.
      source10.dropPendingCalls()
      let reorgsBefore = source1.reorgCallCount()
      await source1.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 102, blockHash: "0x102a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source1.reorgCallCount() > reorgsBefore,
        ~message="the rollback's depth search to start",
      )
      await indexer.getRollbackReadyPromise()
      await indexer.advanceTime(1000)
      t.expect(readState().sent).toEqual(["notify:a@102", "notify:x@101 on 10"])
    },
  )

  twoChainScenario->Scenario.it(
    "of one chain leaves a sibling's deliveries flowing",
    ~sources=[{chain: 1, methods}, {chain: 10, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      start(~hang=["rollback:100"])
      let source1 = source(1)
      let source10 = source(10)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=source1),
        Scenario.enterReorgThreshold(~indexer, ~source=source10),
      ))
      await source1.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=102, ~id="a", ~value=1n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await source10.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({items: [], latestFetchedBlockNumber: 101}),
        },
      ])
      await indexer.getBatchWritePromise()
      // Chain 1 reorgs back to block 100 and its onRollback delivery hangs.
      source10.dropPendingCalls()
      let reorgsBefore = source1.reorgCallCount()
      await source1.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 102, blockHash: "0x102a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source1.reorgCallCount() > reorgsBefore,
        ~message="the rollback's depth search to start",
      )
      // Block 102 was the only one hashed, so the depth search falls back to
      // the threshold's lower edge without a lookup.
      await indexer.getRollbackReadyPromise()
      await source10.expectItemsQueries([
        {
          coversBlock: 102,
          reply: Respond({
            items: [set(~block=102, ~id="x", ~value=1n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect((readState().attempts, readState().sent)).toEqual((
        ["notify:a@102", "rollback:100", "notify:x@102 on 10"],
        ["notify:a@102", "notify:x@102 on 10"],
      ))
    },
  )
})
