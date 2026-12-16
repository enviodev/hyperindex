import { spawn, type ChildProcess } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";
import { strict as assert } from "assert";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

// Each case boots real indexer processes against Postgres.
vi.setConfig({ testTimeout: 120_000 });

// The process-exit paths a real `envio start` takes once it is running, driven
// through the real bin with a real config.yaml, schema.graphql and handler
// file against a local JSON-RPC chain:
//
// - the `Main.FatalError` branch of Bin.runWith (packages/envio/src/Bin.res):
//   a fatal handler error is logged once by Main.start's onError, then the
//   process exits 1 without logging it again;
// - Worker.exitAfterReporting (packages/envio/src/run/Worker.res), reached from
//   ExitOnCaughtUp in a worker the supervisor forked: the worker exits 0 only
//   once its final snapshot is on the channel.
//
// A preload, which Node hands on to the forked workers through execArgv, writes
// a `W-TRACE` line to stdout for every `process.send` (and when its callback
// says it was written), every `process.exit` call, and the moment after the
// last exit listener ran. The indexer's own log lines share that stdout. The
// logger buffers its lines and writes them from an exit listener, so a line
// logged before the exit call shows up between `exit-called` and `ended`, and
// one logged after it never shows up at all.

const repoRoot = path.resolve(__dirname, "../../../..");
const bin = path.join(repoRoot, "packages/envio/bin.mjs");
// Inside envio-tests, so the handler's `import "envio"` resolves; the global
// setup clears `test/.tmp` before every run, and git ignores it.
const projectsDir = path.resolve(__dirname, "../.tmp/process-exit-worker");

const tracePreload = `
import { writeSync } from "node:fs";
const role = process.env.ENVIO_INTERNAL_WORKER ? "worker" : "main";
const note = (event, data) =>
  writeSync(1, "W-TRACE " + JSON.stringify({ pid: process.pid, role, event, data }) + "\\n");
const exit = process.exit.bind(process);
process.exit = (code) => {
  note("exit-called", code);
  // Added last, so it runs after every other exit listener, the logger's
  // flush of its buffered lines included: the process has ended here.
  process.on("exit", (ended) => note("ended", ended));
  return exit(code);
};
if (typeof process.send === "function") {
  const send = process.send.bind(process);
  process.send = (message, ...rest) => {
    const callback = rest.find((arg) => typeof arg === "function");
    const others = rest.filter((arg) => typeof arg !== "function");
    note("send", { withCallback: callback !== undefined, message });
    return send(message, ...others, (error) => {
      if (callback !== undefined) note("send-delivered", { error: error ? String(error) : null });
      if (callback !== undefined) callback(error);
    });
  };
}
`;

// A chain whose head is `head`: the indexer only asks for the height and, for
// block handlers that read no block fields, nothing else.
const head = 3;
let rpcServer: http.Server;
let rpcUrl = "";
beforeAll(async () => {
  const hex = (n: number) => `0x${n.toString(16)}`;
  const answer = (method: string): unknown => {
    switch (method) {
      case "eth_chainId":
        return hex(1337);
      case "eth_blockNumber":
        return hex(head);
      case "eth_getLogs":
        return [];
      default:
        return null;
    }
  };
  rpcServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const reply = (request: { id: unknown; method: string }) => ({
        jsonrpc: "2.0",
        id: request.id,
        result: answer(request.method),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(reply) : reply(parsed)));
    });
  });
  await new Promise<void>((resolve) => rpcServer.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${(rpcServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
});

// Without an end block a chain stays at the head, waiting for new blocks.
const chainYaml = (chainId: number, withEndBlock: boolean) => `
  - id: ${chainId}
    rpc:
      url: ${rpcUrl}
      for: sync
    start_block: 0${withEndBlock ? `\n    end_block: ${head}` : ""}`;

// `throwOn` names the chain whose block handler throws.
const writeProject = (
  name: string,
  chainIds: number[],
  { throwOn, withEndBlock = true }: { throwOn?: number; withEndBlock?: boolean } = {},
) => {
  const dir = path.join(projectsDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "src/handlers"), { recursive: true });
  writeFileSync(
    path.join(dir, "config.yaml"),
    `name: ${name}
# Entities per chain, so a run with the connections for it splits.
disable_default_cross_chain: true
chains:${chainIds.map((chainId) => chainYaml(chainId, withEndBlock)).join("")}
`,
  );
  writeFileSync(path.join(dir, "schema.graphql"), "type Seen {\n  id: ID!\n}\n");
  writeFileSync(
    path.join(dir, "src/handlers/blocks.js"),
    `import { indexer } from "envio";
for (const chain of ${JSON.stringify(chainIds)}) {
  indexer.onBlock({ name: "every", chain }, async ({ block, context }) => {
    if (context.chain.id === ${throwOn ?? -1}) throw new Error("handler blew up");
    context.Seen.set({ id: String(block.number) });
  });
}
`,
  );
  writeFileSync(path.join(dir, "trace.mjs"), tracePreload);
  return dir;
};

