import { deepEqual } from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findMissingDocPaths } from "./rules/docReferences.ts";
import { findEmDashes } from "./rules/emDashes.ts";
import { findEnvironmentReads } from "./rules/environmentReads.ts";
import { findFakedTimers } from "./rules/fakeTimers.ts";
import { findUnnamedHeightWaits } from "./rules/heightCalls.ts";
import { findListedPathsThatMoved, listedPaths } from "./rules/listedPaths.ts";
import { findUnannotatedMagic } from "./rules/magicAnnotation.ts";
import { findGuessedWaits } from "./rules/mockSteps.ts";
import { findPerformanceReads } from "./rules/performanceReads.ts";
import { findProcessEndListeners } from "./rules/processEnd.ts";
import { findRawFieldPaths } from "./rules/rawFieldPath.ts";
import { findUnsetDurations } from "./rules/reportedDurations.ts";
import type { file, violation } from "./rules/shared.ts";
import { blankComments } from "./rules/shared.ts";
import { findRealClockInSources } from "./rules/sourceClock.ts";
import { findLoggingInTests } from "./rules/testLogging.ts";
import { findTestingExportsInRuntime } from "./rules/testingExports.ts";
import { findHandWrittenPolls, findRealTimeOnVirtualTime } from "./rules/virtualTime.ts";

// A fixture holds one line for every pattern a rule matches and one for every
// case it spares, so a rule that loses either fails here.
const fileOf = (path: string, ...lines: string[]): file => ({ path, text: lines.join("\n") });
const violationsIn =
  (file: string) =>
  (...list: [line: number, title: string, fix: string][]): violation[] =>
    list.map(([line, title, fix]) => ({ file, line, title, fix }));

test("comments are blanked and strings are read, not searched for comments", () => {
  const source = [
    'let url = "http://a//b" // gone',
    "/* outer /* inner */ still gone */ let kept = 1",
    "let quote = '\"' // gone",
    "let label = `a // kept ${value /* gone */} b`",
  ].join("\n");
  deepEqual(
    { comments: blankComments(source).split("\n"), andStrings: blankComments(source, { andStrings: true }).split("\n") },
    {
      comments: [
        'let url = "http://a//b"        ',
        "                                   let kept = 1",
        "let quote = '\"'        ",
        "let label = `a // kept ${value           } b`",
      ],
      andStrings: [
        'let url = "           "        ',
        "                                   let kept = 1",
        "let quote = '\"'        ",
        "let label = `          ${value           }  `",
      ],
    },
  );
});

test("a zero delay or a poll ahead of a mock step", () => {
  const path = "packages/envio-tests/test/Guess_test.res";
  const stepsAfterADelay = [
    "expectBlockHashLookup",
    "expectHeightCalls",
    "respondUpTo",
    "drainPendingItemsQueries",
    "resolveGetHeightOrThrow",
    "resolveInitialHeight",
    "enterReorgThreshold",
  ];
  const deleteTheDelay = (step: string) =>
    `Delete the delay: \`${step}\` waits for what it answers, or answers only what is already pending.`;
  const nameTheQueries =
    "Replace the poll with `await mock.expectItemsQueries([...])` naming the queries (`reply: LeavePending` for ones answered later).";
  const bad = [
    fileOf(
      path,
      "await Utils.delay(0)",
      "// A comment between the two hides nothing.",
      "/* Nor does a block",
      "   comment. */",
      "await mock.expectItemsQueries([])",
      "Utils.delay(0)",
      "let pending = mock.pendingItemsQueries()",
      ...stepsAfterADelay.flatMap((step) => ["await Utils.delay(0)", `await mock.${step}(1)`]),
      "while mock.pendingItemsQueries()->Array.length === 0 {",
      "  ()",
      "}",
      "await waitUntil(() =>",
      "  mock.pendingItemsQueries()->Array.length > 0",
      ")",
    ),
  ];
  const good = [
    fileOf(
      path,
      "await Utils.delay(0)",
      "let value = compute()",
      "await mock.expectItemsQueries([])",
      "// await Utils.delay(0)",
      "await mock.expectItemsQueries([])",
      "while attempts.contents < 3 {",
      "  attempts := attempts.contents + 1",
      "}",
    ),
  ];
  deepEqual(
    { bad: findGuessedWaits(bad), good: findGuessedWaits(good) },
    {
      bad: violationsIn(path)(
        [1, "Utils.delay(0) before expectItemsQueries", deleteTheDelay("expectItemsQueries")],
        [6, "Utils.delay(0) before pendingItemsQueries", deleteTheDelay("pendingItemsQueries")],
        [8, "Utils.delay(0) before expectBlockHashLookup", deleteTheDelay("expectBlockHashLookup")],
        [10, "Utils.delay(0) before expectHeightCalls", deleteTheDelay("expectHeightCalls")],
        [12, "Utils.delay(0) before respondUpTo", deleteTheDelay("respondUpTo")],
        [14, "Utils.delay(0) before drainPendingItemsQueries", deleteTheDelay("drainPendingItemsQueries")],
        [
          16,
          "Utils.delay(0) before resolveGetHeightOrThrow",
          "Delete the delay: a height answer with no call pending is held for the next call.",
        ],
        [18, "Utils.delay(0) before resolveInitialHeight", deleteTheDelay("resolveInitialHeight")],
        [20, "Utils.delay(0) before enterReorgThreshold", deleteTheDelay("enterReorgThreshold")],
        [22, "Polling pendingItemsQueries", nameTheQueries],
        [25, "Polling pendingItemsQueries", nameTheQueries],
      ),
      good: [],
    },
  );
});

