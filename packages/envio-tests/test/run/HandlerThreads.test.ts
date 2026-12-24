import { spawn } from "child_process";
import { createServer, type Server } from "http";
import { totalmem } from "os";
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

const answer = (head: number, method: string, params: unknown[]) => {
  switch (method) {
    case "eth_blockNumber":
      return hex(head);
    case "eth_getLogs":
      return [];
    case "eth_getBlockByNumber": {
      const block = params[0] === "latest" ? head : Number(params[0]);
      return {
        number: hex(block),
        hash: hex(block + 1, 32),
        parentHash: hex(block, 32),
        timestamp: hex(1_700_000_000 + block),
        transactions: [],
      };
    }
    default:
      throw new Error(`No answer for ${method}`);
  }
};

type Rpc = { server: Server; url: string; setHead: (block: number) => void };

const startRpc = (): Promise<Rpc> =>
  new Promise((resolve) => {
    let head = HEAD;
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const asked = JSON.parse(body);
        const reply = (call: { id: number; method: string; params: unknown[] }) => ({
          jsonrpc: "2.0",
          id: call.id,
          result: answer(head, call.method, call.params),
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

type Run = { exitCode: number | null; output: string };

const start = (env: Record<string, string>, args: string[]) =>
  spawn(process.execPath, [ENVIO_BIN, "start", ...args], {
    cwd: PROJECT_DIR,
    env: { ...process.env, LOG_STRATEGY: "ecs-console", ENVIO_TUI: "false", ENVIO_HASURA: "false", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

const run = (env: Record<string, string>, args: string[]): Promise<Run> =>
  new Promise((resolve, reject) => {
    const child = start(env, ["-r", ...args]);
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("exit", (exitCode, signal) =>
      resolve({ exitCode, output: signal ? `${output}\nEnded by ${signal}` : output }),
    );
  });

type Row = { chain: string; blocks: string; process: number; thread: number };

// Runs the project on a schema of its own, and reads which thread ran how many
// blocks of each chain, and how many blocks each chain counted itself.
const runAndRead = async (env: Record<string, string>, args: string[] = []) => {
  const { server, url } = await startRpc();
  const port = await freePort();
  const pgSchema = TestPgSchema.make();
  const sql = TestPgSchema.client(undefined, undefined, undefined, undefined, undefined);
  try {
    const { exitCode, output } = await run(
      {
        ENVIO_PG_SCHEMA: pgSchema,
        ENVIO_TEST_RPC_URL: url,
        ENVIO_INDEXER_PORT: `${port}`,
        ...env,
      },
      args,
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
    return { exitCode, output, rows, counts };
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

  it("go on on the main thread once memory runs out", async () => {
    const { exitCode, rows, counts, output } = await runAndRead(
      { ENVIO_DEV_HANDLER_THREADS: "2", ENVIO_DEV_MEMORY_LIMIT_MB: "50" },
      ["--config", "config.busy.yaml"],
    );
    assert.equal(exitCode, 0, output);
    const blocksOnMainThread = rows
      .filter((row) => row.thread === 0)
      .reduce((sum, row) => sum + Number(row.blocks), 0);
    assert.deepEqual(
      {
        counts,
        // One already handed over may still run on its thread.
        mostRanOnMainThread: blocksOnMainThread > 9900,
        saysWhy: /Memory is running out, so handlers go on with one thread less/.test(output),
      },
      {
        counts: busyCounts,
        mostRanOnMainThread: true,
        saysWhy: true,
      },
      output,
    );
  });

  // What the handlers keep takes more than the main thread's heap.
  it("go on on another thread once the main one has no heap left for them", async () => {
    const { exitCode, counts, output } = await runAndRead(
      {
        ENVIO_DEV_HANDLER_THREADS: "2",
        TEST_KEEPS_EVERYTHING: "true",
        NODE_OPTIONS: "--max-old-space-size=200",
      },
      ["--config", "config.busy.yaml"],
    );
    assert.equal(exitCode, 0, output);
    assert.deepEqual(
      {
        counts,
        // Which one depends on whether the heap fills up between two batches
        // or within one.
        saysWhy:
          /A thread running handlers has filled its memory|The handlers ran out of memory, so/.test(
            output,
          ),
      },
      { counts: busyCounts, saysWhy: true },
      output,
    );
  });

  it("all run on the main thread, with a warning, when they only load there", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "loading",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*this file loads on the main thread only/s);
    assert.doesNotMatch(output, /the thread that failed to load goes on/);
  });

  it("all run on the main thread, with a warning, when they never finish loading on another", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "waiting",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*still loading after \d+ seconds/s);
  });

  it("all run on the main thread, with a warning, when what the files start fails on another", async () => {
    const { exitCode, rows, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "after loading",
    });
    assert.equal(exitCode, 0, output);
    assert.deepEqual(placement(rows), { chains: everyBlock, processes: 1, threads: 1 }, output);
    assert.match(output, /handlers run on no more threads than now.*the port is taken/s);
  });
});

describe("A handler on a thread beside the main one", () => {
  it("stops the indexer when it throws, saying where", async () => {
    const { exitCode, output } = await runAndRead({
      ENVIO_DEV_HANDLER_THREADS: "2",
      TEST_WORKER_FAILURE: "handler",
    });
    assert.equal(exitCode, 1, output);
    assert.match(output, /block 5 is bad/);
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

  it("put only the chain of a block that never fits on hold, and name the block", async () => {
    const { exitCode, counts, output } = await runAndRead(
      {
        ...limits,
        ENVIO_DEV_HANDLER_THREADS: "2",
        TEST_GREEDY_BLOCK: "137:15",
        // Keeps the run from having nothing else left.
        TEST_WAITS_FOR_HOLD_AT: "10:4000",
      },
      ["--config", "config.busy.yaml"],
    );
    assert.deepEqual(
      {
        exitCode,
        counts,
        namesBlock: /Block 15 needs more memory than there is.*other chains go on/.test(output),
      },
      {
        exitCode: 1,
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

  it("stop the indexer when it has no other chain", async () => {
    const { exitCode, counts, output } = await runAndRead(
      { ...limits, TEST_GREEDY_BLOCK: "1:15" },
      ["--config", "config.greedy.yaml"],
    );
    assert.deepEqual(
      { exitCode, counts, namesBlock: /Block 15 needs more memory than there is/.test(output) },
      { exitCode: 1, counts: [{ chain: "1", blocks: 14 }], namesBlock: true },
      output,
    );
  });
});

describe("Handlers that take all memory at once", () => {
  it("end the process when on the main thread, and name the first block it may be", async () => {
    const { exitCode, counts, output } = await runAndRead(
      {
        ENVIO_DEV_MEMORY_LIMIT_MB: "1024",
        NODE_OPTIONS: "--max-old-space-size=200",
        TEST_GREEDY_BLOCK: "1:15",
        TEST_GREEDY_AT_ONCE: "yes",
      },
      ["--config", "config.greedy.yaml"],
    );
    assert.deepEqual(
      {
        exitCode,
        counts,
        namesBlock: /"fromBlockByChain":\{"1":1\}/.test(output),
        saysWhatNext: /ran out of memory\. Start the indexer again/.test(output),
      },
      { exitCode: 1, counts: [], namesBlock: true, saysWhatNext: true },
      output,
    );
  });
});

describe("Handlers of chains that have all caught up", () => {
  it("move to the main thread, and start on it after a restart", async () => {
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
      const rows: { chain: string; blocks: string; mainThread: string; threads: string }[] =
        await Sql.queryForTests(
          sql,
          `SELECT "chainId"::text AS chain, COUNT(*)::text AS blocks,
                  COUNT(*) FILTER (WHERE "thread" = 0)::text AS "mainThread",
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
    const allOnMainThread = [
      { chain: "1", blocks: "10", mainThread: "10", threads: "1" },
      { chain: "137", blocks: "10", mainThread: "10", threads: "1" },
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
        backfill: (await handled(9801, 10_000)).map((row) => row.mainThread),
        head: await handled(10_001, 10_010),
        hasWorkerLabel: /worker="/.test(runtimeMetrics),
        // Of both threads, the one that ended included.
        effectCalls: [...metrics.matchAll(/^envio_effect_call_total\{.*\} (\d+)$/gm)]
          .map((match) => Number(match[1]))
          .reduce((sum, calls) => sum + calls, 0),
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
          backfill: ["200", "0"],
          head: allOnMainThread,
          hasWorkerLabel: false,
          effectCalls: 420,
          afterRestart: allOnMainThread,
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