type Trace = {
  pid: number;
  role: "main" | "worker";
  event: "send" | "send-delivered" | "exit-called" | "ended";
  data: any;
};
type Line = { trace: Trace } | { log: string };

// The indexer serves on ENVIO_INDEXER_PORT (9898 by default), which other test
// files' indexers may hold at the same time.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

let runCount = 0;
// `envio start` in its own process. `maxConnections` 4 affords two workers of
// two connections each; 2 keeps a two-chain run in one process.
// `onOutput` sees the output so far each time more arrives.
const start = async (
  dir: string,
  {
    maxConnections,
    onOutput,
  }: { maxConnections: number; onOutput?: (stdout: string, child: ChildProcess) => void },
) => {
  const port = await freePort();
  return new Promise<{ status: number | null; lines: Line[] }>((resolve, reject) => {
    runCount += 1;
    const child = spawn(
      process.execPath,
      ["--import", path.join(dir, "trace.mjs"), bin, "start"],
      {
        cwd: dir,
        env: {
          ...process.env,
          ENVIO_PG_SCHEMA: `process_exit_worker_${process.pid}_${runCount}`,
          ENVIO_PG_MAX_CONNECTIONS: String(maxConnections),
          ENVIO_INDEXER_PORT: String(port),
          LOG_STRATEGY: "console-raw",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    child.stdout.setEncoding("utf-8").on("data", (chunk) => {
      stdout += chunk;
      onOutput?.(stdout, child);
    });
    child.stderr.resume();
    const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      const lines: Line[] = stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) =>
          line.startsWith("W-TRACE ")
            ? { trace: JSON.parse(line.slice("W-TRACE ".length)) }
            : { log: line },
        );
      resolve({ status, lines });
    });
  });
};

const indexOfLog = (lines: Line[], text: string, from = 0) =>
  lines.findIndex((line, i) => i >= from && "log" in line && line.log.includes(text));
const countLogs = (lines: Line[], text: string) =>
  lines.filter((line) => "log" in line && line.log.includes(text)).length;
const tracesOf = (lines: Line[], pid: number) =>
  lines.flatMap((line, index) =>
    "trace" in line && line.trace.pid === pid ? [{ index, ...line.trace }] : [],
  );
const pidsOf = (lines: Line[], role: Trace["role"]) => [
  ...new Set(
    lines.flatMap((line) =>
      "trace" in line && line.trace.role === role ? [line.trace.pid] : [],
    ),
  ),
];
const exitCallsOf = (lines: Line[], pid: number) =>
  tracesOf(lines, pid).filter((trace) => trace.event === "exit-called");
const endOf = (lines: Line[], pid: number) =>
  tracesOf(lines, pid).find((trace) => trace.event === "ended");

const handlerErrorLog = "Unexpected error in the block handler";

