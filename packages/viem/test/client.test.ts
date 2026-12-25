// envio/viem's `createPublicClient` and `http` against viem's, through one
// local JSON-RPC server: each scenario runs through both clients and must
// return or throw the same, and the server must see the same requests.
import { execFile } from "node:child_process";
import http from "node:http";
import net from "node:net";
import zlib from "node:zlib";
import { isDeepStrictEqual, promisify } from "node:util";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as viem from "viem";
import * as envio from "envio/viem";
import * as envioChains from "envio/viem/chains";
import * as viemChains from "viem/chains";
import { base, mainnet } from "viem/chains";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { errorValue } from "./differential.ts";

type Reply = { status?: number; contentType?: string; headers?: Record<string, string>; body: unknown } | "hang";
type Handler = (request: any, headers: http.IncomingHttpHeaders) => Reply;

let handler: Handler = () => ({ body: {} });
// Replies the server holds until `releaseReplies`, while `holdReplies` is on:
// a read aborted meanwhile has a request out and no reply, whatever the timing.
let held: (() => void)[] | undefined;
const holdReplies = () => (held = []);
const releaseReplies = () => {
  const replies = held ?? [];
  held = undefined;
  for (const reply of replies) reply();
};
// The order a batch's replies go back in.
let replyOrder = <T>(replies: T[]) => replies;
// Rewrites a whole response, after the handler's replies are made.
/** `drop`: the connection is closed with no response. */
type RawResponse = { status: number; contentType: string; text: string; headers?: Record<string, string>; drop?: boolean };
let rewrite: ((response: RawResponse, request: any) => RawResponse) | undefined;
// The server's own parse, which the tests that count the client's don't count.
const parseJson = JSON.parse;
const seen: { body: any; headers: http.IncomingHttpHeaders }[] = [];
let server: http.Server;
let url = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      const body = parseJson(text);
      seen.push({ body, headers: req.headers });
      // A batch is answered element by element; a non-200 reply answers it whole.
      const replies = (Array.isArray(body) ? body : [body]).map((request) => handler(request, req.headers));
      if (replies.includes("hang")) return;
      if (held !== undefined) held.push(() => respond(body, replies));
      else respond(body, replies);
    });
    const respond = (body: any, replies: Reply[]) => {
      const first = replies[0] as Exclude<Reply, "hang">;
      res.statusCode = first.status ?? 200;
      res.setHeader("content-type", first.contentType ?? "application/json");
      for (const [name, value] of Object.entries(first.headers ?? {})) res.setHeader(name, value);
      const payload = Array.isArray(body) && first.status === undefined ? replyOrder(replies.map((r: any) => r.body)) : first.body;
      let reply = typeof payload === "string" ? payload : JSON.stringify(payload);
      if (rewrite !== undefined) {
        const rewritten = rewrite({ status: res.statusCode, contentType: String(res.getHeader("content-type")), text: reply }, body);
        if (rewritten.drop) return void req.socket.destroy();
        res.statusCode = rewritten.status;
        res.setHeader("content-type", rewritten.contentType);
        for (const [name, value] of Object.entries(rewritten.headers ?? {})) res.setHeader(name, value);
        reply = rewritten.text;
      }
      // Compressed as a provider would, when the client accepts it.
      const accepted = String(req.headers["accept-encoding"] ?? "");
      if (/\bbr\b/.test(accepted)) {
        res.setHeader("content-encoding", "br");
        res.end(zlib.brotliCompressSync(reply));
      } else if (/\bgzip\b/.test(accepted)) {
        res.setHeader("content-encoding", "gzip");
        res.end(zlib.gzipSync(reply));
      } else res.end(reply);
    };
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const abi = viem.parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function pair(uint256) view returns (uint256, address)",
  "function name() view returns (string)",
  "function info() view returns ((uint8 kind, bytes32 tag) info)",
  "function nothing() view",
]);

const word = (n: bigint) => n.toString(16).padStart(64, "0");
// The result of each function in `abi`, from the calldata.
const result = (data: string) => {
  const args = data.slice(10);
  switch (data.slice(0, 10)) {
    case viem.toFunctionSelector("balanceOf(address)"):
      return `0x${word(BigInt(`0x${args.slice(24, 64)}`) * 3n)}`;
    case viem.toFunctionSelector("pair(uint256)"):
      return `0x${args}${word(BigInt(`0x${args}`) % 2n ** 160n)}`;
    case viem.toFunctionSelector("name()"):
      return viem.encodeAbiParameters([{ type: "string" }], ["Wrapped Ether ✓"]);
    case viem.toFunctionSelector("info()"):
      return viem.encodeAbiParameters([{ type: "tuple", components: [{ type: "uint8", name: "kind" }, { type: "bytes32", name: "tag" }] }], [{ kind: 7, tag: `0x${"ab".repeat(32)}` }]);
    default:
      return "0x";
  }
};
// The multicall3 contracts of the chains the tests use: most share one address, ZKsync has its own.
const multicall3s = new Set([mainnet, viemChains.zksync].map((chain) => chain.contracts.multicall3.address.toLowerCase()));
// aggregate3 answers each call as `result` does; a call that returns
// nothing fails, as a revert would.
const aggregate = (data: string) => {
  const { args } = viem.decodeFunctionData({ abi: viem.multicall3Abi, data: data as viem.Hex });
  const results = (args[0] as readonly { callData: viem.Hex }[]).map(({ callData }) => {
    const returnData = result(callData) as viem.Hex;
    return { success: returnData !== "0x", returnData };
  });
  return viem.encodeFunctionResult({ abi: viem.multicall3Abi, functionName: "aggregate3", result: results });
};
const answering: Handler = (request) => ({
  body: {
    jsonrpc: "2.0",
    id: request.id,
    result:
      request.method !== "eth_call"
        ? "0x1"
        : multicall3s.has(request.params[0].to?.toLowerCase()) && request.params[0].data.startsWith("0x82ad56cb")
          ? aggregate(request.params[0].data)
          : result(request.params[0].data),
  },
});

type Outcome = { value: unknown } | { error: unknown };
// Once V8 optimizes an error's constructor, it can leave `cause` as the
// non-enumerable property Error's constructor makes, not the enumerable class
// field viem declares: in viem and envio/viem alike, each at its own time.
// Every error in a value gets the same `cause`, so toEqual compares the rest.
const causesUnenumerable = (value: unknown, seen = new Set<unknown>()): void => {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (value instanceof Error && Object.hasOwn(value, "cause")) Object.defineProperty(value, "cause", { enumerable: false });
  for (const key of Object.keys(value)) causesUnenumerable((value as any)[key], seen);
  if (value instanceof Error) causesUnenumerable(value.cause, seen);
};
const outcome = async (run: () => Promise<unknown>): Promise<Outcome> => {
  try {
    return { value: await run() };
  } catch (e: any) {
    return { error: errorValue(e) };
  }
};
// Every string in `value`, mapped by `map`.
const mapStrings = (value: unknown, map: (s: string) => string): unknown => {
  if (typeof value === "string") return map(value);
  if (Array.isArray(value)) return value.map((x) => mapStrings(x, map));
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, mapStrings(x, map)]));
};
// What the server saw: each request without its id, and its headers but
// `connection`, which Node's fetch sets to HTTP/1.1's default and HTTP/2
// does not allow, and `content-length`, which counts the id.
const requests = () =>
  seen.splice(0).map(({ body, headers: { connection, "content-length": length, ...headers } }) => ({
    body: (Array.isArray(body) ? body : [body]).map(({ id, ...rest }: any) => rest),
    headers,
  }));

/** Runs `run` with viem's client and envio/viem's; both must agree. */
const same = async (
  run: (client: any) => Promise<unknown>,
  options: {
    transport?: Record<string, unknown>;
    /** A chain of viem's, each library's own object. */
    chain?: keyof typeof viemChains;
    client?: Record<string, unknown>;
    url?: string;
    sameRequests?: boolean;
    /** Several HTTP requests go out at once, so reach the server in either order: compare them as a set. */
    concurrentRequests?: boolean;
    /** Compare the calls sent, not how they were grouped into HTTP requests. */
    sameCalls?: boolean;
    /** Applied to every string of both errors before they are compared. */
    normalize?: (message: string) => string;
    extraRequests?: number;
    /** The http transport behind viem's fallback, or shared by two clients that take reads in turn. */
    shape?: "http" | "fallback" | "two clients";
  } = {},
) => {
  const make = (lib: any) => {
    const transportConfig = { retryCount: 0, ...options.transport };
    const http = lib.http(options.url ?? url, transportConfig);
    const client = () =>
      lib.createPublicClient({
        chain: options.chain === undefined ? mainnet : (lib === envio ? envioChains : viemChains)[options.chain],
        ...options.client,
        transport: options.shape === "fallback" ? lib.fallback([http], { retryCount: transportConfig.retryCount, retryDelay: transportConfig.retryDelay }) : http,
      });
    if (options.shape !== "two clients") return client();
    const clients = [client(), client()];
    let turn = 0;
    return new Proxy(clients[0], { get: (_, key) => clients[turn++ % 2][key] });
  };
  seen.length = 0;
  const expected = await outcome(() => run(make(viem)));
  const viemRequests = requests();
  const actual = await outcome(() => run(make(envio)));
  const envioRequests = requests();
  causesUnenumerable([actual, expected]);
  const normalized = (o: Outcome) => ("error" in o && options.normalize ? { error: mapStrings(o.error, options.normalize) } : o);
  expect(normalized(actual)).toEqual(normalized(expected));
  const callsOf = (sent: ReturnType<typeof requests>) => sent.flatMap((request) => request.body.map((body: any) => JSON.stringify(body))).sort();
  if (options.sameCalls) expect(callsOf(envioRequests)).toEqual(callsOf(viemRequests));
  else if (options.concurrentRequests) {
    // Keys sorted, as toEqual ignores their order.
    const canonical = (_: string, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;
    const sorted = (sent: ReturnType<typeof requests>) => sent.map((request) => JSON.stringify(request, canonical)).sort();
    expect(sorted(envioRequests)).toEqual(sorted(viemRequests));
  } else if (options.sameRequests ?? true) expect(envioRequests).toEqual(viemRequests);
  if (options.extraRequests !== undefined) expect(envioRequests.length).toBe(viemRequests.length + options.extraRequests);
  return actual;
};

const addresses = Array.from({ length: 40 }, (_, i) => viem.getAddress(`0x${(BigInt(i) * 0x1234567890abcdefn + 1n).toString(16).padStart(40, "0")}`));
const token = addresses[0];

test("readContract returns what viem returns, for each output shape", async () => {
  handler = answering;
  for (const [functionName, args] of [["balanceOf", [addresses[5]]], ["pair", [12345n]], ["name", []], ["info", []]] as const)
    await same((c) => c.readContract({ address: token, abi, functionName, args }));
});

test("readContract on chains whose request formatters add nothing to a call (Celo, ZKsync) sends and returns what viem does, without JSON.parse", async () => {
  handler = answering;
  const read = (c: any) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[5]] });
  const parses: Record<string, number> = {};
  for (const chain of ["celo", "zksync"] as const) {
    await same(read, { chain });
    await same((c) => Promise.all(addresses.slice(0, 8).map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a] }))), { chain, client: { batch: { multicall: true } } });
    const client = envio.createPublicClient({ chain: envioChains[chain], transport: envio.http(url) });
    await read(client);
    parses[chain] = 0;
    JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parses[chain]++, parseJson(...args));
    try {
      await read(client);
    } finally {
      JSON.parse = parseJson;
    }
  }
  expect(parses).toEqual({ celo: 0, zksync: 0 });
  seen.length = 0;
});

test("readContract sends the block it is given", async () => {
  handler = answering;
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]], blockNumber: 19_000_000n }));
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]], blockTag: "safe" }));
});

test("concurrent readContracts in JSON-RPC batches return what viem returns", async () => {
  handler = answering;
  const value = await same(
    (c) => Promise.all(addresses.map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a] }))),
    { transport: { batch: { batchSize: 16 } }, concurrentRequests: true },
  );
  expect((value as any).value).toHaveLength(addresses.length);
});

test("readContract errors as viem's", async () => {
  const revert = viem.encodeErrorResult({ abi: viem.parseAbi(["error Error(string)"]), errorName: "Error", args: ["not allowed"] });
  const cases: Handler[] = [
    (r) => ({ body: { jsonrpc: "2.0", id: r.id, error: { code: 3, message: "execution reverted: not allowed", data: revert } } }),
    (r) => ({ body: { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "header not found" } } }),
    () => ({ status: 500, contentType: "text/plain", body: "upstream down" }),
    (r) => ({ status: 429, body: { jsonrpc: "2.0", id: r.id, error: { code: 429, message: "rate limited" } } }),
    () => ({ contentType: "text/plain", body: "not json" }),
    (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: "0x" } }),
  ];
  // The fast path's failed attempt is viem's first: the server sees viem's requests.
  for (const case_ of cases) {
    handler = case_;
    await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }));
  }
  // A result that doesn't decode is viem's error, alone or in a JSON-RPC batch.
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: "0x1234" } });
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }));
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }), { transport: { batch: true } });
  handler = answering;
  await same((c) => c.readContract({ address: token, abi, functionName: "nothing" }));
  await same((c) => c.readContract({ address: "0x12", abi, functionName: "balanceOf", args: [addresses[2]] }));
  await same((c) => c.readContract({ address: token, abi, functionName: "missing" as any }));
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: ["0xnope"] }));
});

