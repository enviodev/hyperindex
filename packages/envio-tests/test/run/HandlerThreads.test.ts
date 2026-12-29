import { spawn } from "child_process";
import { createServer, type Server } from "http";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir, totalmem } from "os";
import path from "path";
import { strict as assert } from "assert";
import { describe, it, vi } from "vitest";
import * as Sql from "../../node_modules/envio/src/storage/db/Sql.res.mjs";
import * as TestPgSchema from "../helpers/TestPgSchema.res.mjs";

// Boots a fresh node process and runs a project to its end block.
vi.setConfig({ testTimeout: 120_000 });

const PROJECT_DIR = path.join(import.meta.dirname, "../fixtures/handler_threads");
const ENVIO_BIN = path.join(import.meta.dirname, "../../node_modules/envio/bin.mjs");

const HEAD = 10_000;
const hex = (value: number, bytes?: number) =>
  "0x" + (bytes ? value.toString(16).padStart(bytes * 2, "0") : value.toString(16));

const FACTORY = "0x00000000000000000000000000000000000000fa";
type LogsFilter = {
  address: string | string[];
  topics: (string | string[])[];
  fromBlock: string;
  toBlock: string;
};

// What the chain asked by this path has from this block on is replaced.
type Reorg = { path: string; fromBlock: number };

const answer = (head: number, isReplaced: (block: number) => boolean, method: string, params: unknown[]) => {
  const hashOf = (block: number) => hex(block + 1 + (isReplaced(block) ? 1_000_000 : 0), 32);
  switch (method) {
    case "eth_blockNumber":
      return hex(head);
    // One of the factory in every block.
    case "eth_getLogs": {
      const [{ address, topics, fromBlock, toBlock }] = params as [LogsFilter];
      if (![address].flat().some((asked) => asked.toLowerCase() === FACTORY)) return [];
      const [from, to] = [Number(fromBlock), Math.min(Number(toBlock), head)];
      return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => ({
        address: FACTORY,
        topics: [[topics[0]].flat()[0]],
        data: hex(from + index, 32),
        blockNumber: hex(from + index),
        blockHash: hashOf(from + index),
        transactionHash: hex(from + index, 32),
        transactionIndex: "0x0",
        logIndex: "0x0",
        removed: false,
      }));
    }
    case "eth_getBlockByNumber": {
      const block = params[0] === "latest" ? head : Number(params[0]);
      return {
        number: hex(block),
        hash: hashOf(block),
        parentHash: hashOf(block - 1),
        timestamp: hex(1_700_000_000 + block),
        transactions: [],
      };
    }
    default:
      throw new Error(`No answer for ${method}`);
  }
};

type Rpc = {
  server: Server;
  url: string;
  setHead: (block: number) => void;
  setReorg: (reorg: Reorg) => void;
};

const startRpc = (): Promise<Rpc> =>
  new Promise((resolve) => {
    let head = HEAD;
    let reorg: Reorg | undefined;
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const asked = JSON.parse(body);
        const isReplaced = (block: number) =>
          reorg !== undefined && request.url === reorg.path && block >= reorg.fromBlock;
        const reply = (call: { id: number; method: string; params: unknown[] }) => ({
          jsonrpc: "2.0",
          id: call.id,
          result: answer(head, isReplaced, call.method, call.params),
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(Array.isArray(asked) ? asked.map(reply) : reply(asked)));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        setHead: (block) => (head = block),
        setReorg: (next) => (reorg = next),
      });
    });
  });

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

// Has glibc, where Node runs on it, check its heap at every step, and end the
// process once Rust code that outlives its thread wrote into freed memory.
// Without it that goes unseen in most runs.
const checksNativeMemory = {
  LD_PRELOAD: "libc_malloc_debug.so.0",
  GLIBC_TUNABLES: "glibc.malloc.check=3",
};

// `metrics` are of a run that `isDone` of ended: read before it was told to end.
type Run = { exitCode: number | null; output: string; metrics?: string };

