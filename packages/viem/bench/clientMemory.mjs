// Memory of viem's client and envio/viem's: with K calls in flight (the
// server answers after 300ms), the JS heap per call and the process RSS;
// then GCs and CPU per call over 20k calls.
//   node --expose-gc bench/clientMemory.mjs run [viem|envio] [readContract|getTransaction] [K]
// TLS=1 serves HTTPS, offering HTTP/2 and HTTP/1.1 as providers do (both
// clients speak HTTP/1.1), with a key and
// certificate in bench/scratch (gitignored), signed by a CA there:
//   cd bench/scratch
//   openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 30 -subj "/CN=bench CA"
//   openssl req -newkey rsa:2048 -nodes -keyout key.pem -out leaf.csr -subj "/CN=127.0.0.1"
//   printf "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n" > leaf.ext
//   openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out cert.pem -days 30 -extfile leaf.ext
// and trust ca.pem with NODE_EXTRA_CA_CERTS.
import * as viem from "viem";
import { mainnet } from "viem/chains";
import http from "node:http";
import http2 from "node:http2";
import fs from "node:fs";
import { fork } from "node:child_process";
import { PerformanceObserver } from "node:perf_hooks";
const rnd = (n) => { let s = ""; for (let i = 0; i < n; i++) s += "0123456789abcdef"[(Math.random() * 16) | 0]; return s; };
const [, , role, lib, action = "readContract", inflight = "2000"] = process.argv;
if (role === "serve") {
  const delay = Number(lib);
  const one = (r) => ({ jsonrpc: "2.0", id: r.id, result: r.method === "eth_call" ? "0x" + rnd(64) : r.method === "eth_chainId" ? "0x1" : { hash: "0x"+rnd(64), blockHash: "0x"+rnd(64), blockNumber: "0x10", from: "0x"+rnd(40), gas: "0x5208", gasPrice: "0x1", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", input: "0x"+rnd(200), nonce: "0x1", to: "0x"+rnd(40), transactionIndex: "0x1", value: "0x1", type: "0x2", accessList: [], chainId: "0x1", v: "0x1", r: "0x"+rnd(64), s: "0x"+rnd(64), yParity: "0x1" } });
  const tls = process.env.TLS === "1";
  const dir = new URL("./scratch/", import.meta.url).pathname;
  const handle = (req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => setTimeout(() => { const body = JSON.parse(b); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body))); }, delay)); };
  const srv = tls ? http2.createSecureServer({ key: fs.readFileSync(dir + "key.pem"), cert: fs.readFileSync(dir + "cert.pem"), allowHTTP1: true, settings: { maxConcurrentStreams: 100000 } }, handle) : http.createServer(handle);
  srv.keepAliveTimeout = 60000; srv.maxConnections = 100000;
  srv.listen(0, () => process.send(srv.address().port));
} else {
  const mod = lib === "envio" ? await import("envio/viem") : viem;
  const child = fork(new URL(import.meta.url).pathname, ["serve", "300"]);
  const url = `${process.env.TLS === "1" ? "https" : "http"}://127.0.0.1:${await new Promise((r) => child.once("message", r))}`;
  const erc20 = viem.parseAbi(["function balanceOf(address) view returns (uint256)"]);
  const addr = Array.from({ length: 4096 }, () => "0x" + rnd(40));
  const c = mod.createPublicClient({ chain: mainnet, transport: mod.http(url, { timeout: 60000 }) });
  const f = action === "readContract" ? (i) => c.readContract({ address: addr[0], abi: erc20, functionName: "balanceOf", args: [addr[i % 4096]] }) : (i) => c.getTransaction({ hash: "0x" + rnd(64) });
  const K = Number(inflight);
  let gcs = 0, gcTime = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) { gcs++; gcTime += e.duration; } }).observe({ entryTypes: ["gc"] });
  await Promise.all(Array.from({ length: K }, (_, i) => f(i))); // warm up: sockets, JIT
  global.gc(); await new Promise((r) => setTimeout(r, 50)); global.gc();
  const m0 = process.memoryUsage();
  const all = Promise.all(Array.from({ length: K }, (_, i) => f(i)));
  await new Promise((r) => setTimeout(r, 150)); // all sent, none answered
  global.gc();
  const m1 = process.memoryUsage();
  await all;
  gcs = 0; gcTime = 0;
  const N = 20000, wave = 500;
  const c0 = process.cpuUsage(), e0 = performance.eventLoopUtilization(), t0 = performance.now();
  for (let i = 0; i < N; i += wave) await Promise.all(Array.from({ length: wave }, (_, k) => f(i + k)));
  const cpu = process.cpuUsage(c0), elu = performance.eventLoopUtilization(e0), t = performance.now() - t0;
  console.log(`${process.env.TLS === "1" ? "https" : "http "} ${lib} ${action}`.padEnd(32), `JS ${(elu.active * 1000 / N).toFixed(1)} µs, all ${((cpu.user + cpu.system) / N).toFixed(1)} µs, ${Math.round(N / t * 1000)}/s |`, `in flight: heap ${((m1.heapUsed - m0.heapUsed) / K).toFixed(0)} B`.padEnd(26), `external ${((m1.external - m0.external) / K).toFixed(0)} B`.padEnd(16), `rss total ${(m1.rss / 2**20).toFixed(0)} MB, heap total ${(m1.heapTotal / 2**20).toFixed(0)} MB`.padEnd(36), `| GCs ${(gcs / N * 1000).toFixed(1)}/1k calls, GC ${(gcTime / N * 1000).toFixed(1)} µs/call`);
  child.kill(); process.exit(0);
}
