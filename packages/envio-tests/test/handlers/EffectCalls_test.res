open Vitest

// Handlers that call effects without reading isPreload: a run that calls one whose output isn't
// there is over, and Rust decides when the effect is called, and how often.
let handlers = `
import { indexer, createEffect, S } from "envio";

type Step = "throw" | "hang" | "return";
type State = { steps: Step[]; calls: string[]; caught: string[]; hung: Array<(value: string) => void> };
const state = () => (globalThis as unknown as { effectCalls: State }).effectCalls;

const answer = (name: string, input: string): Promise<string> => {
  state().calls.push(name + ":" + input);
  switch (state().steps.shift() ?? "return") {
    case "throw":
      return Promise.reject(new Error("no answer for " + input));
    case "hang":
      return new Promise((resolve) => state().hung.push(resolve));
    case "return":
      return Promise.resolve(name + "(" + input + ")");
  }
};
const options = {
  mode: "readWithSpeculativeInput",
  crossChain: false,
  input: S.string,
  output: S.string,
  rateLimit: false,
  timeout: { seconds: 30 },
  retry: {
    backoff: { initial: { seconds: 1 }, factor: 3, max: { seconds: 10 } },
    giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
  },
} as const;
const read = createEffect({ ...options, name: "read", cache: true }, ({ input }) => answer("read", input));
const effects = {
  read,
  legacy: createEffect({ name: "legacy", input: S.string, output: S.string, rateLimit: false }, ({ input }) =>
    answer("legacy", input)
  ),
  limited: createEffect({ ...options, name: "limited", rateLimit: { calls: 2, per: "minute" } }, ({ input }) =>
    answer("limited", input)
  ),
  // Its fallback is of no use where the call it made failed for being too early.
  nested: createEffect({ ...options, name: "nested", cache: true }, async ({ input, context }) => {
    try {
      return "nested " + (await context.effect(read, input));
    } catch {
      return "fallback";
    }
  }),
};
const notify = createEffect(
  {
    name: "notify",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    input: S.string,
    ordering: "unordered",
    rateLimit: false,
    timeout: { seconds: 30 },
    retry: { backoff: { initial: { seconds: 1 }, factor: 1, max: { seconds: 1 } }, giveUpAfter: "never" },
  },
  async ({ input }) => {
    state().calls.push("notify:" + input);
  }
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const id = String(event.block.number);
  const { effect } = event.params as unknown as {
    effect: keyof typeof effects | "two" | "left legacy" | "left read";
  };
  context.effect(notify, id);
  if (effect === "two") {
    const order: string[] = [];
    await Promise.all(["held", "in-5"].map((input) => context.effect(read, input).then(() => order.push(input))));
    context.Result.set({ id, value: order.join() });
    return;
  }
  if (effect === "left legacy" || effect === "left read") {
    void context.effect(effect === "left read" ? effects.read : effects.legacy, "in-" + id);
    context.Result.set({ id, value: "went on" });
    return;
  }
  try {
    context.Result.set({ id, value: await context.effect(effects[effect], "in-" + id) });
  } catch (error) {
    if (effect !== "legacy" || (error as Error).name === "EnvioPreloadAbort") throw error;
    state().caught.push((error as Error).message);
    context.Result.set({ id, value: "failed" });
  }
});
`

let scenario = Scenario.make(
  ~configYaml=`
name: effect-calls
contracts:
  - name: Token
    events:
      - event: Transfer(string effect)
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
type Result {
  id: ID!
  value: String!
}
`,
  ~handlers,
)

type result = {id: string, value: string}
type state = {calls: array<string>, caught: array<string>}

let setSteps: array<string> => unit = %raw(`(steps) => {
  globalThis.effectCalls = { steps, calls: [], caught: [], hung: [] };
}`)
let release: unit => unit = %raw(`() => globalThis.effectCalls.hung.shift()("released")`)
let state: unit => state = %raw(`() => {
  const { calls, caught } = globalThis.effectCalls;
  return { calls: [...calls], caught: [...caught] };
}`)