test("readContract times out as viem's", async () => {
  handler = () => "hang";
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[3]] }), {
    transport: { timeout: 200 },
  });
});

// https://github.com/enviodev/hyperindex/pull/1993: viem's http transport
// tests (retryCount, retry by HTTP status) failed against envio/viem.
test("failed requests are retried as viem retries them", async () => {
  let failures = 0;
  const failingTwice = (status: number, headers?: Record<string, string>): Handler => (r) =>
    failures++ % 3 < 2 ? { status, contentType: "text/plain", headers, body: "busy" } : answering(r);
  for (const [status, headers] of [[500], [503], [429, { "retry-after": "0" }], [404]] as const) {
    handler = failingTwice(status, headers);
    failures = 0;
    await same((c) => c.getBlockNumber({ cacheTime: 0 }), { transport: { retryCount: 2, retryDelay: 1 } });
    failures = 0;
    await same((c) => c.getBalance({ address: addresses[1] }), { transport: { retryCount: 2, retryDelay: 1 } });
    failures = 0;
    await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }), {
      transport: { retryCount: 2, retryDelay: 1 },
    });
    // Each client's two attempts fail.
    handler = () => ({ status, contentType: "text/plain", headers, body: "busy" });
    await same((c) => c.request({ method: "eth_chainId" }), { transport: { retryCount: 1, retryDelay: 1 } });
  }
  // A 429's Retry-After is waited for, as viem waits: each client's first
  // attempt is refused, its second answered.
  failures = 0;
  handler = (r) => (failures++ % 2 === 0 ? { status: 429, contentType: "text/plain", headers: { "retry-after": "1" }, body: "busy" } : answering(r));
  const started = performance.now();
  await same((c) => c.getBlockNumber({ cacheTime: 0 }), { transport: { retryCount: 1, retryDelay: 1 } });
  expect(performance.now() - started).toBeGreaterThan(2 * 900);
  // A JSON-RPC batch the server fails is one error per request, each with
  // the batch's body (whose ids count each library's own requests).
  handler = () => ({ status: 500, contentType: "text/plain", body: "busy" });
  const messages = (results: PromiseSettledResult<unknown>[]) =>
    results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message.replaceAll(/"id":\d+/g, '"id":N')}`));
  await same(
    (c) => Promise.allSettled([c.getBlockNumber({ cacheTime: 0 }), c.request({ method: "eth_chainId" }), c.request({ method: "eth_gasPrice" })]).then(messages),
    { transport: { batch: true } },
  );
});

test("requests deduplicate as viem's", async () => {
  handler = answering;
  await same((c) =>
    Promise.all([
      c.request({ method: "eth_blockNumber" }, { dedupe: true }),
      c.request({ method: "eth_blockNumber" }, { dedupe: true }),
      c.request({ method: "eth_blockNumber", params: [1] }, { dedupe: true }),
      c.request({ method: "eth_chainId" }, { dedupe: true }),
      c.request({ method: "eth_blockNumber" }),
      c.request({ method: "eth_blockNumber" }, { dedupe: true }),
    ]),
  );
});

test("calls go out in the HTTP requests viem's batch schedulers make, for each wait and size", async () => {
  handler = answering;
  const reads = (c: any, plainFirst: boolean) => {
    const plain = () => c.getTransactionCount({ address: addresses[1] });
    const calls = () => addresses.slice(2, 8).map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a] }));
    return Promise.all(plainFirst ? [plain(), ...calls()] : [...calls(), plain()]);
  };
  for (const [multicall, batch] of [
    [{ wait: 0 }, { wait: 10 }],
    [{ wait: 10 }, { wait: 0 }],
    [{ wait: 5 }, { wait: 5 }],
    [{ wait: 20 }, { wait: 5 }],
    [{ batchSize: 100 }, { wait: 0 }],
    [{ batchSize: 100, wait: 10 }, { wait: 0 }],
    [{ batchSize: 100 }, { wait: 10 }],
    [{ batchSize: 100 }, { batchSize: 2 }],
  ])
    for (const plainFirst of [true, false])
      await same((c) => reads(c, plainFirst), { client: { batch: { multicall } }, transport: { batch }, concurrentRequests: true });
});

test("calls made while a multicall batch waits join it, and requests made meanwhile go when their batch's timer fires, as viem's", async () => {
  handler = answering;
  const balanceOf = (c: any, i: number) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[i]] });
  const spread = async (c: any) => {
    const reads = [c.getTransactionCount({ address: addresses[1] }), balanceOf(c, 2)];
    await new Promise((resolve) => setTimeout(resolve, 25));
    reads.push(balanceOf(c, 3), c.getBlockNumber({ cacheTime: 0 }));
    return Promise.all(reads);
  };
  for (const batch of [true, false])
    await same(spread, { client: { batch: { multicall: { wait: 60 } } }, transport: { batch }, concurrentRequests: true });
});

// Compares both clients over `seeds` random runs of reads and gaps, with
// random multicall and JSON-RPC waits and batch sizes, and `retryCounts`.
// Timers are fake, as an app's tests may make them, so each gap and wait
// fires in one order for both clients: real ones would race the gaps.
// mulberry32: a whole number below n, the same for a seed on every run.
// Not a bare LCG mod 2^31: its low bits repeat every few draws, so
// `state % n` picked the same option at the same position for every seed.
const seededRandom = (seed: number) => {
  let state = seed | 0;
  return (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
};

// Every one of `reads`, the fake clock moving in steps between I/O: a timer
// fires at a step, never as a reply comes in, so timers and replies order
// the same way for both clients.
const settledUnderFakeTimers = async (reads: Promise<unknown>[]) => {
  let settled = false;
  const all = Promise.all(reads).finally(() => (settled = true));
  while (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(5);
  }
  return all;
};

const fuzzReads = async (
  seeds: number,
  retryCounts: number[],
  compare: { concurrentRequests: true } | { sameCalls: true } | { sameRequests: false },
  aborts = false,
) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let seed = 1; seed <= seeds; seed++) {
      const next = seededRandom(seed);
      const pick = <T>(items: T[]) => items[next(items.length)];
      const multicall = { wait: pick([0, 10, 30]), batchSize: pick([1, 100, 300, 1024]) };
      const batch = pick<unknown>([false, true, { wait: 10 }, { wait: 30, batchSize: 3 }, { batchSize: 1 }, { batchSize: 2 }]);
      const retryCount = pick(retryCounts);
      const shape = pick(["http", "http", "fallback", "two clients"] as const);
      // Chains whose formatters change what the native paths build.
      const chain = pick(["mainnet", "mainnet", "base", "celo", "zksync"] as const);
      // Reads whose requests viem shares while one is in flight (a block
      // number, a block by number) are never repeated: whether the first
      // came back by a later step is up to real I/O, not the fake clock.
      const steps = Array.from({ length: 4 + next(10) }, () => {
        const i = 1 + next(30);
        // A block of its own puts a call in a multicall batch of its own.
        const blockNumber = pick([undefined, undefined, 7n, 8n]);
        return pick([
          { read: "readContract", i, blockNumber },
          { read: "readContract", i, blockNumber },
          { read: "getTransactionCount", i },
          { read: "getBalance", i, blockNumber },
          { read: "call", i, blockNumber },
          { read: "getCode", i },
          { read: "getBlock", i },
          { read: "multicall", i, blockNumber },
          { gap: pick([1, 5, 10, 15, 30, 40]) },
          { gap: pick([1, 5, 10, 15, 30, 40]) },
          ...(aborts ? [{ abort: next(2) }] : []),
        ]);
      });
      // Reads made in a scope whose signal a later step aborts.
      const scopes = steps.map(() => (aborts ? pick([undefined, 0, 1]) : undefined));
      const run = async (client: any) => {
        // Each read is handled as it is made: one can fail in a later gap.
        const reads: Promise<unknown>[] = [];
        const read = (made: Promise<unknown>) => reads.push(made.catch((error) => `${error.name}: ${error.shortMessage ?? error.message}`));
        const controllers = [new AbortController(), new AbortController()];
        if (aborts) holdReplies();
        for (const [k, step] of steps.entries()) {
          const scope = scopes[k];
          const c = scope === undefined ? client : client.scope({ signal: controllers[scope].signal });
          if ("gap" in step) await vi.advanceTimersByTimeAsync(step.gap);
          else if ("abort" in step) controllers[step.abort].abort(new Error(`scope ${step.abort} aborted`));
          else if (step.read === "readContract")
            read(c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[step.i]], blockNumber: step.blockNumber }));
          else if (step.read === "call")
            read(c.call({ to: token, data: viem.encodeFunctionData({ abi, functionName: "balanceOf", args: [addresses[step.i]] }), blockNumber: step.blockNumber }));
          else if (step.read === "getBlock") read(c.getBlock({ blockNumber: BigInt(reads.length) }));
          else if (step.read === "multicall")
            read(
              c.multicall({
                contracts: [
                  { address: token, abi, functionName: "balanceOf", args: [addresses[step.i]] },
                  { address: token, abi, functionName: "name" },
                  { address: token, abi, functionName: "info" },
                  { address: token, abi, functionName: "nothing" },
                ],
                blockNumber: step.blockNumber,
              }),
            );
          else read(c[step.read]({ address: addresses[step.i], blockNumber: step.blockNumber }));
        }
        releaseReplies();
        // A read viem's call makes again (a reverted multicall part) starts
        // its timers once the replies come.
        return settledUnderFakeTimers(reads);
      };
      // The fake clock runs ahead of the replies: no request times out.
      const transport = { batch, retryCount, retryDelay: 1, timeout: 600_000 };
      await same(run, { client: { batch: { multicall } }, transport, shape, chain, ...compare }).catch((error) => {
        const json = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v));
        throw new Error(`seed ${seed}: ${json({ multicall, batch, retryCount, shape, chain, steps, scopes })}\n${error.message}\nenvio/viem: ${json(error.actual)}\nviem: ${json(error.expected)}`);
      });
    }
  } finally {
    releaseReplies();
    vi.useRealTimers();
  }
};

test("random reads, gaps, waits and batch sizes get viem's results in viem's HTTP requests, under fake timers", async () => {
  handler = answering;
  await fuzzReads(600, [0], { concurrentRequests: true });
});

test("a scope aborted once its response came, before its body is read, fails the read as with Node's fetch", async () => {
  handler = answering;
  for (const batch of [false, true]) {
    const outcomes = [];
    for (const lib of [viem, envio] as any[]) {
      const controller = new AbortController();
      const client = lib.createPublicClient({ chain: mainnet, transport: lib.http(url, { batch, retryCount: 0, onFetchResponse: () => controller.abort(new Error("aborted after the response")) }) });
      outcomes.push(
        await client
          .scope({ signal: controller.signal })
          .getBalance({ address: addresses[1] })
          .then(String, (error: any) => `${error.name}: ${error.shortMessage ?? error.message}`),
      );
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
  }
});

// The server holds its replies until the last step: an abort meets each of
// its scope's reads unsent or waiting for its reply, as timing would
// otherwise decide. Whether an aborted request reaches the server is up to
// timing too, so only results are compared.
test("random reads in scopes aborted at random steps get viem's results", async () => {
  handler = answering;
  await fuzzReads(300, [0, 1], { sameRequests: false }, true);
});

test("random reads that fail and are retried get viem's errors and send viem's calls", async () => {
  // What fails is a property of the request, not of the batch it is in,
  // so both clients' fail alike: a request naming one address gets a
  // JSON-RPC internal error, which viem retries; another's, a revert.
  const naming = (request: unknown, i: number) => JSON.stringify(request).toLowerCase().includes(addresses[i].slice(2).toLowerCase());
  handler = (request) => {
    if (naming(request, 7) || naming(request, 19)) return { body: { jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "internal error" } } };
    if (naming(request, 23)) return { body: { jsonrpc: "2.0", id: request.id, error: { code: 3, message: "execution reverted", data: "0x" } } };
    return answering(request, {});
  };
  // How retries group into HTTP requests is left to the tests above: the
  // fake clock moves in steps, and a retry's timers start between them.
  await fuzzReads(300, [0, 1, 2], { sameCalls: true });
});

test("random broken responses get viem's results and errors", async () => {
  const hash = `0x${"22".repeat(32)}`;
  const events = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const rpcLog = {
    address: token.toLowerCase(), blockHash: hash, blockNumber: "0x10", logIndex: "0x0", removed: false,
    topics: viem.encodeEventTopics({ abi: events, eventName: "Transfer", args: { from: addresses[1], to: addresses[2] } }),
    data: viem.encodeAbiParameters([{ type: "uint256" }], [5n]), transactionHash: hash, transactionIndex: "0x0",
  };
  const rpcBlock = { hash, number: "0x5", timestamp: "0x6", transactions: [hash], baseFeePerGas: "0x1", stateRoot: hash, logsBloom: null };
  handler = (request, headers) =>
    request.method === "eth_getBlockByNumber"
      ? { body: { jsonrpc: "2.0", id: request.id, result: rpcBlock } }
      : request.method === "eth_getLogs"
        ? { body: { jsonrpc: "2.0", id: request.id, result: [rpcLog, { ...rpcLog, logIndex: "0x1" }] } }
        : answering(request, headers);
  const corruptions: ((response: RawResponse, seed: number) => RawResponse)[] = [
    (response, seed) => ({ ...response, status: [200, 201, 204, 400, 404, 500, 503][seed % 7] }),
    (response, seed) => ({ ...response, contentType: ["text/html", "text/plain", "application/json; charset=utf-8", ""][seed % 4] }),
    (response, seed) => ({ ...response, text: response.text.slice(0, -1 - (seed % 6)) }),
    (response, seed) => ({ ...response, text: ["", "null", "[]", "{}", "1", '"x"', "<html>bad gateway</html>", "[null]", "[{}]"][seed % 9] }),
    // One JSON-RPC error for the whole request, as a server that can't read it sends.
    (response, seed) => ({ ...response, text: JSON.stringify({ jsonrpc: "2.0", id: [null, 1][seed % 2], error: { code: -32600, message: "Invalid Request" } }) }),
    (response, seed) => ({ ...response, status: 429, headers: { "retry-after": "0" }, text: ["", "rate limited"][seed % 2] }),
    (response) => ({ ...response, drop: true }),
    (response, seed) => {
      const parsed = JSON.parse(response.text);
      // Each reply with a field missing, or null.
      const each = (change: (reply: any) => unknown) => (Array.isArray(parsed) ? parsed.map(change) : change(parsed));
      const replies = [
        each(({ result, ...reply }: any) => reply),
        each((reply: any) => ({ ...reply, result: null })),
        each((reply: any) => ({ ...reply, error: null })),
        each(({ result, ...reply }: any) => ({ ...reply, error: null })),
        each((reply: any) => ({ ...reply, id: undefined })),
        Array.isArray(parsed) ? parsed.slice(1) : [parsed],
        Array.isArray(parsed) ? parsed.slice(0, -1) : [],
        Array.isArray(parsed) ? [...parsed, parsed[0]] : [parsed, parsed],
        Array.isArray(parsed) ? parsed[0] : parsed.result,
      ][seed % 9];
      return { ...response, text: JSON.stringify(replies) };
    },
  ];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (let seed = 1; seed <= 400; seed++) {
      const next = seededRandom(seed);
      const corrupt = corruptions[next(corruptions.length)];
      const corruptionSeed = next(1000);
      const batch = [false, true][next(2)];
      const multicall = [false, true][next(2)];
      const reads = 1 + next(4);
      const retryCount = next(2);
      const shape = (["http", "http", "fallback", "two clients"] as const)[next(4)];
      const chain = (["mainnet", "mainnet", "base", "celo", "zksync"] as const)[next(5)];
      // The first HTTP request that carries this read is broken, found by
      // what it asks: requests made together reach the server in either
      // order, over several connections.
      const broken = next(reads);
      const kindOf = (i: number) => (i + seed) % 6;
      const blockOf = (i: number) => BigInt(0x1000 + i);
      const marker = kindOf(broken) === 3 || kindOf(broken) === 4 ? `"0x${blockOf(broken).toString(16)}"` : addresses[broken + 1].slice(2).toLowerCase();
      let corrupted = false;
      rewrite = (response, request) => {
        if (corrupted || !JSON.stringify(request).toLowerCase().includes(marker)) return response;
        corrupted = true;
        return corrupt(response, corruptionSeed);
      };
      const run = (c: any) => {
        corrupted = false;
        return settledUnderFakeTimers(
          Array.from({ length: reads }, (_, i) =>
            [
              () => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[i + 1]] }),
              () => c.getBalance({ address: addresses[i + 1] }),
              () => c.getTransactionCount({ address: addresses[i + 1] }),
              () => c.getBlock({ blockNumber: blockOf(i) }),
              () => c.getLogs({ address: token, event: events[0], fromBlock: blockOf(i), toBlock: blockOf(i) }),
              () => c.call({ to: token, data: viem.encodeFunctionData({ abi, functionName: "balanceOf", args: [addresses[i + 1]] }) }),
            ][kindOf(i)]().catch((error: any) =>
              // A request's id is each client's own count, and moves where a
              // reply cut short ends.
              `${error.name}: ${error.message}`.replace(/"id":\d+/g, '"id":0').replace(/position \d+ \(line 1 column \d+\)/, "position"),
            ),
          ),
        );
      };
      // The fake clock runs ahead of the replies: no request times out.
      await same(run, {
        client: { batch: { multicall } },
        transport: { batch, retryCount, retryDelay: 1, timeout: 600_000 },
        shape,
        chain,
        concurrentRequests: true,
      }).catch((error) => {
        throw new Error(`seed ${seed}: ${JSON.stringify({ corrupt: corruptions.indexOf(corrupt), corruptionSeed, broken, batch, multicall, reads, retryCount, shape, chain })}\n${error.message}\nenvio/viem: ${viem.stringify(error.actual)}\nviem: ${viem.stringify(error.expected)}`);
      });
    }
  } finally {
    vi.useRealTimers();
    rewrite = undefined;
  }
});

test("a reply that isn't JSON only inside a value fails a read as viem's does", async () => {
  // Text the addon's indexer skips to its end, for JS to slice: a list it
  // doesn't index, a number, a string with a raw control character.
  const results = [
    '{"hash":"0x22","number":"0x1","transactions":[e"0xb"],"logsBloom":null}',
    '{"hash":"0x22","number":"0x1","transactions":[],"uncles":[1,]}',
    '{"hash":"0x22","number":"0x1","transactions":[{"type":"0x2","v":01}]}',
    '{"hash":"0x22","number":"0x1","transactions":[],"extraData":"0x\u0001"}',
    '{"hash":"0x22","number":"0x1","transactions":[],"nonce":tru}',
    '[{"address":"0x01","topics":[],"data":"0x","logIndex":"0x0","removed":nul}]',
  ];
  const outcomes = [];
  for (const result of results) {
    handler = (request) => ({ body: `{"jsonrpc":"2.0","id":${request.id},"result":${result}}` });
    const read = (c: any) =>
      (result.startsWith("[") ? c.getLogs({ fromBlock: 1n, toBlock: 1n }) : Promise.all([c.getBlock({ blockNumber: 1n }), c.getTransaction({ hash: `0x${"33".repeat(32)}` })]))
        .then(() => "read", (error: any) => `${error.name}: ${error.details}`);
    outcomes.push(await same(read));
  }
  expect(outcomes).toEqual(results.map(() => ({ value: expect.stringMatching(/^HttpRequestError: /) })));
});

test("a response's body reads as Node's fetch reads it: its content codings, a stream cut short, a connection lost mid-body, a BOM", async () => {
  // One id for each client's requests, which neither checks alone: the
  // same bytes, cut short at the same place.
  const reply = () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: `0x${word(5n)}` });
  const gzip = (text: string) => zlib.gzipSync(text);
  const cases: Record<string, (text: string) => [encoding: string | undefined, body: Buffer]> = {
    gzip: (text) => ["gzip", gzip(text)],
    "x-gzip": (text) => ["x-gzip", gzip(text)],
    "deflate, zlib-wrapped": (text) => ["deflate", zlib.deflateSync(text)],
    "deflate, raw": (text) => ["deflate", zlib.deflateRawSync(text)],
    br: (text) => ["br", zlib.brotliCompressSync(text)],
    "upper case": (text) => ["GZIP", gzip(text)],
    "with spaces": (text) => [" gzip ", gzip(text)],
    "twice, listed": (text) => ["gzip, gzip", gzip(text).length ? zlib.gzipSync(gzip(text)) : gzip(text)],
    "twice, listed once": (text) => ["gzip", zlib.gzipSync(gzip(text))],
    "two members": (text) => ["gzip", Buffer.concat([gzip(text.slice(0, 9)), gzip(text.slice(9))])],
    "a trailing comma": (text) => ["gzip,", gzip(text)],
    // Node 24's fetch undoes zstd, Node 22's leaves it: as the running Node's.
    "zstd, not compressed": (text) => ["zstd", Buffer.from(text)],
    zstd: (text) => ["zstd", zlib.zstdCompressSync(text)],
    "unknown coding": (text) => ["compress", Buffer.from(text)],
    identity: (text) => ["identity", Buffer.from(text)],
    "six codings": (text) => ["identity,identity,identity,identity,identity,identity", Buffer.from(text)],
    "gzip, not compressed": (text) => ["gzip", Buffer.from(text)],
    "br, not compressed": (text) => ["br", Buffer.from(text)],
    "gzip cut short": (text) => ["gzip", gzip(text).subarray(0, -6)],
    "gzip cut in its header": (text) => ["gzip", gzip(text).subarray(0, 5)],
    "br cut short": (text) => ["br", zlib.brotliCompressSync(text).subarray(0, -3)],
    "deflate cut short": (text) => ["deflate", zlib.deflateSync(text).subarray(0, -6)],
    "gzip, wrong checksum": (text) => {
      const body = Buffer.from(gzip(text));
      body[body.length - 6] ^= 0xff;
      return ["gzip", body];
    },
    "gzip, trailing bytes": (text) => ["gzip", Buffer.concat([gzip(text), Buffer.from("xx")])],
    "gzip, trailing zeros": (text) => ["gzip", Buffer.concat([gzip(text), Buffer.alloc(4)])],
    "br, trailing bytes": (text) => ["br", Buffer.concat([zlib.brotliCompressSync(text), Buffer.from("xx")])],
    "gzip, empty": () => ["gzip", Buffer.alloc(0)],
    "a BOM": (text) => [undefined, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])],
    "a BOM, gzipped": (text) => ["gzip", gzip(`\ufeff${text}`)],
    "invalid UTF-8": (text) => [undefined, Buffer.concat([Buffer.from(text.slice(0, -1)), Buffer.from([0xc3, 0x28, 0xff]), Buffer.from("}")])],
  };
  let current = "";
  // A server of its own: the connections it drops stay out of the pools
  // both clients keep for the other tests' server.
  const raw = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (current === "connection lost mid-body") {
        res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
        res.write(reply().slice(0, 20));
        setTimeout(() => res.destroy(), 20);
        return;
      }
      const [encoding, body] = cases[current](reply());
      res.setHeader("content-type", "application/json");
      if (encoding !== undefined) res.setHeader("content-encoding", encoding);
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
  const rawUrl = `http://127.0.0.1:${(raw.address() as any).port}`;
  const reads = (c: any) =>
    Promise.all(
      [
        () => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]] }),
        () => c.getBalance({ address: addresses[1] }),
        () => c.getBlockNumber({ cacheTime: 0 }),
        () => c.getTransactionCount({ address: addresses[1] }),
      ].map((read) => read().catch((error: any) => `${error.name}: ${error.details ?? error.shortMessage}`)),
    );
  const outcomes: Record<string, [envio: unknown, viem: unknown]> = {};
  try {
    // With a limit the body passes only once decoded, or only as it came.
    for (const maxResponseBodySize of [undefined, 60, 120])
      for (current of [...Object.keys(cases), "connection lost mid-body"]) {
        const make = (lib: any) => lib.createPublicClient({ chain: mainnet, transport: lib.http(rawUrl, { retryCount: 0, maxResponseBodySize }) });
        outcomes[`${current}, limit ${maxResponseBodySize}`] = [await outcome(() => reads(make(envio))), await outcome(() => reads(make(viem)))];
      }
  } finally {
    raw.closeAllConnections();
    raw.close();
  }
  expect(Object.entries(outcomes).filter(([, [actual, expected]]) => !isDeepStrictEqual(actual, expected))).toEqual([]);
});

