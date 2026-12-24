// Runs the indexers players build. Each is a real HyperIndex project in indexers/<id>, run by the
// real `envio` CLI against Postgres, or by envio's in-memory test indexer when there is no Postgres.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import postgres from "postgres";
import { answerColumn, generateIndexer } from "../shared/generate.ts";
import { readPiece, type PieceEntity, type PieceRead } from "../shared/pieces.ts";
import { averageSpeed, Speedometer } from "../shared/speed.ts";
import type { Delivery, IndexerProgress, IndexerSpec, ReorgEvent } from "../shared/types.ts";
import { Doorstep } from "./doorstep.ts";
import { DUMMY_TOKEN, gate, gateVariable, KNOWN_CHAINS, type Line } from "./gate.ts";
import { chainHeight } from "./hypersync.ts";
import { tapeFolder, tapeRecordedAt } from "./tapes.ts";
import { inOrder, LAST_BRICK, ToyChain, toyIndexer } from "./toy-chain.ts";

const ROOT = resolve(import.meta.dirname, "..");
const PROJECTS = join(ROOT, "indexers");
const ENVIO = join(ROOT, "node_modules", ".bin", "envio");
const MAX_LOG_LINES = 60;
const ROWS_MILLISECONDS = 1000;
/** A machine that got no answer and made no progress for this long, without being told to wait, is stuck. In memory it may be busy. */
const STUCK_MILLISECONDS = { postgres: 20_000, memory: 60_000 };
/** What an own look-up may ask. Nobody knows beforehand how much a contract has said. */
const MOST_LOOK_UP_REQUESTS = 40;
const WENT_QUIET = "The live chain went quiet for 20 seconds, so here is the tape instead.";

export const PG = {
  host: process.env.ENVIO_PG_HOST ?? "localhost",
  port: Number(process.env.ENVIO_PG_PORT ?? 5433),
  user: process.env.ENVIO_PG_USER ?? "postgres",
  password: process.env.ENVIO_PG_PASSWORD ?? "testing",
  database: process.env.ENVIO_PG_DATABASE ?? "envio-dev",
};

