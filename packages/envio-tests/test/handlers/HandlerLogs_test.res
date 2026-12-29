open Vitest

// `console` with the argument shapes a JavaScript handler passes it. A binding
// looks `console` up on each call, which a test needs: the run routes `console`
// after the test's body is defined.
module HandlerConsole = {
  @val external log: string => unit = "console.log"
  @val external logWithParams: (string, {..}) => unit = "console.log"
  @val external logFormatted: (string, string, {..}) => unit = "console.log"
  @val external errorWithError: (string, JsError.t) => unit = "console.error"
  @val external warnWithTwoParams: (string, {..}, {..}) => unit = "console.warn"
  @val external count: string => unit = "console.count"
}

let scenario = Scenario.make(
  ~configYaml=`
name: handler-logs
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
)

let eventFieldNames = ["chainId", "contract", "event", "block", "logIndex", "address"]

type handlerContext = {
  log: Envio.logger,
  effect: 'input 'output. (Envio.effect<'input, 'output>, 'input) => promise<'output>,
}

let isHandlerLine = (line: dict<JSON.t>) =>
  switch line->Dict.get("level") {
  | Some(String("uinfo" | "uerror")) => true
  | _ => false
  }

describe("context.log", () => {
  // A handler's line carries the event it's about, with the handler's own
  // params on top: one named like an event field replaces it in place.
  Async.it("writes the event's fields with the handler's params over them", async t => {
    let error = JsError.make("boom")
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  handler: async args => {
                    let context =
                      args.context->(Utils.magic: Internal.handlerContext => handlerContext)
                    context.log.info("transfer seen", ~params={"block": 6, "amount": 10n})
                    context.log.errorWithExn(
                      "transfer failed",
                      error->(Utils.magic: JsError.t => exn),
                    )
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        let eventFields = (~block) => [
          ("chainId", JSON.Number(1.)),
          ("contract", JSON.String("Token")),
          ("event", JSON.String("ScriptedEvent")),
          ("block", JSON.Number(block)),
          ("logIndex", JSON.Number(2.)),
          ("address", JSON.String("0x0000000000000000000000000000000000000000")),
        ]
        t.expect(
          indexer.allLogsAsJson()->Array.filter(isHandlerLine)->Array.map(Dict.toArray),
        ).toEqual([
          [
            ("level", JSON.String("uinfo")),
            ("msg", JSON.String("transfer seen")),
            ...eventFields(~block=6.),
            ("amount", JSON.String("10")),
          ],
          [
            ("level", JSON.String("uerror")),
            ("msg", JSON.String("transfer failed")),
            ...eventFields(~block=5.),
            (
              "err",
              JSON.Object(
                dict{
                  "type": JSON.String("Error"),
                  "message": JSON.String("boom"),
                  "stack": JSON.String(error->JsError.stack->Option.getOr("")),
                },
              ),
            ),
          ],
        ])
      },
    )
  })

  // Plain-JS handlers pass whatever they hold: an Error as the params, a
  // message that isn't a string, an object that refers to itself.
  Async.it("keeps what a handler passes when it isn't plain JSON", async t => {
    let error = JsError.make("boom")
    let aggregate: JsError.t = %raw(`new AggregateError([new Error("inner")], "several")`)
    let innerStack =
      (aggregate->(Utils.magic: JsError.t => {"errors": array<JsError.t>}))["errors"]
      ->Array.getUnsafe(0)
      ->JsError.stack
      ->Option.getOr("")
    let circular = Dict.make()
    circular->Dict.set("kept", JSON.Number(1.))
    circular->Dict.set("self", circular->(Utils.magic: dict<JSON.t> => JSON.t))
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  handler: async args => {
                    let context =
                      args.context->(Utils.magic: Internal.handlerContext => handlerContext)
                    context.log.error("as params", ~params=error->(Utils.magic: JsError.t => {..}))
                    context.log.error(
                      "aggregate",
                      ~params=aggregate->(Utils.magic: JsError.t => {..}),
                    )
                    context.log.info(5->(Utils.magic: int => string))
                    context.log.info(
                      "circular",
                      ~params=circular->(Utils.magic: dict<JSON.t> => {..}),
                    )
                    context.log.info(
                      "function",
                      ~params=(() => ())->(Utils.magic: (unit => unit) => {..}),
                    )
                    context.log.info(
                      "date",
                      ~params=Date.fromTime(0.)->(Utils.magic: Date.t => {..}),
                    )
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(isHandlerLine)
          ->Array.map(
            line =>
              line
              ->Dict.toArray
              ->Array.filter(((key, _)) => !(eventFieldNames->Array.includes(key))),
          ),
        ).toEqual([
          [
            ("level", JSON.String("uerror")),
            ("msg", JSON.String("as params")),
            (
              "err",
              JSON.Object(
                dict{
                  "type": JSON.String("Error"),
                  "message": JSON.String("boom"),
                  "stack": JSON.String(error->JsError.stack->Option.getOr("")),
                },
              ),
            ),
          ],
          [
            ("level", JSON.String("uerror")),
            ("msg", JSON.String("aggregate")),
            (
              "err",
              JSON.Object(
                dict{
                  "type": JSON.String("AggregateError"),
                  "message": JSON.String("several"),
                  "stack": JSON.String(aggregate->JsError.stack->Option.getOr("")),
                  "errors": JSON.Array([
                    JSON.Object(
                      dict{
                        "type": JSON.String("Error"),
                        "message": JSON.String("inner"),
                        "stack": JSON.String(innerStack),
                      },
                    ),
                  ]),
                },
              ),
            ),
          ],
          [("level", JSON.String("uinfo")), ("msg", JSON.String("5"))],
          [
            ("level", JSON.String("uinfo")),
            ("msg", JSON.String("circular")),
            ("kept", JSON.Number(1.)),
            ("self", JSON.String("[Circular]")),
          ],
          [("level", JSON.String("uinfo")), ("msg", JSON.String("function"))],
          [
            ("level", JSON.String("uinfo")),
            ("msg", JSON.String("date")),
            ("params", JSON.String("1970-01-01T00:00:00.000Z")),
          ],
        ])
      },
    )
  })
})

describe("console in a handler", () => {
  // Formatted as Node's console would, on the level the method names, so it
  // reaches the run's log instead of writing behind the logger's back.
  Async.it("writes each console method as a line at its level", async t => {
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  handler: async _ => {
                    let _ = %raw(`(() => {
                      console.log("seen %d", 5, {a: 1});
                      console.info("info");
                      console.debug("debug");
                      console.warn("careful");
                      console.error("bad");
                      console.count("calls");
                      console.table([{a: 1}]);
                    })()`)
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(
            line =>
              switch line->Dict.get("level") {
              | Some(String("uinfo" | "udebug" | "uwarn" | "uerror")) => true
              | _ => false
              },
          )
          ->Array.map(line => (line->Dict.get("level"), line->Dict.get("msg"))),
        ).toEqual([
          (Some(JSON.String("uinfo")), Some(JSON.String("seen 5 { a: 1 }"))),
          (Some(JSON.String("uinfo")), Some(JSON.String("info"))),
          (Some(JSON.String("udebug")), Some(JSON.String("debug"))),
          (Some(JSON.String("uwarn")), Some(JSON.String("careful"))),
          (Some(JSON.String("uerror")), Some(JSON.String("bad"))),
          (Some(JSON.String("uinfo")), Some(JSON.String("calls: 1"))),
          (
            Some(JSON.String("uinfo")),
            Some(
              JSON.String(
                "┌─────────┬───┐\n│ (index) │ a │\n├─────────┼───┤\n│ 0       │ 1 │\n└─────────┴───┘",
              ),
            ),
          ),
        ])
      },
    )
  })

  // A message and one object read as `context.log`'s message and params, so
  // they print and ship as fields; anything else is formatted into the message.
  Async.it("takes a message and one object as the line's params", async t => {
    let error = JsError.make("boom")
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  handler: async _ => {
                    HandlerConsole.logWithParams("transfer", {"amount": 10n, "to": "0x1"})
                    HandlerConsole.errorWithError("failed", error)
                    HandlerConsole.warnWithTwoParams("two objects", {"a": 1}, {"b": 2})
                    HandlerConsole.logFormatted("%s seen", "x", {"a": 1})
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(
            line =>
              switch line->Dict.get("level") {
              | Some(String("uinfo" | "uwarn" | "uerror")) => true
              | _ => false
              },
          )
          ->Array.map(
            line =>
              line
              ->Dict.toArray
              ->Array.filter(((key, _)) => !(eventFieldNames->Array.includes(key))),
          ),
        ).toEqual([
          [
            ("level", JSON.String("uinfo")),
            ("msg", JSON.String("transfer")),
            ("amount", JSON.String("10")),
            ("to", JSON.String("0x1")),
          ],
          [
            ("level", JSON.String("uerror")),
            ("msg", JSON.String("failed")),
            (
              "err",
              JSON.Object(
                dict{
                  "type": JSON.String("Error"),
                  "message": JSON.String("boom"),
                  "stack": JSON.String(error->JsError.stack->Option.getOr("")),
                },
              ),
            ),
          ],
          [("level", JSON.String("uwarn")), ("msg", JSON.String("two objects { a: 1 } { b: 2 }"))],
          [("level", JSON.String("uinfo")), ("msg", JSON.String("x seen { a: 1 }"))],
        ])
      },
    )
  })

  // Each line names what it's about, like `context.log` does: the event for a
  // handler or a contract register, plus the effect for an effect. A handler's
  // preload run says nothing, as its run proper says it all again; an effect
  // runs once, usually while preloading, so it's never silenced.
  Async.it("names the event, and stays silent while preloading", async t => {
    let lookup = Envio.createEffect(
      {
        name: "lookup",
        input: S.string,
        output: S.string,
        rateLimit: Disable,
      },
      async ({input, context}) => {
        HandlerConsole.log("effect ran")
        context.log.info("effect logged")
        input
      },
    )
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  contractRegister: async _ => HandlerConsole.log("registering"),
                  preloadHandler: async args => {
                    HandlerConsole.log("preloading")
                    let context =
                      args.context->(Utils.magic: Internal.handlerContext => handlerContext)
                    let _ = await context.effect(lookup, "in")
                  },
                  handler: async args => {
                    let context =
                      args.context->(Utils.magic: Internal.handlerContext => handlerContext)
                    let _ = await context.effect(lookup, "in")
                    HandlerConsole.log("handled")
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        // The contractRegister run holds block 5 back, so the first batch can
        // be an empty one that only moves progress.
        await indexer.waitUntilIdle()
        let eventFields = [
          ("chainId", JSON.Number(1.)),
          ("contract", JSON.String("Token")),
          ("event", JSON.String("ScriptedEvent")),
          ("block", JSON.Number(5.)),
          ("logIndex", JSON.Number(2.)),
          ("address", JSON.String("0x0000000000000000000000000000000000000000")),
        ]
        let line = (msg, fields) =>
          [("level", JSON.String("uinfo")), ("msg", JSON.String(msg)), ...fields]
        t.expect(
          indexer.allLogsAsJson()->Array.filter(isHandlerLine)->Array.map(Dict.toArray),
        ).toEqual([
          line("registering", eventFields),
          line("effect ran", [...eventFields, ("effect", JSON.String("lookup"))]),
          line("effect logged", [...eventFields, ("effect", JSON.String("lookup"))]),
          line("handled", eventFields),
        ])
      },
    )
  })

  // The preload run is silent, so it mustn't leave state its run proper then
  // prints, and work it starts that finishes later isn't silenced for good. That
  // prints as it comes, and the lines of the run proper once its event is handled.
  Async.it("leaves no trace of the preload run in later lines", async t => {
    let laterLine: ref<option<{"resolve": unit => unit, "logged": promise<unit>}>> = ref(None)
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 2,
                  preloadHandler: async _ => {
                    HandlerConsole.count("runs")
                    laterLine :=
                      Some(
                        %raw(`(() => {
                          let resolve;
                          const logged = new Promise(r => { resolve = r }).then(() =>
                            console.log("after the preload run"),
                          );
                          return {resolve, logged};
                        })()`),
                      )
                  },
                  handler: async _ => {
                    HandlerConsole.count("runs")
                    switch laterLine.contents {
                    | Some(later) =>
                      later["resolve"]()
                      await later["logged"]
                    | None => ()
                    }
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(isHandlerLine)
          ->Array.map(line => line->Dict.get("msg")),
        ).toEqual([Some(JSON.String("after the preload run")), Some(JSON.String("runs: 1"))])
      },
    )
  })

  Async.it("names each event of a batch on its own lines", async t => {
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {blockNumber: 5, logIndex: 1, handler: async _ => HandlerConsole.log("first")},
                {blockNumber: 6, logIndex: 2, handler: async _ => HandlerConsole.log("second")},
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(isHandlerLine)
          ->Array.map(line => (line->Dict.get("msg"), line->Dict.get("block"))),
        ).toEqual([
          (Some(JSON.String("first")), Some(JSON.Number(5.))),
          (Some(JSON.String("second")), Some(JSON.Number(6.))),
        ])
      },
    )
  })

  Async.it("names the event that started work it didn't await", async t => {
    let logLater: string => unit = %raw(`message => { setTimeout(() => console.log(message), 0) }`)
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {blockNumber: 5, logIndex: 1, handler: async _ => logLater("from the first")},
                {blockNumber: 6, logIndex: 2, handler: async _ => await indexer.delay(5)},
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.advanceTime(5)
        await indexer.getBatchWritePromise()
        t.expect(
          indexer.allLogsAsJson()
          ->Array.filter(isHandlerLine)
          ->Array.map(line => (line->Dict.get("msg"), line->Dict.get("block"))),
        ).toEqual([(Some(JSON.String("from the first")), Some(JSON.Number(5.)))])
      },
    )
  })
})

// A handler's lines are held until its run is known to count. A held line still
// says what it said when it was written, whatever became of its params since.
let address = "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"

@module("viem") external toEventSelector: string => string = "toEventSelector"

let heldLinesChain = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18823,
  ~rpcPort=18819,
  ~height=1,
  ~logs=[{blockNumber: 1, logIndex: 0, address, topics: [toEventSelector("event Transfer()")]}],
)

let heldLinesScenario = Scenario.make(
  ~configYaml=`
name: held-handler-logs
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${heldLinesChain->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1],
      ~contracts=`
      - name: Token
        address: "${address}"`,
    )}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ context }) => {
  const totals = { count: 1 };
  context.log.info("context.log", totals);
  console.info("console.info", totals);
  totals.count = 2;
});
`,
)

describe("A held line of a handler", () => {
  Async.it("keeps the params it was written with", async t => {
    await heldLinesChain->ServedEvmChain.run(
      heldLinesScenario,
      async indexer =>
        t.expect(
          indexer.allLogsAsJson()->Array.filterMap(
            line =>
              line->Dict.get("level") == Some(String("uinfo"))
                ? Some((line->Dict.get("msg"), line->Dict.get("count")))
                : None,
          ),
        ).toEqual([
          (Some(String("context.log")), Some(Number(1.))),
          (Some(String("console.info")), Some(Number(1.))),
        ]),
    )
  })
})

// What `console` prints beyond plain lines moves timers, counters and
// indentation, and formats objects a handler may change later. The first
// batch starts its handlers early; a later one runs them in order and prints a
// slow one's lines before it ends, even if it then has to run again.
let consoleStateChain = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18820,
  ~rpcPort=18821,
  ~height=3,
  ~logs=[1, 2, 3]->Array.map((blockNumber): ServedEvmChain.log => {
    blockNumber,
    logIndex: 0,
    address,
    topics: [toEventSelector("event Transfer()")],
  }),
)

let consoleStateScenario = Scenario.make(
  ~configYaml=`
