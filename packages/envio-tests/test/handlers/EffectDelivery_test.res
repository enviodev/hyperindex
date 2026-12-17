open Vitest

// An effect with mode "durableDeliveryAfterCommit": the handler's call is saved
// with the block's entities and the function runs once that commit landed,
// retried until it succeeds or gives up. A case reads what a user's indexer
// would show: what the function was called with, the `envio_deliveries` rows,
// the logs and whether the indexer exited.

let handlers = `
import { indexer, createEffect, S } from "envio";

type State = {
  // Inputs, as "effect:pool", whose attempts throw; each listed step is used
  // once, "always" never runs out.
  failures: Record<string, number | "always">;
  // Inputs whose next attempt never settles.
  hangs: string[];
  attempts: string[];
  sent: string[];
  // Written by the storage wrapper, so a send shows whether it came after.
  timeline: string[];
  handlerSaw: string[];
  alsoCall: string[];
  readCallsDelivery: boolean;
  // The handler changes the input it passed once the call returned.
  mutateInput: boolean;
  // The handler creates a delivery effect itself and calls it.
  createLate: boolean;
};
const state = () => (globalThis as unknown as { effectDelivery: State }).effectDelivery;

const send = async (name: string, input: { pool: string; amount: bigint }, chainId: number) => {
  const s = state();
  const key = name + ":" + input.pool;
  s.attempts.push(key);
  if (s.hangs.includes(key)) {
    s.hangs = s.hangs.filter((hang) => hang !== key);
    return new Promise<void>(() => {});
  }
  const left = s.failures[key];
  if (left === "always" || (typeof left === "number" && left > 0)) {
    if (typeof left === "number") s.failures[key] = left - 1;
    throw new Error(key + " failed on attempt " + s.attempts.filter((attempted) => attempted === key).length);
  }
  s.sent.push(key + " amount " + input.amount + " on chain " + chainId);
  s.timeline.push("sent " + key);
};

// A function, so each effect gets an input definition of its own:
// createEffect converts the definition object in place.
const deliveryOptions = () => ({
  mode: "durableDeliveryAfterCommit",
  input: { pool: S.string, amount: S.bigint },
  crossChain: false,
  ordering: "unordered",
  rateLimit: false,
  timeout: { seconds: 10 },
} as const);

const backoff = { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } };

const notifySwap = createEffect(
  { ...deliveryOptions(), name: "notifySwap", retry: { backoff, giveUpAfter: "never" } },
  async ({ input, context }) => send("notifySwap", input, context.chain.id),
);

const notifyOther = createEffect(
  { ...deliveryOptions(), name: "notifyOther", retry: { backoff, giveUpAfter: "never" } },
  async ({ input, context }) => send("notifyOther", input, context.chain.id),
);

const notifyBounded = createEffect(
  { ...deliveryOptions(), name: "notifyBounded", retry: { backoff, giveUpAfter: { minutes: 5 } } },
  async ({ input, context }) => send("notifyBounded", input, context.chain.id),
);

const getPrice = createEffect(
  {
    name: "getPrice",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: { backoff, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" },
  },
  async ({ input, context }) => {
    try {
      await context.effect(notifySwap, { pool: input, amount: 0n });
      return "called";
    } catch (error) {
      return (error as Error).message;
    }
  },
);

const legacy = createEffect(
  { name: "legacy", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => input,
);

const notifyLimited = createEffect(
  {
    ...deliveryOptions(),
    name: "notifyLimited",
    rateLimit: { calls: 1, per: "second" },
    timeout: { seconds: 2 },
    retry: { backoff, giveUpAfter: "never" },
  },
  async ({ input, context }) => send("notifyLimited", input, context.chain.id),
);

// One slot a minute: a retry due within the deadline waits for the next
// window past it.
const notifyBoundedLimited = createEffect(
  {
    ...deliveryOptions(),
    name: "notifyBoundedLimited",
    rateLimit: { calls: 1, per: "minute" },
    retry: { backoff, giveUpAfter: { seconds: 30 } },
  },
  async ({ input, context }) => send("notifyBoundedLimited", input, context.chain.id),
);

const deliveries = { notifySwap, notifyOther, notifyBounded, notifyLimited, notifyBoundedLimited };

let notifyLate: typeof notifySwap | undefined;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const s = state();
  const pool = "p" + event.block.number;
  const amount = BigInt(event.block.number);
  const input = { pool, amount };
  const call = context.effect(notifySwap, input);
  if (s.mutateInput) input.amount = 0n;
  const settled = await Promise.race([call.then((value) => "resolved with " + value), new Promise<string>((resolve) => setImmediate(() => resolve("pending")))]);
  if (!context.isPreload) s.handlerSaw.push(settled);
  for (const name of s.alsoCall) {
    context.effect(deliveries[name as keyof typeof deliveries], { pool, amount });
  }
  if (s.createLate) {
    notifyLate ??= createEffect(
      { ...deliveryOptions(), name: "notifyLate", retry: { backoff, giveUpAfter: "never" } },
      async ({ input, context }) => send("notifyLate", input, context.chain.id),
    );
    try {
      context.effect(notifyLate, { pool, amount });
      if (!context.isPreload) s.handlerSaw.push("called notifyLate");
    } catch (error) {
      if (!context.isPreload) s.handlerSaw.push((error as Error).message);
    }
  }
  if (s.readCallsDelivery) {
    context.Result.set({ id: pool, value: await context.effect(getPrice, pool) });
  }
  await context.effect(legacy, pool);
});
`