test("real time in a scenario on virtual time", () => {
  const path = "packages/envio-tests/test/Timing_test.res";
  const backOnTheClock = "packages/envio-tests/test/BackOnTheClock_test.res";
  const helper = "packages/envio-tests/test/helpers/Settle.res";
  const advanceInstead = (millis: number) =>
    `Replace it with \`await indexer.advanceTime(${millis})\`: the source layer's timers only fire when the test advances the clock.`;
  const bad = [
    fileOf(
      path,
      'let scenario = Scenario.make(~name="timing")',
      "",
      'scenario->Scenario.it("waits", ~virtualTime=true, async (~indexer, ~source) => {',
      "  while !handled.contents { await Utils.delay(50) }",
      "  let startedAt = Date.now()",
      "  let before = mock.getHeightOrThrowCalls->Array.length",
      "})",
      "",
      'scenario->Scenario.it("real", ~virtualTime=false, ~sourceTiming=fast, async (~indexer, ~source) => {',
      "  ()",
      "})",
      "",
      "Scenario.run(scenario, async (~indexer, ~source) => {",
      "  while !handled.contents { await Utils.delay(7) }",
      "})",
    ),
    fileOf(
      backOnTheClock,
      "// A real server answers these.",
      'let realScenario = Scenario.make(~name="real", ~virtualTime=false)',
      "",
      'realScenario->Scenario.it("one test on virtual time", ~virtualTime=true, async (~indexer, ~source) => {',
      "  while !handled.contents { await Utils.delay(5) }",
      "})",
    ),
    fileOf(
      helper,
      'scenario->Scenario.it("settles", async (~indexer, ~source) => {',
      "  await Utils.delay(5)",
      "})",
    ),
  ];
  const good = [
    fileOf(
      path,
      "// A real server answers this one.",
      'let realScenario = Scenario.make(~name="real", ~virtualTime=false)',
      "",
      'realScenario->Scenario.it("talks to the server", async (~indexer, ~source) => {',
      "  while !served.contents {",
      "    await Utils.delay(50)",
      "  }",
      "})",
      "",
      "Scenario.run(realScenario, async (~indexer, ~source) => {",
      "  while !served.contents {",
      "    await Utils.delay(50)",
      "  }",
      "})",
      "",
      'let scenario = Scenario.make(~name="virtual")',
      "",
      'scenario->Scenario.it("advances", async (~indexer, ~source) => {',
      "  await indexer.advanceTime(50)",
      "  // Real time: the handler body runs off the clock.",
      "  while !handled.contents {",
      "    await Utils.delay(5)",
      "  }",
      "  let startedAt = Date.now()",
      "  let latest = mock.getHeightOrThrowCalls->Array.length - 1",
      "})",
      "",
      'scenario->Scenario.it("off the clock", ~virtualTime=false, async (~indexer, ~source) => { // a real server',
      "  while !served.contents {",
      "    await Utils.delay(50)",
      "  }",
      "})",
      "",
      "// A real server answers these too.",
      "let makeRealScenario = (~name) => Scenario.make(~name, ~virtualTime=false)",
      "",
      "makeRealScenario(",
      '  ~name="made",',
      ")->Scenario.it(",
      '  "made by a function of the file\'s own",',
      "  async (~indexer, ~source) => {",
      "    while !served.contents {",
      "      await Utils.delay(50)",
      "    }",
      "  },",
      ")",
    ),
    fileOf(
      "packages/envio-tests/test/helpers/Scenario.res",
      "let it = (scenario, name, ~virtualTime=true, body) => runScenario(scenario, ~virtualTime, body)",
      "let onRealTime = (scenario, body) => runScenario(scenario, ~virtualTime=false, body)",
    ),
  ];
  deepEqual(
    { bad: findRealTimeOnVirtualTime(bad), good: findRealTimeOnVirtualTime(good) },
    {
      bad: [
        ...violationsIn(path)(
          [3, "~virtualTime=true is the default", "Delete it: scenarios run on virtual time unless they opt out."],
          [
            9,
            "~virtualTime=false without a reason",
            "Say on the line above why this test needs real time, such as a source talking to a real server.",
          ],
          [4, "Utils.delay(50) on virtual time", advanceInstead(50)],
          [
            5,
            "Reading the real clock on virtual time",
            "Time the scenario by how far it advanced: real time says nothing about when a virtual timer fired.",
          ],
          [
            6,
            "Counting height calls by hand on virtual time",
            "Replace the count with `await mock.expectNewHeightCalls(n)` at the step that causes the polls.",
          ],
          [
            9,
            "~sourceTiming on real time",
            "Drop `~virtualTime=false` and drive its timers with `await indexer.advanceTime(ms)`.",
          ],
          [14, "Utils.delay(7) on virtual time", advanceInstead(7)],
        ),
        ...violationsIn(backOnTheClock)([5, "Utils.delay(5) on virtual time", advanceInstead(5)]),
        ...violationsIn(helper)([2, "Utils.delay(5) on virtual time", advanceInstead(5)]),
      ],
      good: [],
    },
  );
});

test("a fixed real delay in a scenario test", () => {
  const path = "packages/envio-tests/test/Absence_test.res";
  const fix =
    "Replace it with `await indexer.advanceTime(ms)`, which fires what is due and returns once the " +
    "indexer has settled. Wait for real I/O by polling for what it brings.";
  const bad = [
    fileOf(
      path,
      'let scenario = Scenario.make(~name="absence", ~virtualTime=false) // a real server',
      "",
      'Async.it("stops polling for a new block", async t => {',
      "  await scenario->Scenario.run(async (~indexer, ~source) => {",
      "    // Real time: a handler that would run does so within a few turns.",
      "    await Utils.delay(50)",
      "  })",
      "  await Utils.delay(1_000)",
      "  while Date.now() -. quietSince.contents < 1_000. {",
      "    await Utils.delay(10)",
      "  }",
      "})",
    ),
  ];
  const good = [
    fileOf(
      path,
      'let scenario = Scenario.make(~name="absence")',
      "",
      'scenario->Scenario.it("waits for what it asserts", async (~indexer, ~source) => {',
      "  // Real time: the server answers over local I/O.",
      "  while (",
      "    !(await served()) &&",
      "      Date.now() < deadline",
      "  ) {",
      "    await Utils.delay(10)",
      "  }",
      "  let rec waitForRow = async () =>",
      "    if !(await hasRow()) {",
      "      // Real time: the row lands over local I/O.",
      "      await Utils.delay(10)",
      "      await waitForRow()",
      "    }",
      "  let item = {",
      "    handler: async _ => {",
      "      // Real time: a handler still running when its batch would time out.",
      "      await Utils.delay(1)",
      "    },",
      "  }",
      "})",
    ),
    fileOf(
      "packages/envio-tests/test/Throttler_test.res",
      'it("throttles", async () => {',
      "  await Utils.delay(50)",
      "})",
    ),
    fileOf(
      "packages/envio-tests/test/helpers/Scenario.res",
      "let waitUntil = async predicate => {",
      "  await Utils.delay(1)",
      "}",
      "let run = (scenario, body) => Scenario.run(scenario, body)",
    ),
  ];
  deepEqual(
    { bad: findRealTimeOnVirtualTime(bad), good: findRealTimeOnVirtualTime(good) },
    {
      bad: violationsIn(path)(
        [6, "A fixed Utils.delay(50) in a scenario test", fix],
        [8, "A fixed Utils.delay(1_000) in a scenario test", fix],
        [10, "A fixed Utils.delay(10) in a scenario test", fix],
      ),
      good: [],
    },
  );
});

