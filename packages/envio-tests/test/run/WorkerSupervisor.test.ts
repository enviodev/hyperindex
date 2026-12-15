import { spawn } from "child_process";
import { createServer } from "net";
import { tmpdir } from "os";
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

// Starts one chain's process the way a supervisor forks it, accepts its
// connection and closes it straight away: the supervisor is gone while the
// worker is still loading the handlers.
const runWorkerWhoseSupervisorDies = (): Promise<Ending> =>
  new Promise((resolve, reject) => {
    const socket = path.join(tmpdir(), `envio-worker-test-${process.pid}.sock`);
    const supervisor = createServer((connection) => {
      connection.destroy();
      supervisor.close();
    });
    supervisor.on("error", reject);
    supervisor.listen(socket, () => {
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
            socket,
            configPath: "config.yaml",
            maxConnections: 2,
            indexingMaxBufferSize: 1000,
            inMemoryObjectsTarget: 1000,
          }),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      worker.stdout.on("data", (chunk) => (output += chunk));
      worker.stderr.on("data", (chunk) => (output += chunk));
      let stillRunning = false;
      const deadline = setTimeout(() => {
        stillRunning = true;
        worker.kill("SIGKILL");
      }, EXIT_DEADLINE_MILLIS);
      worker.on("error", reject);
      worker.on("exit", (exitCode) => {
        clearTimeout(deadline);
        supervisor.close();
        const errors = output
          .split("\n")
          .filter((line) => line.startsWith("{"))
          .map((line) => JSON.parse(line))
          .filter((entry) => entry["log.level"] === "error")
          .map((entry) => entry.message);
        resolve({ exitCode: stillRunning ? "still running" : exitCode, errors });
      });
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
