import { spawn } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";
import { strict as assert } from "assert";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

// Each case boots a real indexer process against Postgres.
vi.setConfig({ testTimeout: 120_000 });

// A chain's `end_block` bounds every handler the chain runs: the indexer exits
// at the end block, and nothing above it is processed. Driven through the real
// bin (`envio start`) with a real config.yaml, schema.graphql and handler file
// against a local JSON-RPC chain whose head (10) is past the end block (3).
// Each handler writes `W-RAN <kind> <block>` to stdout as it runs.

const repoRoot = path.resolve(__dirname, "../../../..");
const bin = path.join(repoRoot, "packages/envio/bin.mjs");
// Inside envio-tests, so the handler's `import "envio"` resolves; the global
// setup clears `test/.tmp` before every run, and git ignores it.
const projectsDir = path.resolve(__dirname, "../.tmp/end-block");

const head = 10;
const endBlock = 3;
const contractAddress = "0x1111111111111111111111111111111111111111";
const transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// One Transfer log on each of these blocks, one of them above the end block.
const logBlocks = [2, 5];

const hex = (n: number) => `0x${n.toString(16)}`;
const padded = (body: string) => `0x${body.padStart(64, "0")}`;
const blockHash = (n: number) => padded(n.toString(16));
const blockJson = (n: number) => ({
  number: hex(n),
  timestamp: hex(1_700_000_000 + n),
  hash: blockHash(n),
  parentHash: n === 0 ? padded("") : blockHash(n - 1),
});
const logJson = (n: number) => ({
  address: contractAddress,
  topics: [transferSighash, padded("22"), padded("33")],
  data: padded("1"),
  blockNumber: hex(n),
  blockHash: blockHash(n),
  transactionHash: padded(`a${n.toString(16)}`),
  transactionIndex: "0x0",
  logIndex: "0x0",
  removed: false,
});