test("a real wait after advanceTime", () => {
  const path = "packages/envio-tests/test/Stepping_test.res";
  const fix =
    "Delete it: `advanceTime` returns once the indexer has settled, its source requests out on the " +
    "network included.";
  const bad = [
    fileOf(
      path,
      'scenario->Scenario.it("steps", async (~indexer, ~source) => {',
      "  while !exited.contents {",
      "    await indexer.advanceTime(500)",
      "    // Real time: every request resolves on real local I/O.",
      "    await Utils.delay(5)",
      "  }",
      "})",
    ),
  ];
  const good = [
    fileOf(
      path,
      'scenario->Scenario.it("steps", async (~indexer, ~source) => {',
      "  while !exited.contents {",
      "    await indexer.advanceTime(500)",
      "  }",
      "  // Real time: the server answers over local I/O.",
      "  while !served.contents {",
      "    await Utils.delay(5)",
      "  }",
      "})",
    ),
  ];
  deepEqual(
    { bad: findRealTimeOnVirtualTime(bad), good: findRealTimeOnVirtualTime(good) },
    { bad: violationsIn(path)([5, "A real wait after advanceTime", fix]), good: [] },
  );
});

test("one event loop turn in a scenario test", () => {
  const path = "packages/envio-tests/test/Turn_test.res";
  const fix =
    "Replace it with `await indexer.advanceTime(0)`, which returns once the indexer has settled, " +
    "however many turns that takes.";
  const bad = [
    fileOf(
      path,
      'scenario->Scenario.it("turns", async (~indexer, ~source) => {',
      "  source.resolveGetHeightOrThrow(100)",
      "  await Utils.delay(0)",
      "})",
    ),
  ];
  const good = [
    fileOf(
      path,
      'scenario->Scenario.it("turns", async (~indexer, ~source) => {',
      "  await indexer.advanceTime(0)",
      "  while !served.contents {",
      "    await Utils.delay(0)",
      "  }",
      "})",
    ),
    fileOf("packages/envio-tests/test/helpers/Turns.res", "let turn = () => Utils.delay(0)"),
  ];
  deepEqual(
    { bad: findRealTimeOnVirtualTime(bad), good: findRealTimeOnVirtualTime(good) },
    { bad: violationsIn(path)([3, "One event loop turn in a scenario test", fix]), good: [] },
  );
});

test("a fixed count of turns in a for loop", () => {
  const path = "packages/envio-tests/test/Counted_test.res";
  const fix =
    "Replace it with `await indexer.advanceTime(0)`, which returns once the indexer has settled, " +
    "however many turns that takes.";
  const bad = [
    fileOf(
      path,
      'scenario->Scenario.it("counts", async (~indexer, ~source) => {',
      "  for _ in 0 to 300 {",
      "    if source.pendingItemsQueries->Utils.Array.notEmpty {",
      "      source.drainPendingItemsQueries()",
      "    }",
      "    await Utils.delay(0)",
      "  }",
      "})",
    ),
  ];
  const good = [
    fileOf(
      path,
      'scenario->Scenario.it("counts", async (~indexer, ~source) => {',
      "  for _ in 0 to 600 {",
      "    if !exited.contents {",
      "      await Utils.delay(0)",
      "    }",
      "  }",
      "})",
    ),
  ];
  deepEqual(
    { bad: findRealTimeOnVirtualTime(bad), good: findRealTimeOnVirtualTime(good) },
    { bad: violationsIn(path)([6, "One event loop turn in a scenario test", fix]), good: [] },
  );
});

test("a real sleep in a test", () => {
  const path = "packages/envio-tests/test/handlers/Late_test.res";
  const fix =
    "Await what the sleep waits for: have the code that runs late resolve a promise the test awaits. " +
    "For a delay that is the point of the test, such as a slow store, say so on a `// Real time:` line above.";
  const bad = [
    fileOf(
      path,
      "await indexer.process({ chains: {} });",
      "await new Promise((resolve) => setTimeout(resolve, 10));",
      'new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),',
    ),
  ];
  const good = [
    fileOf(
      path,
      "await Promise.all(state.lateAdds);",
      "await new Promise((resolve) => setTimeout(resolve, 0));",
      "// Real time: every storage call answers 25 ms late.",
      "const slow = () => new Promise(resolve => setTimeout(resolve, 25));",
    ),
  ];
  deepEqual(
    { bad: findHandWrittenPolls(bad), good: findHandWrittenPolls(good) },
    {
      bad: violationsIn(path)([2, "A real sleep in a test", fix], [3, "A real sleep in a test", fix]),
      good: [],
    },
  );
});

test("a deadline poll written by hand", () => {
  const path = "packages/envio-tests/test/Served_test.res";
  const fix =
    "Poll with `Scenario.waitUntil(predicate, ~message)`, or `Scenario.waitUntilAsync` for a condition that " +
    "awaits: it is bounded, and when it times out it names what it waited for.";
  const bad = [
    fileOf(
      path,
      "let waitForSeen = async (indexer, id) => {",
      "  let deadline = Date.now() +. 10_000.",
      "  while !(await seen(indexer, id)) {",
      "    if Date.now() > deadline {",
      '      JsError.throwWithMessage("Timed out")',
      "    }",
      "    await Utils.delay(10)",
      "  }",
      "}",
      "let untilGone = async child => {",
      "  let rec until = async deadline =>",
      "    if child.connected && Date.now() < deadline {",
      "      await Utils.delay(10)",
      "      await until(deadline)",
      "    }",
      "  await until(Date.now() +. 3000.)",
      "}",
    ),
  ];
  const good = [
    fileOf(
      path,
      "let waitForSeen = (indexer, id) =>",
      "  Scenario.waitUntilAsync(async () => await seen(indexer, id), ~message=`${id} to be indexed`)",
      "let serialize = value => {",
      "  // Real time: serialization that burns CPU for a while.",
      "  let until = Date.now() +. serializeMillis",
      "  while Date.now() < until {",
      "    ()",
      "  }",
      "  value",
      "}",
    ),
    fileOf(
      "packages/envio-tests/test/helpers/Scenario.res",
      "let waitUntilAsync = async (predicate, ~message, ~timeoutMs=5000.) => {",
      "  let deadline = Date.now() +. timeoutMs",
      "  while !(await predicate()) {",
      "    await Utils.delay(1)",
      "  }",
      "}",
    ),
  ];
  deepEqual(
    { bad: findHandWrittenPolls(bad), good: findHandWrittenPolls(good) },
    {
      bad: violationsIn(path)([2, "A deadline poll written by hand", fix], [16, "A deadline poll written by hand", fix]),
      good: [],
    },
  );
});