const start = (env: Record<string, string>, args: string[]) =>
  spawn(process.execPath, [ENVIO_BIN, "start", ...args], {
    cwd: PROJECT_DIR,
    env: { ...process.env, LOG_STRATEGY: "ecs-console", ENVIO_TUI: "false", ENVIO_HASURA: "false", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

// Until the process ends, or for one that stays up, until its output is done.
const run = (env: Record<string, string>, args: string[], isDone?: RegExp): Promise<Run> =>
  new Promise((resolve, reject) => {
    const child = start(env, args);
    let output = "";
    let metrics: Promise<string> | undefined;
    const onOutput = (chunk: Buffer) => {
      output += chunk;
      if (isDone?.test(output) && metrics === undefined) {
        metrics = fetch(`http://127.0.0.1:${env.ENVIO_INDEXER_PORT}/metrics`).then((answer) =>
          answer.text(),
        );
        metrics.catch(reject).finally(() => child.kill("SIGINT"));
      }
    };
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.on("error", reject);
    child.on("exit", async (exitCode, signal) =>
      resolve({
        exitCode,
        output: signal ? `${output}\nEnded by ${signal}` : output,
        metrics: await metrics,
      }),
    );
  });

type Row = { chain: string; blocks: string; process: number; thread: number };

// Runs the project on a schema of its own, and reads which thread ran how many
// blocks of each chain, and how many blocks each chain counted itself.
const runAndRead = async (
  env: Record<string, string>,
  args: string[] = [],
  isDone?: RegExp,
) => {
  const { runs, ...read } = await runUntilNotKilledAndRead(env, args, { isDone });
  return { ...read, ...runs[0]! };
};

// What a chain that stopped at an indexing error is told by, on a run that
// stays up: the log, and the metric to alert on.
const othersWait = /The other chains have indexed what they can without this one/;
const nothingMoreIsIndexed = /Nothing more is indexed until it gets past the block/;
const chainsWithIndexingError = (metrics: string | undefined) =>
  [...(metrics ?? "").matchAll(/^envio_indexing_error\{chainId="(\d+)"\} 1$/gm)].map(
    (match) => match[1],
  );

const readIndexingErrors = (
  sql: ReturnType<typeof TestPgSchema.client>,
  pgSchema: string,
): Promise<{ chain: string; hasIndexingError: boolean; indexingErrorBlock: number | null }[]> =>
  Sql.queryForTests(
    sql,
    `SELECT "chainId"::text AS chain, "hasIndexingError", "indexingErrorBlock"
     FROM "${pgSchema}"."_meta" ORDER BY "chainId";`,
  );

const wasKilled = ({ output }: Run) => output.endsWith("Ended by SIGKILL");
const MOST_STARTS = 10;

// Starts the project again each time the process is killed, as whoever runs the
// container does.
const runUntilNotKilledAndRead = async (
  env: Record<string, string>,
  args: string[] = [],
  {
    orderlyEnds = 1,
    isDone,
    changedOnRestart = {},
  }: { orderlyEnds?: number; isDone?: RegExp; changedOnRestart?: Record<string, string> } = {},
) => {
  const { server, url } = await startRpc();
  const port = await freePort();
  const pgSchema = TestPgSchema.make();
  const sql = TestPgSchema.client(undefined, undefined, undefined, undefined, undefined);
  try {
    const runs: Run[] = [];
    do {
      runs.push(
        await run(
          {
            ENVIO_PG_SCHEMA: pgSchema,
            ENVIO_TEST_RPC_URL: url,
            ENVIO_INDEXER_PORT: `${port}`,
            ...env,
            ...(runs.length === 0 ? {} : changedOnRestart),
          },
          [...(runs.length === 0 ? ["-r"] : []), ...args],
          isDone,
        ),
      );
    } while (
      runs.filter((run) => !wasKilled(run)).length < orderlyEnds &&
      runs.length < MOST_STARTS
    );
    const counts: { chain: string | null; blocks: number }[] = await Sql.queryForTests(
      sql,
      // Null for a config with cross-chain entities, whose tables have no such
      // column.
      `SELECT to_jsonb(count)->>'chainId' AS chain, "blocks"
       FROM "${pgSchema}"."BlockCount" AS count ORDER BY (to_jsonb(count)->>'chainId')::int;`,
    );
    const rows: Row[] = await Sql.queryForTests(
      sql,
      `SELECT to_jsonb(block)->>'chainId' AS chain, COUNT(*)::text AS blocks, "process", "thread"
       FROM "${pgSchema}"."HandledBlock" AS block GROUP BY 1, 3, 4 ORDER BY 1;`,
    );
    const meta = await readIndexingErrors(sql, pgSchema);
    return { runs, rows, counts, meta };
  } finally {
    await TestPgSchema.drop(sql, pgSchema);
    server.close();
  }
};

// What of a finished run says where its handlers ran.
const placement = (rows: Row[]) => ({
  chains: rows.map(({ chain, blocks }) => [chain, blocks]),
  processes: new Set(rows.map((row) => row.process)).size,
  threads: new Set(rows.map((row) => row.thread)).size,
});

const busyCounts = [
  { chain: "1", blocks: 20 },
  { chain: "10", blocks: 5000 },
  { chain: "137", blocks: 5000 },
];

const everyBlock = [["1", "20"], ["137", "20"]];

// As the run reads it: the container's limit, or 0 without one.
const memoryLimit = () => Math.min(process.constrainedMemory() || Infinity, totalmem());

describe("Handlers of chains that share no entity", () => {
  it("run on a thread per chain, in one process", async () => {
    const { exitCode, rows, output } = await runAndRead({ ENVIO_DEV_HANDLER_THREADS: "2" });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 2 }, output);
  });

  it("get another thread as they index, without being asked to, on a machine with the memory for it", async () => {
    const { exitCode, rows, counts, output } = await runAndRead({ TEST_SLOW_CALLS: "true" }, [
      "--config",
      "config.busy.yaml",
    ]);
    assert.equal(exitCode, 0, output);
    assert.deepEqual(
      { counts, threads: placement(rows).threads },
      { counts: busyCounts, threads: memoryLimit() >= 2 * 1024 ** 3 ? 2 : 1 },
      output,
    );
  });

  it("are named on the runtime metrics of their thread", async () => {
    const port = await freePort();
    const scrapes = new Set<string>();
    const scraping = setInterval(async () => {
      const metrics = await fetch(`http://127.0.0.1:${port}/metrics/runtime`).then(
        (answer) => answer.text(),
        () => "",
      );
      const workers = [...metrics.matchAll(/^nodejs_heap_size_used_bytes\{worker="(.*)"\}/gm)];
      scrapes.add(workers.map((match) => match[1]).join(" and "));
    }, 100);
    const { exitCode, output } = await runAndRead(
      { TEST_SLOW_CALLS: "true", ENVIO_DEV_HANDLER_THREADS: "2", ENVIO_INDEXER_PORT: `${port}` },
      ["--config", "config.busy.yaml"],
    ).finally(() => clearInterval(scraping));
    assert.equal(exitCode, 0, output);
    // Which chains share a thread changes as they move.
    const namesEveryChain = (scrape: string) =>
      scrape.includes(" and ") && scrape.split(/;| and /).sort().join() === "1,10,137";
    assert.ok([...scrapes].some(namesEveryChain), [...scrapes].join("\n"));
  });

  it("move to a thread that ran out of chains, with the entities they had", async () => {
    const { exitCode, rows, counts, output } = await runAndRead({ ENVIO_DEV_HANDLER_THREADS: "2" }, [
      "--config",
      "config.busy.yaml",
    ]);
    assert.equal(exitCode, 0, output);
    // Both start on one thread, and one of them moves before or after its first
    // batch.
    const threadsOfLongChains = new Set(
      rows.filter((row) => row.chain !== "1").map((row) => row.thread),
    ).size;
    assert.deepEqual(
      { counts, threadsOfLongChains },
      {
        counts: busyCounts,
        threadsOfLongChains: 2,
      },
      output,
    );
  });

  // What the handlers keep takes more than a thread's heap.
  it("go on on another thread once one has no memory left for them", async () => {
    const { exitCode, counts, output } = await runAndRead(
      {
        ENVIO_DEV_HANDLER_THREADS: "2",
        ENVIO_DEV_MEMORY_LIMIT_MB: "600",
        TEST_KEEPS_EVERYTHING: "true",
      },
      ["--config", "config.busy.yaml"],
    );
    assert.equal(exitCode, 0, output);
    assert.deepEqual(
      {
        counts,
        // Which one depends on whether the heap fills up between two batches
        // or within one, or the process does before it.
        saysWhy:
          /A thread running handlers has filled its memory|The handlers ran out of memory, so|Memory is running out, so handlers go on/.test(
            output,
          ),
      },
      { counts: busyCounts, saysWhy: true },
      output,
    );
  });

  it("all run on one thread, with a warning, when they load only once", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "loading twice",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*this file loads once only/s);
    assert.doesNotMatch(output, /the thread that failed to load goes on/);
  });

  it("all run on one thread, with a warning, when they never finish loading on another", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "waiting",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*still loading after \d+ seconds/s);
  });

  it("all run on one thread, with a warning, when what the files start fails on another", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "after loading",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*the port is taken/s);
  });
});

