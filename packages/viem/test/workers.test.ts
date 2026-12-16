// envio/viem in worker threads, as test runners and worker pools load it:
// every thread gets its own instance of the addon, and a thread that ends
// must leave the process and the other threads' clients working.
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

// Runs `source` as an ES module in a fresh process, so a crash in the addon
// ends that process, not the test runner, and shows as its exit.
const runInProcess = (source: string) => {
  const { status, signal, stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status, signal, stdout, stderr };
};

test("each worker thread computes with its own instance of the addon", () => {
  const output = runInProcess(`
    import { Worker } from "node:worker_threads";
    const worker = () => new Promise((resolve, reject) => {
      const thread = new Worker(
        'const { keccak256 } = await import("envio/viem"); (await import("node:worker_threads")).parentPort.postMessage(keccak256("0x01"));',
        { eval: true, type: "module" },
      );
      thread.on("message", resolve);
      thread.on("error", reject);
    });
    const { keccak256 } = await import("envio/viem");
    console.log(JSON.stringify([keccak256("0x01"), ...(await Promise.all([worker(), worker(), worker()]))]));
  `);
  const hash = "0x5fe7f977e71dba2ea1a68e21057beebb9be2ac30c6410aa38d4f3fbe41dcffd2";
  expect(output).toEqual({ status: 0, signal: null, stdout: `${JSON.stringify([hash, hash, hash, hash])}\n`, stderr: "" });
});

test("terminating a worker with requests in flight leaves the process and the main thread's client working", () => {
  const output = runInProcess(`
    import http from "node:http";
    import { Worker } from "node:worker_threads";
    // Answers every other request late and leaves the rest hanging, so a
    // worker ends with requests both finishing and pending.
    let requests = 0;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (requests++ % 2 === 0) return;
        const { id } = JSON.parse(body);
        setTimeout(() => res.end(JSON.stringify({ jsonrpc: "2.0", id, result: "0x10" })), 20);
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + server.address().port;
    const clientSource = \`
      const { createPublicClient, http } = await import("envio/viem");
      const { mainnet } = await import("envio/viem/chains");
      const client = createPublicClient({ chain: mainnet, transport: http("\${url}", { retryCount: 0, timeout: 5000 }) });
    \`;
    for (let round = 0; round < 10; round++) {
      await new Promise((resolve, reject) => {
        const thread = new Worker(
          clientSource + 'for (let i = 0; i < 200; i++) client.getBlockNumber({ cacheTime: 0 }).catch(() => {}); (await import("node:worker_threads")).parentPort.postMessage("sent");',
          { eval: true, type: "module" },
        );
        thread.on("message", () => setTimeout(() => thread.terminate(), (round % 5) * 20));
        thread.on("error", reject);
        thread.on("exit", resolve);
      });
    }
    requests = 1;
    const { createPublicClient, http: transport } = await import("envio/viem");
    const { mainnet } = await import("envio/viem/chains");
    const client = createPublicClient({ chain: mainnet, transport: transport(url, { retryCount: 0 }) });
    console.log(String(await client.getBlockNumber({ cacheTime: 0 })));
    server.closeAllConnections();
    server.close();
  `);
  expect(output).toEqual({ status: 0, signal: null, stdout: "16\n", stderr: "" });
});