// Handles an event of each block, whose handler calls the effect.
let deliverEach = async (source: ScriptedSource.t, ~from=1, events) => {
  source.resolveGetHeightOrThrow(from + 99)
  await source.expectItemsQueries([
    {
      fromBlock: from,
      reply: Respond({
        items: events->Array.map(((blockNumber, effect)): ScriptedSource.itemMock => {
          event: "Token.Transfer",
          blockNumber,
          logIndex: 0,
          params: Dict.fromArray([("effect", effect->(Utils.magic: string => unknown))]),
        }),
        latestFetchedBlockNumber: from + 99,
      }),
    },
  ])
}

let deliver = (source, ~from=?, ~blocks, effect) =>
  source->deliverEach(~from?, blocks->Array.map(block => (block, effect)))

let results = async (indexer: IndexerRunner.t) =>
  (await indexer.query("Result"): array<result>)
  ->Array.toSorted((a, b) => String.compare(a.id, b.id))
  ->Array.map(({id, value}) => `${id}: ${value}`)

let metrics = (indexer: IndexerRunner.t, names) =>
  names
  ->Array.map(async name =>
    (await indexer.metric(name))
    ->Array.filter(({labels}) => labels->Dict.get("effect") !== Some("notify"))
    ->Array.map(({value}) => value)
  )
  ->Promise.all

let warnings = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    line
    ->Dict.get("retryInMillis")
    ->Option.map(wait => (line->Dict.get("input"), line->Dict.get("attempt"), wait))
  )

// What a process running the indexer stops at, in place of what stops the test.
type unhandled = {reasons: array<string>, listenAgain: unit => unit}
let catchUnhandledRejections: unit => unhandled = %raw(`() => {
  const listeners = process.listeners("unhandledRejection");
  const reasons = [];
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => reasons.push(reason.message));
  return {
    reasons,
    listenAgain: () => {
      process.removeAllListeners("unhandledRejection");
      for (const listener of listeners) process.on("unhandledRejection", listener);
    },
  };
}`)