describe("The main thread", () => {
  const mainThreadRan = (rows: Row[]) => rows.some((row) => row.thread === 0);

  it("runs no handler, even of a single chain", async () => {
    const { exitCode, rows, output } = await runAndRead({}, ["--config", "config.greedy.yaml"]);
    assert.deepEqual(
      { exitCode, mainThreadRan: mainThreadRan(rows) },
      { exitCode: 0, mainThreadRan: false },
      output,
    );
  });

  it.each([
    ["process.chdir() is not supported in workers", "loading on a worker"],
    ["`process.on(\"SIGTERM\")` is never called in a handler file", "listening for a signal"],
    ["`process.once(\"SIGTERM\")` is never called in a handler file", "listening once for a signal"],
    ["called process.exit(3) while they loaded", "exiting as it loads"],
    ["need more memory than there is while they load", "taking all memory as it loads"],
  ])("runs none of files that load on no worker: %s", async (reason, failure) => {
    const { exitCode, output } = await run(
      {
        ENVIO_PG_SCHEMA: TestPgSchema.make(),
        ENVIO_TEST_RPC_URL: "http://127.0.0.1:1",
        ENVIO_INDEXER_PORT: `${await freePort()}`,
        ENVIO_DEV_MEMORY_LIMIT_MB: "1024",
        TEST_WORKER_FAILURE: failure,
      },
      ["-r"],
    );
    assert.deepEqual({ exitCode, saysWhy: output.includes(JSON.stringify(reason).slice(1, -1)) }, { exitCode: 1, saysWhy: true }, output);
  });
});