name: held-console-state
full_batch_size: 1
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${consoleStateChain->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1],
      ~contracts=`
      - name: Token
        address: "${address}"`,
    )}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const slow = createEffect(
  { name: "slow", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await pause(60);
    return input;
  },
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const state = { step: "before" };
  console.count("events");
  console.group("group", state);
  console.dir(state);
  console.groupEnd();
  state.step = "after";
  console.time("pause");
  await pause(30);
  console.timeEnd("pause");
  const seen: string[] = [];
  await Promise.all([
    context.effect(slow, event.block.number).then(() => seen.push("effect")),
    pause(1).then(() => context.log.info("chain " + context.chain.id)),
    pause(1).then(() => void context.effect(slow, event.block.number)),
  ]);
});
`,
)

let branchesScenario = (~name, ~fullBatchSize, ~handlers) =>
  Scenario.make(
    ~configYaml=`
name: ${name}
full_batch_size: ${fullBatchSize->Int.toString}
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${consoleStateChain->ServedEvmChain.chainsYaml(
        ~hyperSync=[],
        ~rpc=[1],
        ~contracts=`
      - name: Token
        address: "${address}"`,
      )}
`,
    ~schema=`
type Order {
  id: ID!
  names: String!
}
`,
    ~handlers,
  )

// Two branches wait for an effect each, the second for less long, and log what
// they find of what the other did.
let unevenBranches = branchesScenario(
  ~name="uneven-branches-log",
  ~fullBatchSize=1,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const effectOf = (name: string, milliseconds: number) =>
  createEffect({ name, input: S.number, output: S.string, rateLimit: false }, async () => {
    await pause(milliseconds);
    return name;
  });
const effects = [effectOf("slow", 60), effectOf("fast", 20)];

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const id = event.block.number.toString();
  context.log.info("start " + id);
  await pause(10);
  await Promise.all(
    effects.map(async (effect) => {
      const name = await context.effect(effect, event.block.number);
      const names = (await context.Order.get(id))?.names ?? "";
      context.log.info(name + " after [" + names + "]");
      context.Order.set({ id, names: names + name });
    }),
  );
});
`,
)