test("a test waiting for a height call it doesn't name", () => {
  const path = "packages/envio-tests/test/Height_test.res";
  const bad = [fileOf(path, "await mock.waitForHeightCall()")];
  const good = [
    fileOf("packages/envio-tests/test/helpers/Scenario.res", "await mock.waitForHeightCall()"),
    fileOf(path, "// await mock.waitForHeightCall()", "/* await mock.waitForHeightCall() */"),
  ];
  deepEqual(
    { bad: findUnnamedHeightWaits(bad), good: findUnnamedHeightWaits(good) },
    {
      bad: violationsIn(path)([
        1,
        "waitForHeightCall in a test",
        "Name the call with `await mock.expectNewHeightCalls(n)`, or answer the first height with `Scenario.resolveInitialHeight`.",
      ]),
      good: [],
    },
  );
});

test("vitest's fake timers", () => {
  const typescript = "packages/envio-tests/test/Timers.test.ts";
  const rescript = "packages/envio-tests/test/Timers_test.res";
  const fix =
    "Move time on the clock the code was given instead: `await indexer.advanceTime(ms)` for a scenario, or a `VirtualClock` passed as the module's clock for a unit test.";
  const bad = [
    fileOf(
      typescript,
      "vi.useFakeTimers();",
      "vi.advanceTimersByTime(5);",
      "vi.runAllTimers();",
      "vi.runOnlyPendingTimers();",
      "vi.runToLastTimerAsync();",
      "vi.setSystemTime(0);",
    ),
    fileOf(rescript, "Vi.useFakeTimers()"),
  ];
  const good = [
    fileOf(typescript, "// vi.useFakeTimers() is refused here.", "clock.advance(5);"),
    fileOf("packages/envio-tests/test/notes.md", "vi.useFakeTimers()"),
    fileOf("packages/envio/src/Clock.res", "Vi.useFakeTimers()"),
  ];
  deepEqual(
    { bad: findFakedTimers(bad), good: findFakedTimers(good) },
    {
      bad: [
        ...violationsIn(typescript)(
          [1, "vi.useFakeTimers fakes vitest's timers", fix],
          [2, "vi.advanceTimersByTime fakes vitest's timers", fix],
          [3, "vi.runAllTimers fakes vitest's timers", fix],
          [4, "vi.runOnlyPendingTimers fakes vitest's timers", fix],
          [5, "vi.runToLastTimerAsync fakes vitest's timers", fix],
          [6, "vi.setSystemTime fakes vitest's timers", fix],
        ),
        ...violationsIn(rescript)([1, "Vi.useFakeTimers fakes vitest's timers", fix]),
      ],
      good: [],
    },
  );
});

test("the real clock in the source layer", () => {
  const poller = "packages/envio/src/sources/Poller.res";
  const onTheClock =
    "on the clock the module was given: a virtual-time scenario only sees and moves time that goes through it.";
  const timeouts = `Use \`clock.setTimeout(~label, ...)\` and \`clock.clearTimeout\` ${onTheClock}`;
  const now = `Use \`clock.now()\` ${onTheClock}`;
  const clocked = ["processing/LoadLayer.res", "processing/EffectState.res", "utils/Throttler.res"].map(
    (name) => `packages/envio/src/${name}`,
  );
  const bad = [
    fileOf(
      poller,
      "let timer = setTimeout(() => poll(), 1000)",
      "clearTimeout(timer)",
      "let ticker = setInterval(() => poll(), 1000)",
      "let startedAt = Date.now()",
      "let jitter = Math.random()",
      "await Utils.delay(10)",
    ),
    ...clocked.map((path) => fileOf(path, "let startedAt = Date.now()")),
  ];
  const good = [
    fileOf(
      poller,
      'let timer = clock.setTimeout(~label="poll", () => poll(), 1000)',
      "let cleared = unsetTimeout(timer)",
      "// setTimeout(() => poll(), 1000)",
    ),
    fileOf("packages/envio/src/sources/Poller.resi", "let timer = setTimeout(() => poll(), 1000)"),
    fileOf("packages/envio/src/Main.res", "let startedAt = Date.now()"),
  ];
  deepEqual(
    { bad: findRealClockInSources(bad), good: findRealClockInSources(good) },
    {
      bad: [
        ...violationsIn(poller)(
          [1, "setTimeout(...) on the real clock", timeouts],
          [2, "clearTimeout(...) on the real clock", timeouts],
          [3, "setInterval(...) on the real clock", timeouts],
          [4, "Date.now(...) on the real clock", now],
          [5, "Math.random(...) on the real clock", `Use \`clock.random()\` ${onTheClock}`],
          [6, "Utils.delay(...) on the real clock", `Use \`clock->Clock.delay(~label, millis)\` ${onTheClock}`],
        ),
        ...clocked.flatMap((path) => violationsIn(path)([1, "Date.now(...) on the real clock", now])),
      ],
      good: [],
    },
  );
});

test("a reported duration timed on Performance", () => {
  const path = "packages/envio/src/EventProcessing.res";
  const fix =
    "Time it on the run's clock (`clock->Clock.readTimeRef`, then `Clock.secondsSince`), so a scenario sets the duration with `indexer.delay` and `advanceTime` and asserts it exactly.";
  const bad = [fileOf(path, "let startedAt = Performance.now()", "let took = startedAt->Performance.secondsSince")];
  const good = [
    fileOf("packages/envio/src/storage/Storage.res", "let startedAt = Performance.now()"),
    fileOf("packages/envio/src/bindings/Performance.res", "let secondsSince = start => (now() -. start) /. 1000."),
    fileOf("packages/envio/src/bindings/Clock.res", "let startedAt = Performance.now()"),
    fileOf("packages/envio-tests/test/Timing_test.res", "let startedAt = Performance.now()"),
    fileOf(path, "// let startedAt = Performance.now()"),
  ];
  deepEqual(
    { bad: findPerformanceReads(bad), good: findPerformanceReads(good) },
    {
      bad: violationsIn(path)(
        [1, "Performance.now times on the real clock", fix],
        [2, "Performance.secondsSince times on the real clock", fix],
      ),
      good: [],
    },
  );
});