test("compressed bodies changed byte by byte read as Node's fetch reads them", async () => {
  const reply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: `0x${word(5n)}` });
  const codings: [string, (text: string) => Buffer][] = [
    ["gzip", (text) => zlib.gzipSync(text)],
    ["deflate", (text) => zlib.deflateSync(text)],
    ["deflate", (text) => zlib.deflateRawSync(text)],
    ["br", (text) => zlib.brotliCompressSync(text)],
  ];
  let body = Buffer.alloc(0);
  let encoding = "";
  const raw = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.setHeader("content-encoding", encoding);
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
  const rawUrl = `http://127.0.0.1:${(raw.address() as any).port}`;
  const read = (lib: any) =>
    lib
      .createPublicClient({ chain: mainnet, transport: lib.http(rawUrl, { retryCount: 0 }) })
      .getBalance({ address: addresses[1] })
      .then(String, (error: any) => `${error.name}: ${error.details ?? error.shortMessage}`);
  const mismatches = [];
  try {
    for (let seed = 1; seed <= 1000; seed++) {
      const random = seededRandom(seed);
      const [name, compress] = codings[random(codings.length)];
      const changed = Buffer.from(compress(reply));
      const bytes = [...changed];
      for (let k = 1 + random(2); k > 0; k--) {
        const at = random(bytes.length + 1);
        const change = random(4);
        if (change === 0 && at < bytes.length) bytes[at] ^= 1 << random(8);
        else if (change === 1) bytes.length = at;
        else if (change === 2) bytes.splice(at, 0, random(256));
        else bytes.push(random(256));
      }
      body = Buffer.from(bytes);
      encoding = name;
      const [actual, expected] = [await read(envio), await read(viem)];
      if (actual !== expected) mismatches.push({ seed, encoding, body: body.toString("hex"), actual, expected });
    }
  } finally {
    raw.closeAllConnections();
    raw.close();
  }
  expect(mismatches).toEqual([]);
});

