open Vitest

// An effect's function follows a script the test sets per case: each run takes
// the next step for its effect. The handlers record what they saw, so every case
// reads only what a user's indexer would show: entities, the effect cache, logs,
// metrics, and what the handler and the effect's function observed.

let handlers = `
import { indexer, createEffect, S } from "envio";

type Step = "throw" | "throwTypeError" | "throwUnprintable" | "return" | "hang" | "noCacheThrow" | "noCacheReturn" | "throwLarge";
type Caught = { block: number; name: string; message: string; stack: string | undefined; sameAsFirst: boolean };
type State = {
  effect: string;
  handler: string;
  input: string | undefined;
  steps: Record<string, Step[]>;
  executions: string[];
  caught: Caught[];
  afterAbort: string[];
  hung: Array<{ resolve: (value: string) => void; reject: (error: Error) => void; context: { cache: boolean } }>;
};
const state = () => (globalThis as unknown as { effectRetry: State }).effectRetry;

const run = (name: string, input: string, context: { cache: boolean }): Promise<string> => {
  state().executions.push(name + ":" + input.slice(0, 20));
  const step = state().steps[name]?.shift() ?? "return";
  switch (step) {
    case "throw":
      return Promise.reject(new Error(name + " failed"));
    case "throwTypeError":
      return Promise.reject(new TypeError(name + " failed"));
    case "throwUnprintable":
      // String() throws on an object without a prototype.
      return Promise.reject(Object.create(null));
    case "noCacheThrow":
      context.cache = false;
      return Promise.reject(new Error(name + " failed"));
    case "noCacheReturn":
      context.cache = false;
      return Promise.resolve(name + "(" + input + ")");
    case "throwLarge": {
      const error = new Error("m".repeat(5000));
      error.stack = "Error: " + error.message + "\\n    at " + "s".repeat(10000);
      return Promise.reject(error);
    }
    case "hang":
      return new Promise((resolve, reject) => state().hung.push({ resolve, reject, context }));
    case "return":
      return Promise.resolve(name + "(" + input.slice(0, 20) + ")");
  }
};

const policy = {
  backoff: { initial: { seconds: 1 }, factor: 2, max: { seconds: 4 } },
  giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
} as const;

const read = createEffect(
  {
    name: "read",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    cache: true,
    rateLimit: false,
    timeout: { seconds: 30 },
    retry: policy,
  },
  async ({ input, context }) => run("read", input, context),
);

const legacy = createEffect(
  { name: "legacy", input: S.string, output: S.string, cache: true, rateLimit: false },
  async ({ input, context }) => run("legacy", input, context),
);

// Waits 1 second, then 30, then 90: a duration of several units adds up.
const slowRetry = createEffect(
  {
    name: "slowRetry",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    rateLimit: false,
    timeout: { seconds: 30 },
    retry: {
      backoff: { initial: { seconds: 1 }, factor: 30, max: { minutes: 1, seconds: 30 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => run("slowRetry", input, context),
);

const limited = createEffect(
  {
    name: "limited",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    rateLimit: { calls: 1, per: "minute" },
    timeout: { seconds: 30 },
    retry: policy,
  },
  async ({ input, context }) => run("limited", input, context),
);

const outerRead = createEffect(
  {
    name: "outerRead",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.string,
    cache: true,
    rateLimit: false,
    timeout: { seconds: 30 },
    retry: policy,
  },
  async ({ input, context }) => {
    state().executions.push("outerRead:" + input);
    try {
      return await context.effect(read, input);
    } catch {
      return "fallback";
    }
  },
);

const outerLegacy = createEffect(
  { name: "outerLegacy", input: S.string, output: S.string, cache: true, rateLimit: false },
  async ({ input, context }) => {
    state().executions.push("outerLegacy:" + input);
    try {
      return await context.effect(legacy, input);
    } catch {
      return "fallback";
    }
  },
);

const effects = { read, legacy, slowRetry, limited, outerRead, outerLegacy };

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const s = state();
  const effect = effects[s.effect as keyof typeof effects];
  const input = s.input ?? "in-" + event.block.number;
  const id = String(event.block.number);
  const isPreload = context.isPreload;
  switch (s.handler) {
    case "await": {
      const value = await context.effect(effect, input);
      context.Result.set({ id, value });
      return;
    }
    case "catch": {
      let first: unknown;
      for (const suffix of ["", "-again"]) {
        try {
          const value = await context.effect(effect, input + suffix);
          context.Result.set({ id: id + suffix, value });
        } catch (error) {
          first ??= error;
          const e = error as Error;
          s.caught.push({ block: event.block.number, name: e.name, message: e.message, stack: e.stack, sameAsFirst: error === first });
        }
      }
      if (first !== undefined) {
        for (const [what, access] of [
          ["Result.get", () => context.Result.get(id)],
          ["effect", () => context.effect(effect, "other")],
          ["log", () => context.log.info("after abort")],
        ] as const) {
          try {
            await access();
            s.afterAbort.push(what + " worked");
          } catch (error) {
            s.afterAbort.push(what + (error === first ? " threw the same error" : " threw " + (error as Error).message));
          }
        }
      }
      return;
    }
    case "joinThenFail": {
      if (isPreload) {
        void context.effect(effect, input);
        return;
      }
      // Joins the call the preload run left running, then lets it fail.
      const value = context.effect(effect, input);
      s.hung.shift()!.reject(new Error("late failure"));
      context.Result.set({ id, value: await value });
      return;
    }
    case "noAwait": {
      if (isPreload) {
        void context.effect(effect, input);
        return;
      }
      const value = await context.effect(effect, input);
      context.Result.set({ id, value });
      return;
    }
  }
});
`