let configYaml = (~endBlock="") =>
  `
name: effect-delivery
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1${endBlock}
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`

let schema = `
type Result {
  id: ID!
  value: String!
}
`

let scenario = Scenario.make(~configYaml=configYaml(), ~schema, ~handlers)

let endingScenario = Scenario.make(
  ~configYaml=configYaml(~endBlock="\n    end_block: 10"),
  ~schema,
  ~handlers,
)

type state = {
  attempts: array<string>,
  sent: array<string>,
  timeline: array<string>,
  handlerSaw: array<string>,
}

let setState: (
  ~failures: dict<JSON.t>,
  ~hangs: array<string>,
  ~alsoCall: array<string>,
  ~readCallsDelivery: bool,
  ~mutateInput: bool,
  ~createLate: bool,
) => unit = %raw(`(failures, hangs, alsoCall, readCallsDelivery, mutateInput, createLate) => {
  globalThis.effectDelivery = { failures, hangs, attempts: [], sent: [], timeline: [], handlerSaw: [], alsoCall, readCallsDelivery, mutateInput, createLate };
}`)
let readState: unit => state = %raw(`() => globalThis.effectDelivery`)
let noteTimeline: string => unit = %raw(`(line) => globalThis.effectDelivery.timeline.push(line)`)
// Resolves once the callbacks already queued have run, promise ones included.
let afterPendingCallbacks: unit => promise<
  unit,
> = %raw(`() => new Promise((resolve) => setImmediate(resolve))`)

let start = (
  ~failures=[],
  ~hangs=[],
  ~alsoCall=[],
  ~readCallsDelivery=false,
  ~mutateInput=false,
  ~createLate=false,
) =>
  setState(
    ~failures=Dict.fromArray(failures),
    ~hangs,
    ~alsoCall,
    ~readCallsDelivery,
    ~mutateInput,
    ~createLate,
  )
let times = count => JSON.Encode.int(count)
let always = JSON.Encode.string("always")

// Notes each commit in the timeline, so a send shows it came after.
let noteCommits = (storage: Persistence.storage) => {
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
    if deliveries->Utils.Array.notEmpty {
      noteTimeline(`committed ${deliveries->Array.length->Int.toString} deliveries`)
    }
  },
}

let transfers = blocks =>
  blocks->Array.map((blockNumber): ScriptedSource.itemMock => {
    event: "Token.Transfer",
    blockNumber,
    logIndex: 0,
  })

// The effect's `envio_effect_queue` samples.
let effectQueue = async (indexer: IndexerRunner.t, effect) =>
  (await indexer.metric("envio_effect_queue"))->Array.filterMap(({value, labels}) =>
    labels->Dict.get("effect") === Some(effect) ? Some(value) : None
  )