test("a response's status line and headers read as Node's fetch reads them: the server's reason phrase, Latin-1 header bytes", async () => {
  const reply = JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x5" });
  const ok = `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${reply.length}\r\n\r\n${reply}`;
  // Each response as the bytes of its status line, headers and body: the
  // first for a request to the URL, the second for one a redirect makes.
  const cases: Record<string, [string, string?]> = {
    "a reason of the server's own": ["HTTP/1.1 500 Upstream Exploded\r\ncontent-length: 0\r\n\r\n"],
    "a reason of the server's own, 429": ["HTTP/1.1 429 Slow Down\r\ncontent-length: 0\r\nretry-after: 0\r\n\r\n"],
    "an empty reason": ["HTTP/1.1 503 \r\ncontent-length: 0\r\n\r\n"],
    "no reason": ["HTTP/1.1 502\r\ncontent-length: 0\r\n\r\n"],
    "a status of no standard": ["HTTP/1.1 599 Weird\r\ncontent-length: 0\r\n\r\n"],
    "a Latin-1 header byte": ["HTTP/1.1 500 Oops\r\ncontent-type: text/plain\r\nx-note: caf\xe9\r\ncontent-length: 4\r\n\r\nnope"],
    "a reason with punctuation": ["HTTP/1.1 500 Back-end: out of gas (try later)\r\ncontent-length: 0\r\n\r\n"],
    "a header twice": ["HTTP/1.1 500 Oops\r\nx-note: a\r\nx-note: b\r\ncontent-length: 0\r\n\r\n"],
    "a reason on success": [`HTTP/1.1 200 Fine\r\ncontent-type: application/json\r\ncontent-length: ${reply.length}\r\n\r\n${reply}`],
    "a 302 redirect": ["HTTP/1.1 302 Found\r\nlocation: /next\r\ncontent-length: 0\r\n\r\n", ok],
    "a 307 redirect": ["HTTP/1.1 307 Temporary Redirect\r\nlocation: /next\r\ncontent-length: 0\r\n\r\n", ok],
    "a chunked body": [`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n${reply.length.toString(16)}\r\n${reply}\r\n0\r\n\r\n`],
    "a body to the connection's close": [`HTTP/1.0 200 OK\r\ncontent-type: application/json\r\n\r\n${reply}`],
  };
  let current = "";
  const requests: string[] = [];
  const raw = net.createServer((socket) => {
    let received = "";
    socket.on("data", (data) => {
      received += data.toString("latin1");
      for (let end; (end = received.indexOf("\r\n\r\n")) >= 0; ) {
        const length = Number(/content-length: (\d+)/i.exec(received.slice(0, end))?.[1] ?? 0);
        if (received.length < end + 4 + length) return;
        const [method, path] = received.split(" ");
        // A redirected request's method and whether it has a body.
        requests.push(`${method} ${length > 0 ? "with" : "without"} a body`);
        received = received.slice(end + 4 + length);
        const [first, redirected = first] = cases[current];
        const response = path === "/" ? first : redirected;
        // HTTP/1.0's body runs to the connection's close.
        if (response.startsWith("HTTP/1.0")) socket.end(Buffer.from(response, "latin1"));
        else socket.write(Buffer.from(response, "latin1"));
      }
    });
  });
  await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
  const rawUrl = `http://127.0.0.1:${(raw.address() as any).port}`;
  // A redirect's next request goes on a connection of its own: each starts at its first response.
  const reads = async (c: any) => {
    const results = [];
    for (const read of [() => c.getBalance({ address: addresses[1] }), () => c.getBlockNumber({ cacheTime: 0 })]) {
      requests.length = 0;
      results.push(
        await read().then(
          (value: unknown) => value,
          (error: any) => ({ name: error.name, details: error.details, status: error.status, headers: error.headers && [...error.headers] }),
        ),
        [...requests],
      );
    }
    return results;
  };
  const outcomes: Record<string, [envio: unknown, viem: unknown]> = {};
  try {
    for (current of Object.keys(cases)) {
      const make = (lib: any) => lib.createPublicClient({ chain: mainnet, transport: lib.http(rawUrl, { retryCount: 0 }) });
      outcomes[current] = [await outcome(() => reads(make(envio))), await outcome(() => reads(make(viem)))];
    }
  } finally {
    raw.close();
  }
  expect(Object.entries(outcomes).filter(([, [actual, expected]]) => !isDeepStrictEqual(actual, expected))).toEqual([]);
});

test("a fallback transport over envio/viem's http moves on from a failing endpoint as viem's does", async () => {
  handler = answering;
  const failing: Record<string, (body: any, res: http.ServerResponse) => void> = {
    "HTTP 500": (_, res) => res.writeHead(500).end("down"),
    "HTTP 429": (_, res) => res.writeHead(429).end("slow down"),
    "a JSON-RPC internal error": (body, res) => {
      const one = (request: any) => ({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "internal error" } });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
    },
    "a revert": (body, res) => {
      const one = (request: any) => ({ jsonrpc: "2.0", id: request.id, error: { code: 3, message: "execution reverted", data: "0x" } });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
    },
    "no reply in time": () => {},
  };
  let current = "";
  let failed = 0;
  const bad = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      failed++;
      failing[current](JSON.parse(text), res);
    });
  });
  await new Promise<void>((resolve) => bad.listen(0, "127.0.0.1", resolve));
  const badUrl = `http://127.0.0.1:${(bad.address() as any).port}`;
  // The results, and how many requests each endpoint got.
  const reads = async (lib: any, batch: boolean) => {
    failed = 0;
    seen.length = 0;
    const transport = lib.fallback([lib.http(badUrl, { timeout: 150, retryCount: 0, batch }), lib.http(url, { batch })], { retryCount: 0 });
    const c = lib.createPublicClient({ chain: mainnet, batch: batch ? { multicall: true } : undefined, transport });
    const results = await Promise.allSettled([
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }),
      c.getBalance({ address: addresses[2] }),
      c.getTransactionCount({ address: addresses[3] }),
    ]);
    return { results: results.map((r) => (r.status === "fulfilled" ? r.value : `${r.reason.name}: ${r.reason.shortMessage}`)), failed, answered: seen.length };
  };
  const outcomes: Record<string, [envio: unknown, viem: unknown]> = {};
  try {
    for (current of Object.keys(failing))
      for (const batch of [false, true]) outcomes[`${current}, batch ${batch}`] = [await reads(envio, batch), await reads(viem, batch)];
  } finally {
    bad.closeAllConnections();
    bad.close();
  }
  expect(Object.entries(outcomes).filter(([, [actual, expected]]) => !isDeepStrictEqual(actual, expected))).toEqual([]);
});

test("transports made by one http() share batches and one native endpoint, as viem's share batches: behind fallback, and in clients made per read", async () => {
  // A process of its own, to collect garbage at will. viem's fallback
  // makes its transports again for each request, and an app may make a
  // client per read: each kept an endpoint of its own in the addon.
  const script = `
    import http from "node:http";
    import * as envio from "envio/viem";
    import { mainnet } from "envio/viem/chains";
    import { native } from "envio/viem/native.js";
    let requests = 0;
    const server = http.createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        requests++;
        const body = JSON.parse(text);
        const one = (request) => ({ jsonrpc: "2.0", id: request.id, result: "0x7" });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + server.address().port;
    const address = "0x0000000000000000000000000000000000000003";
    const behindFallback = envio.createPublicClient({ chain: mainnet, transport: envio.fallback([envio.http(url, { batch: true })]) });
    await Promise.all([1, 2, 3].map(() => behindFallback.getTransactionCount({ address })));
    const fallbackRequests = requests;
    for (let i = 0; i < 500; i++) await behindFallback.getTransactionCount({ address });
    for (let i = 0; i < 500; i++) await envio.createPublicClient({ chain: mainnet, transport: envio.http(url) }).getTransactionCount({ address });
    // V8 runs finalizers in a task of their own, some time after a
    // collection: collect until a new endpoint takes a freed index.
    let endpointsKept;
    for (let i = 0; i < 100 && !(endpointsKept < 10); i++) {
      gc({ type: "major", execution: "sync" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      endpointsKept = native.rpcEndpoint(url, [], 0, 0, -1);
    }
    console.log(JSON.stringify({ fallbackRequests, endpointsKept }));
    server.close();
  `;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], { cwd: dirname(fileURLToPath(import.meta.url)) }).catch((error) => error);
  const { fallbackRequests, endpointsKept } = JSON.parse(stdout || `{"error": ${JSON.stringify(stderr)}}`);
  // One batch, as viem's; and the endpoints of collected transports reused.
  expect({ fallbackRequests, fewEndpointsKept: endpointsKept < 10 }).toEqual({ fallbackRequests: 1, fewEndpointsKept: true });
});

test("retries of reads that failed in one JSON-RPC batch go out in one batch, as viem's", async () => {
  handler = (request) => ({ body: { jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "internal error" } } });
  const failing = (c: any) =>
    Promise.all([1, 2, 3].map((i) => c.getTransactionCount({ address: addresses[i] }).catch((error: any) => error.shortMessage)));
  for (const retryCount of [1, 2]) await same(failing, { transport: { batch: true, retryCount, retryDelay: 1 }, concurrentRequests: true });
});

test("a read that fails rejects after the client's batch waits, as viem's", async () => {
  // Every call reverts, in an aggregate3 or alone.
  const failedParts = (data: viem.Hex) =>
    viem.encodeFunctionResult({
      abi: viem.multicall3Abi,
      functionName: "aggregate3",
      result: viem.decodeFunctionData({ abi: viem.multicall3Abi, data }).args[0].map(() => ({ success: false, returnData: "0x" as const })),
    });
  handler = (request) =>
    request.params[0].data.startsWith("0x82ad56cb")
      ? { body: { jsonrpc: "2.0", id: request.id, result: failedParts(request.params[0].data) } }
      : { body: { jsonrpc: "2.0", id: request.id, error: { code: 3, message: "execution reverted", data: "0x" } } };
  // Real time: a wait is 200 ms, and a read late by one is past the 100 ms
  // that I/O may take either way.
  const settleTime = async (c: any) => {
    const t0 = performance.now();
    const reason = await c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]] }).catch((error: any) => error.shortMessage);
    return { reason, elapsed: performance.now() - t0 };
  };
  for (const [multicall, batch] of [[{ wait: 200 }, false], [false, { wait: 200 }], [{ wait: 200 }, { wait: 200 }]] as const) {
    const timed = (lib: any) => settleTime(lib.createPublicClient({ chain: mainnet, batch: { multicall }, transport: lib.http(url, { batch, retryCount: 0 }) }));
    const [viemRead, envioRead] = [await timed(viem), await timed(envio)];
    const inTime = Math.abs(envioRead.elapsed - viemRead.elapsed) < 100;
    expect({ reason: envioRead.reason, inTime }).toEqual({ reason: viemRead.reason, inTime: true });
  }
});