let configYaml = `
name: effect-retry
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
`

let schema = `
type Result {
  id: ID!
  value: String!
}
`

let scenario = Scenario.make(~configYaml, ~schema, ~handlers)

type caught = {
  block: int,
  name: string,
  message: string,
  stack: option<string>,
  sameAsFirst: bool,
}
type state = {
  executions: array<string>,
  caught: array<caught>,
  afterAbort: array<string>,
}

let setState: (
  ~effect: string,
  ~handler: string,
  ~steps: dict<array<string>>,
  ~input: option<string>,
) => unit = %raw(`(effect, handler, steps, input) => {
  globalThis.effectRetry = { effect, handler, input, steps, executions: [], caught: [], afterAbort: [], hung: [] };
}`)
let readState: unit => state = %raw(`() => globalThis.effectRetry`)
let resolveHung: string => unit = %raw(`(value) => globalThis.effectRetry.hung.shift().resolve(value)`)
// Sets the hung run's context.cache = false, then lets it return.
let resolveHungWithoutCache: string => unit = %raw(`(value) => {
  const hung = globalThis.effectRetry.hung.shift();
  hung.context.cache = false;
  hung.resolve(value);
}`)

let start = (~effect, ~handler="await", ~input=?, steps) =>
  setState(~effect, ~handler, ~steps=Dict.fromArray([(effect, steps)]), ~input)

type result = {id: string, value: string}

// Sorted by id: ClickHouse returns rows in no fixed order.
let results = async (indexer: IndexerRunner.t) =>
  (await indexer.query("Result"): array<result>)->Array.toSorted((a, b) =>
    String.compare(a.id, b.id)
  )

let transfers = blocks =>
  blocks->Array.map((blockNumber): MockSource.itemMock => {
    event: "Token.Transfer",
    blockNumber,
    logIndex: 0,
  })

let deliver = async (source: MockSource.t, ~blocks) => {
  source.resolveGetHeightOrThrow(100)
  await source.expectItemsQueries([
    {reply: Respond({items: transfers(blocks), latestFetchedBlockNumber: 100})},
  ])
}

let byName = name => {"name": name}->(Utils.magic: {"name": string} => Envio.effect<string, string>)
// The effects without mode are cross-chain, the config's default.
let cacheRows = async (indexer: IndexerRunner.t, name) =>
  await indexer.queryEffectCache(
    byName(name),
    ~scope=name->String.endsWith("egacy") ? CrossChain : Chain(1->ChainId.fromInt),
  )

let effectLogLines = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filter(line => line->Dict.has("effect"))

let metricValues = async (indexer: IndexerRunner.t, name) =>
  (await indexer.metric(name))->Array.map(({value, labels}) => (labels->Dict.get("effect"), value))

// A case that applies to both runs for an effect in read mode and for one
// without `mode`.
let modes = [("read", "outerRead"), ("legacy", "outerLegacy")]

