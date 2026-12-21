import { spawn } from "child_process";
import { existsSync, mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { createServer } from "net";
import path from "path";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Boots a fresh process per runtime and type-checks the project.
vi.setConfig({ testTimeout: 120_000 });

const TESTS_DIR = path.join(import.meta.dirname, "../..");
const ENVIO_BIN = path.join(TESTS_DIR, "node_modules/envio/bin.mjs");
const BUN = path.join(TESTS_DIR, "node_modules/.bin/bun");
const PROJECT = "test/fixtures/bun_runtime";

// A port nothing listens on, so a run's server can't collide with another's.
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() =>
        address !== null && typeof address !== "string"
          ? resolve(address.port)
          : reject(new Error("No free port")),
      );
    });
  });

// What the fixture's handler reports as it loads, with `envio start` run by
// `runtime`.
const reportOfHandlersLoadedBy = async (runtime: string): Promise<unknown> => {
  const report = path.join(mkdtempSync(path.join(tmpdir(), "envio-bun-")), "report.json");
  const run = spawn(runtime, [ENVIO_BIN, "start", "-r", "-d", PROJECT], {
    cwd: TESTS_DIR,
    env: {
      ...process.env,
      ENVIO_PG_SCHEMA: "envio_test_bun_runtime",
      ENVIO_INDEXER_PORT: String(await freePort()),
      ENVIO_HASURA: "false",
      ENVIO_TUI: "false",
      ENVIO_TEST_REPORT: report,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  run.stdout.on("data", (chunk) => (output += chunk));
  run.stderr.on("data", (chunk) => (output += chunk));
  try {
    await vi.waitFor(() => assert.ok(existsSync(report) || run.exitCode !== null), {
      timeout: 90_000,
      interval: 200,
    });
    return existsSync(report)
      ? JSON.parse(readFileSync(report, "utf8"))
      : `exited with ${run.exitCode} before the handlers loaded:\n${output}`;
  } finally {
    run.kill("SIGKILL");
  }
};

describe("envio start under Bun", () => {
  it("loads TypeScript handlers as it does under Node", async () => {
    const expected = {
      imports: "Token.Transfer:js:incoming:ts:lib",
      decoratedCount: 1,
      projectBigNumberIsEnvioBigDecimal: true,
      dependencyBigNumberIsEnvioBigDecimal: false,
    };
    assert.deepEqual(
      {
        node: await reportOfHandlersLoadedBy(process.execPath),
        bun: await reportOfHandlersLoadedBy(BUN),
      },
      { node: expected, bun: expected },
    );
  });
});
