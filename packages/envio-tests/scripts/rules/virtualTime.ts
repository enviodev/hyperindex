// A scenario on virtual time only moves when it advances its clock, so real
// time spent between steps changes nothing it can observe, and a count taken
// before a step stands in for what `expectNewHeightCalls` checks exactly.
//
// A fixed real wait in a scenario test, on either clock, is a guess that what
// it waits for is done by then. When the test then asserts that something did
// not happen, a slow machine passes it with the bug present. A `// Real time:`
// comment doesn't change that: only a poll, which ends when what it waits for
// arrives, may wait on real time. A handler taking time is the handler rule's.

import { guessedWaitBefore } from "./mockSteps.ts";
import type { file, violation } from "./shared.ts";
import {
  blankComments,
  isInHandler,
  isInPoll,
  isRealTimeAt,
  isTestHelper,
  realDelay,
  testRescriptFiles,
} from "./shared.ts";

const realClock = /\bDate\.now\(/;
// `length - 1` indexes the latest call, which is how a test answers one poll.
const pollSnapshot = /\bgetHeightOrThrowCalls->Array\.length\b(?!\s*-\s*1)/;
const scenarioStart = /\bScenario\.(?:it|run)\(/;
// A step that counts turns breaks when the work it waits for takes one more.
const oneTurn = /\bUtils\.delay\(0\)/;

// Scenarios run on virtual time unless `~virtualTime=false` takes them off it,
// on `Scenario.make` for every test of that scenario or on one test. Scenarios
// a file makes through a function of its own count the same way.
const realTimeScenariosOf = (lines: string[], code: string[]) => {
  const realTimeScenarios = new Set<string>();
  lines.forEach((line, index) => {
    const bound = line.match(/^let (\w+) =/);
    if (!bound) return;
    // The binding ends at the first line back at the margin: the call's own
    // closing paren, or whatever top-level code follows a one-line call.
    const next = lines.findIndex((later, at) => at > index && /^\S/.test(later));
    const end = next === -1 ? lines.length : /^\)/.test(lines[next]) ? next + 1 : next;
    const region = code.slice(index, end);
    if (
      region.some((line) => /\bScenario\.make\(/.test(line)) &&
      region.some((line) => /~virtualTime=false\b/.test(line))
    ) {
      realTimeScenarios.add(bound[1]);
    }
  });
  return realTimeScenarios;
};

export const findRealTimeOnVirtualTime = (files: file[]): violation[] =>
  testRescriptFiles(files).flatMap(({ path, text }) => {
    const found: violation[] = [];
    const lines = text.split("\n");
    const codeLines = blankComments(text).split("\n");
    const isHelper = isTestHelper(path);
    const realTimeScenarios = realTimeScenariosOf(lines, codeLines);
    const isScenarioTest = !isHelper && codeLines.some((line) => scenarioStart.test(line));
    // Without strings, so a test named "waits for ..." opens no loop.
    const bareCode = blankComments(text, { andStrings: true }).split("\n");
    const isFixedDelayAt = (index: number) => !isInPoll(bareCode, index) && !isInHandler(bareCode, index);
    // The step before it, past blank and comment lines, advanced the clock.
    const followsAdvanceAt = (index: number) =>
      /\.advanceTime\(/.test(
        codeLines
          .slice(0, index)
          .reverse()
          .find((line) => line.trim() !== "") ?? "",
      );
    // Either check below reports it, so the per-scenario one doesn't.
    const isReportedInTestAt = (index: number) =>
      isScenarioTest && (followsAdvanceAt(index) || isFixedDelayAt(index));
    lines.forEach((line, index) => {
      const code = codeLines[index];
      const delay = code.match(realDelay);
      if (isScenarioTest && delay && followsAdvanceAt(index)) {
        found.push({
          file: path,
          line: index + 1,
          title: "A real wait after advanceTime",
          fix:
            "Delete it: `advanceTime` returns once the indexer has settled, its source requests out on the " +
            "network included.",
        });
      } else if (
        isScenarioTest &&
        oneTurn.test(code) &&
        isFixedDelayAt(index) &&
        // The mock step rule reports it with a better fix: delete it.
        guessedWaitBefore(codeLines, index) === undefined
      ) {
        found.push({
          file: path,
          line: index + 1,
          title: "One event loop turn in a scenario test",
          fix:
            "Replace it with `await indexer.advanceTime(0)`, which returns once the indexer has settled, " +
            "however many turns that takes.",
        });
      } else if (isScenarioTest && delay && isFixedDelayAt(index)) {
        found.push({
          file: path,
          line: index + 1,
          title: `A fixed Utils.delay(${delay[1]}) in a scenario test`,
          fix:
            "Replace it with `await indexer.advanceTime(ms)`, which fires what is due and returns once the " +
            "indexer has settled. Wait for real I/O by polling for what it brings.",
        });
      }
      // Helpers declare the default, and a test of a real-time scenario turns
      // virtual time back on with it.
      if (/~virtualTime=true\b/.test(code) && realTimeScenarios.size === 0 && !isHelper) {
        found.push({
          file: path,
          line: index + 1,
          title: "~virtualTime=true is the default",
          fix: "Delete it: scenarios run on virtual time unless they opt out.",
        });
      }
      // Real time is the exception, and the reason is what keeps it from
      // spreading by copy and paste.
      const previous = lines[index - 1] ?? "";
      if (
        !isHelper &&
        /~virtualTime=false\b/.test(code) &&
        !/~virtualTime=false\b.*(?<!:)\/\//.test(line) &&
        !/^\s*\/\//.test(previous)
      ) {
        found.push({
          file: path,
          line: index + 1,
          title: "~virtualTime=false without a reason",
          fix: "Say on the line above why this test needs real time, such as a source talking to a real server.",
        });
      }
    });
    const starts = lines.flatMap((line, index) => (scenarioStart.test(line) ? [index] : []));
    starts.forEach((start, position) => {
      const end = starts[position + 1] ?? lines.length;
      const block = lines.slice(start, end);
      const code = codeLines.slice(start, end);
      const receiver = block[0].match(/(\w+)\s*->\s*Scenario\.(?:it|run)\(|Scenario\.(?:it|run)\(\s*(\w+)/);
      // `makeScenario(~name=...)->Scenario.it(` spreads the receiver over the
      // lines before the one that names `Scenario.it`.
      const factoryCall = lines
        .slice(Math.max(0, start - 6), start + 1)
        .join("\n")
        .match(/(\w+)\([^()]*\)\s*->\s*Scenario\.(?:it|run)\($/m);
      const name = receiver?.[1] ?? receiver?.[2] ?? factoryCall?.[1];
      const onRealTime =
        (name !== undefined &&
          realTimeScenarios.has(name) &&
          !code.some((line) => /~virtualTime=true\b/.test(line))) ||
        code.some((line) => /~virtualTime=false\b/.test(line));
      if (!onRealTime) {
        code.forEach((line, offset) => {
          const delay = line.match(realDelay);
          if (delay && !isReportedInTestAt(start + offset) && !isRealTimeAt(lines, start + offset)) {
            found.push({
              file: path,
              line: start + offset + 1,
              title: `Utils.delay(${delay[1]}) on virtual time`,
              fix: `Replace it with \`await indexer.advanceTime(${delay[1]})\`: the source layer's timers only fire when the test advances the clock.`,
            });
          }
          if (realClock.test(line) && !isRealTimeAt(lines, start + offset)) {
            found.push({
              file: path,
              line: start + offset + 1,
              title: "Reading the real clock on virtual time",
              fix: "Time the scenario by how far it advanced: real time says nothing about when a virtual timer fired.",
            });
          }
          if (pollSnapshot.test(line)) {
            found.push({
              file: path,
              line: start + offset + 1,
              title: "Counting height calls by hand on virtual time",
              fix: "Replace the count with `await mock.expectNewHeightCalls(n)` at the step that causes the polls.",
            });
          }
        });
      } else {
        // A window shortened on real time races the test's own steps on a loaded
        // runner: what lands between two of them is down to the scheduler.
        const timing = code.findIndex((line) => /~sourceTiming=/.test(line));
        if (timing !== -1) {
          found.push({
            file: path,
            line: start + timing + 1,
            title: "~sourceTiming on real time",
            fix: "Drop `~virtualTime=false` and drive its timers with `await indexer.advanceTime(ms)`.",
          });
        }
      }
    });
    return found;
  });

// A deadline and a delay next to each other is a poll written by hand. Each
// one words its timeout differently, and some return quietly when it passes,
// leaving the assertion after it to fail on a state nobody waited for.
// `Scenario.waitUntil` is the one bounded poll; helpers implement it.
const handWrittenDeadline = /\bDate\.now\(\)\s*\+\./;
// A promise that settles after real milliseconds: a sleep, or a timeout raced
// against the run, as user-API tests write them in TypeScript.
const realSleep = /\bsetTimeout\(\s*(?:resolve|\(\)\s*=>\s*(?:resolve|reject)\(.*?\))\s*,\s*[1-9]/;
const pollReach = 10;

export const findHandWrittenPolls = (files: file[]): violation[] =>
  testRescriptFiles(files)
    .filter(({ path }) => !isTestHelper(path))
    .flatMap(({ path, text }) => {
      const lines = text.split("\n");
      const codeLines = blankComments(text).split("\n");
      return codeLines.flatMap((code, index) => {
        const found: violation[] = [];
        const nearby = codeLines.slice(Math.max(0, index - pollReach), index + pollReach + 1);
        if (handWrittenDeadline.test(code) && nearby.some((line) => /\bUtils\.delay\(/.test(line))) {
          found.push({
            file: path,
            line: index + 1,
            title: "A deadline poll written by hand",
            fix:
              "Poll with `Scenario.waitUntil(predicate, ~message)`, or `Scenario.waitUntilAsync` for a " +
              "condition that awaits: it is bounded, and when it times out it names what it waited for.",
          });
        }
        if (realSleep.test(code) && !isRealTimeAt(lines, index)) {
          found.push({
            file: path,
            line: index + 1,
            title: "A real sleep in a test",
            fix:
              "Await what the sleep waits for: have the code that runs late resolve a promise the test awaits. " +
              "For a delay that is the point of the test, such as a slow store, say so on a `// Real time:` line above.",
          });
        }
        return found;
      });
    });
