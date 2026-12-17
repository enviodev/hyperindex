// Node's network settings: viem's requests go through Node's `fetch`, so a
// proxy or certificate setting that changes where `fetch` connects or what
// it trusts must change envio/viem's requests the same way.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const answer = (blockNumber: string): http.RequestListener => (req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: blockNumber })));
};

// Certificates for 127.0.0.1 that no store trusts: one signed by a
// certificate authority of its own, as a company's, and one self-signed, as
// a local node's often is (rustls refuses that one, OpenSSL accepts it).
const certificateDir = fs.mkdtempSync(path.join(os.tmpdir(), "envio-viem-tls-"));
const file = (name: string) => path.join(certificateDir, name);
const openssl = (...args: string[]) => execFileSync("openssl", args, { stdio: "ignore", cwd: certificateDir });
openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
  "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "self-signed.key", "-out", "self-signed.pem");
openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Test CA", "-keyout", "ca.key", "-out", "ca.pem");
openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1", "-keyout", "server.key", "-out", "server.csr");
fs.writeFileSync(file("server.ext"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n");
openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1",
  "-extfile", "server.ext", "-out", "server.pem");

// The RPC servers answer block 0x10; the proxy answers 0x20, so the block
// number says which way a request went. A proxy is asked in either of two
// ways: a request for the full URL, or CONNECT for a tunnel (Node's fetch),
// which this one opens to a server of its own.
const rpc = http.createServer(answer("0x10"));
const tlsServer = (name: string) =>
  https.createServer({ cert: fs.readFileSync(file(`${name}.pem`)), key: fs.readFileSync(file(`${name}.key`)) }, answer("0x10"));
const rpcOverTls = tlsServer("server");
const rpcSelfSigned = tlsServer("self-signed");
// Offers HTTP/2 and HTTP/1.1, and answers the block number of the HTTP
// version the client chose: 2 or 1.
const rpcOfferingHttp2 = http2.createSecureServer(
  { cert: fs.readFileSync(file("server.pem")), key: fs.readFileSync(file("server.key")), allowHTTP1: true },
  (req, res) => answer(`0x${req.httpVersionMajor}`)(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse),
);
const proxy = http.createServer(answer("0x20"));
const behindProxy = http.createServer(answer("0x20"));
proxy.on("connect", (_req, client: net.Socket, head: Buffer) => {
  const tunnel = net.connect((behindProxy.address() as net.AddressInfo).port, "127.0.0.1", () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.write(head);
    tunnel.pipe(client);
    client.pipe(tunnel);
  });
  client.on("error", () => tunnel.destroy());
  tunnel.on("error", () => client.destroy());
});
const servers = [rpc, rpcOverTls, rpcSelfSigned, rpcOfferingHttp2, proxy, behindProxy];
const urlOf = (server: http.Server | https.Server | http2.Http2SecureServer) =>
  `${server instanceof http.Server && !(server instanceof https.Server) ? "http" : "https"}://127.0.0.1:${(server.address() as net.AddressInfo).port}`;

beforeAll(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))));
});
afterAll(() => {
  for (const server of servers) {
    if ("closeAllConnections" in server) server.closeAllConnections();
    server.close();
  }
  fs.rmSync(certificateDir, { recursive: true, force: true });
});

// What each library's client reads from `server`, the block number or the
// error's details, in a process with `env` added to its environment, a
// proxy set and no exceptions to it.
const blockNumbers = async (server: http.Server | https.Server | http2.Http2SecureServer, env: Record<string, string>) => {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
        const read = async (library) => {
          const { createPublicClient, http } = await import(library);
          const client = createPublicClient({ transport: http("${urlOf(server)}", { retryCount: 0 }) });
          return String(await client.getBlockNumber({ cacheTime: 0 }).catch((error) => "error: " + error.details));
        };
        console.log(JSON.stringify({ viem: await read("viem"), envio: await read("envio/viem") }));
      `,
    ],
    {
      env: { ...process.env, NO_PROXY: "", no_proxy: "", HTTP_PROXY: urlOf(proxy), http_proxy: urlOf(proxy), ...env },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  await new Promise((resolve) => child.on("exit", resolve));
  return JSON.parse(stdout);
};

test("HTTP_PROXY alone is not used, as Node's fetch does not use it", async () => {
  expect(await blockNumbers(rpc, {})).toEqual({ viem: "16", envio: "16" });
});

test("HTTP_PROXY is used when NODE_USE_ENV_PROXY tells Node's fetch to use it", async () => {
  expect(await blockNumbers(rpc, { NODE_USE_ENV_PROXY: "1" })).toEqual({ viem: "32", envio: "32" });
});

test("a certificate no store trusts is refused, as Node's fetch refuses it", async () => {
  expect(await blockNumbers(rpcOverTls, {})).toEqual({ viem: "error: fetch failed", envio: "error: fetch failed" });
});

test("a certificate is trusted when NODE_EXTRA_CA_CERTS names its authority", async () => {
  expect(await blockNumbers(rpcOverTls, { NODE_EXTRA_CA_CERTS: file("ca.pem") })).toEqual({ viem: "16", envio: "16" });
});

test("a self-signed certificate is trusted when NODE_EXTRA_CA_CERTS names it", async () => {
  expect(await blockNumbers(rpcSelfSigned, { NODE_EXTRA_CA_CERTS: file("self-signed.pem") })).toEqual({ viem: "16", envio: "16" });
});

test("any certificate is accepted when NODE_TLS_REJECT_UNAUTHORIZED=0", async () => {
  expect(await blockNumbers(rpcOverTls, { NODE_TLS_REJECT_UNAUTHORIZED: "0" })).toEqual({ viem: "16", envio: "16" });
});

test("a server that offers HTTP/2 is spoken to in HTTP/1.1, as Node's fetch speaks to it", async () => {
  expect(await blockNumbers(rpcOfferingHttp2, { NODE_EXTRA_CA_CERTS: file("ca.pem") })).toEqual({ viem: "1", envio: "1" });
});