test("actions deduplicate their requests as viem's do", async () => {
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: ["eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionReceipt", "eth_getTransactionByHash"].includes(r.method) ? null : "0x1" } });
  const hash = `0x${"22".repeat(32)}`;
  const twice = (read: () => Promise<unknown>) => [read(), read()];
  await same((c) =>
    Promise.allSettled([
      ...twice(() => c.getCode({ address: addresses[1], blockNumber: 5n })),
      ...twice(() => c.getCode({ address: addresses[1] })),
      ...twice(() => c.getTransactionCount({ address: addresses[2], blockNumber: 5n })),
      ...twice(() => c.getTransactionCount({ address: addresses[2], blockTag: "safe" })),
      ...twice(() => c.getBalance({ address: addresses[3], blockNumber: 5n })),
      ...twice(() => c.getBlock({ blockNumber: 7n })),
      ...twice(() => c.getBlock({ blockHash: hash })),
      ...twice(() => c.getBlock()),
      ...twice(() => c.getTransactionReceipt({ hash })),
      ...twice(() => c.getTransaction({ hash })),
      ...twice(() => c.getTransaction({ blockNumber: 7n, index: 1 })),
      ...twice(() => c.getTransaction({ blockTag: "latest", index: 1 })),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`))),
    { concurrentRequests: true },
  );
});

test("batch replies go to their requests as viem's do: by id, echoed as a string too, else in order", async () => {
  const reads = (c: any) =>
    Promise.all([
      c.getBalance({ address: addresses[1] }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }),
      c.getTransactionCount({ address: addresses[3] }),
    ]);
  const replyingWith = (id: (request: any) => unknown): Handler => (r) => ({ body: { ...(answering(r) as any).body, id: id(r) } });
  for (const id of [(r: any) => String(r.id), () => null, (r: any) => (r.method === "eth_call" ? null : r.id)]) {
    handler = replyingWith(id);
    await same(reads, { transport: { batch: true } });
  }
});

test("batch replies in any order, with any ids, go to their requests as viem's do", async () => {
  // A seeded shuffle, the same for both clients.
  const shuffled = (seed: number) => <T>(items: T[]) => {
    const out = [...items];
    const next = seededRandom(seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = next(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const reads = (c: any) =>
    Promise.allSettled([
      c.getBalance({ address: addresses[1] }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }),
      c.getTransactionCount({ address: addresses[3] }),
      c.getBlockNumber({ cacheTime: 0 }),
      c.readContract({ address: token, abi, functionName: "name" }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message.replaceAll(/"id":\d+/g, '"id":N')}`)));
  const wrongAbi = viem.parseAbi(["function balanceOf(address) view returns (string)"]);
  const withFailingCalls = (c: any) =>
    Promise.allSettled([
      c.getBalance({ address: addresses[1] }),
      c.readContract({ address: token, abi, functionName: "nothing" }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }),
      c.readContract({ address: token, abi: wrongAbi, functionName: "balanceOf", args: [addresses[3]] }),
      c.readContract({ address: token, abi, functionName: "name", blockNumber: 20_000_000n }),
      c.readContract({ address: token, abi, functionName: "nothing", blockNumber: 20_000_000n }),
      c.getTransactionCount({ address: addresses[4] }),
      c.call({ to: token, data: viem.encodeFunctionData({ abi, functionName: "balanceOf", args: [addresses[5]] }) }),
      c.call({ to: token, data: viem.encodeFunctionData({ abi, functionName: "nothing" }), blockNumber: 20_000_000n }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message.replaceAll(/"id":\d+/g, '"id":N')}`)));
  const ids = [(r: any) => r.id, (r: any) => String(r.id), () => null, (r: any) => r.id + 1000];
  try {
    for (let seed = 1; seed <= 24; seed++) {
      replyOrder = shuffled(seed);
      const id = ids[seed % ids.length];
      handler = (r) => ({ body: { ...(answering(r) as any).body, id: seed % 3 === 0 && r.method === "eth_call" ? null : id(r) } });
      await same(reads, { transport: { batch: true } });
      await same(withFailingCalls, { transport: { batch: true }, client: { batch: { multicall: true } }, sameCalls: true });
    }
  } finally {
    replyOrder = (replies) => replies;
  }
});

test("no two requests share an id, as with viem", async () => {
  handler = answering;
  const idsOf = async (lib: any) => {
    seen.length = 0;
    const c = lib.createPublicClient({ chain: mainnet, transport: lib.http(url, { batch: true }) });
    for (let i = 0; i < 3; i++)
      await Promise.all([c.getBlockNumber({ cacheTime: 0 }), c.getBalance({ address: addresses[1] }), c.readContract({ address: token, abi, functionName: "name" })]);
    await c.getBalance({ address: addresses[2] });
    const ids = seen.splice(0).flatMap(({ body }) => (Array.isArray(body) ? body : [body]).map((request: any) => request.id));
    return { count: ids.length, distinct: new Set(ids).size };
  };
  expect(await idsOf(envio)).toEqual(await idsOf(viem));
});

test("credentials in the URL and fetchOptions headers reach the server as viem sends them", async () => {
  handler = answering;
  const withCredentials = url.replace("http://", "http://user:p%40ss@");
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[4]] }), {
    url: withCredentials,
    transport: { fetchOptions: { headers: { "x-custom": "yes" } } },
  });
});

test("a redirect loop fails after as many redirects as Node's fetch follows", async () => {
  handler = () => ({ status: 307, headers: { location: url }, body: "" });
  await same((c) => c.getBlockNumber({ cacheTime: 0 }));
});

test("other actions go through the native fetch and return what viem returns", async () => {
  const tx = {
    blockHash: `0x${"11".repeat(32)}`, blockNumber: "0x10", from: addresses[1].toLowerCase(), gas: "0x5208", gasPrice: "0x3b9aca00",
    maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x1", hash: `0x${"22".repeat(32)}`, input: "0x", nonce: "0x2",
    to: addresses[2].toLowerCase(), transactionIndex: "0x0", value: "0x1", type: "0x2", accessList: [], chainId: "0x1",
    v: "0x1", r: `0x${"33".repeat(32)}`, s: `0x${"44".repeat(32)}`, yParity: "0x1",
  };
  let found = tx;
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getTransactionByHash" ? found : r.method === "eth_blockNumber" ? "0x1234" : null } });
  await same((c) => c.getTransaction({ hash: tx.hash }));
  await same((c) => c.getBlockNumber());
  // A result of 4 KB or more reaches JS as a string over the addon's buffer.
  found = { ...tx, input: `0x${"ab".repeat(8192)}` };
  await same((c) => c.getTransaction({ hash: tx.hash }));
  found = tx;
  // A reply too large or an HTTP error is viem's error, with no second request.
  // The reply's id is fixed: the error tells its size, and ids differ between runs.
  const tooLarge = handler;
  handler = (r) => ({ ...tooLarge({ ...r, id: 0 }) });
  await same((c) => c.getTransaction({ hash: tx.hash }), { transport: { maxResponseBodySize: 100 } });
  handler = () => ({ status: 503, contentType: "text/plain", body: "maintenance" });
  await same((c) => c.getBlockNumber());
  // A JSON-RPC error is viem's error, with no second request.
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "missing trie node", data: "0x01" } } });
  await same((c) => c.getTransaction({ hash: tx.hash }));
  await same((c) => c.getBalance({ address: addresses[1], blockNumber: 5n }));
});

test("readContracts batched through multicall3 return what viem returns", async () => {
  handler = answering;
  const many = (c: any, blockNumber?: bigint) =>
    Promise.all([
      ...addresses.map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a], blockNumber })),
      c.readContract({ address: token, abi, functionName: "name", blockNumber }),
      c.readContract({ address: token, abi, functionName: "pair", args: [7n], blockNumber }),
    ]);
  await same((c) => many(c), { client: { batch: { multicall: true } } });
  // Batches split by calldata size, and JSON-RPC batched on top: viem sends
  // the batches it splits early in one HTTP request and the last in another.
  await same((c) => many(c), { client: { batch: { multicall: { batchSize: 100 } } }, transport: { batch: true }, concurrentRequests: true });
  // A request made before a multicall batch goes in an HTTP request of its own.
  const plainFirst = (c: any) =>
    Promise.all([c.getTransactionCount({ address: addresses[1] }), c.readContract({ address: token, abi, functionName: "name" }), c.getBlockNumber({ cacheTime: 0 })]);
  await same(plainFirst, { client: { batch: { multicall: true } }, transport: { batch: true } });
  // Before multicall3 was deployed, each call goes alone.
  await same((c) => many(c, 1_000_000n), { client: { batch: { multicall: true } } });
  // A call that fails in the batch, or whose part doesn't decode, errors as
  // viem's, with no second request.
  const wrongAbi = viem.parseAbi(["function balanceOf(address) view returns (string)"]);
  const failing = (c: any) =>
    Promise.allSettled([
      c.readContract({ address: token, abi, functionName: "nothing" }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[3]] }),
      c.readContract({ address: token, abi: wrongAbi, functionName: "balanceOf", args: [addresses[4]] }),
      c.readContract({ address: addresses[5], abi, functionName: "nothing" }),
      c.readContract({ address: token, abi, functionName: "name", blockNumber: 20_000_000n }),
      c.readContract({ address: token, abi, functionName: "nothing", blockNumber: 20_000_000n }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`)));
  await same((c) => c.readContract({ address: token, abi, functionName: "nothing" }), { client: { batch: { multicall: true } } });
  await same(failing, { client: { batch: { multicall: true } }, sameCalls: true });
  await same(failing, { client: { batch: { multicall: { deployless: true } } }, sameCalls: true });
  // viem's call action batches with them too.
  const balanceOfData = viem.encodeFunctionData({ abi, functionName: "balanceOf", args: [addresses[6]] });
  const nothingData = viem.encodeFunctionData({ abi, functionName: "nothing" });
  const withCalls = (c: any) =>
    Promise.allSettled([
      c.call({ to: token, data: balanceOfData }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[7]] }),
      c.call({ to: token, data: nothingData }),
      c.call({ to: token, data: balanceOfData, blockNumber: 1_000_000n }),
      c.call({ to: token, data: balanceOfData, blockNumber: 20_000_000n }),
      c.call({ to: token, data: balanceOfData, gas: 100_000n }),
      c.call({ to: token, data: balanceOfData, blockTag: "safe" }),
      c.getBalance({ address: addresses[8] }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`)));
  await same(withCalls, { client: { batch: { multicall: true } }, sameCalls: true });
  await same(withCalls, { client: { batch: { multicall: true } }, transport: { batch: true }, sameCalls: true });
  // An aggregate3 result that doesn't decode is each call's reply.
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: "0x1234" } });
  await same(failing, { client: { batch: { multicall: true } }, sameCalls: true });
  handler = answering;
  // A batch the server fails is viem's error, with no second request. Its
  // two aggregate3 calls go out at once, so either can reach the server first.
  handler = () => ({ status: 429, contentType: "text/plain", body: "slow down" });
  const settled = (c: any) =>
    Promise.allSettled([
      ...addresses.map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a] })),
      c.readContract({ address: token, abi, functionName: "name" }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`)));
  await same(settled, { client: { batch: { multicall: true } }, sameCalls: true });
  handler = answering;
});