let abortMessage = "Not a real error. Envio aborted this handler's preload run, and the handler still runs normally afterwards. Do not rely on catching this: `context` no longer works in the aborted run."

describe("context.cache", () => {
  // Pins today's behaviour: a failed call's context.cache does not carry over.
  modes->Array.forEach(((effect, _)) =>
    scenario->Scenario.it(
      `(${effect}) of a failed preload attempt does not reach the call that returns`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ["noCacheThrow", "return"])
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        t.expect((
          readState().executions,
          await indexer->results,
          await cacheRows(indexer, effect),
        )).toEqual((
          [`${effect}:in-5`, `${effect}:in-5`],
          [{id: "5", value: `${effect}(in-5)`}],
          [{"id": `"in-5"`, "output": JSON.Encode.string(`${effect}(in-5)`)}],
        ))
      },
    )
  )

  scenario->Scenario.it(
    "starts from the effect's cache on every retried attempt",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "noCacheThrow", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(1000)
      await indexer.getBatchWritePromise()
      t.expect((readState().executions, await cacheRows(indexer, "read"))).toEqual((
        ["read:in-5", "read:in-5", "read:in-5"],
        [{"id": `"in-5"`, "output": JSON.Encode.string("read(in-5)")}],
      ))
    },
  )
})

describe("A read that fails in the preload pass", () => {
  modes->Array.forEach(((effect, outer)) => {
    scenario->Scenario.it(
      `(${effect}) aborts the preload run with one error the handler can catch`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ~handler="catch", ["throw"])
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        let stack = `EnvioPreloadAbort: ${abortMessage}`
        let caught: caught = {
          block: 5,
          name: "EnvioPreloadAbort",
          message: abortMessage,
          stack: Some(stack),
          sameAsFirst: true,
        }
        let state = readState()
        t.expect((
          state.caught,
          state.afterAbort,
          state.executions,
          await indexer->results,
        )).toEqual((
          // The second call is refused before it reaches the effect.
          [caught, caught],
          [
            "Result.get threw the same error",
            "effect threw the same error",
            "log threw the same error",
          ],
          // One attempt on preload; the handler's run calls both inputs.
          [`${effect}:in-5`, `${effect}:in-5`, `${effect}:in-5-again`],
          [{id: "5", value: `${effect}(in-5)`}, {id: "5-again", value: `${effect}(in-5-again)`}],
        ))
      },
    )

    scenario->Scenario.it(
      `(${effect}) runs again in the handler's run, with nothing logged`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ["throw", "return"])
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        t.expect((
          await indexer->results,
          indexer->effectLogLines,
          indexer.infoAndAboveLogs()->Array.filter(
            ({msg}) => msg->String.includes(`Effect "${effect}"`),
          ),
          await metricValues(indexer, "envio_effect_preload_abort_total"),
        )).toEqual(([{id: "5", value: `${effect}(in-5)`}], [], [], [(Some(effect), "1")]))
      },
    )

    scenario->Scenario.it(
      `(${effect}) discards the fallback an outer effect returned for it`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        setState(
          ~effect=outer,
          ~handler="await",
          ~steps=Dict.fromArray([(effect, ["throw", "return"])]),
          ~input=None,
        )
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        t.expect((
          readState().executions,
          await indexer->results,
          await cacheRows(indexer, outer),
        )).toEqual((
          [`${outer}:in-5`, `${effect}:in-5`, `${outer}:in-5`, `${effect}:in-5`],
          [{id: "5", value: `${effect}(in-5)`}],
          [{"id": `"in-5"`, "output": JSON.Encode.string(`${effect}(in-5)`)}],
        ))
      },
    )

    scenario->Scenario.it(
      `(${effect}) aborts every preload run that waited for the shared call`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ~handler="catch", ~input="same", ["throw", "return", "return"])
        await deliver(source(1), ~blocks=[5, 6])
        await indexer.getBatchWritePromise()
        let state = readState()
        t.expect((state.caught->Array.map(c => (c.block, c.name)), state.executions)).toEqual((
          // Each run's second call is refused too.
          [
            (5, "EnvioPreloadAbort"),
            (5, "EnvioPreloadAbort"),
            (6, "EnvioPreloadAbort"),
            (6, "EnvioPreloadAbort"),
          ],
          // One attempt on preload for both; the handler's runs then call each input once.
          [`${effect}:same`, `${effect}:same`, `${effect}:same-again`],
        ))
      },
    )

    scenario->Scenario.it(
      `(${effect}) keeps the indexer running when the preload run didn't await the call`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ~handler="noAwait", ["throw", "return"])
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        t.expect(await indexer->results).toEqual([{id: "5", value: `${effect}(in-5)`}])
      },
    )

    scenario->Scenario.it(
      `(${effect}) is called again for a handler's run that joined the aborted call`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        start(~effect, ~handler="joinThenFail", ["hang", "return"])
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        t.expect((readState().executions, await indexer->results)).toEqual((
          [`${effect}:in-5`, `${effect}:in-5`],
          [{id: "5", value: `${effect}(in-5)`}],
        ))
      },
    )
  })
})