describe("A fatal error in a running indexer (Bin.res Main.FatalError)", () => {
  // FE1: a handler that throws stops the run; Main.start's onError logs it
  // once, with its chain, and Bin.runWith exits 1 without logging it again as
  // an initialization failure, and never as a success. The line is written
  // before the process ends.
  it("exits 1 once, after the error was logged once", async () => {
    const dir = writeProject("fatal-single", [1337], { throwOn: 1337 });
    const { status, lines } = await start(dir, { maxConnections: 2 });
    const [main] = pidsOf(lines, "main");
    const exits = exitCallsOf(lines, main);
    const errorAt = indexOfLog(lines, handlerErrorLog);
    assert.deepEqual(
      {
        status,
        exitCodes: exits.map((exit) => exit.data),
        errorLogs: countLogs(lines, handlerErrorLog),
        loggedBeforeEnd: errorAt !== -1 && errorAt < (endOf(lines, main)?.index ?? -1),
        endedWith: endOf(lines, main)?.data,
        initializationFailure: countLogs(lines, "Failed at initialization"),
        success: countLogs(lines, "Exiting with success"),
      },
      {
        status: 1,
        exitCodes: [1],
        errorLogs: 1,
        loggedBeforeEnd: true,
        endedWith: 1,
        initializationFailure: 0,
        success: 0,
      },
    );
  });

  // FE2: in a split run the worker that hit the error takes the same branch:
  // it logs once and exits 1, its line written before it ended; the
  // supervisor, seeing it gone, says so and exits 1 after that line, and no
  // process reports success.
  it("exits the failing worker and the supervisor with 1, each after its line", async () => {
    const dir = writeProject("fatal-split", [1337, 1338], { throwOn: 1338 });
    const { status, lines } = await start(dir, { maxConnections: 4 });
    const [main] = pidsOf(lines, "main");
    const workers = pidsOf(lines, "worker");
    const supervisorLine = "An indexer process exited with a failure. Stopped the others.";
    const failing = workers.filter((pid) =>
      exitCallsOf(lines, pid).some((exit) => exit.data === 1),
    );
    const errorAt = indexOfLog(lines, handlerErrorLog);
    const supervisorAt = indexOfLog(lines, supervisorLine);
    const failingEnd = failing.length === 1 ? endOf(lines, failing[0]) : undefined;
    const mainExits = exitCallsOf(lines, main);
    const mainEnd = endOf(lines, main);
    assert.deepEqual(
      {
        status,
        failingWorkers: failing.length,
        failingExitCodes: failing.length === 1 ? exitCallsOf(lines, failing[0]).map((e) => e.data) : [],
        errorLogs: countLogs(lines, handlerErrorLog),
        workerLoggedBeforeEnd: failingEnd !== undefined && errorAt !== -1 && errorAt < failingEnd.index,
        supervisorAfterWorker: failingEnd !== undefined && supervisorAt > failingEnd.index,
        supervisorExitCodes: mainExits.map((exit) => exit.data),
        supervisorLoggedBeforeEnd: mainEnd !== undefined && supervisorAt !== -1 && supervisorAt < mainEnd.index,
        success: countLogs(lines, "Exiting with success"),
      },
      {
        status: 1,
        failingWorkers: 1,
        failingExitCodes: [1],
        errorLogs: 1,
        workerLoggedBeforeEnd: true,
        supervisorAfterWorker: true,
        supervisorExitCodes: [1],
        supervisorLoggedBeforeEnd: true,
        success: 0,
      },
    );
  });
});