let deliver = async (source: ScriptedSource.t, ~blocks, ~latest=100) => {
  source.resolveGetHeightOrThrow(latest)
  await source.expectItemsQueries([
    {reply: Respond({items: transfers(blocks), latestFetchedBlockNumber: latest})},
  ])
}

let row = (
  ~checkpointId,
  ~index=0,
  ~effect="notifySwap",
  ~pool,
  ~status,
  ~attemptCount,
  ~firstAttemptedAt=?,
  ~lastAttemptedAt=?,
  ~finishedAt=?,
  ~lastError=?,
): IndexerRunner.deliveryRow => {
  chainId: 1,
  checkpointId,
  index,
  effect,
  isRollbackBoundary: false,
  input: `{"pool":"${pool}","amount":"${pool->String.slice(~start=1)}"}`,
  status,
  attemptCount,
  firstAttemptedAt,
  lastAttemptedAt,
  finishedAt,
  lastError,
}

let warnings = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg"), line->Dict.get("effect")) {
    | (Some(String("warn")), Some(String(msg)), Some(String(effect))) =>
      Some((effect, msg, line->Dict.get("attempt")))
    | _ => None
    }
  )

let retryWarning = `failed and is being retried. Indexing continues, and the delivery stays saved until it is sent.`

describe("A delivery", () => {
  scenario->Scenario.it(
    "is sent once, after the commit that saved it, with its input and chain",
    ~sources=[{chain: 1}],
    ~mapStorage=noteCommits,
    async (~t, ~indexer, ~source) => {
      start()
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let state = readState()
      t.expect((
        state.timeline,
        state.sent,
        state.attempts,
        state.handlerSaw,
        await indexer.queryDeliveries(),
        await indexer.queryEffects(),
      )).toEqual((
        ["committed 1 deliveries", "sent notifySwap:p5"],
        ["notifySwap:p5 amount 5 on chain 1"],
        // The preload run's call sent nothing.
        ["notifySwap:p5"],
        ["resolved with undefined"],
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=0.,
          ),
        ],
        [
          ("getPrice", "readWithSpeculativeInput"),
          ("legacy", "readWithSpeculativeInput"),
          ("notifyBounded", "durableDeliveryAfterCommit"),
          ("notifyBoundedLimited", "durableDeliveryAfterCommit"),
          ("notifyLimited", "durableDeliveryAfterCommit"),
          ("notifyOther", "durableDeliveryAfterCommit"),
          ("notifySwap", "durableDeliveryAfterCommit"),
        ],
      ))
    },
  )

  scenario->Scenario.it(
    "that fails is retried with the backoff, with one warning",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", times(2))])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      // A commit during the backoff starts what it saved, not the waiting one.
      await indexer.advanceTime(500)
      await deliver(source(1), ~blocks=[106], ~latest=200)
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(499)
      let beforeFirstRetry = readState().attempts->Array.copy
      await indexer.advanceTime(1)
      await indexer.advanceTime(2000)
      t.expect((
        beforeFirstRetry,
        readState().attempts,
        readState().sent,
        await indexer.queryDeliveries(),
        indexer->warnings,
      )).toEqual((
        ["notifySwap:p5", "notifySwap:p106"],
        ["notifySwap:p5", "notifySwap:p106", "notifySwap:p5", "notifySwap:p5"],
        ["notifySwap:p106 amount 106 on chain 1", "notifySwap:p5 amount 5 on chain 1"],
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=3,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=3000.,
            ~finishedAt=3000.,
            ~lastError="notifySwap:p5 failed on attempt 2",
          ),
          row(
            ~checkpointId=3,
            ~pool="p106",
            ~status="succeeded",
            ~attemptCount=1,
            ~firstAttemptedAt=500.,
            ~lastAttemptedAt=500.,
            ~finishedAt=500.,
          ),
        ],
        [("notifySwap", `Effect "notifySwap" ${retryWarning}`, Some(JSON.Encode.int(1)))],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // A slow or unreachable database holds the outcomes of later attempts
  // until the write before them ends; the row then shows the latest attempt.
  let releaseFirstRecord = ref(() => ())
  scenario->Scenario.it(
    "keeps its latest attempt, and when it ended, when one write records several of its outcomes late",
    ~sources=[{chain: 1}],
    ~mapStorage=storage => {
      let isFirst = ref(true)
      {
        ...storage,
        recordDeliveryOutcomes: async (~succeeded, ~failed, ~givenUp) => {
          if isFirst.contents {
            isFirst := false
            await Promise.make((resolve, _) => releaseFirstRecord := (() => resolve()))
          }
          await storage.recordDeliveryOutcomes(~succeeded, ~failed, ~givenUp)
        },
      }
    },
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", times(2))])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(3000)
      // Recorded two seconds after the attempt that finished it ended.
      await indexer.advanceTime(2000)
      releaseFirstRecord.contents()
      await indexer.advanceTime(0)
      t.expect((readState().attempts, await indexer.queryDeliveries())).toEqual((
        ["notifySwap:p5", "notifySwap:p5", "notifySwap:p5"],
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=3,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=3000.,
            ~finishedAt=3000.,
            ~lastError="notifySwap:p5 failed on attempt 2",
          ),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // The retry that falls due past the deadline gives up without its attempt.
  scenario->Scenario.it(
    "is given up once \"retry.giveUpAfter\" passed since its first attempt, and the next is still sent",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifyBounded:p5", always)], ~alsoCall=["notifyBounded"])
      await deliver(source(1), ~blocks=[5, 6])
      await indexer.getBatchWritePromise()
      // Attempts at 0, 1, 3, 7, 15, 31, 63, 123, 183 and 243 seconds. The
      // retry due at 303 seconds is past the 5 minutes.
      await indexer.advanceTime(302_999)
      let beforeGivingUp = await indexer.queryDeliveries()
      await indexer.advanceTime(1)
      await indexer.advanceTime(120_000)
      t.expect((
        beforeGivingUp->Array.map(row => (row.effect, row.input, row.status)),
        await indexer.queryDeliveries(),
        readState().sent->Array.toSorted(String.compare),
        indexer
        ->warnings
        ->Array.filter(((_, msg, _)) => msg->String.includes("gave up")),
      )).toEqual((
        [
          ("notifySwap", `{"pool":"p5","amount":"5"}`, "succeeded"),
          ("notifyBounded", `{"pool":"p5","amount":"5"}`, "pending"),
          ("notifySwap", `{"pool":"p6","amount":"6"}`, "succeeded"),
          ("notifyBounded", `{"pool":"p6","amount":"6"}`, "succeeded"),
        ],
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=0.,
          ),
          row(
            ~checkpointId=1,
            ~index=1,
            ~effect="notifyBounded",
            ~pool="p5",
            ~status="given_up",
            ~attemptCount=10,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=243_000.,
            ~finishedAt=303_000.,
            ~lastError="notifyBounded:p5 failed on attempt 10",
          ),
          row(
            ~checkpointId=2,
            ~pool="p6",
            ~status="succeeded",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=0.,
          ),
          row(
            ~checkpointId=2,
            ~index=1,
            ~effect="notifyBounded",
            ~pool="p6",
            ~status="succeeded",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=0.,
          ),
        ],
        [
          "notifySwap:p5 amount 5 on chain 1",
          "notifyBounded:p6 amount 6 on chain 1",
          "notifySwap:p6 amount 6 on chain 1",
        ]->Array.toSorted(String.compare),
        [
          (
            "notifyBounded",
            `Effect "notifyBounded" gave up on a delivery: "retry.giveUpAfter" of 5 minutes passed since its first attempt. It is not sent again. Its input and last error stay in the table "envio_deliveries" with status "given_up".`,
            None,
          ),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // Its retry fell due within the deadline, then waited for a rate-limit slot.
  scenario->Scenario.it(
    "is given up without an attempt when it waited for a rate-limit slot past \"retry.giveUpAfter\"",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifyBoundedLimited:p5", always)], ~alsoCall=["notifyBoundedLimited"])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(120_000)
      t.expect((
        readState().attempts->Array.filter(key => key->String.startsWith("notifyBoundedLimited")),
        (await indexer.queryDeliveries())->Array.filter(
          row => row.effect === "notifyBoundedLimited",
        ),
      )).toEqual((
        ["notifyBoundedLimited:p5"],
        [
          row(
            ~checkpointId=1,
            ~index=1,
            ~effect="notifyBoundedLimited",
            ~pool="p5",
            ~status="given_up",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=60_000.,
            ~lastError="notifyBoundedLimited:p5 failed on attempt 1",
          ),
        ],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "past \"retry.giveUpAfter\" at a restart is given up without an attempt",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifyBounded:p5", always)], ~alsoCall=["notifyBounded"])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      // The tenth attempt, at 243 seconds, retries at 303.
      await indexer.advanceTime(302_000)
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      t.expect((
        readState().attempts
        ->Array.filter(key => key->String.startsWith("notifyBounded"))
        ->Array.length,
        (await resumed.queryDeliveries())->Array.filter(row => row.effect === "notifyBounded"),
      )).toEqual((
        10,
        [
          row(
            ~checkpointId=1,
            ~index=1,
            ~effect="notifyBounded",
            ~pool="p5",
            ~status="given_up",
            ~attemptCount=10,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=243_000.,
            ~finishedAt=302_000.,
            ~lastError="notifyBounded:p5 failed on attempt 10",
          ),
        ],
      ))
    },
  )

  scenario->Scenario.it(
    "still pending at a restart is sent by the next run, counting attempts on",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", times(1))])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let beforeRestart = await indexer.queryDeliveries()
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      t.expect((beforeRestart, await resumed.queryDeliveries(), readState().attempts)).toEqual((
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="pending",
            ~attemptCount=1,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~lastError="notifySwap:p5 failed on attempt 1",
          ),
        ],
        [
          row(
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=2,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=0.,
            ~finishedAt=0.,
            ~lastError="notifySwap:p5 failed on attempt 1",
          ),
        ],
        ["notifySwap:p5", "notifySwap:p5"],
      ))
    },
  )

  // More than the 5000 a run holds per effect and chain at a time.
  scenario->Scenario.it(
    "still pending at a restart is sent by the next run however many there are",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: Array.fromInitializer(
              ~length=5001,
              logIndex => {
                ScriptedSource.event: "Token.Transfer",
                blockNumber: 5,
                logIndex,
              },
            ),
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      start()
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      let deliveries = await resumed.queryDeliveries()
      t.expect((
        readState().sent->Array.length,
        deliveries->Array.length,
        deliveries->Array.every(row => row.status === "succeeded"),
      )).toEqual((5001, 5001, true))
    },
  )

  // A saved batch's deliveries are already in memory, so the run keeps them
  // past the 5000 it reads from storage at a time, once: a later commit
  // waits in storage until the lane runs low.
  scenario->Scenario.it(
    "saved beyond 5000 at once are all attempted right after the commit",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: Array.fromInitializer(
              ~length=5001,
              logIndex => {
                ScriptedSource.event: "Token.Transfer",
                blockNumber: 5,
                logIndex,
              },
            ),
            latestFetchedBlockNumber: 5,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let attemptedAfterFirstCommit = readState().attempts->Array.length
      // Over the window now: the next commit's delivery waits in storage.
      await deliver(source, ~blocks=[6])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect((
        attemptedAfterFirstCommit,
        readState().attempts->Array.filter(attempt => attempt === "notifySwap:p6"),
      )).toEqual((5001, []))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  // A read from storage can see a commit before the run is told of it.
  let commitLanded = ref(None)
  let readEnded = ref(None)
  let beforeNotified = ref(async () => ())
  scenario->Scenario.it(
    "is attempted once when a read from storage sees its commit before the run is told of it",
    ~sources=[{chain: 1}],
    ~mapStorage=storage => {
      ...storage,
      readPendingDeliveries: async (~effectId, ~chainId, ~after, ~limit) => {
        switch commitLanded.contents {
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
        switch (commitLanded.contents, readEnded.contents) {
        | (Some((_, land)), Some((ended, _))) if deliveries->Utils.Array.notEmpty =>
          commitLanded := None
          land()
          await ended
          await afterPendingCallbacks()
          await beforeNotified.contents()
        | _ => ()
        }
      },
    },
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      start()
      // The restart's first read waits until block 106's commit has landed,
      // and the run hears of that commit only once the read ended.
      let land = ref(() => ())
      commitLanded := Some((Promise.make((resolve, _) => land := resolve), () => land.contents()))
      let endRead = ref(() => ())
      readEnded :=
        Some((Promise.make((resolve, _) => endRead := resolve), () => endRead.contents()))
      let resumed = await indexer.restart()
      let queueBeforeNotified = ref([])
      beforeNotified :=
        (async () => queueBeforeNotified := (await resumed->effectQueue("notifySwap")))
      await deliver(source(1), ~blocks=[106], ~latest=200)
      await resumed.getBatchWritePromise()
      await resumed.advanceTime(0)
      t.expect((
        readState().attempts->Array.toSorted(String.compare),
        queueBeforeNotified.contents,
        await resumed->effectQueue("notifySwap"),
      )).toEqual((["notifySwap:p106", "notifySwap:p5"], ["0"], ["0"]))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "counts in envio_effect_queue while it waits, backing off after a failure or still in storage",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: Array.fromInitializer(
              ~length=5001,
              logIndex => {
                ScriptedSource.event: "Token.Transfer",
                blockNumber: 5,
                logIndex,
              },
            ),
            latestFetchedBlockNumber: 5,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      // Over the window now: the next commit's delivery waits in storage.
      await deliver(source, ~blocks=[6])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect(await indexer->effectQueue("notifySwap")).toEqual(["5002"])
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "reads 0 in envio_effect_queue once nothing waits",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", times(1))])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let waiting = await indexer->effectQueue("notifySwap")
      await indexer.advanceTime(1000)
      t.expect((waiting, await indexer->effectQueue("notifySwap"), readState().sent)).toEqual((
        ["1"],
        ["0"],
        ["notifySwap:p5 amount 5 on chain 1"],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "still pending at a restart counts in envio_effect_queue however many there are",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      let source = source(1)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: Array.fromInitializer(
              ~length=5001,
              logIndex => {
                ScriptedSource.event: "Token.Transfer",
                blockNumber: 5,
                logIndex,
              },
            ),
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      let resumed = await indexer.restart()
      await resumed.advanceTime(0)
      t.expect(await resumed->effectQueue("notifySwap")).toEqual(["5001"])
    },
  )

  // Sending it is what the run owes, so a start that can't is refused rather
  // than left to look done.
  let removedEffectErrors = []
  scenario->Scenario.it(
    "saved by an effect the code no longer creates stops the indexer at start",
    ~sources=[{chain: 1}],
    ~onError=error => removedEffectErrors->Array.push(error.msg)->ignore,
    async (~t, ~indexer, ~source) => {
      start(~failures=[("notifySwap:p5", always)])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      await indexer.stop()
      // As an earlier version of the code, which named the effect differently,
      // would have left it.
      await indexer.queryInternalTables(
        `UPDATE "${indexer.pgSchema}"."envio_effects" SET "effect_name" = 'oldNotifySwap' WHERE "effect_name" = 'notifySwap'`,
      )
      start()
      let resumed = await indexer.restart()
      await Scenario.waitUntil(
        () => removedEffectErrors->Utils.Array.notEmpty,
        ~message="the start to fail",
      )
      t.expect((
        readState().attempts,
        (await resumed.queryDeliveries())->Array.map(row => (row.effect, row.status)),
        removedEffectErrors,
      )).toEqual((
        [],
        [("oldNotifySwap", "pending")],
        [
          Some(`1 saved delivery belongs to "oldNotifySwap", an effect this code no longer creates with mode "durableDeliveryAfterCommit", so it can't be sent. Create "oldNotifySwap" again so it sends it, and remove the effect only once it has no saved deliveries left. To drop it instead, give "oldNotifySwap" a function that does nothing.`),
        ],
      ))
    },
  )

  let badInputErrors = []
  scenario->Scenario.it(
    "whose saved input no longer matches the effect's input schema stops the indexer",
    ~sources=[{chain: 1}],
    ~onError=error => badInputErrors->Array.push(error.msg)->ignore,
    async (~t, ~indexer, ~source) => {
      // Its one attempt never ends, so storage holds no attempt of it.
      start(~hangs=["notifySwap:p5"])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      await indexer.stop()
      // As an earlier version of the code, with another input schema, would
      // have saved it.
      await indexer.queryInternalTables(
        `UPDATE "${indexer.pgSchema}"."envio_deliveries" SET "input" = '{"pool":"p5"}'`,
      )
      start()
      let resumed = await indexer.restart()
      await Scenario.waitUntil(
        () => badInputErrors->Utils.Array.notEmpty,
        ~message="the run to fail",
      )
      t.expect((
        readState().attempts,
        (await resumed.queryDeliveries())->Array.map(row => (
          row.status,
          row.attemptCount,
          row.firstAttemptedAt,
        )),
        badInputErrors,
      )).toEqual((
        [],
        [("pending", 0, None)],
        [
          Some(`A saved delivery of the effect "notifySwap" doesn't match its "input" schema, so it can't be sent: Failed parsing at ["amount"]. Reason: Expected BigInt, received undefined. Change "input" back so "notifySwap" sends what is saved. To use a new input, create a new effect under another name, and remove "notifySwap" only once it has no saved deliveries left.`),
        ],
      ))
    },
  )

  scenario->Scenario.it(
    "of an effect that never gives up does not hold another effect's deliveries",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(
        ~failures=[("notifySwap:p5", always), ("notifySwap:p106", always)],
        ~alsoCall=["notifyOther"],
      )
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(10_000)
      await deliver(source(1), ~blocks=[106], ~latest=200)
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect(readState().sent).toEqual([
        "notifyOther:p5 amount 5 on chain 1",
        "notifyOther:p106 amount 106 on chain 1",
      ])
    },
  )

  scenario->Scenario.it("is sent within its effect's rate limit", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~alsoCall=["notifyLimited"])
    await deliver(source(1), ~blocks=[5, 6, 7])
    await indexer.getBatchWritePromise()
    let limitedAttempts = () =>
      readState().attempts->Array.filter(key => key->String.startsWith("notifyLimited"))
    await indexer.advanceTime(0)
    let atStart = limitedAttempts()
    await indexer.advanceTime(1000)
    let afterASecond = limitedAttempts()
    await indexer.advanceTime(1000)
    t.expect((atStart, afterASecond, limitedAttempts())).toEqual((
      ["notifyLimited:p5"],
      ["notifyLimited:p5", "notifyLimited:p6"],
      ["notifyLimited:p5", "notifyLimited:p6", "notifyLimited:p7"],
    ))
  })

  scenario->Scenario.it(
    "whose attempt outlasts its timeout is retried",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~hangs=["notifyLimited:p5"], ~alsoCall=["notifyLimited"])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(1999)
      let beforeTimeout = readState().attempts->Array.copy
      await indexer.advanceTime(1)
      await indexer.advanceTime(1000)
      t.expect((
        beforeTimeout,
        readState().attempts,
        (await indexer.queryDeliveries())->Array.filter(row => row.effect === "notifyLimited"),
      )).toEqual((
        ["notifySwap:p5", "notifyLimited:p5"],
        ["notifySwap:p5", "notifyLimited:p5", "notifyLimited:p5"],
        [
          row(
            ~effect="notifyLimited",
            ~index=1,
            ~checkpointId=1,
            ~pool="p5",
            ~status="succeeded",
            ~attemptCount=2,
            ~firstAttemptedAt=0.,
            ~lastAttemptedAt=3000.,
            ~finishedAt=3000.,
            ~lastError=`Effect "notifyLimited" did not finish within its timeout of 2 seconds.`,
          ),
        ],
      ))
    },
  )

  scenario->Scenario.it("can't be called from an effect's function", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~readCallsDelivery=true)
    await deliver(source(1), ~blocks=[5])
    await indexer.getBatchWritePromise()
    t.expect(await indexer.query("Result")).toEqual([
      {
        "id": "p5",
        "value": `The effect "getPrice" cannot call "notifySwap", an effect with mode "durableDeliveryAfterCommit": an effect's function also runs ahead of time, before anything is committed. Return the value from "getPrice" and call "notifySwap" from the handler.`,
      },
    ])
  })
})