describe("A package that listens for signals", () => {
  it("is loaded on a worker", async () => {
    const { exitCode, counts, output } = await runAndRead({ TEST_LOADS_PACKAGE_WITH_SIGNALS: "yes" });
    assert.deepEqual(
      { exitCode, counts },
      { exitCode: 0, counts: [{ chain: "1", blocks: 20 }, { chain: "137", blocks: 20 }] },
      output,
    );
  });
});

describe("A handler on a worker thread", () => {
  it("stops the indexer on a rejection nothing handles", async () => {
    const { exitCode, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "unhandled rejection",
    });
    assert.equal(exitCode, 1, output);
    assert.match(output, /nobody awaits this/);
  });

  it.each([1, 3])("ends the process with the code %i it exits with, and says so", async (code) => {
    const { exitCode, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: `exit ${code}`,
    });
    assert.equal(exitCode, code, output);
    assert.ok(output.includes(`a handler called process.exit(${code})`), output);
  });
});

describe("Handlers that need more memory than their thread may use", () => {
  const limits = { ENVIO_DEV_MEMORY_LIMIT_MB: "1024", NODE_OPTIONS: "--max-old-space-size=200" };
  const runsAgain = /ran out of memory, so what they were on runs again on another thread/;

  it("run again with fewer blocks at a time, on the only chain and with a cross-chain order to keep", async () => {
    const [oneThread, crossChain] = await Promise.all(
      ["config.greedy.yaml", "config.greedy_cross_chain.yaml"].map((config) =>
        runAndRead({ ...limits, TEST_MEGABYTES_PER_BLOCK: "60" }, ["--config", config]),
      ),
    );
    assert.deepEqual(
      [oneThread, crossChain].map(({ exitCode, counts, output }) => ({
        exitCode,
        counts,
        saysWhy: runsAgain.test(output),
      })),
      [
        { exitCode: 0, counts: [{ chain: "1", blocks: 40 }], saysWhy: true },
        { exitCode: 0, counts: [{ chain: null, blocks: 80 }], saysWhy: true },
      ],
      oneThread.output + crossChain.output,
    );
  });

  it("stop only the chain of a block that never fits, and keep the indexer up to say so", async () => {
    const { counts, output, metrics } = await runAndRead(
      {
        ...limits,
        ...checksNativeMemory,
        ENVIO_DEV_HANDLER_THREADS: "2",
        TEST_GREEDY_BLOCK: "137:15",
      },
      ["--config", "config.busy.yaml"],
      othersWait,
    );
    assert.deepEqual(
      {
        withError: chainsWithIndexingError(metrics),
        counts,
        namesBlock: /Indexing error at block 15: its handlers need more memory/.test(output),
      },
      {
        withError: ["137"],
        counts: [
          { chain: "1", blocks: 20 },
          { chain: "10", blocks: 5000 },
          { chain: "137", blocks: 14 },
        ],
        namesBlock: true,
      },
      output,
    );
  });

  it.each([
    ["the only chain", "config.greedy.yaml", ["1"], [{ chain: "1", blocks: 14 }]],
    // Block 14 of both chains, or of the one before.
    ["a chain whose entities others read", "config.greedy_cross_chain.yaml", ["1"], null],
  ])("keep the indexer up when they stop %s", async (_, config, withError, expected) => {
    const { counts, output, metrics } = await runAndRead(
      { ...limits, TEST_GREEDY_BLOCK: "1:15" },
      ["--config", config],
      nothingMoreIsIndexed,
    );
    assert.deepEqual(
      {
        withError: chainsWithIndexingError(metrics),
        counts: expected && counts,
        namesBlock: /Indexing error at block 15: its handlers need more memory/.test(output),
      },
      { withError, counts: expected, namesBlock: true },
      output,
    );
  });
});

describe("Handlers that take all memory in one go", () => {
  it.each(["at once", "in buffers"])(
    "%s, stop only their chain, and name the block",
    async (how) => {
      const { counts, output, metrics } = await runAndRead(
        {
          ...checksNativeMemory,
          ENVIO_DEV_MEMORY_LIMIT_MB: "1024",
          TEST_GREEDY_BLOCK: "137:15",
          TEST_GREEDY_HOW: how,
        },
        ["--config", "config.busy.yaml"],
        othersWait,
      );
      assert.deepEqual(
        {
          withError: chainsWithIndexingError(metrics),
          counts,
          namesBlock: /Indexing error at block 15: its handlers need more memory/.test(output),
        },
        {
          withError: ["137"],
          counts: [
            { chain: "1", blocks: 20 },
            { chain: "10", blocks: 5000 },
            { chain: "137", blocks: 14 },
          ],
          namesBlock: true,
        },
        output,
      );
    },
  );
});