test("results that aren't plain hex read as viem reads them", async () => {
  const word = "0".repeat(63) + "5";
  const results = [`0x${word}0`, `0x${word.slice(1)}`, `0x${word.slice(0, 63)}g`, `0X${word}`, `0x${word.toUpperCase().replace("5", "A")}`, word, "0x", "", " 0x" + word, "0x0", "0x00", "0x-1", "0x1.5", "0x1e3", `0x${"f".repeat(80)}`, "-0x1", 5, 1.5, -1, null, true, { data: "0x" }, ["0x"]];
  const read = (c: any) =>
    Promise.allSettled([
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]] }),
      c.call({ to: token, data: "0x06fdde03" }),
      c.getBalance({ address: addresses[1] }),
      c.getBlockNumber(),
      c.getTransactionCount({ address: addresses[1] }),
      c.getCode({ address: addresses[1] }),
      c.getStorageAt({ address: addresses[1], slot: "0x0" }),
      c.getChainId(),
      c.getGasPrice(),
    ]).then((settled) =>
      settled.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`)),
    );
  const outcomes = [];
  for (const result of results) {
    handler = (request) => ({ body: { jsonrpc: "2.0", id: request.id, result } });
    for (const options of [{}, { transport: { batch: true } }]) outcomes.push(await same(read, { ...options, sameCalls: true }).then(() => "same", (error) => `${JSON.stringify(result)}: ${error.message.split("\n")[0]}`));
  }
  handler = answering;
  expect(outcomes.filter((outcome) => outcome !== "same")).toEqual([]);
});

test("aggregate3 results changed word by word read as viem reads them", async () => {
  const words = (hex: string) => hex.slice(2).match(/.{64}/g)!;
  const word = (n: bigint) => n.toString(16).padStart(64, "0");
  const message = (error: any) => `${error.name}: ${error.message}`;
  // The multicall action goes after the reads: its aggregate3 joins their
  // batch or not by timing, in viem too.
  const settled = async (c: any) => [
    ...(
      await Promise.allSettled([
        ...addresses.slice(0, 3).map((a) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [a] })),
        c.readContract({ address: token, abi, functionName: "name" }),
      ])
    ).map((result) => (result.status === "fulfilled" ? result.value : message(result.reason))),
    await c.multicall({ contracts: addresses.slice(3, 5).map((a) => ({ address: token, abi, functionName: "balanceOf", args: [a] })) }).catch(message),
  ];
  const mismatches = [];
  for (let seed = 1; seed <= 300; seed++) {
    handler = (request) => {
      const reply = answering(request) as { body: { result: string } };
      if (!request.params[0].data.startsWith("0x82ad56cb")) return reply;
      // Each client's aggregate3 is changed the same way.
      const random = seededRandom(seed);
      const changed = words(reply.body.result);
      for (let k = 1 + random(2); k > 0; k--) {
        const at = random(changed.length);
        const values = [0n, 1n, 2n, 4n, 5n, 31n, 33n, 32n * BigInt(random(changed.length + 2)), BigInt(random(32 * changed.length + 64)), 2n ** 64n - 1n, 2n ** 255n, 2n ** 256n - 1n];
        const value = word(values[random(values.length)]);
        const change = random(10);
        if (change === 0) changed.length = at;
        else if (change === 1) changed.push(value);
        else changed[at] = value;
      }
      return { body: { ...reply.body, result: `0x${changed.join("")}` } };
    };
    const outcome = await same(settled, { client: { batch: { multicall: true } } }).catch((error) => error);
    if (outcome instanceof Error) mismatches.push({ seed, message: outcome.message.split("\n").slice(0, 8).join("\n") });
  }
  handler = answering;
  expect(mismatches).toEqual([]);
});

// viem's own createPublicClient test snapshots the client and its
// transport: what envio/viem keeps for its native reads is not on either.
test("a client and its transport have viem's own keys, and no other", () => {
  const keys = (lib: any) => {
    const client = lib.createPublicClient({ chain: mainnet, transport: lib.http(url, { batch: true }) });
    return { client: Reflect.ownKeys(client).map(String), transport: Reflect.ownKeys(client.transport).map(String) };
  };
  expect(keys(envio)).toEqual(keys(viem));
});

test("clients outside the fast path are viem's", async () => {
  handler = answering;
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[6]] }), { client: { batch: { multicall: { deployless: true } } } });
  await same((c) => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[6]], account: addresses[7] }));
});

test("getLogs and getContractEvents return what viem returns", async () => {
  const events = viem.parseAbi([
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event Approval(address indexed owner, address indexed spender, uint256 value)",
  ]);
  const transfer = (from: string, to: string, value: bigint) => ({
    topics: viem.encodeEventTopics({ abi: events, eventName: "Transfer", args: { from: from as viem.Address, to: to as viem.Address } }),
    data: viem.encodeAbiParameters([{ type: "uint256" }], [value]),
  });
  const rpcLogs = [
    transfer(addresses[1], addresses[2], 5n),
    transfer(addresses[2], addresses[1], 7n),
    // Too few topics, no data, an unknown selector: skipped when strict,
    // decoded leniently otherwise.
    { topics: transfer(addresses[1], addresses[2], 1n).topics.slice(0, 2), data: "0x" },
    { ...transfer(addresses[1], addresses[2], 1n), data: "0x" },
    { topics: [`0x${"ab".repeat(32)}`], data: "0x" },
    {
      topics: viem.encodeEventTopics({ abi: events, eventName: "Approval", args: { owner: addresses[3], spender: addresses[4] } }),
      data: viem.encodeAbiParameters([{ type: "uint256" }], [9n]),
    },
    // Address topics the addon checksums while indexing the reply, and
    // ones it leaves to the decoder: uppercase digits, nonzero upper bytes,
    // one character short, a character that is no hex digit.
    ...((transferLog) => {
      const [selector, from, to] = transferLog.topics as string[];
      return [
        { ...transferLog, topics: [selector, `0x${from.slice(2).toUpperCase()}`, to] },
        { ...transferLog, topics: [selector, `0x${"ff".repeat(12)}${from.slice(26)}`, to] },
        { ...transferLog, topics: [selector, from.slice(0, 65), to] },
        { ...transferLog, topics: [selector, `${from.slice(0, 65)}g`, to] },
      ];
    })(transfer(addresses[3], addresses[1], 3n)),
  ].map((log, i) => ({
    ...log,
    address: token.toLowerCase(),
    blockHash: `0x${"11".repeat(32)}`,
    blockNumber: "0x10",
    logIndex: `0x${i.toString(16)}`,
    transactionHash: `0x${"22".repeat(32)}`,
    transactionIndex: "0x0",
    removed: false,
  }));
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getLogs" ? rpcLogs : r.method === "eth_blockNumber" ? "0x20" : null } });
  const [Transfer] = events;
  for (const strict of [undefined, true, false]) {
    await same((c) => c.getLogs({ address: token, event: Transfer, fromBlock: 1n, toBlock: 16n, strict }));
    await same((c) => c.getLogs({ event: Transfer, args: { from: addresses[1] }, blockHash: `0x${"11".repeat(32)}`, strict }));
    await same((c) => c.getLogs({ events, fromBlock: "earliest", strict }));
    await same((c) => c.getLogs({ events, args: { to: [addresses[1], addresses[4]] } as any, strict }));
    await same((c) => c.getContractEvents({ address: token, abi: [...events, ...abi], strict }));
    await same((c) => c.getContractEvents({ address: token, abi: events, eventName: "Approval", args: { owner: addresses[3] }, strict }));
  }
  // Decoded logs keep viem's key order (the event's, then the log's), and a
  // log's own `args` wins, as in viem's spread: compared as JSON. Replies
  // whose logs differ in shape too.
  const exactly = (value: unknown) => JSON.stringify(value, (_, x) => (typeof x === "bigint" ? `${x}n` : x === undefined ? "<undefined>" : x));
  for (const logs of [rpcLogs, rpcLogs.map((log) => ({ ...log, args: "own" })), rpcLogs.map((log, i) => (i % 2 ? { ...log, extra: 1 } : log))]) {
    handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getLogs" ? logs : null } });
    for (const strict of [true, false]) {
      await same((c) => c.getContractEvents({ address: token, abi: events, strict }).then(exactly));
      await same((c) => c.getLogs({ events, strict }).then(exactly));
    }
  }
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getLogs" ? rpcLogs : r.method === "eth_blockNumber" ? "0x20" : null } });
  // An ABI with an anonymous event, and a strict that is no boolean: viem's
  // parseEventLogs decodes these logs, built as for any other read.
  const withAnonymous = [
    ...events,
    { type: "event", name: "Burn", anonymous: true, inputs: [{ name: "who", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }] },
  ] as const;
  for (const strict of [true, false, 1 as any]) {
    await same((c) => c.getContractEvents({ address: token, abi: withAnonymous, strict }).then(exactly));
    await same((c) => c.getLogs({ events: withAnonymous, strict }).then(exactly));
    await same((c) => c.getContractEvents({ address: token, abi: events, strict }).then(exactly));
  }
  await same((c) => c.getLogs({ address: token }));
  await same((c) => c.getLogs({ event: Transfer, fromBlock: 1n, toBlock: 20n, blockRange: 8n }));
  // A client off the native transport decodes logs the same way.
  const custom = (lib: any) =>
    lib.createPublicClient({ chain: mainnet, transport: viem.custom({ request: async ({ method }: any) => (method === "eth_getLogs" ? rpcLogs : null) }) });
  for (const strict of [true, false])
    expect(await outcome(() => custom(envio).getContractEvents({ abi: events, strict }))).toEqual(await outcome(() => custom(viem).getContractEvents({ abi: events, strict })));
});

test.each([mainnet, base, viemChains.celo, viemChains.zksync])("getBlock, getTransaction, getTransactionReceipt and getLogs on $name build what viem's formatters build, for any reply", async (chain) => {
  const chainName = chain === base ? "base" : chain === mainnet ? "mainnet" : chain === viemChains.celo ? "celo" : "zksync";
  // xorshift: the same replies on every run.
  let seed = 0x9e3779b9;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const hex = (bytes: number) => `0x${Array.from({ length: bytes }, () => Math.floor(random() * 256).toString(16).padStart(2, "0")).join("")}`;
  const absent = Symbol("absent");
  // Mostly what nodes send, sometimes what viem's formatters still take.
  const odd = [absent, null, "", 7, true, false, "a\"b\\n"] as const;
  const field = (usual: () => unknown) => (random() < 0.8 ? usual() : pick(odd));
  // The edges of the quantities the addon sends as numbers too: 13 hex
  // digits at most, `0x` and `[0-9a-fA-F]` only.
  const edges = ["0x", "0X1f", "0x00ff", "0xAb", "0xfffffffffffff", "0x1fffffffffffff", "0x20000000000000", "0x0g"];
  const quantity = () =>
    field(() =>
      random() < 0.1
        ? pick(edges)
        : pick(["0x0", "0x1", "0x1b", "0x1c", "0x25", "0x26", hex(1 + Math.floor(random() * 8)).replace(/^0x0+(?=.)/, "0x")]),
    );
  // Nodes send keys in any order, mostly the same for one reply's logs.
  let shuffled = true;
  const object = (fields: Record<string, () => unknown>) => {
    const entries = Object.entries(fields).map(([key, make]) => [key, make()] as const);
    for (let i = entries.length - 1; shuffled && i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
    return Object.fromEntries(entries.filter(([, value]) => value !== absent));
  };
  const transaction = () =>
    object({
      blockHash: () => field(() => hex(32)), blockNumber: quantity, blockTimestamp: () => (random() < 0.7 ? absent : quantity()),
      from: () => hex(20), gas: quantity, gasPrice: quantity, maxFeePerGas: quantity, maxPriorityFeePerGas: quantity,
      maxFeePerBlobGas: () => (random() < 0.6 ? absent : quantity()), hash: () => hex(32), input: () => field(() => hex(Math.floor(random() * 40))),
      nonce: quantity, to: () => field(() => hex(20)), transactionIndex: quantity, value: quantity,
      type: () => (random() < 0.85 ? pick(["0x0", "0x1", "0x2", "0x3", "0x4", "0x71", "0x7b", "0x7c", "0x7d", "0x7e", "0xff", "0x64"]) : pick([...odd, "constructor", "0x,1", "a:b", "2,a:s"])),
      accessList: () => field(() => [{ address: hex(20), storageKeys: [hex(32)] }]), chainId: quantity, v: quantity, r: () => hex(32), s: () => hex(32),
      yParity: () => field(() => pick(["0x0", "0x1"])),
      authorizationList: () => (random() < 0.7 ? absent : field(() => [{ address: hex(20), chainId: "0x1", nonce: "0x5", r: hex(32), s: hex(32), yParity: "0x1" }])),
      blobVersionedHashes: () => (random() < 0.7 ? absent : [hex(32)]),
      sourceHash: () => (random() < 0.8 ? absent : hex(32)),
      // OP Stack deposits.
      mint: () => (random() < 0.7 ? absent : quantity()),
      isSystemTx: () => (random() < 0.7 ? absent : field(() => pick([true, false]))),
      // Celo.
      feeCurrency: () => (random() < 0.6 ? absent : field(() => hex(20))),
      gatewayFee: () => (random() < 0.6 ? absent : quantity()),
      gatewayFeeRecipient: () => (random() < 0.6 ? absent : field(() => hex(20))),
      // ZKsync.
      l1BatchNumber: () => (random() < 0.5 ? absent : quantity()),
      l1BatchTxIndex: () => (random() < 0.5 ? absent : quantity()),
    });
  // Logs of one reply often share a value with the log before (its block
  // hash, transaction hash, address, first topic); the addon points such a
  // value at the earlier one's text. Some of these are prefixes of others.
  const recurring = (make: () => string, ...values: string[]) => () => (random() < 0.6 ? pick(values) : make());
  const log = () =>
    object({
      address: recurring(() => hex(20), addresses[1], addresses[2].toLowerCase()),
      blockHash: () => field(recurring(() => hex(32), `0x${"11".repeat(32)}`, `0x${"11".repeat(31)}`)),
      blockNumber: quantity, blockTimestamp: () => (random() < 0.5 ? absent : quantity()),
      data: () => field(recurring(() => hex(Math.floor(random() * 64)), "0x", "0x1234", "0x123456")), logIndex: quantity, removed: () => field(() => false),
      topics: () => field(() => Array.from({ length: Math.floor(random() * 4) }, recurring(() => hex(32), `0x${"22".repeat(32)}`, `0x${"0".repeat(24)}${addresses[3].slice(2)}`, "0x22"))),
      transactionHash: () => field(recurring(() => hex(32), `0x${"33".repeat(32)}`, `0x${"33".repeat(32)}`.toUpperCase())),
      transactionIndex: quantity,
      // ZKsync receipts' logs.
      l1BatchNumber: () => (random() < 0.5 ? absent : quantity()),
      transactionLogIndex: () => (random() < 0.3 ? absent : quantity()),
      logType: () => (random() < 0.5 ? absent : field(() => "0x")),
    });
  // Logs of one shape, as most replies hold: only their values differ.
  const plainLog = () =>
    object({
      address: recurring(() => hex(20), addresses[1], addresses[2].toLowerCase()),
      blockHash: recurring(() => hex(32), `0x${"11".repeat(32)}`, `0x${"11".repeat(31)}`, `0x${"12".repeat(32)}`),
      blockNumber: () => pick(["0x1", "0x2", "0x1fffffffffffff"]),
      data: recurring(() => hex(1 + Math.floor(random() * 64)), "0x00", "0x1234", "0x123456", "0x1235"),
      logIndex: () => pick(["0x0", "0x1"]),
      removed: () => false,
      topics: () => Array.from({ length: 3 }, recurring(() => hex(32), `0x${"22".repeat(32)}`, `0x${"23".repeat(32)}`, `0x${"0".repeat(24)}${addresses[3].slice(2)}`)),
      transactionHash: recurring(() => hex(32), `0x${"33".repeat(32)}`, `0x${"33".repeat(32)}`.toUpperCase()),
      transactionIndex: () => pick(["0x0", "0x1"]),
    });
  const list = <T,>(make: () => T) => Array.from({ length: Math.floor(random() * 5) }, make);
  const block = () =>
    object({
      baseFeePerGas: quantity, blobGasUsed: quantity, difficulty: quantity, excessBlobGas: quantity, extraData: () => field(() => "0x"),
      gasLimit: quantity, gasUsed: quantity, hash: () => field(() => hex(32)), logsBloom: () => field(() => hex(256)), miner: () => hex(20),
      nonce: () => field(() => hex(8)), number: quantity, parentHash: () => hex(32), size: quantity, slotNumber: () => (random() < 0.7 ? absent : quantity()),
      timestamp: quantity, totalDifficulty: quantity, uncles: () => [], stateRoot: () => field(() => hex(32)),
      l1BatchNumber: () => (random() < 0.5 ? absent : quantity()), l1BatchTimestamp: () => (random() < 0.5 ? absent : quantity()),
      transactions: () => (random() < 0.85 ? pick([() => list(transaction), () => list(() => hex(32))])() : pick(odd)),
      withdrawals: () => (random() < 0.7 ? absent : [{ address: hex(20), amount: "0x1", index: "0x0", validatorIndex: "0x2" }]),
    });
  const receipt = () =>
    object({
      blockHash: () => hex(32), blockNumber: quantity, contractAddress: () => field(() => hex(20)), cumulativeGasUsed: quantity, effectiveGasPrice: quantity,
      from: () => hex(20), gasUsed: quantity, logs: () => (random() < 0.85 ? list(log) : pick(odd)), logsBloom: () => hex(256),
      status: () => field(() => pick(["0x0", "0x1", "0x2"])), to: () => field(() => hex(20)), transactionHash: () => hex(32), transactionIndex: quantity,
      type: () => field(() => pick(["0x0", "0x2", "0x7e", "constructor", "0x,1", "a:b", "1,b:n"])), blobGasPrice: () => (random() < 0.7 ? absent : quantity()),
      blobGasUsed: () => (random() < 0.7 ? absent : quantity()),
      // OP Stack receipts.
      depositNonce: () => (random() < 0.7 ? absent : quantity()),
      depositReceiptVersion: () => (random() < 0.7 ? absent : quantity()),
      opGasRefund: () => (random() < 0.7 ? absent : quantity()),
      l1GasPrice: () => (random() < 0.5 ? absent : quantity()),
      l1GasUsed: () => (random() < 0.5 ? absent : quantity()),
      l1Fee: () => (random() < 0.5 ? absent : quantity()),
      l1FeeScalar: () => (random() < 0.5 ? absent : field(() => pick(["1.5", "0", "684000"]))),
      // ZKsync.
      l1BatchNumber: () => (random() < 0.5 ? absent : quantity()),
      l1BatchTxIndex: () => (random() < 0.5 ? absent : quantity()),
      l2ToL1Logs: () =>
        random() < 0.85
          ? list(() =>
              object({
                blockNumber: quantity, blockHash: () => hex(32), l1BatchNumber: quantity, transactionIndex: quantity, shardId: quantity,
                isService: () => pick([true, false]), sender: () => hex(20), key: () => hex(32), value: () => hex(32), transactionHash: () => hex(32),
                logIndex: quantity, transactionLogIndex: () => (random() < 0.5 ? absent : quantity()),
              }),
            )
          : pick(odd),
    });
  // Every value and key, in order, undefined ones included.
  const exactly = (o: Outcome) =>
    JSON.stringify(o, (_, value) => (value === undefined ? "<undefined>" : typeof value === "bigint" ? `${value}n` : value));
  let reply: unknown;
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: reply } });
  const cases: [string, () => unknown, (c: any) => Promise<unknown>][] = [
    ["block", block, (c) => c.getBlock({ blockNumber: 5n, includeTransactions: true })],
    ["transaction", transaction, (c) => c.getTransaction({ hash: `0x${"22".repeat(32)}` })],
    ["receipt", receipt, (c) => c.getTransactionReceipt({ hash: `0x${"22".repeat(32)}` })],
    [
      "logs",
      () => {
        shuffled = random() < 0.3;
        const logs = Array.from({ length: Math.floor(random() * 9) }, random() < 0.5 ? log : plainLog);
        shuffled = true;
        return logs;
      },
      (c) => c.getLogs({ fromBlock: 1n, toBlock: 2n }),
    ],
  ];
  const mismatches: unknown[] = [];
  for (const [name, make, run] of cases)
    for (let i = 0; i < 150; i++) {
      reply = make();
      // Each library with its own chain object, as its users import it.
      const make_ = (lib: any) =>
        lib.createPublicClient({ chain: lib === envio ? envioChains[chainName] : chain, transport: lib.http(url, { retryCount: 0 }) });
      const expected = exactly(await outcome(() => run(make_(viem))));
      const actual = exactly(await outcome(() => run(make_(envio))));
      if (actual !== expected) mismatches.push({ name, reply, expected, actual });
    }
  seen.length = 0;
  expect(mismatches.slice(0, 2)).toEqual([]);
});

test("a transaction type with the characters of a shape's own syntax is read as any other value", async () => {
  const hash: envio.Hex = `0x${"22".repeat(32)}`;
  for (const type of ["0x,1", "a:b", "2,a:s", "1,b:n"]) {
    const transaction = { hash, type, from: addresses[1], nonce: "0x1", value: "0x7", to: addresses[2], blockHash: hash, gas: "0x5" };
    handler = (r) => ({
      body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getTransactionByHash" ? transaction : { transactionHash: hash, type, status: "0x1", logs: [], gasUsed: "0x5" } },
    });
    await same((c) => c.getTransaction({ hash }));
    await same((c) => c.getTransactionReceipt({ hash }));
  }
});

test("blocks, transactions, receipts and logs changed value by value read as viem reads them, on Ethereum, OP Stack, Celo and ZKsync", async () => {
  const hash = (i: number) => `0x${i.toString(16).padStart(2, "0").repeat(32)}`;
  const events = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const log = (i: number) => ({
    address: addresses[0], blockHash: hash(1), blockNumber: "0x10", data: viem.encodeAbiParameters([{ type: "uint256" }], [BigInt(i)]),
    logIndex: `0x${i.toString(16)}`, removed: false, transactionHash: hash(i + 2), transactionIndex: "0x0",
    topics: viem.encodeEventTopics({ abi: events, eventName: "Transfer", args: { from: addresses[i + 1], to: addresses[i + 2] } }),
  });
  const transaction = (i: number) => ({
    blockHash: hash(1), blockNumber: "0x10", chainId: "0x1", from: addresses[i + 1], gas: "0x5208", gasPrice: "0x3b9aca00", hash: hash(i + 2),
    input: "0x", maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x1", nonce: `0x${i.toString(16)}`, r: hash(i + 5), s: hash(i + 6),
    to: addresses[i + 2], transactionIndex: `0x${i.toString(16)}`, type: "0x2", v: "0x0", value: "0x7", yParity: "0x0", accessList: [{ address: addresses[3], storageKeys: [hash(9)] }],
  });
  const block = (transactions: unknown[]) => ({
    baseFeePerGas: "0x7", difficulty: "0x0", extraData: "0x", gasLimit: "0x1c9c380", gasUsed: "0x5208", hash: hash(1), logsBloom: `0x${"0".repeat(512)}`,
    miner: addresses[4], mixHash: hash(7), nonce: "0x0000000000000000", number: "0x10", parentHash: hash(8), receiptsRoot: hash(9), sha3Uncles: hash(10),
    size: "0x220", stateRoot: hash(11), timestamp: "0x6553f100", totalDifficulty: null, transactions, transactionsRoot: hash(12), uncles: [], withdrawals: [], withdrawalsRoot: hash(13),
  });
  const receipt = {
    blockHash: hash(1), blockNumber: "0x10", contractAddress: null, cumulativeGasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00", from: addresses[1], gasUsed: "0x5208",
    logs: [log(0), log(1)], logsBloom: `0x${"0".repeat(512)}`, status: "0x1", to: addresses[2], transactionHash: hash(2), transactionIndex: "0x0", type: "0x2",
  };
  const odd = ["0x", "0x0", "0x00", "0x01", "0X1", "0xAbC", `0x${"f".repeat(14)}`, `0x${"f".repeat(80)}`, "0x-1", "0x1.5", "0xzz", "-0x1", "1", "", " 0x1", "0x1 ", 'a"b', "\u0001", "0x\\1", "é", 0, 5, 1.5, -1, 1e300, null, true, false, [], ["0x1"], {}, { a: "0x1" }];
  const replies = [
    { method: "eth_getBlockByNumber", reply: () => block([transaction(0), transaction(1)]), read: (c: any) => c.getBlock({ blockNumber: 16n, includeTransactions: true }) },
    { method: "eth_getBlockByHash", reply: () => block([hash(2), hash(3)]), read: (c: any) => c.getBlock({ blockHash: hash(1) }) },
    { method: "eth_getTransactionByHash", reply: () => transaction(0), read: (c: any) => c.getTransaction({ hash: hash(2) }) },
    { method: "eth_getTransactionReceipt", reply: () => structuredClone(receipt), read: (c: any) => c.getTransactionReceipt({ hash: hash(2) }) },
    { method: "eth_getLogs", reply: () => [log(0), log(1), log(2)], read: (c: any) => c.getLogs({ fromBlock: 1n, toBlock: 2n }) },
    { method: "eth_getLogs", reply: () => [log(0), log(1), log(2)], read: (c: any) => c.getContractEvents({ abi: events, fromBlock: 1n, toBlock: 2n }) },
    { method: "eth_getLogs", reply: () => [log(0), log(1), log(2)], read: (c: any) => c.getLogs({ event: events[0], fromBlock: 1n, toBlock: 2n }) },
  ];
  // Every object or array in `value`, with the keys or indexes in it.
  const places = (value: any, out: [any, string | number][] = []) => {
    if (value === null || typeof value !== "object") return out;
    for (const key of Array.isArray(value) ? value.keys() : Object.keys(value)) {
      out.push([value, key]);
      places(value[key], out);
    }
    return out;
  };
  const differences = [];
  for (let seed = 0; seed < 2000; seed++) {
    const random = seededRandom(seed);
    const { method, reply, read } = replies[random(replies.length)];
    // Each chain's own formatters: OP Stack, Celo and ZKsync build these reads too.
    const chain = ([undefined, "base", "celo", "zksync"] as const)[random(4)];
    const result: any = reply();
    for (let changes = 1 + random(3); changes > 0; changes--) {
      const all = places(result);
      const [parent, key] = all[random(all.length)];
      const change = random(10);
      if (change === 0 && !Array.isArray(parent)) delete parent[key];
      else if (change === 1 && !Array.isArray(parent)) parent[`extra${seed}`] = odd[random(odd.length)];
      else parent[key] = structuredClone(odd[random(odd.length)]);
    }
    handler = (request) => ({ body: { jsonrpc: "2.0", id: request.id, result: request.method === method ? result : null } });
    await same(read, { chain }).catch((error) => differences.push(`${seed} ${chain} ${method}: ${JSON.stringify(result).slice(0, 2000)}\n${error.message.slice(0, 1500)}`));
  }
  handler = answering;
  expect(differences).toEqual([]);
});

test("getBlock, getTransaction and getTransactionReceipt on OP Stack chains, Celo and ZKsync parse no more JSON than on Ethereum", async () => {
  const hash: envio.Hex = `0x${"22".repeat(32)}`;
  const replies: Record<string, unknown> = {
    eth_getBlockByNumber: { hash, number: "0x5", timestamp: "0x6", transactions: [hash], baseFeePerGas: "0x1", stateRoot: hash },
    eth_getTransactionByHash: { hash, type: "0x7e", from: addresses[1], mint: "0x5", sourceHash: hash, isSystemTx: false, nonce: "0x1", value: "0x0" },
    eth_getTransactionReceipt: {
      transactionHash: hash, type: "0x7e", status: "0x1", logs: [{ address: addresses[1], logIndex: "0x0", transactionLogIndex: "0x0" }],
      l1Fee: "0x5", l1FeeScalar: "1.5", depositNonce: "0x3", l1BatchNumber: "0x9", l2ToL1Logs: [],
    },
  };
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: replies[r.method] } });
  const parsesPerAction = async (chain: envio.Chain) => {
    const client = envio.createPublicClient({ chain, transport: envio.http(url) });
    const counts = [];
    for (const run of [() => client.getBlock({ blockNumber: 5n }), () => client.getTransaction({ hash }), () => client.getTransactionReceipt({ hash })]) {
      await run();
      let parses = 0;
      JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parses++, parseJson(...args));
      try {
        await run();
      } finally {
        JSON.parse = parseJson;
      }
      counts.push(parses);
    }
    return counts;
  };
  expect({
    [mainnet.name]: await parsesPerAction(envioChains.mainnet),
    [base.name]: await parsesPerAction(envioChains.base),
    [envioChains.celo.name]: await parsesPerAction(envioChains.celo),
    [envioChains.zksync.name]: await parsesPerAction(envioChains.zksync),
    // The receipt's one parse is of `l2ToL1Logs`, a list in no index.
  }).toEqual({ [mainnet.name]: [0, 0, 1], [base.name]: [0, 0, 1], [envioChains.celo.name]: [0, 0, 1], [envioChains.zksync.name]: [0, 0, 1] });
  seen.length = 0;
});

test("getFilterChanges and getFilterLogs return what viem returns, event filters' logs built without JSON.parse", async () => {
  const events = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const log = (i: number, value: bigint) => ({
    address: token.toLowerCase(), blockHash: `0x${"11".repeat(32)}`, blockNumber: "0x10", logIndex: `0x${i.toString(16)}`, removed: false,
    topics: viem.encodeEventTopics({ abi: events, eventName: "Transfer", args: { from: addresses[1], to: addresses[i + 2] } }),
    data: viem.encodeAbiParameters([{ type: "uint256" }], [value]), transactionHash: `0x${"22".repeat(32)}`, transactionIndex: "0x0",
  });
  // Filter 0x1 has logs (one of them too short to decode strictly), 0x2 is a block filter, 0x3 is unknown to the node.
  const rpcLogs = [log(0, 5n), log(1, 7n), { ...log(2, 1n), data: "0x" }];
  const results: Record<string, unknown> = { "0x1": rpcLogs, "0x2": [`0x${"33".repeat(32)}`, `0x${"44".repeat(32)}`] };
  handler = (r) => {
    if (r.method === "eth_newFilter") return { body: { jsonrpc: "2.0", id: r.id, result: "0x1" } };
    if (r.method === "eth_newBlockFilter") return { body: { jsonrpc: "2.0", id: r.id, result: "0x2" } };
    const id = r.params?.[0];
    if (results[id] === undefined) return { body: { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "filter not found" } } };
    return { body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getFilterLogs" && id === "0x2" ? [] : results[id] } };
  };
  const unknown = (filter: any) => ({ ...filter, id: "0x3" });
  for (const read of ["getFilterChanges", "getFilterLogs"] as const) {
    for (const strict of [undefined, true, false]) {
      await same(async (c) => c[read]({ filter: await c.createContractEventFilter({ abi: events, address: token, strict }) }));
      await same(async (c) => c[read]({ filter: await c.createEventFilter({ event: events[0], strict }) }));
    }
    await same(async (c) => c[read]({ filter: await c.createEventFilter() }));
    await same(async (c) => c[read]({ filter: unknown(await c.createEventFilter({ event: events[0] })) }));
  }
  await same(async (c) => c.getFilterChanges({ filter: await c.createBlockFilter() }));
  const client = envio.createPublicClient({ chain: envioChains.mainnet, transport: envio.http(url) });
  const filter = await client.createContractEventFilter({ abi: events });
  await client.getFilterLogs({ filter });
  let parses = 0;
  JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parses++, parseJson(...args));
  try {
    await client.getFilterChanges({ filter });
    await client.getFilterLogs({ filter });
  } finally {
    JSON.parse = parseJson;
  }
  expect(parses).toBe(0);
  seen.length = 0;
});

test("viem's actions built on these reads take their native paths: multicall, watchContractEvent, waitForTransactionReceipt", async () => {
  handler = answering;
  const contracts = [addresses[1], addresses[2]].map((a) => ({ address: token, abi, functionName: "balanceOf", args: [a] }) as const);
  await same((c) => c.multicall({ contracts }));
  await same((c) => c.multicall({ contracts, allowFailure: false }));
  await same((c) => c.readContract({ ...contracts[0], account: undefined, stateOverride: undefined, blockOverrides: undefined }));
  // Calls that fail to encode, revert (`nothing` returns no data), or decode
  // nothing; small batches split into chunks; addresses given or missing.
  const mixed = [
    ...contracts,
    { address: token, abi, functionName: "nothing" },
    { address: token, abi, functionName: "missing" },
    { address: token, abi, functionName: "balanceOf", args: ["0x1234"] },
    { address: "0x123", abi, functionName: "name" },
    { address: addresses[3], abi, functionName: "pair", args: [7n] },
    { address: addresses[3], abi, functionName: "info" },
  ];
  for (const allowFailure of [undefined, true, false])
    for (const batchSize of [undefined, 0, 40, 100])
      await same((c) => c.multicall({ contracts: mixed, allowFailure, batchSize }));
  // Concurrent multicalls at one block share an aggregate3 call, up to the
  // batch size; at different blocks, or one that fails, they don't.
  const settledOf = (results: PromiseSettledResult<unknown>[]) =>
    results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`));
  for (const batchSize of [undefined, 40]) {
    await same((c) => Promise.all([c.multicall({ contracts, batchSize }), c.multicall({ contracts: mixed, batchSize }), c.multicall({ contracts, batchSize })]));
    await same((c) => Promise.all([c.multicall({ contracts, batchSize, blockNumber: 20_000_000n }), c.multicall({ contracts, batchSize })]));
    await same((c) =>
      Promise.allSettled([c.multicall({ contracts: mixed, batchSize, allowFailure: false }), c.multicall({ contracts, batchSize })]).then(settledOf),
    );
  }
  await same((c) => c.multicall({ contracts, multicallAddress: viemChains.zksync.contracts.multicall3.address }));
  await same((c) => c.multicall({ contracts, deployless: true }));
  await same((c) => c.multicall({ contracts, blockNumber: 16n, blockTag: undefined }));
  await same((c) => c.multicall({ contracts: [] }));
  await same((c) => c.multicall({ contracts }), { client: { chain: undefined } });
  await same((c) => c.multicall({ contracts }), { client: { batch: { multicall: { batchSize: 64 } } } });
  // Clients whose readContract is viem's: with an account, or a chain whose request formatter adds to a call.
  await same((c) => c.multicall({ contracts }), { client: { account: addresses[2] } });
  await same((c) => c.multicall({ contracts }), { chain: "optimism" });
  // The node fails each aggregate3 call: each result is that error, or it
  // is thrown.
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "execution aborted" } } });
  await same((c) => c.multicall({ contracts: mixed, batchSize: 40 }));
  await same((c) => c.multicall({ contracts, allowFailure: false, batchSize: 40 }));
  handler = answering;
  // Each request viem's code sends is parsed once; the native ones not at all.
  const parsesOf = async (run: () => Promise<unknown>) => {
    seen.length = 0;
    let parses = 0;
    JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parses++, parseJson(...args));
    try {
      await run();
    } finally {
      JSON.parse = parseJson;
    }
    const methods = seen.splice(0).flatMap(({ body }) => (Array.isArray(body) ? body : [body]).map((request: any) => request.method));
    return { parses, methods };
  };
  const client = envio.createPublicClient({ chain: envioChains.mainnet, transport: envio.http(url) });
  expect(await parsesOf(() => client.multicall({ contracts }))).toEqual({ parses: 0, methods: ["eth_call"] });

  const events = viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const rpcLog = {
    address: token.toLowerCase(), blockHash: `0x${"11".repeat(32)}`, blockNumber: "0x10", logIndex: "0x0", removed: false,
    topics: viem.encodeEventTopics({ abi: events, eventName: "Transfer", args: { from: addresses[1], to: addresses[2] } }),
    data: viem.encodeAbiParameters([{ type: "uint256" }], [5n]), transactionHash: `0x${"22".repeat(32)}`, transactionIndex: "0x0",
  };
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getFilterChanges" ? [rpcLog] : "0x1" } });
  const uninstalls = () => seen.filter(({ body }) => body.method === "eth_uninstallFilter").length;
  // The logs of one poll; unwatching uninstalls the filter after, which is
  // waited for so that its request lands here.
  const watched = async (lib: typeof viem | typeof envio, chain: viem.Chain) => {
    const before = uninstalls();
    const logs = await new Promise((resolve) => {
      const c = (lib as typeof viem).createPublicClient({ chain, transport: (lib as typeof viem).http(url) });
      const unwatch = c.watchContractEvent({ abi: events, address: token, poll: true, pollingInterval: 10, onLogs: (logs) => (unwatch(), resolve(logs)) });
    });
    while (uninstalls() === before) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return logs;
  };
  expect(await watched(envio as any, envioChains.mainnet as any)).toEqual(await watched(viem, mainnet));
  const watch = await parsesOf(() => watched(envio as any, envioChains.mainnet as any));
  expect(watch.methods).toContain("eth_getFilterChanges");
  expect(watch.parses).toBe(watch.methods.filter((method) => method !== "eth_getFilterChanges").length);

  // waitForTransactionReceipt reads the receipt through the native
  // getTransactionReceipt, which builds it without JSON.parse.
  const hash = `0x${"22".repeat(32)}` as const;
  const rpcReceipt = {
    transactionHash: hash, blockHash: hash, blockNumber: "0x10", status: "0x1", type: "0x2",
    logs: [{ address: addresses[3], blockHash: hash, blockNumber: "0x10", data: "0x", logIndex: "0x0", removed: false, topics: [hash], transactionHash: hash, transactionIndex: "0x0" }], from: addresses[1], to: addresses[2],
    gasUsed: "0x5208", cumulativeGasUsed: "0x5208", effectiveGasPrice: "0x1", transactionIndex: "0x0", contractAddress: null, logsBloom: `0x${"00".repeat(256)}`,
  };
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: r.method === "eth_getTransactionReceipt" ? rpcReceipt : r.method === "eth_blockNumber" ? "0x10" : null } });
  for (const confirmations of [undefined, 1]) await same((c) => c.waitForTransactionReceipt({ hash, confirmations, pollingInterval: 10 }), { sameRequests: false, sameCalls: true });
  const waiter = envio.createPublicClient({ chain: envioChains.mainnet, transport: envio.http(url) });
  expect(await parsesOf(() => waiter.waitForTransactionReceipt({ hash, pollingInterval: 10 }))).toEqual({ parses: 0, methods: ["eth_getTransactionReceipt"] });
});