// One branch waits for an effect that fails when called early, the other logs
// after rows it has at hand and then waits for its own.
let failingBranch = branchesScenario(
  ~name="failing-branch-log",
  ~fullBatchSize=100,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const failed = new Set<number>();
const price = createEffect(
  { name: "price", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    if (!failed.has(input)) {
      failed.add(input);
      throw new Error("not yet");
    }
    await pause(5);
    return input;
  },
);
const meta = createEffect(
  { name: "meta", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await pause(20);
    return input;
  },
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const block = event.block.number;
  await Promise.all([
    context.effect(price, block).then(() => context.log.info("price " + block)),
    (async () => {
      for (let read = 0; read < 6; read++) await context.Order.get("order" + read);
      context.log.info("token " + block);
      await context.effect(meta, block);
      context.log.info("meta " + block);
    })(),
  ]);
  context.log.info("done " + block);
});
`,
)

let linesAroundWaits = branchesScenario(
  ~name="lines-around-waits",
  ~fullBatchSize=1,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const effectOf = (name: string, milliseconds: number) =>
  createEffect({ name, input: S.number, output: S.string, rateLimit: false }, async ({ input, context }) => {
    // Block 3 may run while block 2 does: its call is to end after that one's.
    await pause(input === 3 ? 2 * milliseconds : milliseconds);
    context.log.info(name + " over " + input);
    return name;
  });
const slow = effectOf("slow", 400);
const fast = effectOf("fast", 100);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const block = event.block.number;
  if (block === 2) {
    for (const effect of [slow, fast]) {
      void context.effect(effect, block).then((name) => console.log(name + " unawaited " + block));
    }
    context.log.info("handled " + block);
  }
  if (block === 3) {
    context.log.info("asking " + block);
    await Promise.all([context.Order.get("none"), context.effect(slow, block)]);
    context.log.info("asked " + block);
  }
});
`,
)