describe("A read in the handler's run", () => {
  scenario->Scenario.it(
    "is retried with the backoff until it returns, caching only the value",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "throw", "throw", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(999)
      let beforeFirstWait = readState().executions->Array.length
      await indexer.advanceTime(1)
      await indexer.advanceTime(1999)
      let beforeSecondWait = readState().executions->Array.length
      let resultBefore = await indexer->results
      await indexer.advanceTime(1)
      await indexer.getBatchWritePromise()
      t.expect((
        beforeFirstWait,
        beforeSecondWait,
        resultBefore,
        await indexer->results,
        await cacheRows(indexer, "read"),
      )).toEqual((
        2,
        3,
        [],
        [{id: "5", value: "read(in-5)"}],
        [{"id": `"in-5"`, "output": JSON.Encode.string("read(in-5)")}],
      ))
    },
  )

  scenario->Scenario.it("waits no longer than the backoff's max", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="read", ["throw", "throw", "throw", "throw", "throw", "throw", "return"])
    await deliver(source(1), ~blocks=[5])
    // Attempts at 0, 1, 3, 7, 11 and 15 seconds: waits of 1, 2, 4, then 4
    // again where 8 would exceed the max.
    await indexer.advanceTime(7000)
    let atSeven = readState().executions->Array.length
    await indexer.advanceTime(4000)
    let atEleven = readState().executions->Array.length
    await indexer.advanceTime(4000)
    await indexer.getBatchWritePromise()
    t.expect((
      atSeven,
      atEleven,
      readState().executions->Array.length,
      await indexer->results,
    )).toEqual((5, 6, 7, [{id: "5", value: "read(in-5)"}]))
  })

  scenario->Scenario.it(
    "starts the next attempt once one passes its timeout, and ignores the late result",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "hang", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(30000)
      await indexer.advanceTime(1000)
      await indexer.getBatchWritePromise()
      resolveHung("late")
      await indexer.waitUntilIdle()
      t.expect((
        await indexer->results,
        await cacheRows(indexer, "read"),
        indexer->effectLogLines->Array.map(line => line->Dict.get("error")),
        await metricValues(indexer, "envio_effect_timeout_total"),
        await metricValues(indexer, "envio_effect_retry_total"),
        await metricValues(indexer, "envio_effect_retrying"),
        await metricValues(indexer, "envio_effect_preload_abort_total"),
        await metricValues(indexer, "envio_effect_call_total"),
      )).toEqual((
        [{id: "5", value: "read(in-5)"}],
        [{"id": `"in-5"`, "output": JSON.Encode.string("read(in-5)")}],
        [
          Some(
            JSON.Encode.string(`Effect "read" did not finish within its timeout of 30 seconds.`),
          ),
        ],
        [(Some("read"), "1")],
        [(Some("read"), "1")],
        [(Some("read"), "0")],
        [(Some("read"), "1")],
        [(Some("read"), "3")],
      ))
    },
  )

  scenario->Scenario.it(
    "ignores context.cache set by a timed-out attempt after the next attempt started",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "hang", "hang"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(30000)
      await indexer.advanceTime(1000)
      resolveHungWithoutCache("late")
      resolveHung("read(in-5)")
      await indexer.getBatchWritePromise()
      t.expect((await indexer->results, await cacheRows(indexer, "read"))).toEqual((
        [{id: "5", value: "read(in-5)"}],
        [{"id": `"in-5"`, "output": JSON.Encode.string("read(in-5)")}],
      ))
    },
  )

  scenario->Scenario.it("takes a rate-limit slot for every attempt", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="limited", ["throw", "throw", "return"])
    await deliver(source(1), ~blocks=[5])
    // The preload attempt took the minute's only call.
    await indexer.advanceTime(59999)
    let inFirstMinute = readState().executions->Array.length
    await indexer.advanceTime(2000)
    let afterBackoff = readState().executions->Array.length
    await indexer.advanceTime(59000)
    await indexer.getBatchWritePromise()
    t.expect((inFirstMinute, afterBackoff, readState().executions->Array.length)).toEqual((1, 2, 3))
  })

  scenario->Scenario.it("stops retrying once the indexer stops", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="read", ["throw", "throw", "return"])
    await deliver(source(1), ~blocks=[5])
    // The handler's run failed its first attempt and waits a second.
    await indexer.advanceTime(500)
    await indexer.stop()
    await indexer.advanceTime(1000)
    t.expect(readState().executions).toEqual(["read:in-5", "read:in-5"])
  })

  scenario->Scenario.it(
    "stops a retry that waits for a rate-limit slot once the indexer stops",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="limited", ["throw", "throw", "return"])
      await deliver(source(1), ~blocks=[5])
      // The handler's first attempt runs at 60 seconds and fails; its retry
      // waits for the slot of the minute starting at 120 seconds.
      await indexer.advanceTime(90000)
      await indexer.stop()
      await indexer.advanceTime(60000)
      t.expect(readState().executions).toEqual(["limited:in-5", "limited:in-5"])
    },
  )
})