test("getBalance, getCode, getStorageAt and getTransactionCount return what viem returns, sent from Rust", async () => {
  const results: Record<string, unknown> = {
    eth_getBalance: "0xde0b6b3a7640000",
    eth_getCode: "0x6080",
    eth_getStorageAt: `0x${"00".repeat(31)}2a`,
    eth_getTransactionCount: "0x1b",
  };
  const answer = (result: (method: string) => unknown): Handler => (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: result(r.method) } });
  const reads = (c: any, block: Record<string, unknown>) => [
    () => c.getBalance({ address: addresses[1], ...block }),
    () => c.getCode({ address: addresses[1], ...block }),
    () => c.getStorageAt({ address: addresses[1], slot: "0x0", ...block }),
    () => c.getTransactionCount({ address: addresses[1], ...block }),
  ];
  const blocks = [{}, { blockNumber: 16n }, { blockTag: "safe" }, { blockTag: null }, { blockNumber: 16n, blockTag: "earliest" }, { blockHash: `0x${"11".repeat(32)}` }, { requireCanonical: true }, { blockNumber: -1n }];
  for (const [handler_, odd] of [
    [answer((m) => results[m]), false],
    [answer((m) => (m === "eth_getCode" ? "0x" : "0x0")), false],
    [answer(() => null), true],
    [answer(() => "0xzz"), true],
  ] as const) {
    handler = handler_;
    // A reply viem's conversion throws on is viem's to read, with no second request.
    for (const block of blocks) for (let i = 0; i < 4; i++) await same((c) => reads(c, block)[i]());
  }
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: "header not found" } } });
  for (let i = 0; i < 4; i++) await same((c) => reads(c, {})[i](), {});
  handler = answering;
  // Through multicall3's getEthBalance, batched with readContracts, as viem's.
  const withReads = (c: any, block: Record<string, unknown>) =>
    Promise.allSettled([
      c.getBalance({ address: addresses[1], ...block }),
      c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[2]] }),
      c.getBalance({ address: addresses[3], ...block }),
    ]).then((results) => results.map((result) => (result.status === "fulfilled" ? result.value : `${result.reason.name}: ${result.reason.message}`)));
  for (const multicall of [true, { deployless: true }])
    for (const block of blocks) await same((c) => withReads(c, block), { client: { batch: { multicall } }, sameCalls: true });
  await same((c) => withReads(c, {}), { client: { batch: { multicall: true }, account: addresses[9] }, sameCalls: true });
  handler = answer((m) => results[m]);
  await same((c) => c.getBalance({ address: addresses[1] }), { client: { experimental_blockTag: "pending" } });
  // Node's fetch sends `connection: keep-alive`; the addon's client sends none.
  const sentBy = async (lib: typeof viem | typeof envio, chain: viem.Chain) => {
    const client = (lib as typeof viem).createPublicClient({ chain, transport: (lib as typeof viem).http(url) });
    seen.length = 0;
    for (const read of reads(client, {})) await read();
    return seen.splice(0).map(({ headers }) => headers.connection);
  };
  expect({ viem: await sentBy(viem, mainnet), envio: await sentBy(envio as any, envioChains.mainnet as any) }).toEqual({
    viem: Array(4).fill("keep-alive"),
    envio: Array(4).fill(undefined),
  });
});