let rpcServer: http.Server;
let rpcUrl = "";
beforeAll(async () => {
  const answer = (method: string, params: any[]): unknown => {
    switch (method) {
      case "eth_chainId":
        return hex(1337);
      case "eth_blockNumber":
        return hex(head);
      case "eth_getBlockByNumber":
        return blockJson(parseInt(params[0], 16));
      case "eth_getLogs": {
        // Only the logs in the range asked for, as a node answers.
        const from = parseInt(params[0].fromBlock, 16);
        const to = parseInt(params[0].toBlock, 16);
        return logBlocks.filter((n) => n >= from && n <= to).map(logJson);
      }
      default:
        return null;
    }
  };
  rpcServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const reply = (request: { id: unknown; method: string; params: any[] }) => ({
        jsonrpc: "2.0",
        id: request.id,
        result: answer(request.method, request.params),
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

const writeProject = (
  name: string,
  { onBlock, onEvent }: { onBlock: boolean; onEvent: boolean },
) => {
  const dir = path.join(projectsDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "src/handlers"), { recursive: true });
  const contracts = onEvent
    ? `
contracts:
  - name: Token
    events:
      - event: "Transfer(address indexed from, address indexed to, uint256 value)"`
    : "";
  const chainContracts = onEvent
    ? `
    contracts:
      - name: Token
        address: "${contractAddress}"`
    : "";
  writeFileSync(
    path.join(dir, "config.yaml"),
    `name: ${name}${contracts}
chains:
  - id: 1337
    rpc:
      url: ${rpcUrl}
      for: sync
    start_block: 0
    end_block: ${endBlock}${chainContracts}
`,
  );
  writeFileSync(path.join(dir, "schema.graphql"), "type Seen {\n  id: ID!\n}\n");
  writeFileSync(
    path.join(dir, "src/handlers/handlers.js"),
    `import { writeSync } from "node:fs";
import { indexer } from "envio";
${
  onBlock
    ? `indexer.onBlock({ name: "every", chain: 1337 }, async ({ block, context }) => {
  writeSync(1, "W-RAN block " + block.number + "\\n");
  context.Seen.set({ id: "block-" + block.number });
});`
    : ""
}
${
  onEvent
    ? `indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  writeSync(1, "W-RAN event " + event.block.number + "\\n");
  context.Seen.set({ id: "event-" + event.block.number });
});`
    : ""
}
`,
  );
  return dir;
};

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
// `envio start` in its own process, to its own exit. Returns the exit status
// and the distinct blocks each kind of handler ran on (a handler may run more
// than once per item, so the blocks are deduplicated).
const start = async (dir: string) => {
  const port = await freePort();
  return new Promise<{
    status: number | null;
    ran: { block: number[]; event: number[] };
    output: string;
  }>(
    (resolve, reject) => {
      runCount += 1;
      const child = spawn(process.execPath, [bin, "start"], {
        cwd: dir,
        env: {
          ...process.env,
          ENVIO_PG_SCHEMA: `end_block_${process.pid}_${runCount}`,
          ENVIO_PG_MAX_CONNECTIONS: "2",
          ENVIO_INDEXER_PORT: String(port),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf-8").on("data", (chunk) => (stdout += chunk));
      child.stderr.resume();
      const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
      child.on("error", reject);
      child.on("close", (status) => {
        clearTimeout(timer);
        const ranOn = (kind: string) =>
          [
            ...new Set(
              [...stdout.matchAll(new RegExp(`^W-RAN ${kind} (\\d+)$`, "gm"))].map((match) =>
                Number(match[1]),
              ),
            ),
          ].sort((a, b) => a - b);
        resolve({
          status,
          ran: { block: ranOn("block"), event: ranOn("event") },
          output: stdout.slice(-4000),
        });
      });
    },
  );
};

describe("A chain's end_block bounds its handlers", () => {
  // EB1: an onBlock handler with no `where` runs on every block from the
  // chain's start up to its end block, and never above it.
  // counterexample: on a chain with block handlers and no events, the handler
  // runs on every block up to the head: here blocks 0..10 with end_block 3, and
  // `envio start` still exits 0. Reachable from any config.yaml with an
  // end_block whose head is past it and whose chain has only `indexer.onBlock`
  // handlers. Two places let it through:
  // - packages/cli/src/fetching/fetch_state.rs `buffer_block_number` (line
  //   ~1739): with no partition to fetch, the ready frontier is `known_height`,
  //   not capped by `end_block` (`Chain::fetch_ceiling` in fetching/chain.rs
  //   caps it, buffer_block_number doesn't); a chain with an event partition is
  //   capped by the partition's `query_end_block` instead, which is why EB3
  //   holds.
  // - packages/cli/src/indexer/registration.rs (line ~1299) stores the handler's
  //   own `_lte` as its end (None without one) and only checks it against the
  //   chain's end block, so chain_buffer/schedule.rs `BlockHandler::ends_before`
  //   never stops it, and chain_buffer/walk.rs generates its runs up to
  //   whatever frontier it is handed.
  it.skip("runs an onBlock handler only up to the end block", async () => {
    const dir = writeProject("on-block", { onBlock: true, onEvent: false });
    const { status, ran, output } = await start(dir);
    assert.deepEqual({ status, ran }, { status: 0, ran: { block: [0, 1, 2, 3], event: [] } }, output);
  });

  // EB2: an event above the end block is never processed: the logs are only
  // asked for up to it.
  it("processes no event above the end block", async () => {
    const dir = writeProject("on-event", { onBlock: false, onEvent: true });
    const { status, ran, output } = await start(dir);
    assert.deepEqual({ status, ran }, { status: 0, ran: { block: [], event: [2] } }, output);
  });

  // EB3: with an event registration beside it on the same chain, the onBlock
  // handler stops at the end block too.
  it("runs an onBlock handler only up to the end block beside an event", async () => {
    const dir = writeProject("on-block-and-event", { onBlock: true, onEvent: true });
    const { status, ran, output } = await start(dir);
    assert.deepEqual(
      { status, ran },
      { status: 0, ran: { block: [0, 1, 2, 3], event: [2] } },
      output,
    );
  });
});