describe("An effect without mode in the handler's run", () => {
  scenario->Scenario.it(
    "is not retried: the handler gets its error, and nothing is logged",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="legacy", ~handler="catch", ["throw", "throw"])
      await deliver(source(1), ~blocks=[5])
      await indexer.getBatchWritePromise()
      let state = readState()
      t.expect((
        state.caught->Array.map(c => (c.name, c.message)),
        state.executions,
        await indexer->results,
        indexer->effectLogLines,
        await metricValues(indexer, "envio_effect_retry_total"),
      )).toEqual((
        [
          ("EnvioPreloadAbort", abortMessage),
          ("EnvioPreloadAbort", abortMessage),
          ("Error", "legacy failed"),
        ],
        // Preload, then the handler's run: one attempt each, and the accesses
        // after the catch work in the handler's run.
        ["legacy:in-5", "legacy:in-5", "legacy:in-5-again", "legacy:other"],
        [{id: "5-again", value: "legacy(in-5-again)"}],
        [],
        [(Some("legacy"), "0")],
      ))
    },
  )

  scenario->Scenario.it(
    "has no timeout: an attempt runs until it settles",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="legacy", ["throw", "hang"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(120000)
      let executionsWhileHanging = readState().executions
      let resultWhileHanging = await indexer->results
      resolveHung("late")
      await indexer.getBatchWritePromise()
      t.expect((
        executionsWhileHanging,
        resultWhileHanging,
        await indexer->results,
        await metricValues(indexer, "envio_effect_timeout_total"),
      )).toEqual((
        ["legacy:in-5", "legacy:in-5"],
        [],
        [{id: "5", value: "late"}],
        [(Some("legacy"), "0")],
      ))
    },
  )
})