describe("A block that has the process killed on every start", () => {
  // A hosting platform gives up on an indexer killed more than three times.
  it("stops only its chain after three, and is named", async () => {
    const { runs, counts } = await runUntilNotKilledAndRead(
      { TEST_GREEDY_BLOCK: "137:15", TEST_GREEDY_HOW: "until the process is killed" },
      ["--config", "config.busy.yaml"],
      { isDone: othersWait },
    );
    const last = runs.at(-1)!;
    assert.deepEqual(
      {
        starts: runs.length,
        withError: chainsWithIndexingError(last.metrics),
        counts,
        namesBlock: /Indexing error at block 15: the process was killed each time it ran/.test(
          last.output,
        ),
      },
      {
        starts: 4,
        withError: ["137"],
        counts: [
          { chain: "1", blocks: 20 },
          { chain: "10", blocks: 5000 },
          { chain: "137", blocks: 14 },
        ],
        namesBlock: true,
      },
      last.output,
    );
  });
});

describe("A block that has the process killed, of the only chain", () => {
  it("is named, and gets one more start after that", async () => {
    const { runs, counts } = await runUntilNotKilledAndRead(
      { TEST_GREEDY_BLOCK: "1:15", TEST_GREEDY_HOW: "until the process is killed" },
      ["--config", "config.greedy.yaml"],
      { orderlyEnds: 2, isDone: nothingMoreIsIndexed },
    );
    assert.deepEqual(
      {
        ends: runs.map((run) =>
          wasKilled(run)
            ? "killed"
            : /Indexing error at block 15: the process was killed each time it ran/.test(run.output) &&
              "stopped",
        ),
        counts,
      },
      {
        ends: ["killed", "killed", "stopped", "killed", "stopped"],
        counts: [{ chain: "1", blocks: 14 }],
      },
      runs.at(-1)!.output,
    );
  });
});

