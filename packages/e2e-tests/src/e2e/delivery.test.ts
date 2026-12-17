/**
 * Durable deliveries, end to end.
 *
 * Runs `envio start` on a Gravatar range of mainnet, whose handler saves one
 * `durableDeliveryAfterCommit` call per event, against a webhook this test
 * serves. The scenario tests in envio-tests run on a virtual clock and mocked
 * sources; this is the one that sends over real HTTP from the real process,
 * on Node's own timers, and restarts it. A retry that waited on a timer firing
 * a little early hung only here.
 *
 * Needs Postgres and an ENVIO_API_TOKEN for HyperSync, not Hasura.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import path from "path";
import { config } from "../config.js";
import { runCommand, startBackground } from "../utils/process.js";
import { pgRows, closePg, isPgReachable } from "../utils/pg-direct.js";

const PROJECT_DIR = path.join(config.rootDir, "packages/e2e-tests/fixtures/delivery-project");
const PG_SCHEMA = "e2e_delivery";
const WEBHOOK_PORT = 18790;
// NewGravatar events between the fixture's start and end blocks.
const EVENTS = 29;

const indexerEnv = {
  ENVIO_PG_SCHEMA: PG_SCHEMA,
  ENVIO_HASURA: "false",
  ENVIO_TUI: "false",
  // Off the default port, so a suite that reclaims 9898 cannot kill this run.
  ENVIO_INDEXER_PORT: "9897",
  ENVIO_API_TOKEN: process.env.ENVIO_API_TOKEN ?? "",
  WEBHOOK_PORT: String(WEBHOOK_PORT),
};

const reachable = (await isPgReachable()) && Boolean(process.env.ENVIO_API_TOKEN);

// In CI both are provided, so a missing one is a broken pipeline rather than a
// machine without them.
if (!reachable && process.env.CI) {
  throw new Error(
    "Postgres is unreachable or ENVIO_API_TOKEN is unset, so the delivery suite cannot run. Refusing to skip it in CI."
  );
}

/** Answers 500 to the next `failNext` requests, or to all while `failAll`. */
type Webhook = { accepted: string[]; failNext: number; failAll: boolean };

const webhook: Webhook = { accepted: [], failNext: 0, failAll: false };

const server = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    if (webhook.failAll || webhook.failNext > 0) {
      webhook.failNext = Math.max(0, webhook.failNext - 1);
      response.writeHead(500).end();
    } else {
      webhook.accepted.push(body);
      response.writeHead(200).end();
    }
  });
});

const gravatarIds = async () =>
  (await pgRows(`SELECT "id" FROM "${PG_SCHEMA}"."Gravatar" ORDER BY "id" COLLATE "C"`)).map(([id]) => id);

const deliveriesByStatus = async () =>
  pgRows(
    `SELECT "status"::text, COUNT(*)::int FROM "${PG_SCHEMA}"."envio_deliveries"
     GROUP BY "status" ORDER BY "status"`
  );

const start = (args: string[]) =>
  runCommand(config.envioCommand, [...config.envioArgs, "start", ...args], {
    cwd: PROJECT_DIR,
    env: indexerEnv,
    timeout: config.timeouts.test,
  });

const waitUntil = async (predicate: () => Promise<boolean>, message: string) => {
  const deadline = Date.now() + config.timeouts.test;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};

describe.skipIf(!reachable)("E2E: durable deliveries", () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(WEBHOOK_PORT, "127.0.0.1", resolve));
    const codegen = await runCommand(config.envioCommand, [...config.envioArgs, "codegen"], {
      cwd: PROJECT_DIR,
      env: indexerEnv,
      timeout: config.timeouts.codegen,
    });
    expect(codegen.exitCode, `codegen failed: ${codegen.stderr}`).toBe(0);
  }, config.timeouts.codegen);

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await closePg();
  });

  it("sends each event's delivery once, retrying the failed ones, before exiting at the end block", async () => {
    webhook.accepted = [];
    webhook.failNext = 3;
    const run = await start(["-r"]);
    expect(run.exitCode, `indexer failed: ${run.stderr}`).toBe(0);

    const ids = await gravatarIds();
    expect({
      events: ids.length,
      accepted: [...webhook.accepted].sort(),
      deliveries: await pgRows(
        `SELECT "status"::text, COUNT(*)::int, SUM("attempt_count")::int
         FROM "${PG_SCHEMA}"."envio_deliveries" GROUP BY "status"`
      ),
    }).toEqual({
      events: EVENTS,
      accepted: ids,
      // One attempt each, and one more for each of the 3 refused.
      deliveries: [["succeeded", EVENTS, EVENTS + 3]],
    });
  });

  it("sends after a restart what the webhook refused until the indexer stopped", async () => {
    webhook.accepted = [];
    webhook.failAll = true;
    const first = startBackground(config.envioCommand, [...config.envioArgs, "start", "-r"], {
      cwd: PROJECT_DIR,
      env: indexerEnv,
    });
    const exited = new Promise((resolve) => first.on("close", resolve));
    try {
      // Every event saved, and each delivery tried and refused at least once.
      await waitUntil(async () => {
        const [[pending, attempted] = [0, 0]] = await pgRows(
          `SELECT COUNT(*)::int AS "pending",
             COUNT(*) FILTER (WHERE "attempt_count" > 0)::int AS "attempted"
           FROM "${PG_SCHEMA}"."envio_deliveries" WHERE "status" = 'pending'`
        ).catch(() => [[0, 0]]);
        return pending === EVENTS && attempted === EVENTS;
      }, "every delivery to be refused once");
    } finally {
      // Stopped on every path: it retries the refused deliveries without end.
      first.kill("SIGINT");
      const forceKill = setTimeout(() => first.kill("SIGKILL"), 30_000);
      await exited;
      clearTimeout(forceKill);
    }
    const afterStop = await deliveriesByStatus();

    webhook.failAll = false;
    const resumed = await start([]);
    expect(resumed.exitCode, `indexer failed: ${resumed.stderr}`).toBe(0);

    expect({
      afterStop,
      accepted: [...webhook.accepted].sort(),
      afterRestart: await deliveriesByStatus(),
    }).toEqual({
      afterStop: [["pending", EVENTS]],
      accepted: await gravatarIds(),
      afterRestart: [["succeeded", EVENTS]],
    });
  });
});