describe("The failure warning", () => {
  let handlerFields = Dict.fromArray([
    ("chainId", JSON.Encode.int(1)),
    ("block", JSON.Encode.int(5)),
    ("logIndex", JSON.Encode.int(0)),
  ])

  // The fields a test asserts: the handler's logger adds more that vary by
  // ecosystem, such as the event's name and address.
  let warningOf = (line: dict<JSON.t>) =>
    line
    ->Dict.toArray
    ->Array.filter(((key, _)) =>
      !(["time", "pid", "hostname", "contract", "event", "address"]->Array.includes(key))
    )
    ->Dict.fromArray

  scenario->Scenario.it(
    "describes one call, at most once a minute per effect",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="slowRetry", ["throw", "throw", "throw", "throw", "throw", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(1000)
      await indexer.advanceTime(30000)
      let afterThreeFailures = indexer->effectLogLines->Array.length
      await indexer.advanceTime(90000)
      let message = `Effect "slowRetry" failed and is being retried. Indexing waits until its function returns. If this failure will not pass for the input, catch it in the effect's function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.`
      let warning = (~attempt, ~failingForSeconds, ~retryInMillis, ~failedAttemptsNotLogged) => {
        let fields = handlerFields->Dict.copy
        [
          ("level", JSON.Encode.string("warn")),
          ("msg", JSON.Encode.string(message)),
          ("effect", JSON.Encode.string("slowRetry")),
          ("input", JSON.Encode.string(`"in-5"`)),
          ("error", JSON.Encode.string("slowRetry failed")),
          ("attempt", JSON.Encode.int(attempt)),
          ("failingForSeconds", JSON.Encode.int(failingForSeconds)),
          ("retryInMillis", JSON.Encode.int(retryInMillis)),
          ("failedAttemptsNotLogged", JSON.Encode.int(failedAttemptsNotLogged)),
        ]->Array.forEach(((key, value)) => fields->Dict.set(key, value))
        fields
      }
      t.expect((
        afterThreeFailures,
        indexer
        ->effectLogLines
        ->Array.map(
          line =>
            line->warningOf->Dict.toArray->Array.filter(((k, _)) => k !== "stack")->Dict.fromArray,
        ),
        indexer->effectLogLines->Array.map(line => line->Dict.get("stack")->Option.isSome),
      )).toEqual((
        1,
        [
          warning(
            ~attempt=1,
            ~failingForSeconds=0,
            ~retryInMillis=1000,
            ~failedAttemptsNotLogged=0,
          ),
          warning(
            ~attempt=4,
            ~failingForSeconds=121,
            ~retryInMillis=90000,
            ~failedAttemptsNotLogged=2,
          ),
        ],
        [true, true],
      ))
    },
  )

  scenario->Scenario.it("cuts a large input, error and stack", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="read", ~input="i"->String.repeat(5000), ["throw", "throwLarge", "return"])
    await deliver(source(1), ~blocks=[5])
    await indexer.advanceTime(1000)
    await indexer.getBatchWritePromise()
    let field = (line, key) =>
      line->Dict.get(key)->Option.flatMap(JSON.Decode.string)->Option.getOr("")
    t.expect(
      indexer
      ->effectLogLines
      ->Array.map(line => (line->field("input"), line->field("error"), line->field("stack"))),
    ).toEqual([
      (
        `"${"i"->String.repeat(999)}… (4002 more characters)`,
        `${"m"->String.repeat(2000)}… (3000 more characters)`,
        `    at ${"s"->String.repeat(3993)}… (6007 more characters)`,
      ),
    ])
  })

  scenario->Scenario.it(
    "names the error only when it says more than Error",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "throwTypeError", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(1000)
      await indexer.getBatchWritePromise()
      t.expect(indexer->effectLogLines->Array.map(line => line->Dict.get("error"))).toEqual([
        Some(JSON.Encode.string("TypeError: read failed")),
      ])
    },
  )

  scenario->Scenario.it(
    "retries a thrown value that can't be printed",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      start(~effect="read", ["throw", "throwUnprintable", "return"])
      await deliver(source(1), ~blocks=[5])
      await indexer.advanceTime(1000)
      await indexer.getBatchWritePromise()
      t.expect((
        indexer->effectLogLines->Array.map(line => line->Dict.get("error")),
        await indexer->results,
      )).toEqual((
        [Some(JSON.Encode.string("A value that can't be printed"))],
        [{id: "5", value: "read(in-5)"}],
      ))
    },
  )

  scenario->Scenario.it("has no stack for a timeout", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="read", ["throw", "hang", "return"])
    await deliver(source(1), ~blocks=[5])
    await indexer.advanceTime(30000)
    await indexer.advanceTime(1000)
    await indexer.getBatchWritePromise()
    t.expect(indexer->effectLogLines->Array.map(line => line->Dict.has("stack"))).toEqual([false])
  })
})