describe("The effects of handlers that don't read isPreload", () => {
  // The second attempt comes after the only event is stored.
  scenario->Scenario.it(
    "that nobody awaits stop the indexer where they fail for good",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["throw", "throw"])
      let unhandled = catchUnhandledRejections()
      await source(1)->deliver(~blocks=[5], "left legacy")
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(0)
      unhandled.listenAgain()
      let calls = state().calls->Array.filter(call => call->String.startsWith("legacy"))
      t.expect((calls, unhandled.reasons, await indexer->results)).toEqual((
        ["legacy:in-5", "legacy:in-5"],
        ["no answer for in-5"],
        ["5: went on"],
      ))
    },
  )

  scenario->Scenario.it(
    "that nobody awaits are called again after their event is stored",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["throw", "throw"])
      await source(1)->deliver(~blocks=[5], "left read")
      await indexer.getBatchWritePromise()
      await indexer.advanceTime(1_000)
      let calls = state().calls->Array.filter(call => call->String.startsWith("read"))
      t.expect((calls, await indexer->results)).toEqual((
        ["read:in-5", "read:in-5", "read:in-5"],
        ["5: went on"],
      ))
    },
  )

  scenario->Scenario.it(
    "are called again at the turn of their event, first at once and then after each wait",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["throw", "throw", "throw"])
      await source(1)->deliver(~blocks=[5], "read")
      await indexer.advanceTime(0)
      let atOnce = state().calls->Array.length
      await indexer.advanceTime(1_000)
      let later = state().calls->Array.length
      await indexer.advanceTime(2_999)
      let tooEarly = state().calls->Array.length
      await indexer.advanceTime(1)
      await indexer.getBatchWritePromise()

      t.expect((
        (atOnce, later, tooEarly),
        await indexer->results,
        indexer->warnings,
        await indexer->metrics(["envio_effect_call_total", "envio_effect_retry_total"]),
      )).toEqual((
        (2, 3, 3),
        ["5: read(in-5)"],
        [(Some(String(`"in-5"`)), Some(Number(1.)), Number(1_000.))],
        [["4"], ["2"]],
      ))
    },
  )

  scenario->Scenario.it(
    "are called again after an attempt that times out, whose output is dropped",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["hang", "hang"])
      await source(1)->deliver(~blocks=[5], "read")
      await indexer.advanceTime(29_999)
      let before = state().calls->Array.length
      await indexer.advanceTime(1)
      let atTurn = state().calls->Array.length
      await indexer.advanceTime(31_000)
      await indexer.getBatchWritePromise()

      t.expect((
        (before, atTurn),
        await indexer->results,
        await indexer->metrics([
          "envio_effect_call_total",
          "envio_effect_timeout_total",
          "envio_effect_active_calls",
        ]),
      )).toEqual(((1, 2), ["5: read(in-5)"], [["1"], ["2"], ["2"]]))
    },
  )

  scenario->Scenario.it(
    "without a mode fail with their own error in the handler, once its turn came",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["throw", "throw", "throw", "throw"])
      await source(1)->deliver(~blocks=[5, 6], "legacy")
      await indexer.getBatchWritePromise()
      let {calls, caught} = state()
      let calls = calls->Array.filter(call => call->String.startsWith("legacy"))
      t.expect((calls, caught, await indexer->results)).toEqual((
        ["legacy:in-5", "legacy:in-6", "legacy:in-5", "legacy:in-6"],
        ["no answer for in-5", "no answer for in-6"],
        ["5: failed", "6: failed"],
      ))
    },
  )

  scenario->Scenario.it(
    "may call others, and are stored with what those returned",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["throw"])
      await source(1)->deliver(~blocks=[5], "nested")
      await indexer.getBatchWritePromise()
      let calls = state().calls
      let indexer = await indexer.restart()
      setSteps([])
      await source(1)->deliver(~from=101, ~blocks=[105], "read")
      await indexer.getBatchWritePromise()

      let cached = async name =>
        (
          await indexer.queryEffectCache(
            {"name": name}->(Utils.magic: {"name": string} => Envio.effect<string, string>),
            ~scope=Chain(1->ChainId.fromInt),
          )
        )->Array.map(row => row["output"])
      t.expect((
        calls->Array.filter(call => !(call->String.startsWith("notify"))),
        await cached("nested"),
        await cached("read"),
        await indexer->results,
      )).toEqual((
        ["read:in-5", "read:in-5"],
        [JSON.String("nested read(in-5)")],
        [JSON.String("read(in-5)"), JSON.String("read(in-105)")],
        ["105: read(in-105)", "5: nested read(in-5)"],
      ))
    },
  )

  scenario->Scenario.it(
    "give their outputs in the order they were called, whichever is there first",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps(["return", "hang"])
      await source(1)->deliverEach([(5, "read"), (6, "two")])
      await indexer.advanceTime(0)
      release()
      await indexer.getBatchWritePromise()
      t.expect(await indexer->results).toEqual(["5: read(in-5)", "6: held,in-5"])
    },
  )

  scenario->Scenario.it(
    "keep to their rate limit, those of the nearest events first",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps([])
      await source(1)->deliver(~blocks=[1, 2, 3, 4, 5], "limited")
      await indexer.advanceTime(0)
      let atOnce = state().calls
      let waiting = await indexer->metrics(["envio_effect_queue"])
      await indexer.advanceTime(60_000)
      let later = state().calls->Array.filter(call => call->String.startsWith("limited"))
      await indexer.advanceTime(60_000)
      await indexer.getBatchWritePromise()

      t.expect((
        atOnce,
        waiting,
        later,
        await indexer->results,
        await indexer->metrics(["envio_effect_queue", "envio_effect_queue_wait_seconds"]),
      )).toEqual((
        ["limited:in-1", "limited:in-2"],
        [["3"]],
        ["limited:in-1", "limited:in-2", "limited:in-3", "limited:in-4"],
        [1, 2, 3, 4, 5]->Array.map(
          block => `${block->Int.toString}: limited(in-${block->Int.toString})`,
        ),
        [["0"], ["120"]],
      ))
    },
  )

  scenario->Scenario.it(
    "that send something do so once per event, however often its handler runs",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      setSteps([])
      await source(1)->deliver(~blocks=[1, 2, 3], "read")
      await indexer.getBatchWritePromise()
      let sent = () =>
        state().calls
        ->Array.filter(call => call->String.startsWith("notify"))
        ->Array.toSorted(String.compare)
      await Scenario.waitUntil(() => sent()->Array.length >= 3, ~message="the messages to be sent")
      t.expect(sent()).toEqual(["notify:1", "notify:2", "notify:3"])
    },
  )
})
