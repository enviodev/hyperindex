import { spawn, spawnSync } from "child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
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
          ENVIO_TUI: "false",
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
    assert.deepEqual(
      await startFromOutside("test/fixtures/handler_type_error"),
      {
        exitCode: 1,
        errors: [
          "The handler type check found errors. Fix them to start the indexer:",
        ],
      },
    );
  });
});

// What the handlers of a run started with `envio start -d <project>` from
// another directory read of `process.env.SEEN_BY_HANDLERS` as they load, with
// the project's .env setting it, and the warnings about that .env.
const projectEnvSeenByHandlers = async (): Promise<{
  seen: string;
  warnings: string[];
}> => {
  const project = mkdtempSync(path.join(tmpdir(), "envio-dotenv-project-"));
  cpSync(path.join(TESTS_DIR, "test/fixtures/handler_type_error"), project, {
    recursive: true,
  });
  rmSync(path.join(project, "src/handlers"), { recursive: true });
  mkdirSync(path.join(project, "src/handlers"));
  const seen = path.join(project, "seen.txt");
  writeFileSync(
    path.join(project, "src/handlers/Seen.ts"),
    `import { writeFileSync } from "fs";
writeFileSync(${JSON.stringify(seen)}, process.env.SEEN_BY_HANDLERS ?? "unset");
await new Promise(() => {});
`,
  );
  writeFileSync(path.join(project, "package.json"), '{"type":"module"}');
  writeFileSync(
    path.join(project, ".env"),
    "SEEN_BY_HANDLERS=from the project's .env\nENVIO_RPC_URL https://rpc.example\n",
  );
  const run = spawn(
    process.execPath,
    [ENVIO_BIN, "start", "-r", "-d", project],
    {
      cwd: TESTS_DIR,
      env: {
        ...process.env,
        ENVIO_PG_SCHEMA: "envio_test_project_dotenv",
        ENVIO_HASURA: "false",
        ENVIO_TUI: "false",
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  run.stderr.on("data", (chunk) => (stderr += chunk));
  try {
    await vi.waitFor(() => assert.ok(existsSync(seen)), {
      timeout: 60_000,
      interval: 200,
    });
    return {
      seen: readFileSync(seen, "utf8"),
      warnings: stderr
        .split("\n")
        .filter((line) => line.startsWith("Warning:"))
        .map((line) => line.replace(project, "<project>")),
    };
  } finally {
    run.kill("SIGKILL");
  }
};

describe("envio start -d", () => {
  // https://github.com/enviodev/hyperindex/pull/1988
  it("gives the handlers the project's .env, and names a line it skips", async () => {
    assert.deepEqual(await projectEnvSeenByHandlers(), {
      seen: "from the project's .env",
      warnings: [
        "Warning: <project>/.env line 2 was skipped: it isn't NAME=value. Write it as NAME=value, or start it with # to make it a comment.",
      ],
    });
  });
});

describe("envio local db-migrate -d", () => {
  it("loads the effect cache saved in the project, not in the directory it runs from", () => {
    const project = mkdtempSync(path.join(tmpdir(), "envio-migrate-project-"));
    cpSync(path.join(TESTS_DIR, "test/fixtures/handler_type_error"), project, {
      recursive: true,
    });
    mkdirSync(path.join(project, ".envio/cache"), { recursive: true });
    writeFileSync(
      path.join(project, ".envio/cache/fetchName.tsv"),
      "id\toutput\n",
    );
    const run = spawnSync(
      process.execPath,
      [ENVIO_BIN, "local", "db-migrate", "setup", "-d", project],
      {
        cwd: TESTS_DIR,
        env: {
          ...process.env,
          ENVIO_PG_SCHEMA: "envio_test_project_directory",
          ENVIO_HASURA: "false",
          LOG_STRATEGY: "ecs-console",
        },
        encoding: "utf8",
      },
    );
    const cacheLines = (run.stdout + run.stderr)
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line).message)
      .filter((message) => message.includes("cache"));
    assert.deepEqual(
      { status: run.status, cacheLines },
      { status: 0, cacheLines: ["Successfully uploaded cache."] },
    );
  });
});

describe("envio codegen --config", () => {
  // https://github.com/enviodev/hyperindex/issues/1817
  it("warns when it replaces the types generated from config.yaml", () => {
    const project = mkdtempSync(path.join(tmpdir(), "envio codegen config-"));
    cpSync(path.join(TESTS_DIR, "test/fixtures/handler_type_error"), project, {
      recursive: true,
    });
    const config = readFileSync(path.join(project, "config.yaml"), "utf8");
    writeFileSync(
      path.join(project, "config.other.yaml"),
      config.replace(/^( *- id: )\d+$/m, "$110"),
    );
    const warningsOfCodegen = (config: string) =>
      spawnSync(process.execPath, [ENVIO_BIN, "codegen", "-d", project], {
        cwd: TESTS_DIR,
        env: { ...process.env, ENVIO_CONFIG: config },
        encoding: "utf8",
      })
        .stderr.split("\n")
        .filter((line) => line.startsWith("Warning:"))
        .map((line) => line.replaceAll(project, "<project>"));
    const warnings = [
      "config.yaml",
      "config.other.yaml",
      // The types are already this config's.
      "config.other.yaml",
      "config.yaml",
    ].map(warningsOfCodegen);
    rmSync(path.join(project, "config.yaml"));
    warnings.push(warningsOfCodegen("config.other.yaml"));
    assert.deepEqual(warnings, [
      [],
      [
        "Warning: The types in .envio/types.d.ts now come from config.other.yaml, so code written for config.yaml may no longer type-check. To restore them, run `envio codegen --directory '<project>' --config config.yaml`.",
      ],
      [],
      [],
      // No config.yaml to restore the types of.
      [],
    ]);
  });
});
