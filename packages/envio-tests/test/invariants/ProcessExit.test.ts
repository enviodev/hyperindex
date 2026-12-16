import { spawnSync } from "child_process";
import path from "path";
import { pathToFileURL } from "url";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Each case boots a fresh node process.
vi.setConfig({ testTimeout: 120_000 });

// The exit codes of the paths that end the process (packages/envio/src/Bin.res
// run and runWith, packages/envio/src/run/ExitOnCaughtUp.res), driven in a
// child node process through the real addon. A child sets `process.exitCode`
// to 7 first, so a status of 7 means the code under test called no exit and
// the process ended on its own once nothing was left to run.
const srcUrl = (file: string) =>
  pathToFileURL(path.resolve(__dirname, "../../../envio/src", file)).href;

const run = (body: string, env: Record<string, string> = {}) => {
  const script = `
process.exitCode = 7;
const say = (line) => require("fs").writeSync(1, line + "\\n");
(async () => { ${body} })();
`;
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf-8",
    env: { ...process.env, ...env },
    cwd: path.resolve(__dirname),
    timeout: 60_000,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

const importBin = `const Bin = await import(${JSON.stringify(srcUrl("Bin.res.mjs"))});`;
const importExit = `
const ExitOnCaughtUp = await import(${JSON.stringify(srcUrl("run/ExitOnCaughtUp.res.mjs"))});
const Logger = await import(${JSON.stringify(srcUrl("utils/Logger.res.mjs"))});
const logger = Logger.makeInMemory();
`;

describe("Bin.run and runWith exit codes (Bin.res)", () => {
  // An environment that doesn't read is reported on stderr and exits 1,
  // before any command runs.
  it("exits 1 on an invalid environment, naming the variable", () => {
    const { status, stderr } = run(
      `${importBin} await Bin.run(["--version"]);`,
      {
        LOG_LEVEL: "not-a-level",
      },
    );
    assert.deepEqual(
      { status, namesVariable: stderr.includes("LOG_LEVEL") },
      { status: 1, namesVariable: true },
    );
  });

  // A command Rust handles alone (`--version`) leaves JavaScript nothing to
  // do: runWith calls no exit, and the process ends on its own.
  it("calls no exit for a Rust-only command", () => {
    const { status } = run(
      `${importBin} await Bin.run(["--version"]); say("returned");`,
    );
    assert.equal(status, 7);
  });

  // An unhandled promise rejection after runWith registered its handler is
  // logged and exits 1.
  it("exits 1 on an unhandled rejection", () => {
    const { status, stdout } = run(
      `${importBin} await Bin.run(["--version"]); say("returned"); Promise.reject(new Error("boom"));`,
    );
    assert.deepEqual(
      {
        status,
        returned: stdout.includes("returned"),
        logged: stdout.includes("Unhandled promise rejection"),
      },
      { status: 1, returned: true, logged: true },
    );
  });

  // A command that fails before it starts (`start` with no config.yaml here)
  // is logged and exits 1.
  it("exits 1 when a command fails at initialization", () => {
    const { status, stdout } = run(
      `${importBin} await Bin.run(["start", "--config", "missing-config.yaml"]);`,
    );
    assert.deepEqual(
      { status, namesConfig: stdout.includes("missing-config.yaml") },
      { status: 1, namesConfig: true },
    );
  });
});

describe("ExitOnCaughtUp.run without an onExit hook (ExitOnCaughtUp.res)", () => {
  // Caught up with no hook and outside a worker: logs and exits 0.
  it("exits 0 when caught up", () => {
    const { status } = run(
      `${importExit} ExitOnCaughtUp.run({ isStopped: false, onExit: undefined, logger });`,
    );
    assert.equal(status, 0);
  });

  // A stopped indexer (a fatal error already reported) never exits with
  // success from here.
  it("calls no exit once stopped", () => {
    const { status } = run(
      `${importExit} ExitOnCaughtUp.run({ isStopped: true, onExit: undefined, logger }); say("returned");`,
    );
    assert.equal(status, 7);
  });

  // With a hook, the hook runs instead of the exit.
  it("runs the hook instead of exiting", () => {
    const { status, stdout } = run(
      `${importExit} ExitOnCaughtUp.run({ isStopped: false, onExit: () => say("hook"), logger });`,
    );
    assert.deepEqual(
      { status, hook: stdout.includes("hook") },
      { status: 7, hook: true },
    );
  });
});