describe("Effects without mode", () => {
  scenario->Scenario.it("are named in one warning at start", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    start(~effect="read", [])
    await deliver(source(1), ~blocks=[5])
    await indexer.getBatchWritePromise()
    t.expect(
      indexer.infoAndAboveLogs()->Array.filter(({msg}) => msg->String.startsWith("Deprecated")),
    ).toEqual([
      {
        msg: `Deprecated: these effects call createEffect without "mode": "legacy", "outerLegacy". To migrate each: (1) add mode: "readWithSpeculativeInput", "crossChain", "timeout" and "retry"; (2) a throw is then retried without end and blocks indexing, so catch a failure that will not pass and return it through "output" (null, or a tagged union), with context.cache = false unless it should be stored; (3) remove try/catch around context.effect in handlers and branch on the returned value.`,
        params: Dict.make(),
      },
    ])
  })
})

// The two ways "Returning a failure" shows, written as a user would, for
// effects in read mode and without `mode`.
let readOptions = `mode: "readWithSpeculativeInput",
    timeout: { seconds: 30 },
    retry: {
      backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },`
let failureShapes = modeOptions =>
  Scenario.make(
    ~configYaml,
    ~schema,
    ~handlers=`
import { indexer, createEffect, S } from "envio";

const symbolOf = createEffect(
  {
    name: "symbolOf",
    ${modeOptions}
    crossChain: false,
    input: S.string,
    output: S.nullable(S.string),
    cache: true,
    rateLimit: false,
  },
  async ({ input, context }) => {
    if (input === "notAToken") {
      context.cache = false;
      return null;
    }
    if (input === "burned") return null;
    return "TKN";
  },
);

const metadataOf = createEffect(
  {
    name: "metadataOf",
    ${modeOptions}
    crossChain: false,
    input: S.string,
    output: S.union([
      { status: "ok" as const, symbol: S.string },
      { status: "failed" as const, reason: S.string },
    ]),
    cache: true,
    rateLimit: false,
  },
  async ({ input, context }) => {
    if (input === "notAToken") {
      context.cache = false;
      return { status: "failed" as const, reason: "not an ERC-20 contract" };
    }
    return { status: "ok" as const, symbol: "TKN" };
  },
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  for (const input of ["notAToken", "burned", "token"]) {
    const symbol = await context.effect(symbolOf, input);
    const metadata = await context.effect(metadataOf, input);
    const value = metadata.status === "failed" ? metadata.reason : metadata.symbol;
    context.Result.set({ id: event.block.number + "-" + input, value: (symbol ?? "none") + " " + value });
  }
});
`,
  )

describe("A returned failure", () => {
  [("read", readOptions, 0), ("legacy", "", 1)]->Array.forEach(((
    effect,
    modeOptions,
    deprecationWarnings,
  )) =>
    failureShapes(modeOptions)->Scenario.it(
      `(${effect}) reaches the handler, and is cached unless context.cache was set to false`,
      ~sources=[{chain: 1}],
      async (~t, ~indexer, ~source) => {
        await deliver(source(1), ~blocks=[5])
        await indexer.getBatchWritePromise()
        let sorted = rows =>
          rows->Array.toSorted(
            (a: {"id": string, "output": JSON.t}, b) => String.compare(a["id"], b["id"]),
          )
        t.expect((
          await indexer->results,
          (
            await indexer.queryEffectCache(byName("symbolOf"), ~scope=Chain(1->ChainId.fromInt))
          )->sorted,
          (
            await indexer.queryEffectCache(byName("metadataOf"), ~scope=Chain(1->ChainId.fromInt))
          )->sorted,
          indexer.infoAndAboveLogs()
          ->Array.filter(({msg}) => msg->String.startsWith("Deprecated"))
          ->Array.length,
        )).toEqual((
          [
            {id: "5-burned", value: "none TKN"},
            {id: "5-notAToken", value: "none not an ERC-20 contract"},
            {id: "5-token", value: "TKN TKN"},
          ],
          [
            {"id": `"burned"`, "output": JSON.Encode.null},
            {"id": `"token"`, "output": JSON.Encode.string("TKN")},
          ],
          [
            {
              "id": `"burned"`,
              "output": JSON.Encode.object(
                Dict.fromArray([
                  ("status", JSON.Encode.string("ok")),
                  ("symbol", JSON.Encode.string("TKN")),
                ]),
              ),
            },
            {
              "id": `"token"`,
              "output": JSON.Encode.object(
                Dict.fromArray([
                  ("status", JSON.Encode.string("ok")),
                  ("symbol", JSON.Encode.string("TKN")),
                ]),
              ),
            },
          ],
          deprecationWarnings,
        ))
      },
    )
  )
})