test("a duration nothing set", () => {
  const path = "packages/envio-tests/test/Duration_test.res";
  const waitOnTheClock = (millis: number) =>
    `Wait with \`await indexer.delay(${millis})\` and let the test pass it with \`await indexer.advanceTime(${millis})\`: the handler then takes exactly that long.`;
  const assertTheValue =
    "Assert its exact value: make the time pass with `indexer.delay` and `advanceTime`. For a metric of real work that virtual time can't set, say why on a `// Real time:` line above.";
  const bad = [
    fileOf(
      path,
      "handler: async _ => await Utils.delay(5),",
      "preloadHandler: async _ => await Utils.delay(6),",
      "contractRegister: async _ => await Utils.delay(7),",
      'Assert.ok(metric("envio_handler_seconds_total") > 0.)',
      'Assert.ok(metric("envio_preload_seconds") > 0)',
      "",
      "let stalled =",
      '  metric("envio_stall_seconds")',
      "  ->Option.getOr(0.)",
      "Assert.ok(stalled > 0.)",
      "",
      "let item = {",
      "  handler: async args => {",
      '    args.context.entity.set({id: "1"})',
      "    // Real time: a handler still running when its batch would time out.",
      "    await Utils.delay(1)",
      "  },",
      "}",
    ),
  ];
  const good = [
    fileOf(
      path,
      "handler: async _ => await indexer.delay(5),",
      "handler: async _ => await Utils.delay(0),",
      "// Real time: the write goes to a real database.",
      'Assert.ok(metric("envio_storage_write_seconds_total") > 0.)',
      "",
      'Assert.ok(metric("envio_handler_seconds_total") > 0.5)',
      "",
      "let count = events->Array.length",
      "Assert.ok(count > 0)",
      "",
      "let item = {",
      "  handler: async _ => {",
      "    while !released.contents {",
      "      await Utils.delay(1)",
      "    }",
      "  },",
      "}",
    ),
    fileOf("packages/envio-tests/test/helpers/SlowHandler.res", "handler: async _ => await Utils.delay(5),"),
  ];
  deepEqual(
    { bad: findUnsetDurations(bad), good: findUnsetDurations(good) },
    {
      bad: violationsIn(path)(
        [1, "A handler that takes time with Utils.delay(5)", waitOnTheClock(5)],
        [2, "A handler that takes time with Utils.delay(6)", waitOnTheClock(6)],
        [3, "A handler that takes time with Utils.delay(7)", waitOnTheClock(7)],
        [4, "A duration metric asserted as more than zero", assertTheValue],
        [5, "A duration metric asserted as more than zero", assertTheValue],
        [10, "A duration metric asserted as more than zero", assertTheValue],
        [16, "A handler that takes time with Utils.delay(1)", waitOnTheClock(1)],
      ),
      good: [],
    },
  );
});

test("Utils.magic without its types", () => {
  const path = "packages/envio/src/Cast.res";
  const title = "Utils.magic without its types";
  const fix =
    "Write both ends: `value->(Utils.magic: inputType => outputType)`. A bare cast takes whatever types inference hands it, so a change upstream changes what it casts and nothing fails.";
  const bad = [
    fileOf(
      path,
      "let params: Internal.eventParams = payload->Utils.magic",
      "let cast = Utils.magic",
      "let label = `id ${id->Utils.magic}`",
      'let url = "http://a//b" let viaUrl = b->Utils.magic',
      "let quote = '\"' let viaQuote = b->Utils.magic",
      "/* outer /* inner */ still a comment */ let afterComment = b->Utils.magic",
    ),
  ];
  const good = [
    fileOf(
      path,
      "// Utils.magic alone in a comment is not a cast.",
      'let params = payload->(Utils.magic: {"id": bigint} => Internal.eventParams)',
      "let fields = selection->(",
      "  Utils.magic: array<Internal.evmTransactionField> => array<string>",
      ")",
      'let hint = "write value->Utils.magic with its types"',
      "let source = `x->Utils.magic`",
      "/* a block comment: x->Utils.magic",
      "   /* nested */ still x->Utils.magic */",
      "let other = value->MyUtils.magic",
    ),
    fileOf("packages/cli/templates/static/greeter/src/Handlers.res", "let params = payload->Utils.magic"),
    fileOf("packages/envio/src/Cast.resi", "let cast: 'a => 'b // Utils.magic"),
  ];
  deepEqual(
    { bad: findUnannotatedMagic(bad), good: findUnannotatedMagic(good) },
    {
      bad: violationsIn(path)([1, title, fix], [2, title, fix], [3, title, fix], [4, title, fix], [5, title, fix], [6, title, fix]),
      good: [],
    },
  );
});

test("%raw naming a field path", () => {
  const path = "packages/envio-tests/test/helpers/Backend.res";
  const checkedByTheCompiler = "the compiler checks a binding's name and type, and reads nothing inside %raw.";
  const bindIt = (named: string) => `Bind it with \`@val external name: type = "${named}"\`: ${checkedByTheCompiler}`;
  const bad = [
    fileOf(
      path,
      "let backend = %raw(`process.env.ENVIO_TEST_STORAGE`)->Nullable.toOption",
      "let log: string => unit = %raw(`console.log`)",
      'let fetch = %raw("globalThis.fetch")',
      "let now = %raw(`",
      "  performance.now",
      "`)",
    ),
  ];
  const good = [
    fileOf(
      path,
      "let log: string => unit = %raw(`message => console.log(message)`)",
      "let empty = %raw(`null`)",
      "let half = %raw(`0.5`)",
      "let keys = %raw(`Object.keys(value)`)",
      "// let backend = %raw(`process.env.ENVIO_TEST_STORAGE`)",
    ),
    fileOf("packages/cli/templates/static/greeter/src/Handlers.res", "let log = %raw(`console.log`)"),
    fileOf("packages/envio/src/run/Main.res", "let token = %raw(`process.env.ENVIO_API_TOKEN`)"),
  ];
  deepEqual(
    { bad: findRawFieldPaths(bad), good: findRawFieldPaths(good) },
    {
      bad: violationsIn(path)(
        [
          1,
          "%raw reading process.env.ENVIO_TEST_STORAGE",
          `Read it with \`NodeJs.Process.process.env->Dict.get("ENVIO_TEST_STORAGE")\`: ${checkedByTheCompiler}`,
        ],
        [2, "%raw reading console.log", bindIt("console.log")],
        [3, "%raw reading globalThis.fetch", bindIt("globalThis.fetch")],
        [4, "%raw reading performance.now", bindIt("performance.now")],
      ),
      good: [],
    },
  );
});