test("getLogs builds its logs, topics included, without JSON.parse", async () => {
  const log = (logIndex: string) => ({
    address: addresses[1], blockHash: `0x${"11".repeat(32)}`, blockNumber: "0x5", data: "0x", logIndex, removed: false,
    topics: [`0x${"aa".repeat(32)}`, `0x${"bb".repeat(32)}`], transactionHash: `0x${"22".repeat(32)}`, transactionIndex: "0x0",
  });
  handler = (r) => ({ body: { jsonrpc: "2.0", id: r.id, result: [log("0x0"), log("0x1")] } });
  const client = envio.createPublicClient({ chain: envioChains.mainnet, transport: envio.http(url) });
  const read = () => client.getLogs({ fromBlock: 5n, toBlock: 5n });
  await read();
  let parses = 0;
  JSON.parse = (...args: Parameters<typeof JSON.parse>) => (parses++, parseJson(...args));
  try {
    await read();
  } finally {
    JSON.parse = parseJson;
  }
  expect(parses).toBe(0);
  seen.length = 0;
});

test("a scoped client reads as viem's scoped client does: its requests carry the scope's signal", async () => {
  handler = answering;
  const aborted = AbortSignal.abort(new Error("request cancelled"));
  const reads = (c: any) => [
    () => c.getBlock(),
    () => c.getLogs(),
    () => c.getContractEvents({ abi: viem.parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]) }),
    () => c.getBalance({ address: addresses[1] }),
    () => c.readContract({ address: token, abi, functionName: "balanceOf", args: [addresses[1]] }),
    () => c.multicall({ contracts: [{ address: token, abi, functionName: "balanceOf", args: [addresses[1]] }] }),
    () => c.call({ to: token, data: viem.encodeFunctionData({ abi, functionName: "balanceOf", args: [addresses[1]] }) }),
    () => c.getTransactionCount({ address: addresses[1] }),
    () => c.getCode({ address: addresses[1] }),
  ];
  for (let i = 0; i < reads(undefined).length; i++) {
    await same((c) => reads(c.scope({ signal: aborted }))[i]());
    await same((c) => reads(c.scope())[i]());
  }
  // Batched through multicall3, and with a read outside the scope.
  for (let i = 0; i < reads(undefined).length; i++) {
    const withOther = (c: any) => Promise.allSettled([reads(c.scope({ signal: aborted }))[i](), c.getBalance({ address: addresses[2] })]);
    await same(withOther, { client: { batch: { multicall: true } }, sameCalls: true });
    await same(withOther, { client: { batch: { multicall: true } }, transport: { batch: true }, sameCalls: true });
  }
});
