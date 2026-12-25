// A string a read returns does not keep the reply it came from alive: an
// app that keeps a block's hash, a log's transaction hash or a decoded
// address keeps those characters, not the whole reply, as with viem. Each
// library runs in a process of its own, to measure its memory alone.
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";

// Bytes kept per call, after GC, when only one string of each reply is kept.
const keptPerCall = (lib: "viem" | "envio") =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "--input-type=module",
        "-e",
        `
        import * as lib from "${lib === "viem" ? "viem" : "envio/viem"}";
        import { mainnet } from "viem/chains";
        import http from "node:http";
        const hex = (n, i) => "0x" + (BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(2 * n, "0").slice(-2 * n);
        const zeros = "0".repeat(24);
        const transaction = (i) => ({
          blockHash: hex(32, 1), blockNumber: "0x10", from: hex(20, i), gas: "0x5208", gasPrice: "0x3b9aca00", hash: hex(32, i),
          input: hex(200, i), nonce: "0x1", to: hex(20, i + 1), transactionIndex: "0x" + i.toString(16), value: "0x1", type: "0x0",
          chainId: "0x1", v: "0x25", r: hex(32, i + 2), s: hex(32, i + 3),
        });
        const log = (i) => ({
          address: hex(20, 7), blockHash: hex(32, 1), blockNumber: "0x10", data: hex(32, i), logIndex: "0x" + i.toString(16), removed: false,
          topics: [lib.toEventSelector("Transfer(address,address,uint256)"), "0x" + zeros + hex(20, i).slice(2), "0x" + zeros + hex(20, i + 1).slice(2)],
          transactionHash: hex(32, i), transactionIndex: "0x0",
        });
        // About 100 KB each, the value kept near the end.
        const results = {
          eth_getBlockByNumber: { number: "0x10", parentHash: hex(32, 2), timestamp: "0x1", gasLimit: "0x1", gasUsed: "0x1", transactions: Array.from({ length: 120 }, (_, i) => transaction(i)), hash: hex(32, 1) },
          eth_getLogs: Array.from({ length: 200 }, (_, i) => log(i)),
          eth_getTransactionByHash: { ...transaction(1), input: hex(50000, 1) },
        };
        const server = http.createServer((req, res) => {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            const { id, method } = JSON.parse(body);
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? null }));
          });
        });
        await new Promise((resolve) => server.listen(0, resolve));
        const client = lib.createPublicClient({ chain: mainnet, transport: lib.http("http://127.0.0.1:" + server.address().port) });
        const abi = lib.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
        const reads = {
          blockHash: async () => (await client.getBlock({ includeTransactions: true, blockNumber: 16n })).hash,
          logTransactionHash: async () => (await client.getLogs({ fromBlock: 1n, toBlock: 2n }))[199].transactionHash,
          decodedAddress: async () => (await client.getContractEvents({ abi, fromBlock: 1n, toBlock: 2n }))[199].args.from,
          transactionR: async () => (await client.getTransaction({ hash: hex(32, 1) })).r,
          // Logs an app passes in: their address topics checksummed in one batch.
          parsedAddress: async () => lib.parseEventLogs({ abi, logs: results.eth_getLogs.map(lib.formatLog) })[199].args.from,
        };
        const used = () => { const m = process.memoryUsage(); return m.heapUsed + m.external + m.arrayBuffers; };
        const out = {};
        for (const [name, read] of Object.entries(reads)) {
          // Builders compile on the first reads: keep that out of the count.
          for (let i = 0; i < 50; i++) await read();
          globalThis.gc(); globalThis.gc();
          const before = used();
          const kept = [];
          for (let i = 0; i < 200; i++) kept.push(await read());
          globalThis.gc(); globalThis.gc();
          out[name] = Math.round((used() - before) / kept.length);
        }
        server.close();
        console.log(JSON.stringify(out));
        `,
      ],
      { cwd: import.meta.dirname, encoding: "utf8", env: process.env },
    ),
  );

test("a string a read returns keeps its own characters, not the reply", () => {
  const kept = keptPerCall("envio");
  // A reply is about 100 KB; a kept string takes well under 1 KB with viem.
  // The bound sits far from both, where the heap's own noise does not reach.
  expect(Object.fromEntries(Object.entries(kept).map(([read, bytes]) => [read, (bytes as number) < 10_000]))).toEqual({
    blockHash: true,
    logTransactionHash: true,
    decodedAddress: true,
    transactionR: true,
    parsedAddress: true,
  });
});