test("logging in a test", () => {
  const path = "packages/envio-tests/test/Noisy_test.res";
  const fix =
    "Delete it, or assert on what it showed: nobody reads a test's output. A run's own log lines are in `indexer.infoAndAboveLogs()`.";
  const bad = [
    fileOf(
      path,
      "Console.log(result)",
      'Js.log2("result", result)',
      "Js.Console.log(result)",
      '@val external say: string => unit = "console.log"',
      "let warn = %raw(`message => console.warn(message)`)",
    ),
  ];
  const good = [
    fileOf("packages/envio-tests/test/fixtures/ConsoleOrder.res", 'Console.log("a line")'),
    fileOf(
      "packages/envio-tests/test/handlers/HandlerLogs_test.res",
      '@val external log: string => unit = "console.log"',
    ),
    fileOf("packages/envio/src/Logger.res", "Console.log(line)"),
    fileOf(
      "packages/envio-tests/test/Quiet_test.res",
      "// Console.log(result)",
      "/* console.log(result) */",
      "TestConsole.lines()",
      "let consoleLines = []",
    ),
  ];
  deepEqual(
    { bad: findLoggingInTests(bad), good: findLoggingInTests(good) },
    {
      bad: violationsIn(path)(
        [1, "Console.log in a test", fix],
        [2, "Js.log2 in a test", fix],
        [3, "Js.Console.log in a test", fix],
        [4, "console.log in a test", fix],
        [5, "console.warn in a test", fix],
      ),
      good: [],
    },
  );
});

test("the runtime reading the environment", () => {
  const path = "packages/envio/src/processing/Batch.res";
  const fix = "Read it in packages/cli/src/config_parsing/indexer_env.rs, add it to IndexerEnv.t, and read it from config.env.";
  const supervisor = "packages/envio/src/run/Supervisor.res";
  const core = "packages/envio/src/Core.res";
  const bad = [
    fileOf(
      path,
      'let size = NodeJs.Process.process.env->Dict.get("ENVIO_BATCH_SIZE")',
      "let token = %raw(`process.env.ENVIO_API_TOKEN`)",
      '@module("dotenv") external loadDotenv: unit => unit = "config"',
    ),
    // A module that moves the environment for one reason may not read it for another.
    fileOf(supervisor, "let env = NodeJs.Process.process.env->Dict.copy"),
    fileOf(core, '@val external home: option<string> = "process.env.HOME"'),
  ];
  const good = [
    fileOf("packages/envio/src/Bin.res", "let setEnvVar: (string, string) => unit = %raw(`(k, v) => { process.env[k] = v; }`)"),
    fileOf("packages/envio/src/IndexerEnv.res", "%%raw(`import 'dotenv/config'`)"),
    fileOf(
      core,
      "  var preBuilt = process.env.ENVIO_DEV_ADDON;",
      "  process.env.ENVIO_DEV_ADDON = nodePath;",
      '@val external npmUserAgent: option<string> = "process.env.npm_config_user_agent"',
    ),
    fileOf(path, "// process.env is read in Rust.", "let size = config.env.batchSize"),
    fileOf("packages/envio/src/processing/Batch.resi", "let size: int = %raw(`process.env.SIZE`)"),
    fileOf("packages/envio-tests/test/helpers/TestClickHouse.res", 'NodeJs.Process.process.env->Dict.get("X")'),
  ];
  deepEqual(
    { bad: findEnvironmentReads(bad), good: findEnvironmentReads(good) },
    {
      bad: [
        ...violationsIn(path)(
          [1, "Reads the environment in ReScript", fix],
          [2, "Reads the environment in ReScript", fix],
          [3, "Reads the environment in ReScript", fix],
        ),
        ...violationsIn(supervisor)([1, "Reads the environment in ReScript", fix]),
        ...violationsIn(core)([1, "Reads the environment in ReScript", fix]),
      ],
      good: [],
    },
  );
});

test("a runtime module listening for the process ending", () => {
  const path = "packages/envio/src/run/Main.res";
  const fix =
    "Pass what has to finish to `Core.getAddon().finishOnProcessEnd`, which runs it on exit and on a signal, and ends the process even as a container's PID 1.";
  const bad = [
    fileOf(
      path,
      'NodeJs.Process.onSignal("SIGTERM", stop)',
      "NodeJs.Process.kill(NodeJs.Process.pid, signal)->ignore",
      'let listen = %raw(`() => process.once("SIGINT", stop)`)',
      "NodeJs.Process.onExit(() => tui->stop)",
    ),
  ];
  const good = [
    fileOf(
      path,
      "// NodeJs.Process.onSignal in a comment",
      "Core.getAddon().finishOnProcessEnd(() => tui->stop)",
      'child->NodeJs.ChildProcess.Child.kill("SIGTERM")->ignore',
      "child->NodeJs.ChildProcess.Child.onExit((_, _) => ())",
      "~onExit=() => resolve(),",
    ),
    fileOf("packages/envio/src/run/Supervisor.res", 'NodeJs.Process.onSignal("SIGTERM", stop)'),
    fileOf("packages/envio/src/bindings/NodeJs.res", '@val @scope("process") external onSignal: (string, unit => unit) => unit = "on"'),
  ];
  deepEqual(
    { bad: findProcessEndListeners(bad), good: findProcessEndListeners(good) },
    {
      bad: violationsIn(path)(
        [1, "Listens for the process ending", fix],
        [2, "Listens for the process ending", fix],
        [3, "Listens for the process ending", fix],
        [4, "Listens for the process ending", fix],
      ),
      good: [],
    },
  );
});

test("the runtime reaching the addon's testing exports", () => {
  const path = "packages/envio/src/run/Runtime.res";
  const fix =
    "Call it from `packages/envio/src/testing/` or from a test. The `testing` namespace is for tests only; what an indexer run needs belongs in the main addon.";
  const bad = [
    fileOf(
      path,
      "let clock = Core.getAddon().testing.virtualClock",
      "Core.Testing.addScriptedEvent(registrations, ~chainId, event)",
      "let config = Config.Testing.fromUserApi(yaml)",
    ),
  ];
  const good = [
    fileOf(path, "// Core.Testing in a comment", "let addon = Core.getAddon()", "let testingMode = true"),
    fileOf("packages/envio/src/Core.res", "getAddon().testing.indexerTypes(config)"),
    fileOf("packages/envio/src/Config.res", "Core.Testing.projectConfigFromUserApi(yaml, options)"),
    fileOf("packages/envio/src/testing/TestIndexer.res", "Config.Testing.fromUserApi(yaml)"),
    fileOf("packages/envio-tests/test/helpers/VirtualClock.res", "Core.getAddon().testing.virtualClock"),
  ];
  deepEqual(
    { bad: findTestingExportsInRuntime(bad), good: findTestingExportsInRuntime(good) },
    {
      bad: violationsIn(path)(
        [1, "Reaches the addon's testing exports", fix],
        [2, "Reaches the addon's testing exports", fix],
        [3, "Reaches the addon's testing exports", fix],
      ),
      good: [],
    },
  );
});

