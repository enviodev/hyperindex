import { execFileSync, spawn } from "child_process";
import path from "path";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Boots a supervisor and its workers, each a fresh node process.
vi.setConfig({ testTimeout: 120_000 });

const PROJECT_DIR = path.join(import.meta.dirname, "../fixtures/slow_loading_worker");
const ENVIO_BIN = path.join(import.meta.dirname, "../../node_modules/envio/bin.mjs");

// Long enough for a worker that notices its supervisor to have left, far short
// of the minutes the fixture's handlers take to load.
const EXIT_DEADLINE_MILLIS = 20_000;

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis));

const childrenOf = (pid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

type Ending = { workers: number; stillRunning: number; errors: string[] };

// A split run over two chains, whose supervisor is killed while its workers are
// still loading the handlers: nothing is left to stop them but their noticing.
const killSupervisorWhileWorkersLoad = async (): Promise<Ending> => {
  const supervisor = spawn(process.execPath, [ENVIO_BIN, "start", "-r"], {
    cwd: PROJECT_DIR,
    env: {
      ...process.env,
      LOG_STRATEGY: "ecs-console",
      ENVIO_TUI: "false",
      ENVIO_HASURA: "false",
      ENVIO_PG_SCHEMA: "envio_test_slow_loading_worker",
      // Enough for a worker per chain.
      ENVIO_PG_MAX_CONNECTIONS: "4",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  supervisor.stdout.on("data", (chunk) => (output += chunk));
  supervisor.stderr.on("data", (chunk) => (output += chunk));
  let workers: number[] = [];
  for (let waited = 0; workers.length < 2 && waited < 60_000; waited += 200) {
    await sleep(200);
    workers = childrenOf(supervisor.pid!);
  }
  supervisor.kill("SIGKILL");
  for (let waited = 0; workers.some(isAlive) && waited < EXIT_DEADLINE_MILLIS; waited += 200) {
    await sleep(200);
  }
  const stillRunning = workers.filter(isAlive);
  stillRunning.forEach((pid) => process.kill(pid, "SIGKILL"));
  const errors = output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((entry) => entry["log.level"] === "error")
    .map((entry) => entry.message);
  return { workers: workers.length, stillRunning: stillRunning.length, errors };
};

describe("A split run", () => {
  it("stops its workers when its supervisor dies while their handlers are still loading", async () => {
    assert.deepEqual(await killSupervisorWhileWorkersLoad(), {
      workers: 2,
      stillRunning: 0,
      errors: [
        "The indexer supervisor is gone. Stopping this chain's process.",
        "The indexer supervisor is gone. Stopping this chain's process.",
      ],
    });
  });
});
