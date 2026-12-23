/**
 * `envio start` over a per-chain schema runs the handlers of its chains on
 * several threads and stays one indexer to the operator: one metrics endpoint,
 * one exit once every chain reaches its end block, one signal to stop it.
 *
 * Needs Postgres but no Docker: it drives `envio start` with Hasura disabled.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ChildProcess } from "child_process";
import path from "path";
import { config } from "../config.js";
import { runCommand, startBackground, waitForOutput } from "../utils/process.js";
import { pgRows, closePg, isPgReachable } from "../utils/pg-direct.js";

const PROJECT_DIR = path.join(config.scenariosDir, "split_test");
const PG_SCHEMA = "e2e_handler_threads";
const PORT = 9897;

const indexerEnv = {
  ENVIO_PG_SCHEMA: PG_SCHEMA,
  // Whatever machine runs the suite.
  ENVIO_DEV_HANDLER_THREADS: "2",
  ENVIO_HASURA: "false",
  ENVIO_TUI: "false",
  ENVIO_INDEXER_PORT: String(PORT),
  ENVIO_API_TOKEN: process.env.ENVIO_API_TOKEN ?? "",
};

const reachable = await isPgReachable();

if (!reachable && process.env.CI) {
  throw new Error(
    "Postgres is unreachable, so the handler threads suite cannot run. Refusing to skip it in CI."
  );
}

/** The exit code, or the signal that ended the process. */
const ending = (child: ChildProcess) =>
  new Promise<number | NodeJS.Signals | null>((resolve) =>
    child.on("close", (code, signal) => resolve(signal ?? code))
  );

/**
 * Leaves no indexer behind when a test fails before its own shutdown: one that
 * survived would hold the port and the schema against everything after it.
 */
const stopIfRunning = async (indexer: ChildProcess) => {
  if (indexer.exitCode !== null || indexer.signalCode !== null) return;
  const exited = ending(indexer);
  indexer.kill("SIGINT");
  const abandon = setTimeout(() => indexer.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(abandon);
};

/** Polls an endpoint until its body satisfies `ready`. */
const scrapeUntil = async (route: string, ready: (body: string) => boolean) => {
  const deadline = Date.now() + config.timeouts.indexerStartup;
  let body = "";
  while (Date.now() < deadline) {
    try {
      body = await (await fetch(`http://localhost:${PORT}${route}`)).text();
      if (ready(body)) return body;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out scraping ${route}\n--- last body ---\n${body}`);
};

const start = (args: string[]) =>
  startBackground(config.envioCommand, [...config.envioArgs, "start", ...args], {
    cwd: PROJECT_DIR,
    env: indexerEnv,
  });

describe.skipIf(!reachable)("E2E: an indexer on several handler threads", () => {
  beforeAll(async () => {
    const codegen = await runCommand(
      config.envioCommand,
      [...config.envioArgs, "codegen"],
      { cwd: PROJECT_DIR, env: indexerEnv, timeout: config.timeouts.codegen }
    );
    expect(codegen.exitCode, `codegen failed: ${codegen.stderr}`).toBe(0);
  }, config.timeouts.codegen);

  afterAll(async () => {
    await closePg();
  });

  it("Exits once every chain is done, with both chains' rows written", async () => {
    const indexer = start(["-r"]);
    try {
      const ended = ending(indexer);
      await waitForOutput(indexer, "Handlers run on 2 threads", config.timeouts.indexerStartup);

      expect({
        endedWith: await ended,
        rowsPerChain: await pgRows(
          `SELECT "chain_id", COUNT(*) > 0 FROM "${PG_SCHEMA}"."Transfer" GROUP BY "chain_id" ORDER BY "chain_id"`
        ),
        readyPerChain: await pgRows(
          `SELECT "id"::text, "ready_at" IS NOT NULL FROM "${PG_SCHEMA}"."envio_chains" ORDER BY "id"`
        ),
      }).toEqual({
        endedWith: 0,
        rowsPerChain: [
          [1, true],
          [8453, true],
        ],
        readyPerChain: [
          ["1", true],
          ["8453", true],
        ],
      });
    } finally {
      await stopIfRunning(indexer);
    }
  });

  // The same chains with no end block: a run that nothing but a stop ends, so
  // there is time to read what it serves.
  it("Serves every thread's metrics, and stops on one interrupt", async () => {
    const indexer = start(["-r", "--config", "config.head.yaml"]);
    try {
      const ended = ending(indexer);
      await waitForOutput(indexer, "Handlers run on 2 threads", config.timeouts.indexerStartup);

      const [runtime, metrics] = await Promise.all([
        // Each thread's readings, told apart by label.
        scrapeUntil(
          "/metrics/runtime",
          (body) =>
            ["1", "8453"].every((worker) =>
              body.includes(`nodejs_heap_size_used_bytes{worker="${worker}"}`)
            )
        ),
        scrapeUntil(
          "/metrics",
          (body) => body.includes('chainId="1"') && body.includes('chainId="8453"')
        ),
      ]);

      indexer.kill("SIGINT");

      expect({
        endedWith: await ended,
        // Threads are named by the chains they started with.
        runtimeThreads: ["1", "8453"].map((worker) =>
          runtime.includes(`nodejs_heap_size_used_bytes{worker="${worker}"}`)
        ),
        metricsChains: [1, 8453].map((chainId) =>
          metrics.includes(`envio_progress_block{chainId="${chainId}"}`)
        ),
      }).toEqual({
        endedWith: "SIGINT",
        runtimeThreads: [true, true],
        metricsChains: [true, true],
      });
    } finally {
      await stopIfRunning(indexer);
    }
  });
});