test("a doc naming a path that isn't there", () => {
  const skill = ".claude/skills/testing/SKILL.md";
  const fix =
    "Name where it lives now, or drop the sentence if it is gone. A path the build generates takes a placeholder, as in `<project>/.envio/types.d.ts`, and a word that is no path at all loses its backticks.";
  const missing = (line: number, word: string): [number, string, string] => [
    line,
    `\`${word}\` is not a path in the repo`,
    fix,
  ];
  const tracked = [
    fileOf("rust-toolchain.toml", ""),
    fileOf("packages/cli/src/lib.rs", ""),
    fileOf("packages/cli/src/config_parsing/human_config.rs", ""),
    fileOf("packages/envio-tests/test/HandlerLogs_test.res", ""),
    fileOf("scenarios/test_codegen/config.yaml", ""),
  ];
  const bad = [
    ...tracked,
    fileOf(
      "CLAUDE.md",
      "- Metrics live in `packages/envio/src/Prometheus.res`.",
      "- Config is parsed by `human_config.rs`, then `system_config.rs`.",
      "- Run `pnpm vitest run test/Missing_test.res` for one file.",
      "- Templates live in `templates/`.",
      "- The cast is at `packages/gone/Gone.res:7`.",
      "```bash",
      "pnpm vitest run test/Gone_test.res.mjs   # see packages/gone/notes.md, then (packages/gone/more.md)",
      "```",
      "~~~",
      "cat packages/gone/tilde.md",
      "~~~",
    ),
    fileOf(skill, "See `test/helpers/Gone.res`."),
  ];
  const good = [
    ...tracked,
    fileOf(
      "CLAUDE.md",
      "- Rust CLI: `packages/cli`, entry `src/lib.rs`, parsing in `src/config_parsing/`, pinned by `rust-toolchain.toml`.",
      "- Scenario projects: `scenarios/` (`test_codegen`).",
      "- Never edit `<project>/.envio/`; logs land in `.test-logs/*.jsonl`.",
      "- `pnpm`, not `npm`. Read `.res` modules. See `Scenario.it` and `packages/cli/src/lib.rs:12`.",
      "- Run `cd packages/cli && cargo test --lib config_parsing`, or `pnpm vitest run test/HandlerLogs_test.res.mjs`.",
      "- Prose naming packages/nowhere is not checked, nor is `../outside/the-repo` or `@types/node`.",
      "- Read `git diff origin/main...HEAD` before anything else.",
      "",
      "```bash",
      "(cd scenarios/test_codegen && pnpm test)   # config.yaml, then ./packages/cli",
      "```",
    ),
    fileOf("README.md", "Not a contributor doc: `packages/nowhere/Gone.res`."),
  ];
  deepEqual(
    { bad: findMissingDocPaths(bad), good: findMissingDocPaths(good) },
    {
      bad: [
        ...violationsIn("CLAUDE.md")(
          missing(1, "packages/envio/src/Prometheus.res"),
          missing(2, "system_config.rs"),
          missing(3, "test/Missing_test.res"),
          missing(4, "templates/"),
          missing(5, "packages/gone/Gone.res:7"),
          missing(7, "test/Gone_test.res.mjs"),
          missing(7, "packages/gone/notes.md,"),
          missing(7, "(packages/gone/more.md)"),
          missing(10, "packages/gone/tilde.md"),
        ),
        ...violationsIn(skill)(missing(1, "test/helpers/Gone.res")),
      ],
      good: [],
    },
  );
});

test("an em dash anywhere in the repo", () => {
  const dash = "\u2014";
  const fix = "The repo writes no em dash. Use a comma, a colon or two sentences.";
  const title = "An em dash";
  const comment = "packages/cli/src/executor/mod.rs";
  const rescript = "packages/envio/src/run/HostState.res";
  const testFile = "packages/envio-tests/test/Dash_test.res";
  const readme = "README.md";
  const bad = [
    fileOf(comment, "fn a() {}", `// A comment ${dash} read by contributors.`, `/// A doc comment ${dash} too.`),
    fileOf(rescript, `/* A block ${dash}`, "   comment. */", `let help = "No blocks ${dash} an empty range"`),
    fileOf(testFile, `let input = "a ${dash} b"`),
    fileOf(readme, `A readme ${dash} for everyone.`),
  ];
  const good = [fileOf(comment, "// A range: 1\u20132, an en dash.")];
  deepEqual(
    { bad: findEmDashes(bad), good: findEmDashes(good) },
    {
      bad: [
        ...violationsIn(comment)([2, title, fix], [3, title, fix]),
        ...violationsIn(rescript)([1, title, fix], [3, title, fix]),
        ...violationsIn(testFile)([1, title, fix]),
        ...violationsIn(readme)([1, title, fix]),
      ],
      good: [],
    },
  );
});

test("a path a rule lists that is no longer in the repo", () => {
  const renamed = [
    "packages/envio/src/processing/LoadLayer.res",
    "packages/envio/src/utils/Clock.res",
    "packages/envio/src/Bin.res",
    "packages/envio-tests/test/fixtures/ConsoleOrder.res",
  ];
  const everyListedFile = listedPaths.map(({ path }) => fileOf(path, ""));
  const fix = "Rename the entry along with the file, or drop it if the file is gone.";
  deepEqual(
    {
      bad: findListedPathsThatMoved(everyListedFile.filter(({ path }) => !renamed.includes(path))),
      good: findListedPathsThatMoved(everyListedFile),
    },
    {
      bad: [
        ...violationsIn("packages/envio-tests/scripts/rules/sourceClock.ts")([
          1,
          "`packages/envio/src/processing/LoadLayer.res` is listed here and is not in the repo",
          fix,
        ]),
        ...violationsIn("packages/envio-tests/scripts/rules/performanceReads.ts")([
          1,
          "`packages/envio/src/utils/Clock.res` is listed here and is not in the repo",
          fix,
        ]),
        ...violationsIn("packages/envio-tests/scripts/rules/environmentReads.ts")([
          1,
          "`packages/envio/src/Bin.res` is listed here and is not in the repo",
          fix,
        ]),
        ...violationsIn("packages/envio-tests/scripts/rules/testLogging.ts")([
          1,
          "`packages/envio-tests/test/fixtures/ConsoleOrder.res` is listed here and is not in the repo",
          fix,
        ]),
      ],
      good: [],
    },
  );
});

