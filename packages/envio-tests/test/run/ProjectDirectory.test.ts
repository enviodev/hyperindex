import { spawn } from "child_process";
import { createServer, type Socket } from "net";
import path from "path";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";

// Boots a fresh node process and type-checks a project.
vi.setConfig({ testTimeout: 120_000 });

const TESTS_DIR = path.join(import.meta.dirname, "../..");
const ENVIO_BIN = path.join(TESTS_DIR, "node_modules/envio/bin.mjs");

type Ending = { exitCode: number | null; errors: string[] };

// `envio start -d <project>` from another directory. Postgres accepts and
// never answers, so the run lasts until the handlers' type check has ended
// it, or until storage gives up when the check found nothing to check.
const startFromOutside = (project: string): Promise<Ending> =>
  new Promise((resolve, reject) => {
    const held: Socket[] = [];
    const postgres = createServer((connection) => held.push(connection));
    postgres.on("error", reject);
    postgres.listen(0, () => {
      const address = postgres.address();
      if (address === null || typeof address === "string") {
        return reject(new Error("Postgres stand-in has no port"));
      }
      const run = spawn(process.execPath, [ENVIO_BIN, "start", "-d", project], {
        cwd: TESTS_DIR,
        env: {
          ...process.env,
          ENVIO_PG_PORT: String(address.port),
          ENVIO_HASURA: "false",
          LOG_STRATEGY: "ecs-console",
          TUI_OFF: "true",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      run.stdout.on("data", (chunk) => (output += chunk));
      run.stderr.on("data", (chunk) => (output += chunk));
      run.on("error", reject);
      run.on("exit", (exitCode) => {
        held.forEach((connection) => connection.destroy());
        postgres.close();
        const errors = output
          .split("\n")
          .filter((line) => line.startsWith("{"))
          .map((line) => JSON.parse(line))
          .filter((entry) => entry["log.level"] === "error")
          // The type checker's report follows the first line.
          .map((entry) => entry.message.split("\n")[0]);
        resolve({ exitCode, errors });
      });
    });
  });

describe("envio start -d", () => {
  it("finds the project's handlers from another directory", async () => {
    assert.deepEqual(await startFromOutside("test/fixtures/handler_type_error"), {
      exitCode: 1,
      errors: ["The handler type check found errors. Fix them to start the indexer:"],
    });
  });
});