describe("A delivery's input", () => {
  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "is sent as saved, even when the handler changes the object after the call",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~mutateInput=true)
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect(readState().sent).toEqual(["notifySwap:p5 amount 5 on chain 1"])
    },
  )
})

describe("A delivery effect", () => {
  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "created inside a handler is refused at its call",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~createLate=true)
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      t.expect((readState().handlerSaw, readState().sent)).toEqual((
        [
          "resolved with undefined",
          `The effect "notifyLate" was created after the indexer started, so its deliveries can't be saved. Create every effect with mode "durableDeliveryAfterCommit" at the top level of a handler file.`,
        ],
        ["notifySwap:p5 amount 5 on chain 1"],
      ))
    },
  )

  // https://github.com/enviodev/hyperindex/issues/1979
  scenario->Scenario.it(
    "is not registered again by a restart that creates the same effects",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start()
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      await indexer.stop()
      // Any write to "envio_effects" fails from here on.
      await indexer.queryInternalTables(
        `CREATE FUNCTION "${indexer.pgSchema}".refuse_effects_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'envio_effects was written'; END $$ LANGUAGE plpgsql;`,
      )
      await indexer.queryInternalTables(
        `CREATE TRIGGER refuse_effects_write BEFORE INSERT OR UPDATE OR DELETE ON "${indexer.pgSchema}"."envio_effects" FOR EACH ROW EXECUTE FUNCTION "${indexer.pgSchema}".refuse_effects_write();`,
      )
      start()
      let resumed = await indexer.restart()
      await deliver(source(1), ~blocks=[106], ~latest=200)
      await resumed.getBatchWritePromise()
      await resumed.advanceTime(0)
      t.expect(readState().sent).toEqual(["notifySwap:p106 amount 106 on chain 1"])
    },
  )
})