describe("A worker done with its chains (Worker.exitAfterReporting)", () => {
  // WX1: each worker of a split run that reached its end blocks exits 0, and
  // only once its final report was written to the channel: the last thing it
  // does before the exit is a send whose callback fired without an error, and
  // that report already says the worker is at the head with its chain past
  // the end block. The supervisor exits 0 after every worker has.
  it("exits 0 only after its final report is on the channel", async () => {
    const dir = writeProject("success-split", [1337, 1338]);
    const { status, lines } = await start(dir, { maxConnections: 4 });
    const [main] = pidsOf(lines, "main");
    const workers = pidsOf(lines, "worker");
    const endings = workers.map((pid) => {
      const traces = tracesOf(lines, pid);
      const [send, delivered, exit, ended] = traces.slice(-4);
      const report = send?.event === "send" ? send.data.message : undefined;
      const snapshot = report ? JSON.parse(report.snapshot).snapshot : undefined;
      return {
        lastEvents: [send?.event, delivered?.event, exit?.event, ended?.event],
        waitedForDelivery: send?.data.withCallback,
        deliveryError: delivered?.data.error,
        exitCode: exit?.data,
        exitCalls: exitCallsOf(lines, pid).length,
        reportArrivedAtHead: report?.hasArrivedAtHead,
        reportChainsDone: snapshot?.chains.every(
          (chain: { progressBlockNumber: number; endBlock: number }) =>
            chain.progressBlockNumber >= chain.endBlock,
        ),
      };
    });
    const lastWorkerExit = Math.max(
      ...workers.map((pid) => exitCallsOf(lines, pid)[0]?.index ?? Infinity),
    );
    const mainExits = exitCallsOf(lines, main);
    const ending = {
      lastEvents: ["send", "send-delivered", "exit-called", "ended"],
      waitedForDelivery: true,
      deliveryError: null,
      exitCode: 0,
      exitCalls: 1,
      reportArrivedAtHead: true,
      reportChainsDone: true,
    };
    assert.deepEqual(
      {
        status,
        endings,
        supervisorExitCodes: mainExits.map((exit) => exit.data),
        supervisorAfterWorkers: mainExits[0]?.index > lastWorkerExit,
      },
      {
        status: 0,
        endings: [ending, ending],
        supervisorExitCodes: [0],
        supervisorAfterWorkers: true,
      },
    );
  });

  // WX2: the same run kept in one process (too few connections to split) never
  // takes the worker path: it exits 0 directly, with nothing sent.
  it("exits 0 without reporting when the run is not split", async () => {
    const dir = writeProject("success-single", [1337, 1338]);
    const { status, lines } = await start(dir, { maxConnections: 2 });
    const [main] = pidsOf(lines, "main");
    assert.deepEqual(
      {
        status,
        workers: pidsOf(lines, "worker").length,
        events: tracesOf(lines, main).map((trace) => [trace.event, trace.data]),
        success: countLogs(lines, "Exiting with success"),
      },
      { status: 0, workers: 0, events: [["exit-called", 0], ["ended", 0]], success: 1 },
    );
  });

  // WX3: a worker whose supervisor is gone (killed, so it could stop nobody)
  // logs that and exits 1 on the lost channel, rather than indexing on with
  // nobody to report to (Worker.bindToSupervisor).
  it("exits 1 once the supervisor is gone", async () => {
    const dir = writeProject("supervisor-gone", [1337, 1338], { withEndBlock: false });
    let killed = false;
    const { status, lines } = await start(dir, {
      maxConnections: 4,
      // Once both workers have reported, the run is up.
      onOutput: (stdout, child) => {
        const reporters = new Set(
          [...stdout.matchAll(/W-TRACE (\{"pid":(\d+),"role":"worker","event":"send")/g)].map(
            (match) => match[2],
          ),
        );
        if (!killed && reporters.size === 2) {
          killed = true;
          child.kill("SIGKILL");
        }
      },
    });
    const workers = pidsOf(lines, "worker");
    const goneAt = indexOfLog(lines, "The indexer supervisor is gone");
    assert.deepEqual(
      {
        supervisorStatus: status,
        workerEnds: workers.map((pid) => [
          exitCallsOf(lines, pid).map((exit) => exit.data),
          endOf(lines, pid)?.data,
        ]),
        goneLogs: countLogs(lines, "The indexer supervisor is gone"),
        loggedBeforeEnd: workers.every((pid) => goneAt !== -1 && goneAt < (endOf(lines, pid)?.index ?? -1)),
      },
      {
        supervisorStatus: null,
        workerEnds: [
          [[1], 1],
          [[1], 1],
        ],
        goneLogs: 2,
        loggedBeforeEnd: true,
      },
    );
  });
});