interface Run {
  spec: IndexerSpec;
  progress: IndexerProgress;
  startedAt: number;
  process: ChildProcess;
  poll?: NodeJS.Timeout;
  watch?: NodeJS.Timeout;
  stopped: boolean;
  /** Its way to the chain. */
  line: Line;
  movedAt: number;
  isStoppingEarly: boolean;
  speedometer: Speedometer;
  rowsReadAt: number;
  /** Where its postman comes, for a machine that has one. */
  door: string | null;
  isDoorShut: boolean;
  deliveries: Delivery[];
  listeners: Set<(delivery: Delivery) => void>;
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

/** A process that never started has no pid, and never exits either. */
const isRunning = (child: ChildProcess) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** The same project, but reading through the gate for as long as it runs here. */
export function throughTheGate(files: Record<string, string>): Record<string, string> {
  const config = files["config.yaml"]!.replace(
    /^  - id: (\d+)$/gm,
    (line, id) => `${line}\n    hypersync_config:\n      url: \${${gateVariable(Number(id))}:-https://${id}.hypersync.xyz}`,
  );
  return { ...files, "config.yaml": config };
}

export class LostLineError extends Error {}

function writeProject(id: string, files: Record<string, string>): string {
  const directory = join(PROJECTS, id);
  rmSync(directory, { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  return directory;
}

const environmentFor = async (schema: string, door: string | null, line: Line | null) => ({
  ...process.env,
  // The token stays with the gate.
  ENVIO_API_TOKEN: DUMMY_TOKEN,
  ...(line ? Object.fromEntries(KNOWN_CHAINS.map((id) => [gateVariable(id), `${line.url}/${id}`])) : {}),
  // The gate reads the block range of a question, to know whether the answer can be kept.
  ENVIO_HYPERSYNC_CLIENT_SERIALIZATION_FORMAT: "Json",
  ENVIO_TUI: "false",
  ENVIO_HASURA: "false",
  ENVIO_PG_HOST: PG.host,
  ENVIO_PG_PORT: String(PG.port),
  ENVIO_PG_USER: PG.user,
  ENVIO_PG_PASSWORD: PG.password,
  ENVIO_PG_DATABASE: PG.database,
  ENVIO_PG_SCHEMA: schema,
  ENVIO_INDEXER_PORT: String(await freePort()),
  ...(door ? { ENVIO_DOOR_URL: door } : {}),
});

const withoutColours = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, "").trimEnd();

export class Forge {
  private doorstep = new Doorstep();
  private stopToyChain: (() => Promise<void>) | null = null;
  private runs = new Map<string, Run>();
  private sql: postgres.Sql | null = null;
  private lastDeploy: Promise<unknown> = Promise.resolve();

  constructor() {
    gate.on("key", (reason) => {
      for (const run of this.runs.values()) if (run.progress.feed === "live") this.loseLine(run, reason);
    });
  }

  /** Finds out once, at startup, whether indexers get a real database. */
  async connect(): Promise<boolean> {
    if (process.env.PROBABLY_NOTHING_STORAGE === "memory") return false;
    const sql = postgres({ ...PG, max: 2, connect_timeout: 3, onnotice: () => {} });
    try {
      await sql`select 1`;
      this.sql = sql;
      return true;
    } catch {
      await sql.end({ timeout: 0 }).catch(() => {});
      return false;
    }
  }

  get hasPostgres(): boolean {
    return this.sql !== null;
  }

  progress(id: string): IndexerProgress | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    if (run.progress.status !== "done" && run.progress.status !== "failed") run.progress.elapsed = Date.now() - run.startedAt;
    return run.progress;
  }

  /** One at a time: two at once under one id would share a folder and a schema, and one would never be stopped. */
  deploy(spec: IndexerSpec, { feed = "live", recordTo }: { feed?: IndexerProgress["feed"]; recordTo?: string } = {}): Promise<IndexerProgress> {
    const deployed = this.lastDeploy.then(() => this.start(spec, feed, recordTo));
    this.lastDeploy = deployed.catch(() => {});
    return deployed;
  }

  private async start(spec: IndexerSpec, feed: IndexerProgress["feed"], recordTo: string | undefined): Promise<IndexerProgress> {
    if (feed === "live") {
      const { isPossible, reason } = await gate.check();
      if (!isPossible) throw new LostLineError(reason!);
    }
    const previous = this.runs.get(spec.id)?.process;
    this.stop(spec.id);
    // It writes to the same schema until it is gone.
    if (previous && isRunning(previous)) await once(previous, "exit");
    const directory = writeProject(spec.id, throughTheGate(generateIndexer(spec) as Record<string, string>));
    const endBlock = spec.endBlock ?? (await chainHeight(spec.chainId));
    const schema = `pn_${spec.id.replaceAll("-", "_")}`;
    const mode = this.sql ? "postgres" : "memory";
    const door = spec.piece === "postman" ? await this.doorstep.open((parcel) => this.takeIn(spec.id, parcel)) : null;
    const line = await gate.openLine(
      feed === "tape"
        ? { tape: tapeFolder(spec.id), onMissing: () => this.loseLine(run, "This machine asked for something that isn't on its tape.") }
        : { ...(spec.id.startsWith("dyor-") ? { mostRequests: MOST_LOOK_UP_REQUESTS, onSpent: () => this.stopEarly(run) } : {}), ...(recordTo ? { recordTo } : {}) },
    );
    const environment = await environmentFor(schema, door, line);
    const child =
      mode === "postgres"
        ? spawn(ENVIO, ["start", "--restart"], { cwd: directory, env: environment })
        : spawn(process.execPath, [join(ROOT, "server", "memory-indexer.ts"), JSON.stringify(spec), ENVIO], { cwd: directory, env: environment });

    const run: Run = {
      spec,
      startedAt: Date.now(),
      process: child,
      stopped: false,
      line,
      movedAt: Date.now(),
      isStoppingEarly: false,
      speedometer: new Speedometer(),
      rowsReadAt: 0,
      door,
      isDoorShut: false,
      deliveries: [],
      listeners: new Set(),
      progress: {
        id: spec.id,
        status: "starting",
        mode,
        feed,
        ...(feed === "tape" ? { recordedAt: tapeRecordedAt(spec.id) } : {}),
        elapsed: 0,
        events: 0,
        block: spec.startBlock,
        startBlock: spec.startBlock,
        endBlock,
        answer: "0",
        eventsPerSecond: 0,
        chains: [],
        ...(spec.piece ? { piece: spec.piece, rows: [], fact: null } : {}),
        log: [`$ cd indexers/${spec.id}`, "$ envio start"],
      },
    };
    this.runs.set(spec.id, run);

    // Not by chunk: a chunk can end in the middle of a line.
    for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", (line) => this.onLine(run, line));
    child.on("error", (error) => this.fail(run, String(error)));
    // Not "exit", which can come before its last lines, and so before the answer.
    child.on("close", async (code) => {
      this.hangUp(run);
      if (run.stopped) return;
      if (code !== 0 && !run.isStoppingEarly) return this.fail(run, `envio exited with code ${code}. The log above says why.`);
      if (mode === "postgres") {
        await this.readDatabase(run, schema);
        await this.readRows(run, schema);
      }
      if (run.stopped) return;
      run.progress.elapsed = Date.now() - run.startedAt;
      if (run.isStoppingEarly) {
        run.progress.stoppedEarly = true;
        run.progress.endBlock = run.progress.block;
      }
      run.progress.block = run.progress.endBlock;
      run.progress.chains = run.progress.chains.map((chain) => (run.isStoppingEarly ? { ...chain, head: chain.block, isReady: true } : { ...chain, block: chain.head, isReady: true }));
      run.progress.eventsPerSecond = averageSpeed(run.progress.events, run.progress.elapsed);
      run.progress.status = "done";
    });
    run.watch = setInterval(() => {
      if (this.isStuck(run)) this.loseLine(run, WENT_QUIET);
    }, 1000);
    if (mode === "postgres") {
      run.poll = setInterval(() => {
        void this.readDatabase(run, schema);
        if (spec.piece && Date.now() - run.rowsReadAt > ROWS_MILLISECONDS) {
          run.rowsReadAt = Date.now();
          void this.readRows(run, schema);
        }
      }, 250);
    }
    return run.progress;
  }

  stop(id: string): void {
    const run = this.runs.get(id);
    if (!run) return;
    this.halt(run);
    this.runs.delete(id);
  }

  private halt(run: Run): void {
    run.stopped = true;
    this.hangUp(run);
    if (isRunning(run.process)) run.process.kill("SIGTERM");
  }

  private hangUp(run: Run): void {
    clearInterval(run.poll);
    clearInterval(run.watch);
    gate.closeLine(run.line);
    if (run.door) this.doorstep.close(run.door);
  }

  // ---- When the live chain lets it down ----

  private isStuck({ progress, line, movedAt, isDoorShut, isStoppingEarly }: Run): boolean {
    if (isDoorShut || isStoppingEarly || (progress.status !== "starting" && progress.status !== "indexing")) return false;
    // It has read everything, and the postman is still walking.
    if (progress.chains.length > 0 && progress.chains.every(({ block, head }) => block >= head)) return false;
    return Date.now() - Math.max(movedAt, line.lastAnswerAt, line.limitedUntil) > STUCK_MILLISECONDS[progress.mode === "memory" ? "memory" : "postgres"];
  }

  /** `envio` would go on trying for as long as it takes. The page plays the recording from here. */
  private loseLine(run: Run, reason: string): void {
    if (run.stopped || run.progress.status === "done" || run.progress.status === "failed") return;
    this.halt(run);
    run.progress.lostLine = reason;
    this.fail(run, reason);
  }

  /** Enough asked. What it counted so far is the answer, up to the block it got to. */
  private stopEarly(run: Run): void {
    if (run.isStoppingEarly || run.stopped) return;
    run.isStoppingEarly = true;
    if (isRunning(run.process)) run.process.kill("SIGTERM");
  }

  // ---- The postman ----

  private takeIn(id: string, parcel: Record<string, unknown>): boolean {
    const run = this.runs.get(id);
    if (!run || run.isDoorShut) return false;
    const { id: letter, block, seal } = parcel;
    if (typeof letter !== "string" || typeof block !== "number" || typeof seal !== "string") return false;
    // Delivery is at least once, so the same letter may come twice.
    if (run.deliveries.some((delivery) => delivery.id === letter)) return true;
    const delivery: Delivery = { kind: "letter", id: letter, block, seal, at: Date.now() - run.startedAt };
    run.deliveries.push(delivery);
    for (const listener of run.listeners) listener(delivery);
    return true;
  }

  /** While it is shut the postman gets no answer, and keeps coming back. */
  shutDoor(id: string, isShut: boolean): boolean {
    const run = this.runs.get(id);
    if (!run?.door) return false;
    run.isDoorShut = isShut;
    return true;
  }

  /** Everything brought so far, and then everything else. Returns how to stop, or `null` if there is no such run. */
  onDelivery(id: string, listener: (delivery: Delivery) => void): (() => void) | null {
    const run = this.runs.get(id);
    if (!run) return null;
    for (const delivery of run.deliveries) listener(delivery);
    run.listeners.add(listener);
    return () => run.listeners.delete(listener);
  }

  // ---- The toy chain ----

  /** Builds a tower on a staged chain that then takes some of it back. Needs Postgres: that is what gets rolled back. */
  async reorg(emit: (event: ReorgEvent) => void): Promise<{ finished: Promise<void>; stop(): Promise<void> }> {
    if (!this.sql) throw new Error("A rollback needs a database to roll back, and there is no Postgres.");
    await this.stopToyChain?.();
    const chain = new ToyChain();
    const directory = writeProject("toy-chain", toyIndexer(await chain.start()));
    let finish = () => {};
    let giveUp = (_: Error) => {};
    const finished = new Promise<void>((done, fail) => ([finish, giveUp] = [done, fail]));
    const door = await this.doorstep.open(
      inOrder((event) => {
        chain.beginAddingBlocks();
        emit(event);
        if (event.kind === "brick" && event.n === LAST_BRICK) finish();
      }),
    );
    const child = spawn(ENVIO, ["start", "--restart"], { cwd: directory, env: await environmentFor("pn_toy_chain", door, null) });
    const log: string[] = [];
    for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", (line) => log.push(withoutColours(line)));
    child.on("error", giveUp);
    child.on("close", () => giveUp(new Error(`The toy chain's indexer stopped:\n${log.slice(-12).join("\n")}`)));
    const tooLate = setTimeout(() => giveUp(new Error("The toy chain took too long.")), 60_000);
    const stop = async () => {
      if (this.stopToyChain === stop) this.stopToyChain = null;
      clearTimeout(tooLate);
      finish();
      this.doorstep.close(door);
      chain.stop();
      if (!isRunning(child)) return;
      child.kill("SIGTERM");
      await once(child, "exit");
    };
    this.stopToyChain = stop;
    return { finished: finished.finally(stop), stop };
  }

  stopAll(): void {
    for (const id of [...this.runs.keys()]) this.stop(id);
    void this.stopToyChain?.();
    void this.sql?.end({ timeout: 1 });
  }

  private fail(run: Run, error: string): void {
    run.progress.elapsed = Date.now() - run.startedAt;
    this.hangUp(run);
    run.progress.status = "failed";
    run.progress.error = error;
  }

  private onLine(run: Run, raw: string): void {
    const line = withoutColours(raw);
    // The game keeps its indexers out of its own type check, and `envio` says so every time.
    if (line.trim() === "" || line.includes("Skipped the handler type check")) return;
    if (line.startsWith("@progress ")) {
      const update = JSON.parse(line.slice("@progress ".length)) as Partial<IndexerProgress>;
      if (update.events !== undefined) run.movedAt = Date.now();
      Object.assign(run.progress, update);
      if (update.events !== undefined) run.progress.eventsPerSecond = run.speedometer.read(Date.now() - run.startedAt, update.events);
      return;
    }
    run.progress.log.push(line);
    if (run.progress.log.length > MAX_LOG_LINES) run.progress.log.splice(2, run.progress.log.length - MAX_LOG_LINES);
  }

  private async readDatabase(run: Run, schema: string): Promise<void> {
    if (!this.sql) return;
    try {
      const sql = this.sql;
      const [chains, answers] = await Promise.all([
        sql`select id, start_block, end_block, progress_block, source_block, events_processed, ready_at is not null as is_ready from ${sql(schema)}.envio_chains order by id`,
        sql`select ${sql(answerColumn(run.spec))}::text as answer from ${sql(schema)}."Answer"`,
      ]);
      const { progress, spec } = run;
      const chain = chains.find(({ id }) => id === spec.chainId);
      if (!chain || run.stopped || progress.status === "done") return;
      progress.chains = chains.map((one) => ({
        id: one.id,
        startBlock: one.start_block,
        block: Math.max(one.start_block, one.progress_block),
        head: one.end_block ?? Math.max(one.start_block, one.source_block),
        events: Number(one.events_processed),
        isReady: one.is_ready,
      }));
      const before = `${progress.events} ${progress.block}`;
      progress.events = progress.chains.reduce((total, one) => total + one.events, 0);
      progress.eventsPerSecond = run.speedometer.read(Date.now() - run.startedAt, progress.events);
      progress.block = Math.max(progress.startBlock, chain.progress_block);
      if (`${progress.events} ${progress.block}` !== before) run.movedAt = Date.now();
      progress.answer = answers[0]?.answer ?? "0";
      if (spec.endBlock === undefined) progress.endBlock = Math.max(progress.endBlock, chain.source_block);
      if (progress.status === "starting" || progress.status === "indexing") {
        progress.status = spec.endBlock === undefined && progress.chains.every((one) => one.isReady) ? "realtime" : "indexing";
      }
    } catch {
      // The tables aren't there until `envio start` has created them.
    }
  }

  private async readRows(run: Run, schema: string): Promise<void> {
    if (!this.sql) return;
    const sql = this.sql;
    const read = ({ entity, orderBy, descending, limit }: PieceRead) =>
      sql<PieceEntity[]>`select * from ${sql(schema)}.${sql(entity)} order by ${sql(orderBy)} ${descending ? sql`desc` : sql`asc`} limit ${limit}`;
    try {
      const found = await readPiece(run.spec, read);
      if (found && !run.stopped) Object.assign(run.progress, found);
    } catch {
      // The same: not there yet.
    }
  }
}
