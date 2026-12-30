// Runs `envio start` on a case, with one of the two packages that are compared, and measures it.

import { type ChildProcess, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Case } from "./cases.ts";
import type { MessageOfServer, MessageToServer } from "./chainServer.ts";
import { connection, createDatabase, databaseSchema, dropDatabase, storedEvents, tableChecksum, waitUntilStored } from "./database.ts";
import { cpuSeconds, residentMegabytes } from "./processUsage.ts";

export type EnvioPackage = {
  name: "baseline" | "candidate";
  /// Holds `envio` and `envio-linux-x64`, as CI builds them into `.envio-artifacts`.
  directory: string;
};

/// All but the memory per event.
export type Measurement = {
  handlerRuns: number;
  /// Ids and filters that storage was asked for.
  lookupsInStorage: number;
  rowsFromStorage: number;
  microseconds: number;
  cpuMicroseconds: number;
  peakMegabytes: number;
  /// Of each table in the case's schema.graphql.
  checksumOfTables: Record<string, string>;
};

const runTimeoutMillis = 3 * 60_000;
/// Each way, between the indexer and the database it resumes on.
const databaseDelayMillis = 2;

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
};

const firstMessage = async <T>(child: ChildProcess): Promise<T> => {
  const [message] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(() => {
      throw new Error(`${child.spawnargs[1]} ended before it was ready.`);
    }),
  ]);
  return message;
};

/// The sum of a metric over all its labels.
const sumOfMetric = (metrics: string, name: string) =>
  [...metrics.matchAll(new RegExp(`^${name}(?:\\{.*\\})? (\\S+)$`, "gm"))].reduce((sum, [, value]) => sum + Number(value), 0);

/// What the runs of one case share: the chain, and for a case that resumes the databases it
/// resumes on.
export class CaseRunner {
  benchmark: Case;
  chainServer: ChildProcess;
  chains: Extract<MessageOfServer, { type: "ready" }>;
  /// For a case that resumes, the proxy in front of Postgres.
  slowDatabase: { process: ChildProcess; port: number } | undefined;
  indexer: ChildProcess | undefined;
  databasesToResumeOn = new Map<string, string>();
  database = `benchmark_run_${process.pid}`;
  /// Outside the repository. Otherwise `envio start` would find this package's tsconfig.json and
  /// TypeScript, and check the types of the handlers first.
  projects = mkdtempSync(join(tmpdir(), "envio-benchmark-"));

  private constructor(benchmark: Case, chainServer: ChildProcess, chains: CaseRunner["chains"], slowDatabase: CaseRunner["slowDatabase"]) {
    this.benchmark = benchmark;
    this.chainServer = chainServer;
    this.chains = chains;
    this.slowDatabase = slowDatabase;
  }

  static async start(benchmark: Case): Promise<CaseRunner> {
    const chainServer = fork(join(import.meta.dirname, "chainServer.ts"), [JSON.stringify(benchmark)]);
    const chains = await firstMessage<CaseRunner["chains"]>(chainServer);
    if (!benchmark.resumesOnStoredRows) return new CaseRunner(benchmark, chainServer, chains, undefined);
    const proxy = fork(join(import.meta.dirname, "slowDatabase.ts"), [connection.host, connection.port, `${databaseDelayMillis}`]);
    return new CaseRunner(benchmark, chainServer, chains, { process: proxy, port: await firstMessage<number>(proxy) });
  }

  stop() {
    this.indexer?.kill("SIGKILL");
    this.chainServer.kill();
    this.slowDatabase?.process.kill();
    for (const database of [...this.databasesToResumeOn.values(), this.database]) dropDatabase(database);
    rmSync(this.projects, { recursive: true, force: true });
  }