describe("Exit listeners of handler files", () => {
  it.each([
    ["finishes", {}, 0],
    ["fails", { TEST_WORKER_FAILURE: "unhandled rejection" }, 1],
    ["ends with a handler's process.exit", { TEST_WORKER_FAILURE: "one exits" }, 3],
  ])("run on every thread when the run %s", async (_, env, expected) => {
    const directory = mkdtempSync(path.join(tmpdir(), "envio-exit-"));
    try {
      const { exitCode, output } = await runAndRead({
        ...env,
        ENVIO_DEV_HANDLER_THREADS: "2",
        TEST_EXIT_DIRECTORY: directory,
      });
      assert.deepEqual(
        {
          exitCode,
          exited: readdirSync(directory).length,
          lines: output.match(/closed connection \d/g)?.toSorted(),
        },
        {
          exitCode: expected,
          exited: 2,
          lines: ["closed connection 1", "closed connection 1", "closed connection 2", "closed connection 2"],
        },
        output,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("Handlers of chains that have all caught up", () => {
  it("run on one thread, and start on one after a restart", async () => {
    const { server, url, setHead } = await startRpc();
    const port = await freePort();
    const pgSchema = TestPgSchema.make();
    const sql = TestPgSchema.client(undefined, undefined, undefined, undefined, undefined);
    const env = {
      ENVIO_PG_SCHEMA: pgSchema,
      ENVIO_TEST_RPC_URL: url,
      ENVIO_INDEXER_PORT: `${port}`,
      ENVIO_DEV_HANDLER_THREADS: "2",
    };
    let output = "";
    const startAtHead = (args: string[]) => {
      const child = start(env, ["--config", "config.head.yaml", ...args]);
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      return child;
    };
    // Which threads ran the blocks from one to another, and how many blocks
    // each chain ran.
    const handled = async (from: number, to: number) => {
      const rows: { chain: string; blocks: string; firstThread: string; threads: string }[] =
        await Sql.queryForTests(
          sql,
          `SELECT "chainId"::text AS chain, COUNT(*)::text AS blocks,
                  COUNT(*) FILTER (WHERE "thread" = 1)::text AS "firstThread",
                  COUNT(DISTINCT "thread")::text AS threads
           FROM "${pgSchema}"."HandledBlock" WHERE id::int BETWEEN ${from} AND ${to}
           GROUP BY 1 ORDER BY 1;`,
        );
      return rows;
    };
    const waitForBlocks = (from: number, to: number) =>
      vi.waitFor(
        async () =>
          assert.deepEqual(
            (await handled(from, to)).map(({ chain, blocks }) => [chain, Number(blocks)]),
            [
              ["1", to - from + 1],
              ["137", to - from + 1],
            ],
            output,
          ),
        { timeout: 40_000, interval: 200 },
      );
    const stop = (child: ReturnType<typeof start>) =>
      new Promise<void>((resolve) => {
        child.on("exit", () => resolve());
        child.kill("SIGINT");
      });
    const allOnFirstThread = [
      { chain: "1", blocks: "10", firstThread: "10", threads: "1" },
      { chain: "137", blocks: "10", firstThread: "10", threads: "1" },
    ];
    let child = startAtHead(["-r"]);
    try {
      await waitForBlocks(9801, 10_000);
      await vi.waitFor(() => assert.match(output, /Handlers run on one thread from now on/), {
        timeout: 20_000,
      });
      setHead(10_010);
      await waitForBlocks(10_001, 10_010);
      const runtimeMetrics = await (
        await fetch(`http://127.0.0.1:${port}/metrics/runtime`)
      ).text();
      const metrics = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
      const live = {
        backfill: (await handled(9801, 10_000)).map((row) => row.firstThread),
        head: await handled(10_001, 10_010),
        hasWorkerLabel: /worker="/.test(runtimeMetrics),
        memoryLimits: [runtimeMetrics, metrics].map(
          (body) => /^envio_memory_limit_bytes (\d+)$/m.exec(body)?.[1],
        ),
        // Of both threads, the one that ended included.
        effectCalls: [...metrics.matchAll(/^envio_effect_call_total\{.*\} (\d+)$/gm)]
          .map((match) => Number(match[1]))
          .reduce((sum, calls) => sum + calls, 0),
        // The chains run on two threads and still become ready at one time.
        readyAt: await Sql.queryForTests(
          sql,
          `SELECT COUNT("ready_at")::int AS chains, COUNT(DISTINCT "ready_at")::int AS times
           FROM "${pgSchema}"."envio_chains";`,
        ),
      };
      await stop(child);

      output = "";
      child = startAtHead([]);
      setHead(10_020);
      await waitForBlocks(10_011, 10_020);
      assert.deepEqual(
        {
          ...live,
          afterRestart: await handled(10_011, 10_020),
          startsThreads: /Handlers run on \d+ threads/.test(output),
        },
        {
          memoryLimits: [`${memoryLimit()}`, undefined],
          backfill: ["200", "0"],
          head: allOnFirstThread,
          hasWorkerLabel: false,
          effectCalls: 420,
          readyAt: [{ chains: 2, times: 1 }],
          afterRestart: allOnFirstThread,
          startsThreads: false,
        },
        output,
      );
    } finally {
      child.kill("SIGKILL");
      await TestPgSchema.drop(sql, pgSchema);
      server.close();
    }
  });
});

describe("A handler that fails", () => {
  it.each([
    ["throws", /block 15 is bad/],
    ["saves a value of the wrong type", /Failed to insert items into table \\?"HandledBlock/],
  ])("stops only its chain, right before the block, and says so everywhere: %s", async (how, error) => {
    const exitDirectory = mkdtempSync(path.join(tmpdir(), "envio-throws-"));
    const { counts, output, metrics, meta, rows } = await runAndRead(
      {
        TEST_GREEDY_BLOCK: "137:15",
        TEST_GREEDY_HOW: how,
        TEST_EXIT_DIRECTORY: exitDirectory,
        ENVIO_DEV_HANDLER_THREADS: "2",
      },
      ["--config", "config.busy.yaml"],
      othersWait,
    );
    rmSync(exitDirectory, { recursive: true });
    const whileOthersRan = output.slice(0, output.search(othersWait));
    assert.deepEqual(
      {
        withError: chainsWithIndexingError(metrics),
        meta,
        counts,
        rows: rows
          .filter(({ chain }) => chain === "137")
          .reduce((count, { blocks }) => count + Number(blocks), 0),
        itsThreadEnded: whileOthersRan.includes("closed connection 1"),
        outOfMemory: /ran out of memory/.test(output),
        says: error.test(output) &&
          /Indexing error at block 15: a handler failed with the error above/.test(output),
      },
      {
        withError: ["137"],
        meta: [
          { chain: "1", hasIndexingError: false, indexingErrorBlock: null },
          { chain: "10", hasIndexingError: false, indexingErrorBlock: null },
          { chain: "137", hasIndexingError: true, indexingErrorBlock: 15 },
        ],
        counts: [
          { chain: "1", blocks: 20 },
          { chain: "10", blocks: 5000 },
          { chain: "137", blocks: 14 },
        ],
        rows: 14,
        itsThreadEnded: true,
        outOfMemory: false,
        says: true,
      },
      output,
    );
  });
});

describe("A handler that throws, of the only chain", () => {
  const onlyChain = ["--config", "config.greedy.yaml"];

  it("goes on after a restart with the handler fixed", async () => {
    const { runs, counts, meta } = await runUntilNotKilledAndRead(
      { TEST_GREEDY_BLOCK: "1:15", TEST_GREEDY_HOW: "throws" },
      onlyChain,
      { orderlyEnds: 2, isDone: nothingMoreIsIndexed, changedOnRestart: { TEST_GREEDY_BLOCK: "" } },
    );
    assert.deepEqual(
      { withError: runs.map(({ metrics }) => chainsWithIndexingError(metrics)), counts, meta },
      {
        withError: [["1"], []],
        counts: [{ chain: "1", blocks: 40 }],
        meta: [{ chain: "1", hasIndexingError: false, indexingErrorBlock: null }],
      },
      runs.map(({ output }) => output).join("\nRestarted\n"),
    );
  });

  it("goes on once the handler files load again, when they first fail to", async () => {
    const { exitCode, counts, output } = await runAndRead(
      {
        TEST_GREEDY_BLOCK: "1:15",
        TEST_GREEDY_HOW: "throws on the first thread",
        TEST_WORKER_FAILURE: "loading on the second",
      },
      onlyChain,
    );
    assert.deepEqual(
      {
        exitCode,
        counts,
        says: /Indexing is on hold: the handler files failed to load again.*the service this file asks is down/s.test(
          output,
        ),
      },
      { exitCode: 0, counts: [{ chain: "1", blocks: 40 }], says: true },
      output,
    );
  });

  it("stops the indexer that sends deliveries", async () => {
    const { exitCode, output } = await runAndRead(
      { TEST_GREEDY_BLOCK: "137:15", TEST_GREEDY_HOW: "throws", TEST_DELIVERS: "yes" },
      ["--config", "config.busy.yaml"],
    );
    assert.deepEqual(
      {
        exitCode,
        says: /All chains run on one thread, as an effect has `?mode/.test(output.replaceAll("\\", "")),
        error: /block 15 is bad/.test(output),
      },
      { exitCode: 1, says: true, error: true },
      output,
    );
  });
});

describe("A contractRegister that throws", () => {
  it("stops only its chain, once the blocks before are indexed", async () => {
    const { counts, output, metrics } = await runAndRead(
      { TEST_FACTORY: "yes", ENVIO_DEV_HANDLER_THREADS: "2" },
      ["--config", "config.factory.yaml"],
      othersWait,
    );
    assert.deepEqual(
      {
        withError: chainsWithIndexingError(metrics),
        counts,
        says: /the token of block 15 is bad/.test(output) &&
          /Indexing error at block 15: a handler failed with the error above/.test(output),
      },
      {
        withError: ["137"],
        counts: [
          { chain: "1", blocks: 20 },
          { chain: "137", blocks: 14 },
        ],
        says: true,
      },
      output,
    );
  });
});

// Two chains that caught up, 137 with what `env` makes of it, and what they say
// and save from then on. `mend` ends what is wrong with 137.
const runLive = async (
  config: string,
  env: Record<string, string>,
  use: (live: {
    rpc: Rpc;
    output: () => string;
    mend: () => void;
    waitForLastBlocks: (expected: string[], timeout: number) => Promise<unknown>;
    waitForError: (expected: { metric: string[]; meta: (number | null)[] }) => Promise<unknown>;
  }) => Promise<void>,
) => {
  const rpc = await startRpc();
  const port = await freePort();
  const pgSchema = TestPgSchema.make();
  const sql = TestPgSchema.client(undefined, undefined, undefined, undefined, undefined);
  const directory = mkdtempSync(path.join(tmpdir(), "envio-fits-"));
  const fits = path.join(directory, "fits");
  let output = "";
  const child = start(
    {
      ENVIO_PG_SCHEMA: pgSchema,
      ENVIO_TEST_RPC_URL: rpc.url,
      ENVIO_INDEXER_PORT: `${port}`,
      ...env,
      TEST_GREEDY_UNTIL_FILE: fits,
    },
    ["--config", config, "-r"],
  );
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  child.on("exit", (code, signal) => (output += `\nThe indexer exited: ${signal ?? code}\n`));
  const lastBlocks = async () =>
    (
      await Sql.queryForTests(
        sql,
        `SELECT "chainId"::text AS chain, MAX(id::int)::text AS block
         FROM "${pgSchema}"."HandledBlock" GROUP BY 1 ORDER BY 1;`,
      )
    ).map((row: { chain: string; block: string }) => `${row.chain}: ${row.block}`);
  // By the metric, and by GraphQL's `_meta`.
  const withError = async () => ({
    metric: chainsWithIndexingError(
      await fetch(`http://127.0.0.1:${port}/metrics`).then(
        (response) => response.text(),
        (error) => assert.fail(`No metrics: ${error.cause}\n${output}`),
      ),
    ),
    meta: (await readIndexingErrors(sql, pgSchema)).map((row) => row.indexingErrorBlock),
  });
  try {
    await vi.waitFor(() => assert.equal(output.match(/Fully indexed for queries/g)?.length, 2), {
      timeout: 30_000,
    });
    await use({
      rpc,
      output: () => output,
      mend: () => writeFileSync(fits, ""),
      waitForLastBlocks: (expected, timeout) =>
        vi.waitFor(async () => assert.deepEqual(await lastBlocks(), expected, output), {
          timeout,
          interval: 200,
        }),
      waitForError: (expected) =>
        vi.waitFor(async () => assert.deepEqual(await withError(), expected, output), {
          timeout: 30_000,
          interval: 200,
        }),
    });
  } finally {
    child.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
    await TestPgSchema.drop(sql, pgSchema);
    rpc.server.close();
  }
};

describe("A chain that stopped at a block once live", () => {
  it.each([
    ["fits", { ENVIO_DEV_MEMORY_LIMIT_MB: "1024" }],
    ["no longer throws", { TEST_GREEDY_HOW: "throws" }],
  ])(
    "goes on within about a minute of when the block %s, beside the others",
    (_, how) =>
      runLive(
        "config.head.yaml",
        { ...how, TEST_GREEDY_BLOCK: "137:10005" },
        async ({ rpc, output, mend, waitForLastBlocks, waitForError }) => {
          rpc.setHead(10_010);
          await waitForLastBlocks(["1: 10010", "137: 10004"], 30_000);
          await waitForError({ metric: ["137"], meta: [null, 10_005] });
          assert.match(output(), /Indexing error at block 10005/);
          rpc.setHead(10_020);
          await waitForLastBlocks(["1: 10020", "137: 10004"], 10_000);
          mend();
          await waitForLastBlocks(["1: 10020", "137: 10020"], 100_000);
          await waitForError({ metric: [], meta: [null, null] });
          assert.match(output(), /The chain is past block 10005/);
        },
      ),
    180_000,
  );
});

describe("An onRollback handler that throws", () => {
  it("stops only its chain, and runs again until it doesn't throw", () =>
    runLive(
      "config.reorg.yaml",
      { TEST_ON_ROLLBACK_THROWS: "137" },
      async ({ rpc, output, mend, waitForLastBlocks, waitForError }) => {
        rpc.setReorg({ path: "/137", fromBlock: 9_998 });
        rpc.setHead(10_010);
        await waitForError({ metric: ["137"], meta: [null, 9_998] });
        assert.match(
          output(),
          /Indexing error at block 9998: an onRollback handler failed with the error above/,
        );
        rpc.setHead(10_020);
        // The rollback is saved with the first block after it.
        await waitForLastBlocks(["1: 10020", "137: 10000"], 10_000);
        mend();
        await waitForLastBlocks(["1: 10020", "137: 10020"], 100_000);
        await waitForError({ metric: [], meta: [null, null] });
        assert.match(output(), /The chain is past block 9998/);
      },
    ), 180_000);
});

describe("Handlers of a run told how much to use", () => {
  it("run on no more threads than ENVIO_EXPERIMENTAL_MAX_HANDLER_THREADS", async () => {
    const { exitCode, counts, rows, output } = await runAndRead(
      { TEST_SLOW_CALLS: "true", ENVIO_EXPERIMENTAL_MAX_HANDLER_THREADS: "1" },
      ["--config", "config.busy.yaml"],
    );
    assert.deepEqual(
      { exitCode, counts, threads: placement(rows).threads },
      { exitCode: 0, counts: busyCounts, threads: 1 },
      output,
    );
  });

  // 40 blocks of 20 MB at once fit the heap a thread otherwise gets.
  it("have no larger heap than --max-old-space-size", async () => {
    const heapFills = async (env: Record<string, string>) => {
      const { exitCode, counts, output } = await runAndRead(
        { ENVIO_DEV_MEMORY_LIMIT_MB: "8192", TEST_MEGABYTES_PER_BLOCK: "20", ...env },
        ["--config", "config.greedy.yaml"],
      );
      return {
        exitCode,
        counts,
        ranOut: /ran out of memory, so what they were on runs again/.test(output),
      };
    };
    assert.deepEqual(
      [await heapFills({}), await heapFills({ NODE_OPTIONS: "--max-old-space-size=300" })],
      [
        { exitCode: 0, counts: [{ chain: "1", blocks: 40 }], ranOut: false },
        { exitCode: 0, counts: [{ chain: "1", blocks: 40 }], ranOut: true },
      ],
    );
  });
});

describe("An indexer whose chains can't run side by side", () => {
  it("says why once it starts", async () => {
    const [shared, perChain] = await Promise.all(
      ["config.greedy_cross_chain.yaml", "config.greedy.yaml"].map((config) =>
        runAndRead({}, ["--config", config]),
      ),
    );
    const saysWhy = /All chains run on one thread, as they share entities/;
    assert.deepEqual(
      [saysWhy.test(shared.output), saysWhy.test(perChain.output)],
      [true, false],
      shared.output,
    );
  });
});
