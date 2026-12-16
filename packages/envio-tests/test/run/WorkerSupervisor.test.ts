import { spawn } from "child_process";
import path from "path";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Boots a fresh node process, which waits on startup against a loaded machine.
vi.setConfig({ testTimeout: 120_000 });

const PROJECT_DIR = path.join(import.meta.dirname, "../fixtures/slow_loading_worker");
const ENVIO_BIN = path.join(import.meta.dirname, "../../node_modules/envio/bin.mjs");

// Long enough for a worker that notices its supervisor to have left, far short
// of the minutes the fixture's handlers take to load.
const EXIT_DEADLINE_MILLIS = 20_000;

type Ending = { exitCode: number | null | "still running"; errors: string[] };

// Starts one chain's process the way a supervisor forks it, with its channel
// on fd 3, and closes the supervisor's end straight away: the supervisor is
// gone while the worker is still loading the handlers.
const runWorkerWhoseSupervisorDies = (): Promise<Ending> =>
  new Promise((resolve, reject) => {
    const worker = spawn(process.execPath, [ENVIO_BIN, "start"], {
      cwd: PROJECT_DIR,
      env: {
        ...process.env,
        LOG_STRATEGY: "ecs-console",
        TUI_OFF: "true",
        // Nothing listens here: a worker that gets past loading fails on
        // storage rather than touching a real database.
        ENVIO_PG_PORT: "1",
        ENVIO_INTERNAL_WORKER: JSON.stringify({
          chainIds: [1],
          holdRealtime: false,
          isDev: false,
          configPath: "config.yaml",
          maxConnections: 2,
          indexingMaxBufferSize: 1000,
          inMemoryObjectsTarget: 1000,
          clickHouse: {},
        }),
      },
      // A "pipe" past stdio is a Unix socket pair, as a supervisor's channel is.
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    worker.stdio[3]!.destroy();
    let output = "";
    worker.stdout!.on("data", (chunk) => (output += chunk));
    worker.stderr!.on("data", (chunk) => (output += chunk));
    let stillRunning = false;
    const deadline = setTimeout(() => {
      stillRunning = true;
      worker.kill("SIGKILL");
    }, EXIT_DEADLINE_MILLIS);
    worker.on("error", reject);
    worker.on("exit", (exitCode) => {
      clearTimeout(deadline);
      const errors = output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line))
        .filter((entry) => entry["log.level"] === "error")
        .map((entry) => entry.message);
      resolve({ exitCode: stillRunning ? "still running" : exitCode, errors });
    });
  });

describe("A split run's chain process", () => {
  it("stops when its supervisor dies while its handlers are still loading", async () => {
    assert.deepEqual(await runWorkerWhoseSupervisorDies(), {
      exitCode: 1,
      errors: ["The indexer supervisor is gone. Stopping this chain's process."],
    });
  });
});