  /// A project as a user writes it, with `envio` linked to the package. Returns its directory.
  createProject(envio: EnvioPackage): string {
    const project = join(this.projects, envio.name);
    rmSync(project, { recursive: true, force: true });
    cpSync(join(import.meta.dirname, "../cases", this.benchmark.name), project, { recursive: true });
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: this.benchmark.name, type: "module" }));
    mkdirSync(join(project, "node_modules"));
    symlinkSync(join(envio.directory, "envio"), join(project, "node_modules/envio"));
    return project;
  }

  async startIndexer(envio: EnvioPackage, database: string, does: "storeRowsToResumeOn" | "resume" | "indexAll") {
    const cwd = this.createProject(envio);
    const addon = join(envio.directory, "envio-linux-x64/envio.node");
    if (!existsSync(addon)) throw new Error(`${addon} is missing.`);
    this.chainServer.send({ onlyStoresRowsToResumeOn: does === "storeRowsToResumeOn" } satisfies MessageToServer);
    const logPath = join(cwd, "indexer.log");
    const log = openSync(logPath, "w");
    const metricsPort = await freePort();
    const indexer = spawn(process.execPath, ["node_modules/envio/bin.mjs", "start", ...(does === "resume" ? [] : ["--restart"])], {
      cwd,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        ENVIO_DEV_ADDON: addon,
        ENVIO_HASURA: "false",
        ENVIO_TUI: "false",
        ENVIO_INDEXER_PORT: `${metricsPort}`,
        ENVIO_PG_HOST: connection.host,
        ENVIO_PG_PORT: `${does === "resume" ? this.slowDatabase!.port : connection.port}`,
        ENVIO_PG_USER: connection.user,
        ENVIO_PG_PASSWORD: connection.password,
        ENVIO_PG_DATABASE: database,
        ENVIO_PG_SCHEMA: databaseSchema,
        ENVIO_BENCHMARK_RPC_URL: `http://127.0.0.1:${this.chains.port}`,
        // One block past the head, which never comes. An indexer that is done exits, and its
        // metrics with it.
        ...Object.fromEntries(this.chains.chains.map(({ chainId, head }) => [`ENVIO_BENCHMARK_END_BLOCK_${chainId}`, `${head + 1}`])),
      },
    });
    this.indexer = indexer;
    const gaveUp = new AbortController();
    const timeout = setTimeout(() => gaveUp.abort(), runTimeoutMillis);
    const exited = once(indexer, "exit").then(() => {
      clearTimeout(timeout);
      gaveUp.abort();
    });
    // Without it the indexer would ask again until the timeout.
    const giveUp = () => gaveUp.abort();
    this.chainServer.once("exit", giveUp);
    return {
      pid: indexer.pid!,
      waitUntilStored: (blockOf: (chain: CaseRunner["chains"]["chains"][number]) => number) =>
        waitUntilStored(database, new Map(this.chains.chains.map((chain) => [chain.chainId, blockOf(chain)])), gaveUp.signal).catch(() => {
          if (this.chainServer.exitCode !== null) {
            throw new Error(`The chain server of ${this.benchmark.name} ended while the ${envio.name} ran. Its error is in the output above.`);
          }
          const lastLines = readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-30).join("\n");
          throw new Error(`${this.benchmark.name} did not finish on the ${envio.name}. The end of its output:\n${lastLines}`);
        }),
      readMetrics: async () => (await fetch(`http://127.0.0.1:${metricsPort}/metrics`)).text(),
      stop: async () => {
        this.chainServer.off("exit", giveUp);
        indexer.kill("SIGKILL");
        await exited;
      },
    };
  }

  /// Resumed runs get a copy of it.
  async databaseToResumeOn(envio: EnvioPackage): Promise<string> {
    const existing = this.databasesToResumeOn.get(envio.name);
    if (existing !== undefined) return existing;
    const database = `benchmark_stored_${process.pid}_${envio.name}`;
    this.databasesToResumeOn.set(envio.name, database);
    createDatabase(database);
    const indexer = await this.startIndexer(envio, database, "storeRowsToResumeOn");
    try {
      await indexer.waitUntilStored(({ lastStoredBlock }) => lastStoredBlock);
    } finally {
      await indexer.stop();
    }
    return database;
  }

  async measure(envio: EnvioPackage): Promise<Measurement> {
    const { benchmark, database, chains } = this;
    createDatabase(database, benchmark.resumesOnStoredRows ? await this.databaseToResumeOn(envio) : undefined);

    let start: { at: number; cpu: number } | undefined;
    let pid: number | undefined;
    const usage = () => ({ at: performance.now(), cpu: cpuSeconds(pid!) });
    const onFetching = () => (start = usage());
    let peakMegabytes = 0;
    const sampling = setInterval(() => pid && (peakMegabytes = Math.max(peakMegabytes, residentMegabytes(pid))), 100);
    const indexer = await this.startIndexer(envio, database, benchmark.resumesOnStoredRows ? "resume" : "indexAll");
    ({ pid } = indexer);
    this.chainServer.once("message", onFetching);
    try {
      await indexer.waitUntilStored(({ lastBlock }) => lastBlock);
      const end = usage();
      const metrics = await indexer.readMetrics();

      const sum = (count: "storedEvents" | "measuredEvents") => chains.chains.reduce((total, chain) => total + chain[count], 0);
      const events = sum("measuredEvents");
      const expected = sum("storedEvents") + events;
      const stored = storedEvents(database);
      if (stored !== expected) throw new Error(`${benchmark.name} handled ${stored} events on the ${envio.name} instead of ${expected}.`);
      const schema = readFileSync(join(import.meta.dirname, "../cases", benchmark.name, "schema.graphql"), "utf8");
      return {
        handlerRuns:
          (sumOfMetric(metrics, "envio_preload_handler_total") + sumOfMetric(metrics, "envio_processing_handler_total")) / events,
        lookupsInStorage: sumOfMetric(metrics, "envio_storage_load_where_size") / events,
        rowsFromStorage: sumOfMetric(metrics, "envio_storage_load_size") / events,
        microseconds: ((end.at - start!.at) / events) * 1_000,
        cpuMicroseconds: ((end.cpu - start!.cpu) / events) * 1_000_000,
        peakMegabytes,
        checksumOfTables: Object.fromEntries(
          [...schema.matchAll(/^type (\w+)/gm)].map(([, table]) => [table!, tableChecksum(database, table!)]),
        ),
      };
    } finally {
      clearInterval(sampling);
      this.chainServer.off("message", onFetching);
      await indexer.stop();
    }
  }
}