let handlerMessages = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("uinfo")), Some(String(message))) => Some(message)
    | _ => None
    }
  )

describe("The lines of a handler that runs again", () => {
  Async.it("are of the run that counts", async t => {
    await consoleStateChain->ServedEvmChain.run(
      unevenBranches,
      async indexer =>
        t.expect(indexer->handlerMessages).toEqual(
          [1, 2, 3]->Array.flatMap(
            block => [`start ${block->Int.toString}`, "slow after []", "fast after []"],
          ),
        ),
    )
  })
})

describe("The lines of a handler beside an effect that fails at first", () => {
  Async.it("each print once", async t => {
    await consoleStateChain->ServedEvmChain.run(
      failingBranch,
      async indexer =>
        // Of an event's branches either may be first. Nothing comes after the last event's.
        t.expect(
          Array.fromInitializer(
            ~length=4,
            event => indexer->handlerMessages->Array.slice(~start=4 * event),
          )->Array.map(
            lines => (
              lines->Array.slice(~start=0, ~end=3)->Array.toSorted(String.compare),
              lines->Array.slice(~start=3, ~end=4),
            ),
          ),
        ).toEqual(
          [
            ...[1, 2, 3]->Array.map(
              block => (
                ["meta", "price", "token"]->Array.map(line => `${line} ${block->Int.toString}`),
                [`done ${block->Int.toString}`],
              ),
            ),
            ([], []),
          ],
        ),
    )
  })
})

