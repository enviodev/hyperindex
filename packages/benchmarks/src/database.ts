// Postgres, through `psql`. The connection comes from the variables an indexer reads.

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";

export const connection = {
  host: process.env.ENVIO_PG_HOST ?? "localhost",
  port: process.env.ENVIO_PG_PORT ?? "5433",
  user: process.env.ENVIO_PG_USER ?? "postgres",
  password: process.env.ENVIO_PG_PASSWORD ?? "testing",
};

export const databaseSchema = "benchmark";

const psqlArguments = (database: string) => {
  const { host, port, user } = connection;
  return ["-q", "-tA", "-h", host, "-p", port, "-U", user, "-d", database, "-v", "ON_ERROR_STOP=1"];
};
const psqlEnvironment = { ...process.env, PGPASSWORD: connection.password };

const query = (database: string, sql: string): string =>
  execFileSync("psql", [...psqlArguments(database), "-c", sql], {
    env: psqlEnvironment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export const dropDatabase = (name: string) => query("postgres", `drop database if exists ${name} with (force)`);

/// Empty, or a copy of `template`. The checkpoint leaves Postgres nothing of what ran before to
/// write while the next run is measured.
export const createDatabase = (name: string, template?: string) => {
  dropDatabase(name);
  query("postgres", `create database ${name}${template === undefined ? "" : ` template ${template} strategy file_copy`}`);
  query("postgres", "checkpoint");
};

/// What a table holds, in whatever order its rows and columns are.
export const tableChecksum = (database: string, table: string) =>
  query(
    database,
    `select count(*) || ' rows, ' || coalesce(sum(hashtextextended(to_jsonb(t)::text, 0)::numeric), 0) from ${databaseSchema}."${table}" t`,
  );

/// Resolves once the indexer stored every chain up to its block in `lastBlocks` or further. Never
/// for an indexer that ended: `signal` stops the wait.
export const waitUntilStored = async (database: string, lastBlocks: Map<number, number>, signal: AbortSignal) => {
  const isBehind = [...lastBlocks].map(([chainId, block]) => `id = ${chainId} and progress_block < ${block}`).join(" or ");
  // Before the indexer started there is no table to ask.
  const sql = `select count(*) filter (where ${isBehind}) = 0 and count(*) = ${lastBlocks.size} from ${databaseSchema}.envio_chains`;
  while (!signal.aborted) {
    const watcher = spawn("psql", psqlArguments(database), { env: psqlEnvironment, stdio: ["pipe", "pipe", "ignore"], signal });
    watcher.on("error", () => {});
    const ended = once(watcher, "close");
    let isStored = false;
    watcher.stdout.on("data", (chunk) => {
      if (/^t$/m.test(`${chunk}`)) {
        isStored = true;
        watcher.kill();
      }
    });
    watcher.stdin.on("error", () => {});
    watcher.stdin.write(`${sql} \\watch 0.05\n`);
    await ended;
    if (isStored) return;
  }
  signal.throwIfAborted();
};

export const storedEvents = (database: string) =>
  Number(query(database, `select sum(events_processed) from ${databaseSchema}.envio_chains`));