// The rules above are called directly. This runs the command a contributor and
// CI run, on a repo of its own: what it reads (untracked files, never ignored
// ones), how it groups and prints, and what it exits with.
test("the lint command on a repo with one violation of every rule, then without", () => {
  const repo = mkdtempSync(join(tmpdir(), "lint-inputs-"));
  const write = (path: string, ...lines: string[]) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), lines.join("\n"));
  };
  const lint = (env: Record<string, string | undefined>) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(repo, "packages/envio-tests/scripts/lint-inputs.ts")],
      { encoding: "utf8", env: { ...process.env, ...env } },
    );
    return {
      status,
      annotations: stdout.split("\n").map((line) => line.slice(0, line.lastIndexOf("::"))),
      report: stderr.split("\n").map((line) => line.split(". ")[0]),
    };
  };
  try {
    execFileSync("git", ["init", "--quiet", repo]);
    cpSync(fileURLToPath(new URL(".", import.meta.url)), join(repo, "packages/envio-tests/scripts"), {
      recursive: true,
    });
    write(".gitignore", "build/");
    listedPaths.forEach(({ path }) => write(path, ""));
    write("build/Generated.res", "let cast = value => value->Utils.magic");
    const renamed = "packages/envio/src/utils/Throttler.res";
    const violations = [
      [
        "packages/envio-tests/test/Planted_test.res",
        "await Utils.delay(0)",
        "await mock.expectItemsQueries([])",
        "await mock.waitForHeightCall()",
        "handler: async _ => await Utils.delay(5),",
        'Console.log("planted")',
        'scenario->Scenario.it("planted", ~virtualTime=true, body)',
        "await Utils.delay(20)",
      ],
      ["packages/envio-tests/test/Planted.test.ts", "vi.useFakeTimers();"],
      ["packages/envio/src/sources/Planted.res", "let now = Date.now()"],
      [
        "packages/envio/src/Timed.res",
        "let startedAt = Performance.now()",
        'let home = NodeJs.Process.process.env->Dict.get("HOME")',
      ],
      ["packages/envio/src/Cast.res", "let cast = value => value->Utils.magic", "let now = %raw(`performance.now`)"],
      ["CLAUDE.md", "See `packages/envio/src/Gone.res`."],
      ["packages/cli/templates/static/Planted.md", "A planted line \u2014 in a scaffold."],
    ];
    violations.forEach(([path, ...lines]) => write(path, ...lines));
    rmSync(join(repo, renamed));
    const withViolations = lint({ GITHUB_ACTIONS: "true" });
    violations.forEach(([path]) => rmSync(join(repo, path)));
    write(renamed, "");
    const clean = lint({ GITHUB_ACTIONS: undefined });
    deepEqual(
      { withViolations, clean },
      {
        withViolations: {
          status: 1,
          annotations: [
            "::error file=packages/envio-tests/test/Planted_test.res,line=1,title=Utils.delay(0) before expectItemsQueries",
            "::error file=packages/envio-tests/test/Planted_test.res,line=6,title=~virtualTime=true is the default",
            "::error file=packages/envio-tests/test/Planted_test.res,line=7,title=A fixed Utils.delay(20) in a scenario test",
            "::error file=packages/envio-tests/test/Planted_test.res,line=3,title=waitForHeightCall in a test",
            "::error file=packages/envio-tests/test/Planted.test.ts,line=1,title=vi.useFakeTimers fakes vitest's timers",
            "::error file=packages/envio-tests/test/Planted_test.res,line=4,title=A handler that takes time with Utils.delay(5)",
            "::error file=packages/envio/src/sources/Planted.res,line=1,title=Date.now(...) on the real clock",
            "::error file=packages/envio/src/Timed.res,line=1,title=Performance.now times on the real clock",
            "::error file=packages/envio/src/Cast.res,line=1,title=Utils.magic without its types",
            "::error file=packages/envio/src/Cast.res,line=2,title=%25raw reading performance.now",
            "::error file=packages/envio-tests/test/Planted_test.res,line=5,title=Console.log in a test",
            "::error file=packages/envio/src/Timed.res,line=2,title=Reads the environment in ReScript",
            "::error file=CLAUDE.md,line=1,title=`packages/envio/src/Gone.res` is not a path in the repo",
            "::error file=packages/envio-tests/scripts/rules/sourceClock.ts,line=1,title=`packages/envio/src/utils/Throttler.res` is listed here and is not in the repo",
            "::error file=packages/cli/templates/static/Planted.md,line=1,title=An em dash",
            "",
          ],
          report: [
            "These tests guess at how long the indexer takes to ask the source:",
            "",
            "packages/envio-tests/test/Planted_test.res:1: Utils.delay(0) before expectItemsQueries",
            "packages/envio-tests/test/Planted_test.res:6: ~virtualTime=true is the default",
            "packages/envio-tests/test/Planted_test.res:7: A fixed Utils.delay(20) in a scenario test",
            "packages/envio-tests/test/Planted_test.res:3: waitForHeightCall in a test",
            "packages/envio-tests/test/Planted.test.ts:1: vi.useFakeTimers fakes vitest's timers",
            "packages/envio-tests/test/Planted_test.res:4: A handler that takes time with Utils.delay(5)",
            "",
            "The runtime reads time the tests can't control:",
            "",
            "packages/envio/src/sources/Planted.res:1: Date.now(...) on the real clock",
            "packages/envio/src/Timed.res:1: Performance.now times on the real clock",
            "",
            "This ReScript compiles, and the repo still refuses it:",
            "",
            "packages/envio/src/Cast.res:1: Utils.magic without its types",
            "packages/envio/src/Cast.res:2: %raw reading performance.now",
            "packages/envio-tests/test/Planted_test.res:5: Console.log in a test",
            "packages/envio/src/Timed.res:2: Reads the environment in ReScript",
            "",
            "These name a path that isn't in the repo:",
            "",
            "CLAUDE.md:1: `packages/envio/src/Gone.res` is not a path in the repo",
            "packages/envio-tests/scripts/rules/sourceClock.ts:1: `packages/envio/src/utils/Throttler.res` is listed here and is not in the repo",
            "",
            "These lines hold an em dash:",
            "",
            "packages/cli/templates/static/Planted.md:1: An em dash",
            "",
          ],
        },
        clean: { status: 0, annotations: [""], report: [""] },
      },
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// Past a pipe's buffer, a report the process exits on is cut short.
test("the lint command prints every violation of a long report", () => {
  const repo = mkdtempSync(join(tmpdir(), "lint-inputs-"));
  try {
    execFileSync("git", ["init", "--quiet", repo]);
    cpSync(fileURLToPath(new URL(".", import.meta.url)), join(repo, "packages/envio-tests/scripts"), {
      recursive: true,
    });
    for (const { path } of listedPaths) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), "");
    }
    const lineCount = 5000;
    writeFileSync(join(repo, "Long.md"), Array.from({ length: lineCount }, () => "a \u2014 b").join("\n"));
    const { status, stderr } = spawnSync(process.execPath, [join(repo, "packages/envio-tests/scripts/lint-inputs.ts")], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: undefined },
    });
    deepEqual(
      { status, reported: stderr.split("\n").filter((line) => line.startsWith("Long.md:")).length },
      { status: 1, reported: lineCount },
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
