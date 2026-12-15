// CPU per call of viem's client and envio/viem's against a local JSON-RPC
// server in a child process: JS-thread time (event loop utilization), all
// threads (process.cpuUsage) and throughput.
//   node --expose-gc bench/client.mjs [viem|envio|both] [label filter]
import * as viem from "viem";
import * as ev from "envio/viem";
import { mainnet } from "viem/chains";
import http from "node:http";
import { fork } from "node:child_process";
const rnd = (n) => { let s = ""; for (let i = 0; i < n; i++) s += "0123456789abcdef"[(Math.random() * 16) | 0]; return s; };
const rpcTx = () => ({ blockHash: "0x"+rnd(64), blockNumber: "0x1312d00", from: "0x"+rnd(40), gas: "0x5208", gasPrice: "0x4a817c800", maxFeePerGas: "0x4a817c800", maxPriorityFeePerGas: "0x3b9aca00", hash: "0x"+rnd(64), input: "0x"+rnd(200), nonce: "0x1", to: "0x"+rnd(40), transactionIndex: "0x1", value: "0xde0b6b3a7640000", type: "0x2", accessList: [], chainId: "0x1", v: "0x1", r: "0x"+rnd(64), s: "0x"+rnd(64), yParity: "0x1" });
const rpcBlock = () => ({ number: "0x1312d00", hash: "0x"+rnd(64), parentHash: "0x"+rnd(64), nonce: "0x0000000000000000", sha3Uncles: "0x"+rnd(64), logsBloom: "0x"+rnd(512), transactionsRoot: "0x"+rnd(64), stateRoot: "0x"+rnd(64), receiptsRoot: "0x"+rnd(64), miner: "0x"+rnd(40), difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", size: "0x1d4c0", gasLimit: "0x1c9c380", gasUsed: "0xe4e1c0", timestamp: "0x65000000", baseFeePerGas: "0x3b9aca00", uncles: [], transactions: Array.from({length:150}, rpcTx) });
if (process.argv[2] === "serve") {
  const sel = viem.toEventSelector("Transfer(address,address,uint256)");
  const logs = Array.from({ length: 1000 }, (_, i) => ({ address: "0x"+rnd(40), blockHash: "0x"+rnd(64), blockNumber: "0x1312d00", data: "0x"+rnd(64), logIndex: "0x"+i.toString(16), transactionHash: "0x"+rnd(64), transactionIndex: "0x1", removed: false, topics: [sel, "0x"+"0".repeat(24)+rnd(40), "0x"+"0".repeat(24)+rnd(40)] }));
  const pool = { logs, call: Array.from({length:4096},()=>"0x"+rnd(64)), tx: Array.from({length:1024},rpcTx), blockTx: Array.from({length:8},rpcBlock) };
  let k = 0;
  const one = (r) => { k++; let result;
    if (r.method === "eth_call" && r.params[0].to?.toLowerCase() === "0xca11bde05977b3631167028862be2a173976ca11") {
      const [calls] = viem.decodeFunctionData({ abi: viem.multicall3Abi, data: r.params[0].data }).args;
      result = viem.encodeFunctionResult({ abi: viem.multicall3Abi, functionName: "aggregate3", result: calls.map((_, j) => ({ success: true, returnData: pool.call[(k + j) % 4096] })) });
    } else if (r.method === "eth_call") result = pool.call[k % 4096];
    else if (r.method === "eth_getBlockByNumber") result = pool.blockTx[k % 8];
    else if (r.method === "eth_getTransactionByHash") result = pool.tx[k % 1024];
    else if (r.method === "eth_getLogs") result = pool.logs;
    else if (r.method === "eth_chainId") result = "0x1";
    return { jsonrpc: "2.0", id: r.id, result }; };
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const body = JSON.parse(b); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body))); }); });
  srv.keepAliveTimeout = 60000;
  srv.listen(0, () => process.send(srv.address().port));
} else {
  const child = fork(new URL(import.meta.url).pathname, ["serve"]);
  const port = await new Promise((r) => child.once("message", r));
  const url = `http://127.0.0.1:${port}`;
  const erc20 = viem.parseAbi(["function balanceOf(address) view returns (uint256)"]);
  const addr = Array.from({ length: 4096 }, () => "0x" + rnd(40));
  const hashes = Array.from({ length: 4096 }, () => "0x" + rnd(64));
  const run = async (label, n, f, wave = 50) => {
    if (only && !label.includes(only)) return;
    for (let i = 0; i < 300; i++) await f(i);
    global.gc?.();
    const e0 = performance.eventLoopUtilization(); const c0 = process.cpuUsage(); const t0 = performance.now();
    for (let i = 0; i < n; i += wave) await Promise.all(Array.from({ length: wave }, (_, k) => f(i + k)));
    const t = performance.now() - t0; const c = process.cpuUsage(c0); const m1 = process.memoryUsage(); const e = performance.eventLoopUtilization(e0);
    console.log(label.padEnd(50), `JS ${(e.active * 1000 / n).toFixed(1)} µs`.padEnd(13), `all ${((c.user + c.system) / n).toFixed(1)} µs`.padEnd(14), `${Math.round(n / (t / 1000))}/s`.padEnd(9), `rss ${(m1.rss/2**20).toFixed(0)}MB`);
  };
  const which = process.argv[2] ?? "both"; const only = process.argv[3];
  for (const [name, mod] of [["viem", viem], ["envio", ev]]) {
    if (which !== "both" && which !== name) continue;
    const c = mod.createPublicClient({ chain: mainnet, transport: mod.http(url) });
    const b = mod.createPublicClient({ chain: mainnet, transport: mod.http(url, { batch: { batchSize: 100 } }) });
    await run(`${name}: readContract`, 10000, (i) => c.readContract({ address: addr[0], abi: erc20, functionName: "balanceOf", args: [addr[i % 4096]] }));
    await run(`${name}: getTransaction`, 10000, (i) => c.getTransaction({ hash: hashes[i % 4096] }));
    await run(`${name}: getBlock 150 txs`, 2000, (i) => c.getBlock({ blockNumber: BigInt(i + 1), includeTransactions: true }), 10);
    const transferAbi = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
    await run(`${name}: getContractEvents 1000 logs`, 300, () => c.getContractEvents({ abi: transferAbi, fromBlock: 1n, toBlock: 2n }), 5);
    const m = mod.createPublicClient({ chain: mainnet, batch: { multicall: true }, transport: mod.http(url) });
    await run(`${name}: readContract, multicall`, 20000, (i) => m.readContract({ address: addr[0], abi: erc20, functionName: "balanceOf", args: [addr[i % 4096]] }), 500);
    await run(`${name}: readContract, JSON-RPC batch`, 10000, (i) => b.readContract({ address: addr[0], abi: erc20, functionName: "balanceOf", args: [addr[i % 4096]] }));
  }
  child.kill();
}
