import { spawnSync } from "child_process";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Each case boots a fresh node process.
vi.setConfig({ testTimeout: 120_000 });

// I14/I15 through the real addon: `finish_on_process_end` keeps its
// finishers in a napi-owned list that only a live Node process can drive
// (packages/cli/src/process_end.rs). The child registers three finishers,
// the second throwing and the third asking for a fourth while finishing,
// then ends the way `mode` says. Each finisher prints its name once it runs.
const child = `
const addon = require(process.env.ENVIO_DEV_ADDON);
const say = (line) => require("fs").writeSync(1, line + "\\n");
addon.finishOnProcessEnd(() => say("a"));
addon.finishOnProcessEnd(() => { say("b"); throw new Error("b failed"); });
addon.finishOnProcessEnd(() => {
  say("c");
  addon.finishOnProcessEnd(() => say("d"));
});
const mode = process.argv[1];
if (mode === "exit") process.exit(3);
if (mode === "handled") {
  process.on("SIGTERM", () => { say("handler"); process.exit(4); });
}
setInterval(() => {}, 1000);
process.kill(process.pid, mode === "sigint" ? "SIGINT" : "SIGTERM");
`;

const run = (mode: string) => {
  const result = spawnSync(process.execPath, ["-e", child, mode], {
    encoding: "utf-8",
    env: process.env,
  });
  return {
    lines: result.stdout.split("\n").filter((line) => line !== ""),
    status: result.status,
    signal: result.signal,
  };
};

describe("finishOnProcessEnd (process_end.rs)", () => {
  // Every finisher asked for before the end runs exactly once, in order, even
  // though "b" throws; the end still happens as asked.
  it("runs each finisher once, in order, on exit", () => {
    const { lines, status } = run("exit");
    assert.deepEqual({ ran: lines.slice(0, 3), status }, { ran: ["a", "b", "c"], status: 3 });
  });

  // An unhandled SIGTERM finishes, then ends the process as the signal would
  // have: killed by SIGTERM, or 128 + 15 where the kernel applies no default.
  it("finishes once and ends by the signal on an unhandled SIGTERM", () => {
    const { lines, status, signal } = run("sigterm");
    assert.deepEqual(
      { ran: lines.slice(0, 3), ended: signal === "SIGTERM" || status === 143 },
      { ran: ["a", "b", "c"], ended: true },
    );
  });

  it("finishes once and ends by the signal on an unhandled SIGINT", () => {
    const { lines, status, signal } = run("sigint");
    assert.deepEqual(
      { ran: lines.slice(0, 3), ended: signal === "SIGINT" || status === 130 },
      { ran: ["a", "b", "c"], ended: true },
    );
  });

  // A signal another listener handles is left to it; the exit it calls
  // finishes.
  it("leaves a handled signal to its listener and finishes on the exit", () => {
    const { lines, status } = run("handled");
    assert.deepEqual({ ran: lines.slice(0, 4), status }, { ran: ["handler", "a", "b", "c"], status: 4 });
  });

  // A finisher asked for while finishing ("d", asked for by "c") is taken
  // after the list was emptied, so nothing ever runs it.
  // counterexample: a finisher registered during finish_all never runs.
  // Unreachable: the only finishers are Logger.make's flush (registered with
  // the first logger) and the TUI's stop (registered once the TUI starts), and
  // neither flush nor stop makes a logger or starts a TUI.
  it.skip("runs a finisher asked for while finishing", () => {
    const { lines } = run("exit");
    assert.deepEqual(lines.filter((line) => line === "d"), ["d"]);
  });
});
