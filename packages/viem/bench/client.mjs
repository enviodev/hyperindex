// Calls per second of viem's client and envio/viem's, against the Rust
// JSON-RPC server in examples/rpc_server.rs (built here on first run), so the
// client is the bottleneck. Each case keeps a fixed number of calls in flight
// and reports calls/s, main-thread µs per call (event loop utilization) and
// all-thread µs per call (process.cpuUsage).
//   node --expose-gc bench/client.mjs [viem|envio|both] [case filter] [--server-threads N] [--chain <viem chain name>]
import * as viem from "viem";
import * as envio from "envio/viem";
import * as envioChains from "envio/viem/chains";
import * as viemChains from "viem/chains";
import { execSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const args = process.argv.slice(2);
const threadsAt = args.indexOf("--server-threads");
const serverThreads = threadsAt >= 0 ? args.splice(threadsAt, 2)[1] : "1";
const chainAt = args.indexOf("--chain");
const chainName = chainAt >= 0 ? args.splice(chainAt, 2)[1] : "mainnet";
const [which = "both", only] = args;
execSync("cargo build --release --example rpc_server -p envio-viem", { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
const server = spawn(join(root, "target/release/examples/rpc_server"), [serverThreads], { stdio: ["ignore", "pipe", "inherit"] });
const port = await new Promise((resolve) => server.stdout.once("data", (d) => resolve(String(d).trim())));
const url = `http://127.0.0.1:${port}`;

const erc20 = viem.parseAbi(["function balanceOf(address) view returns (uint256)"]);
const transferAbi = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const addresses = Array.from({ length: 4096 }, (_, i) => viem.getAddress(`0x${(BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(40, "0").slice(-40)}`));
const hashes = Array.from({ length: 4096 }, (_, i) => `0x${(BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(64, "0").slice(-64)}`);

// Keeps `inFlight` calls running until `n` have finished.
const drive = async (n, inFlight, call) => {
  let next = 0;
  const worker = async () => {
    while (next < n) await call(next++);
  };
  await Promise.all(Array.from({ length: inFlight }, worker));
};

const run = async (label, seconds, inFlight, call) => {
  if (only && !label.includes(only)) return;
  // Warm up, and size the run to about `seconds`.
  const w0 = performance.now();
  await drive(2000, inFlight, call);
  const rate = 2000 / ((performance.now() - w0) / 1000);
  const n = Math.max(2000, Math.round(rate * seconds));
  global.gc?.();
  const e0 = performance.eventLoopUtilization(), c0 = process.cpuUsage(), t0 = performance.now();
  await drive(n, inFlight, call);
  const t = (performance.now() - t0) / 1000, c = process.cpuUsage(c0), e = performance.eventLoopUtilization(e0);
  console.log(
    label.padEnd(46),
    `${Math.round(n / t).toLocaleString("en-US")} calls/s`.padEnd(17),
    `main thread ${((e.active * 1000) / n).toFixed(1)} µs`.padEnd(22),
    `all threads ${((c.user + c.system) / n).toFixed(1)} µs`,
  );
};

for (const [name, lib] of [["viem", viem], ["envio", envio]]) {
  if (which !== "both" && which !== name) continue;
  // Each library with its own chain object, as its users import it.
  const chain = (lib === envio ? envioChains : viemChains)[chainName];
  const plain = lib.createPublicClient({ chain, transport: lib.http(url) });
  const batched = lib.createPublicClient({ chain, transport: lib.http(url, { batch: true }) });
  const multicall = lib.createPublicClient({ chain, batch: { multicall: true }, transport: lib.http(url) });
  const balance = (client) => (i) => client.readContract({ address: addresses[0], abi: erc20, functionName: "balanceOf", args: [addresses[i % 4096]] });
  await run(`${name}: readContract`, 3, 256, balance(plain));
  await run(`${name}: readContract, JSON-RPC batch`, 3, 1024, balance(batched));
  await run(`${name}: readContract, multicall3`, 3, 4096, balance(multicall));
  const contracts = addresses.slice(0, 100).map((a) => ({ address: addresses[0], abi: erc20, functionName: "balanceOf", args: [a] }));
  await run(`${name}: multicall, 100 contracts`, 3, 16, () => plain.multicall({ contracts }));
  await run(`${name}: getBalance`, 3, 256, (i) => plain.getBalance({ address: addresses[i % 4096] }));
  await run(`${name}: getTransaction`, 3, 256, (i) => plain.getTransaction({ hash: hashes[i % 4096] }));
  await run(`${name}: getTransactionReceipt (4 logs)`, 3, 256, (i) => plain.getTransactionReceipt({ hash: hashes[i % 4096] }));
  await run(`${name}: getBlock, 150 tx hashes`, 3, 64, (i) => plain.getBlock({ blockNumber: BigInt(i + 1) }));
  await run(`${name}: getBlock, 150 transactions`, 3, 16, (i) => plain.getBlock({ blockNumber: BigInt(i + 1), includeTransactions: true }));
  await run(`${name}: getLogs, 1000 logs`, 3, 8, (i) => plain.getLogs({ fromBlock: BigInt(i + 1), toBlock: BigInt(i + 1) }));
  await run(`${name}: getContractEvents, 1000 logs`, 3, 8, (i) => plain.getContractEvents({ abi: transferAbi, fromBlock: BigInt(i + 1), toBlock: BigInt(i + 1) }));
  const filter = only && !`${name}: getFilterChanges, 1000 logs`.includes(only) ? undefined : await plain.createContractEventFilter({ abi: transferAbi });
  await run(`${name}: getFilterChanges, 1000 logs`, 3, 8, () => plain.getFilterChanges({ filter }));
  // The error path: each call rejects with the error viem's does.
  const rejects = (call) => (i) => call(i).then(
    () => {
      throw new Error("expected the call to reject");
    },
    () => {},
  );
  const read = (address) => (i) => plain.readContract({ address, abi: erc20, functionName: "balanceOf", args: [addresses[i % 4096]] });
  await run(`${name}: error: readContract reverted`, 3, 256, rejects(read("0x000000000000000000000000000000000000dEaD")));
  await run(`${name}: error: readContract of no code`, 3, 256, rejects(read("0x000000000000000000000000000000000000c0DE")));
  await run(`${name}: error: getTransaction not found`, 3, 256, rejects(() => plain.getTransaction({ hash: `0x${"0".repeat(62)}ff` })));
}
server.kill();