describe("The lines of a handler around its waits", () => {
  Async.it("print once its event is handled, and as they come from then on", async t => {
    await consoleStateChain->ServedEvmChain.run(
      linesAroundWaits,
      async indexer =>
        t.expect(indexer->handlerMessages).toEqual([
          "handled 2",
          "fast over 2",
          "fast unawaited 2",
          "slow over 2",
          "slow unawaited 2",
          "slow over 3",
          "asking 3",
          "asked 3",
        ]),
    )
  })

  Async.it("print after 5 seconds where the handler is stuck", async t => {
    let release = ref(() => ())
    let released = Promise.make((resolve, _) => release := (() => resolve()))
    await scenario->Scenario.run(
      ~sources=[{chain: 1}],
      async (~indexer, ~source) => {
        let mock = source(1)
        mock.resolveGetHeightOrThrow(300)
        await mock.expectItemsQueries([
          {
            reply: Respond({
              items: [
                {
                  blockNumber: 5,
                  logIndex: 0,
                  handler: async _ => {
                    HandlerConsole.log("before the wait")
                    await released
                    HandlerConsole.log("after the wait")
                  },
                },
              ],
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
        await indexer.advanceTime(4_999)
        let early = indexer->handlerMessages
        await indexer.advanceTime(1)
        let stuck = indexer->handlerMessages
        release.contents()
        await indexer.getBatchWritePromise()
        t.expect((early, stuck, indexer->handlerMessages)).toEqual((
          [],
          ["before the wait"],
          ["before the wait", "after the wait"],
        ))
      },
    )
  })
})

describe("The console state of a held handler", () => {
  Async.it("is what it was as the handler made each call", async t => {
    await consoleStateChain->ServedEvmChain.run(
      consoleStateScenario,
      async indexer => {
        let messages = indexer->handlerMessages
        let isPauseTimed = message =>
          switch message->String.split(": ") {
          | ["pause", elapsed] =>
            elapsed->String.endsWith("ms") &&
            elapsed->Float.parseFloat >= 29. &&
            elapsed->Float.parseFloat < 1000.
          | _ => false
          }
        t.expect(
          messages->Array.map(message => message->isPauseTimed ? "pause timed" : message),
        ).toEqual(
          [1, 2, 3]->Array.flatMap(
            block => [
              `events: ${block->Int.toString}`,
              "group { step: 'before' }",
              "  { step: 'before' }",
              "pause timed",
              "chain 1",
            ],
          ),
        )
      },
    )
  })
})

let refusedReadScenario = Scenario.make(
  ~configYaml=`
name: lines-before-a-refused-read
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
        address: "${address}"
`,
  ~schema=`
type Price {
  id: ID!
  value: BigDecimal! @index
}
`,
  ~handlers=`
import { indexer, BigDecimal } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ context }) => {
  context.log.info("before the read");
  // Storage refuses NaN.
  await context.Price.getWhere({ value: { _eq: new BigDecimal(NaN) } });
});
`,
)

describe("The lines of a handler whose read storage refuses", () => {
  let refusal = Scenario.captureRefusal()
  refusedReadScenario->Scenario.it(
    "are printed, as they may tell why",
    ~sources=[{chain: 1}],
    ~onError=refusal.onError,
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(1)
      await mock.expectItemsQueries([
        {
          reply: Respond({
            items: [{event: "Token.Transfer", blockNumber: 1, logIndex: 0}],
            latestFetchedBlockNumber: 1,
          }),
        },
      ])
      let _ = await refusal.awaitStorageError()
      t.expect(
        indexer.allLogsAsJson()
        ->Array.filter(isHandlerLine)
        ->Array.map(line => line->Dict.get("msg")),
      ).toEqual([Some(String("before the read"))])
    },
  )
})