let readOnlyScenario = Scenario.make(
  ~configYaml=configYaml(),
  ~schema,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const getPrice = createEffect(
  {
    name: "getPrice",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" },
  },
  async ({ input }) => input,
);

const legacy = createEffect(
  { name: "legacy", input: S.string, output: S.string, rateLimit: false },
  async ({ input }) => input,
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const pool = "p" + event.block.number;
  context.Result.set({ id: pool, value: await context.effect(getPrice, await context.effect(legacy, pool)) });
});
`,
)

describe("An indexer without deliveries", () => {
  // https://github.com/enviodev/hyperindex/issues/1979
  readOnlyScenario->Scenario.it(
    "registers its read effects in envio_effects",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      t.expect(await indexer.queryEffects()).toEqual([
        ("getPrice", "readWithSpeculativeInput"),
        ("legacy", "readWithSpeculativeInput"),
      ])
    },
  )
})

describe("At the end block", () => {
  let exited = ref(false)
  endingScenario->Scenario.it(
    "the indexer exits only once every delivery is sent",
    ~sources=[{chain: 1}],
    ~onExit=() => exited := true,
    async (~t, ~indexer, ~source) => {
      exited := false
      start(~failures=[("notifySwap:p5", times(2))])
      await deliver(source(1), ~blocks=[5], ~latest=10)
      await indexer.advanceTime(2999)
      let exitedWhileFailing = exited.contents
      await indexer.advanceTime(1)
      t.expect((
        exitedWhileFailing,
        exited.contents,
        indexer.infoAndAboveLogs()->Array.filter(({msg}) =>
          msg->String.startsWith("Indexing reached")
        ),
      )).toEqual((
        false,
        true,
        [
          {
            msg: "Indexing reached the end block. Waiting for deliveries to be sent or given up before exiting.",
            params: Dict.make(),
          },
        ],
      ))
    },
  )
})

describe("createEffect", () => {
  it("refuses a name of 33 characters for an effect without mode", t => {
    let name = "getTokenMetadataFromRegistryOrNot"
    let message = try {
      let _ = Envio.createEffect(
        {name, input: S.string, output: S.string, rateLimit: Disable},
        async ({input}) => input,
      )
      "defined"
    } catch {
    | exn => exn->Utils.exnMessage->Option.getOr("")
    }
    t.expect(message).toBe(
      `Invalid effect name "${name}": it is 33 characters long. An effect name can have at most 32 characters, so that its table name fits in the database. Shorten the name. A renamed effect starts with an empty cache.`,
    )
  })
})
