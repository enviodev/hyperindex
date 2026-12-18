// viem's `http` transport with its requests sent by the addon's HTTP client
// (packages/viem/src/rpc.rs) instead of `fetch`. A port of viem's transport,
// over viem's RPC client and batch scheduler, does everything else, retries,
// batching, timeouts and errors, so it behaves as viem's; only the request itself leaves the JS thread, which is where
// `fetch` spends ~300µs of CPU per call.

import { getCACertificates } from "node:tls";
import { pipeline, Readable, Transform } from "node:stream";
import zlib from "node:zlib";
import * as viem from "./vendor/js/index.js";
import { getHttpRpcClient } from "./vendor/js/utils.js";
import { createBatchScheduler, idCache, uid } from "./vendor/js/internal/transport.js";
import { native } from "./native.js";
import { IndexedReply, shapes } from "./format.js";
import { decodeFunctionData } from "./index.js";

const defaultMaxResponseBodySize = 10_485_760;

// Requests in flight by id: [resolve, reject, signal, onAbort,
// maxResponseBodySize, fallback, rpcBody, rpcUrl, viaFetch].
const inFlight = new Map();

// The headers of a 2xx response: viem reads only its content type, and
// building a `Headers` costs more than the request's own JS work.
class SuccessHeaders {
  constructor(contentType) {
    this.contentType = contentType;
  }
  get(name) {
    return name.toLowerCase() === "content-type" ? (this.contentType ?? null) : null;
  }
  has(name) {
    return this.get(name) !== null;
  }
  forEach(callback, thisArg) {
    if (this.contentType !== undefined) callback.call(thisArg, this.contentType, "content-type", this);
  }
}

// What viem reads of a `fetch` response.
class NativeResponse {
  constructor(status, statusText, headers, text) {
    this.status = status;
    this.statusText = statusText;
    this.headers = headers;
    this.ok = status >= 200 && status <= 299;
    this.body = null;
    this.bodyUsed = false;
    this.text_ = text;
  }
  text() {
    return Promise.resolve(this.text_);
  }
  json() {
    return Promise.resolve(JSON.parse(this.text_));
  }
}

const deliver = (id, status, contentType, body, headers, statusText, contentEncoding) => {
  // Shapes the addon numbered, for the indexed replies that follow.
  if (status === 7) return void shapes.push(...contentType);
  const request = inFlight.get(id);
  if (request === undefined) return;
  inFlight.delete(id);
  // What throws here fails its request: thrown out of the addon's call, it
  // would end the process.
  try {
    settle(request, status, contentType, body, headers, statusText, contentEncoding);
  } catch (error) {
    request[1](error);
  }
};

const settle = (request, status, contentType, body, headers, statusText, contentEncoding) => {
  const [resolve, reject, signal, onAbort, maxResponseBodySize, fallback, rpcBody, rpcUrl, viaFetch] = request;
  if (status === 2) return resolve(body.length > 1 ? body : body[0]);
  // A call's reply that only viem reads (a result that didn't decode, an
  // error in a batch), as JSON text (`body`): viem's request reads it as its
  // reply.
  // A call's part of an aggregate3 result that failed or didn't decode, as
  // JSON text: viem's multicall of that call reads it as its part.
  if (status === 3)
    return resolve(typeof body !== "string" ? fallback() : body.startsWith('{"success"') ? fallback(sharedParts(), body) : fallback(sharedReply(body)));
  if (status === 4) return resolve(JSON.parse(body));
  if (status === 6) return resolve(new IndexedReply(body, headers));
  // What viem's http transport throws for a JSON-RPC error reply; for an
  // action's own request (no `rpcUrl`), viem's action is made with the
  // error to replay.
  if (status === 5)
    return rpcUrl === undefined
      ? resolve(fallback({ error: JSON.parse(body) }))
      : reject(new viem.RpcRequestError({ body: rpcBody, error: JSON.parse(body), url: rpcUrl }));
  // A request the addon sent that got what only viem reads (an HTTP error, a
  // reply that isn't JSON-RPC, a timeout): viem's request reads it as its
  // first attempt's response, then retries as it would have.
  if (fallback !== undefined)
    return resolve(fallback(sharedAnswer(status, contentType, body, headers, statusText, maxResponseBodySize, contentEncoding)));
  signal?.removeEventListener("abort", onAbort);
  // No connection: nothing was sent, so `fetch` may make the request instead.
  if (status === 8 && viaFetch !== undefined) return resolve(viaFetch());
  if (status === 0 || status === 8) reject(new TypeError("fetch failed", { cause: new Error(body) }));
  else if (status === 10) reject(new TypeError("terminated", { cause: new Error(body) }));
  else if (status === 1)
    reject(new viem.ResponseBodyTooLargeError({ maxSize: maxResponseBodySize, size: Number(body) }));
  else if (contentEncoding !== undefined) resolve(decodedResponse(status, statusText ?? "", new Headers(pairsOf(headers)), body, contentEncoding));
  else {
    const responseHeaders = headers === undefined ? new SuccessHeaders(contentType) : new Headers(pairsOf(headers));
    resolve(new NativeResponse(status, statusText ?? "", responseHeaders, body));
  }
};

// What the addon's `fetch` gives viem for `deliver`'s status 0 or 8 (no
// response), 10 (a connection lost after the headers), 1 (too large), 9 (no
// response in time) or an HTTP response: a function that resolves to the
// response, or rejects as `fetch` and viem's read of the body would.
const responseOf = (status, contentType, body, headers, statusText, maxResponseBodySize, contentEncoding) => {
  if (status === 0 || status === 8) return () => Promise.reject(new TypeError("fetch failed", { cause: new Error(body) }));
  if (status === 10) return () => Promise.reject(new TypeError("terminated", { cause: new Error(body) }));
  if (status === 1) return () => Promise.reject(new viem.ResponseBodyTooLargeError({ maxSize: maxResponseBodySize, size: Number(body) }));
  if (status === 9)
    return (url, init) => {
      const { jsonrpc, id, ...request } = JSON.parse(init.body);
      return Promise.reject(new viem.TimeoutError({ body: request, url }));
    };
  if (contentEncoding !== undefined) return () => decodedResponse(status, statusText ?? "", new Headers(pairsOf(headers)), body, contentEncoding);
  const responseHeaders = headers === undefined ? new SuccessHeaders(contentType) : new Headers(pairsOf(headers));
  return () => Promise.resolve(new NativeResponse(status, statusText ?? "", responseHeaders, body));
};

// The response Node's fetch makes of `bytes` that came with
// `contentEncoding`: undici's `onHeaders` (Node's fetch), whose decoders
// the addon's client has no match for where a stream is cut short, trails
// bytes or lists more than one coding.
const decodedResponse = (status, statusText, headers, bytes, contentEncoding) => {
  const codings = contentEncoding.toLowerCase().split(",");
  if (codings.length > 5)
    return Promise.reject(
      new TypeError("fetch failed", { cause: new Error(`too many content-encodings in response: ${codings.length}, maximum allowed is 5`) }),
    );
  // Undone last to first; a coding it doesn't know leaves the body as it is.
  let decoders = [];
  for (let i = codings.length - 1; i >= 0; --i) {
    const coding = codings[i].trim();
    const lenient = { flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
    if (coding === "x-gzip" || coding === "gzip") decoders.push(zlib.createGunzip(lenient));
    else if (coding === "deflate") decoders.push(new InflateStream(lenient));
    else if (coding === "br")
      decoders.push(
        zlib.createBrotliDecompress({ flush: zlib.constants.BROTLI_OPERATION_FLUSH, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH }),
      );
    else if (coding === "zstd" && fetchUndoesZstd)
      decoders.push(zlib.createZstdDecompress({ flush: zlib.constants.ZSTD_e_continue, finishFlush: zlib.constants.ZSTD_e_end }));
    else {
      decoders = [];
      break;
    }
  }
  const source = Readable.from([Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)]);
  const decoded = decoders.length === 0 ? source : pipeline(source, ...decoders, () => {});
  const iterator = decoded[Symbol.asyncIterator]();
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      } catch (error) {
        // As Node's fetch: a body that fails once the response came.
        controller.error(new TypeError("terminated", { cause: error }));
      }
    },
  });
  return Promise.resolve(new Response(body, { status, statusText, headers }));
};

// Node's fetch undoes zstd from undici 7.11 on (Node 24), where zlib has
// it; Node 22's undici 6 leaves it as an unknown coding.
const [undiciMajor, undiciMinor] = (process.versions.undici ?? "0.0").split(".").map(Number);
const fetchUndoesZstd = typeof zlib.createZstdDecompress === "function" && (undiciMajor > 7 || (undiciMajor === 7 && undiciMinor >= 11));

// undici's `createInflate`: a zlib stream where the first byte says so,
// else raw deflate.
class InflateStream extends Transform {
  constructor(options) {
    super();
    this.options = options;
  }
  _transform(chunk, encoding, callback) {
    if (this.inflate === undefined) {
      if (chunk.length === 0) return callback();
      this.inflate = (chunk[0] & 0x0f) === 0x08 ? zlib.createInflate(this.options) : zlib.createInflateRaw(this.options);
      this.inflate.on("data", this.push.bind(this));
      this.inflate.on("end", () => this.push(null));
      this.inflate.on("error", (error) => this.destroy(error));
    }
    this.inflate.write(chunk, encoding, callback);
  }
  _final(callback) {
    if (this.inflate !== undefined) {
      this.inflate.end();
      this.inflate = null;
    }
    callback();
  }
}

// The calls of one batch request that failed each get its response, in one
// `deliver` pass: they share one answer, so viem's calls made with it batch
// together again, as viem's own would have, and get it once.
let answersOfPass;
const passAnswer = (key, response) => {
  if (answersOfPass === undefined) {
    answersOfPass = new Map();
    queueMicrotask(() => (answersOfPass = undefined));
  }
  let answer = answersOfPass.get(key);
  if (answer === undefined) {
    answer = { response: response() };
    answersOfPass.set(key, answer);
  }
  return answer;
};
const sharedAnswer = (status, contentType, body, headers, statusText, maxResponseBodySize, contentEncoding) =>
  passAnswer(`${status} ${headers} ${contentEncoding} ${body}`, () =>
    responseOf(status, contentType, body, headers, statusText, maxResponseBodySize, contentEncoding),
  );
const sharedReply = (reply) => passAnswer(`reply ${reply}`, () => replyResponse(reply));

// The aggregate3 parts of the calls that failed in one `deliver` pass, by
// block, target and calldata: viem's multicalls of those calls are answered
// from them.
const sharedParts = () => {
  const answer = passAnswer("parts", () => undefined);
  if (answer.parts === undefined) {
    answer.parts = new Map();
    answer.response = partsResponse(answer.parts);
  }
  return answer;
};
const partKey = (block, target, callData) => `${block} ${target.toLowerCase()} ${callData}`;

// A 200 response to viem's aggregate3 call (or batch of them) with `parts`;
// a request they don't answer goes to `fetch`.
const partsResponse = (parts) =>
  answering(({ id, method, params }) => {
    if (method !== "eth_call") return undefined;
    const [{ data }, block] = params;
    let calls;
    try {
      calls = decodeFunctionData({ abi: viem.multicall3Abi, data }).args[0];
    } catch {
      return undefined;
    }
    const result = calls.map(({ target, callData }) => parts.get(partKey(block, target, callData)));
    if (result.includes(undefined)) return undefined;
    const encoded = viem.encodeFunctionResult({ abi: viem.multicall3Abi, functionName: "aggregate3", result });
    return `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":"${encoded}"}`;
  });

// A 200 response with `reply` (`result` and `error` as JSON text, `{}`
// when it has neither) to the request, or to each request of a batch.
const replyResponse = (reply) => {
  const fields = reply === "{}" ? "}" : `,${reply.slice(1)}`;
  const respond = answering(({ id }) => `{"jsonrpc":"2.0","id":${JSON.stringify(id)}${fields}`);
  // viem's http client fails a reply with neither as invalid.
  if (reply !== "{}") respond.reply = reply;
  return respond;
};

// A `fetch` that answers each JSON-RPC request with `replyTo(request)`'s
// reply text, in a 200 response; where that is undefined, `fetch` sends
// them. `replyTo` stays on it, for a body whose requests other answers
// answer too.
const answering = (replyTo) => {
  const respond = (url, init) => respondWith(JSON.parse(init.body), [replyTo]) ?? fetch(url, init);
  respond.replyTo = replyTo;
  return respond;
};

// A 200 response to `request` (one or a batch) with, for each, the reply of
// the first of `replyTos` that has one; undefined where one has none.
const respondWith = (request, replyTos) => {
  const replies = [];
  for (const one of Array.isArray(request) ? request : [request]) {
    let reply;
    for (const replyTo of replyTos) if ((reply = replyTo(one)) !== undefined) break;
    if (reply === undefined) return undefined;
    replies.push(reply);
  }
  const body = Array.isArray(request) ? `[${replies.join(",")}]` : replies[0];
  return Promise.resolve(new NativeResponse(200, "", new SuccessHeaders("application/json"), body));
};

const pairsOf = (flat) => {
  const pairs = [];
  for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
  return pairs;
};

let started = false;

// A `fetch` for viem's JSON-RPC client: a POST with a string body and plain
// headers, which is what viem sends. Anything else goes to `fetch`.
const nativeFetch = (maxResponseBodySize) => (url, init) => {
  const { body, headers, method = "POST", signal } = init ?? {};
  if (method !== "POST" || typeof body !== "string" || typeof url !== "string" || (headers != null && (typeof headers !== "object" || headers instanceof Headers || Array.isArray(headers))))
    return fetch(url, init);
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (!started) {
    native.rpcInit(deliver, getCACertificates("default"));
    started = true;
  }
  const flat = [];
  if (headers != null) for (const name in headers) flat.push(name, String(headers[name]));
  return new Promise((resolve, reject) => {
    const id = native.rpcSend(url, flat, body, maxResponseBodySize === false ? -1 : maxResponseBodySize);
    if (id === undefined) return resolve(fetch(url, init));
    let onAbort;
    if (signal != null) {
      onAbort = () => {
        inFlight.delete(id);
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    inFlight.set(id, [resolve, reject, signal, onAbort, maxResponseBodySize, undefined, undefined, undefined, () => fetch(url, init)]);
  });
};

// Node flags that change how `fetch` connects other than through the
// certificate authorities, which the addon's client takes from Node.
const NETWORK_FLAG = /^--(openssl-config|openssl-shared-config|tls-)/;

/**
 * Whether Node's `fetch` has network settings the addon's client does not
 * follow: a proxy (NODE_USE_ENV_PROXY and --use-env-proxy install a global
 * dispatcher, as a caller's own undici `setGlobalDispatcher` does), no
 * certificate checks, or OpenSSL and TLS version settings.
 */
// Node reads its flags, from the command line and NODE_OPTIONS, once at
// startup; `_` in a flag's name reads as `-`.
const networkFlags = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? "").split(/\s+/)].some((flag) =>
  NETWORK_FLAG.test(flag.replaceAll("_", "-")),
);

const fetchHasNetworkSettings = () => {
  if (networkFlags || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return true;
  // Unset until the first `fetch`, which sets Node's default `Agent`.
  const dispatcher = globalThis[Symbol.for("undici.globalDispatcher.1")];
  return dispatcher !== undefined && dispatcher.constructor?.name !== "Agent";
};

// viem's http transport (clients/transports/http.ts), the transport
// envio/viem's is built on: viem's own RPC client, batch scheduler and
// request ids under it.
let signalId = 0;
const signalIds = new WeakMap();
const getSignalId = (signal) => {
  if (!signal) return "default";
  const id = signalIds.get(signal);
  if (id !== undefined) return id;
  const nextId = signalId++;
  signalIds.set(signal, nextId);
  return nextId;
};

const httpTransport = (url, config = {}) => {
  const { batch, fetchFn, fetchOptions, key = "http", maxResponseBodySize, methods, name = "HTTP JSON-RPC", onFetchRequest, onFetchResponse, retryDelay, raw } =
    config;
  const batchId = uid();
  return ({ chain, retryCount: retryCount_, timeout: timeout_ }) => {
    const { batchSize = 1000, wait = 0 } = typeof batch === "object" ? batch : {};
    const retryCount = config.retryCount ?? retryCount_;
    const timeout = timeout_ ?? config.timeout ?? 10_000;
    const url_ = url || chain?.rpcUrls.default.http[0];
    if (!url_) throw new viem.UrlRequiredError();
    const rpcClient = getHttpRpcClient(url_, {
      fetchFn,
      fetchOptions,
      maxResponseBodySize,
      onRequest: onFetchRequest,
      onResponse: onFetchResponse,
      timeout,
    });
    return viem.createTransport(
      {
        key,
        methods,
        name,
        async request({ method, params }, options) {
          const body = { method, params };
          const fetchOptions = options?.signal ? { signal: options.signal } : undefined;
          const { schedule } = createBatchScheduler({
            id: `${batchId}.${url_}.${getSignalId(options?.signal)}`,
            wait,
            shouldSplitBatch: (size) => size > batchSize,
            fn: async (requests) => {
              const body = requests.map((request) => ({ ...request, id: idCache.take() }));
              const replies = await rpcClient.request({ body, fetchOptions });
              const byId = new Map(body.map(({ id }) => [String(id), undefined]));
              const unattributed = [];
              for (const reply of replies) {
                const id = String(reply.id);
                if (byId.has(id)) byId.set(id, reply);
                else unattributed.push(reply);
              }
              return body.map(
                ({ id }) =>
                  byId.get(String(id)) ??
                  unattributed.shift() ?? { jsonrpc: "2.0", id, error: { code: -32603, message: "Missing response for request." } },
              );
            },
          });
          const fn = async (body) => (batch ? schedule(body) : [await rpcClient.request({ body, fetchOptions })]);
          const [{ error, result }] = await fn(body).catch((err) => {
            if (raw && err instanceof viem.RpcRequestError) return [{ error: err.cause, result: undefined }];
            throw err;
          });
          if (raw) return { error, result };
          if (error) throw new viem.RpcRequestError({ body, error, url: url_ });
          return result;
        },
        retryCount,
        retryDelay,
        timeout,
        type: "http",
      },
      { fetchOptions, url: url_ },
    );
  };
};

export function http(url, config = {}) {
  // A caller's own fetch or response hook expects the real `fetch`, and so do
  // Node's proxy and certificate settings.
  if (config.fetchFn !== undefined || config.onFetchResponse !== undefined || fetchHasNetworkSettings()) {
    return httpTransport(url, config);
  }
  const { maxResponseBodySize = defaultMaxResponseBodySize } = config;
  return withNativeCalls(config, httpTransport(url, { ...config, maxResponseBodySize: false, fetchFn: nativeFetch(maxResponseBodySize) }));
}

// --- calls answered in Rust ------------------------------------------------
//
// A transport from `http` above has, in `nativeCallsByRequest` below, what the addon
// needs to send `eth_call` itself: then `createPublicClient`'s `readContract`
// sends the call from Rust, which parses the reply and decodes the result,
// so JS sees only the decoded value. Any failure (an HTTP or RPC error, a
// revert, a result that doesn't decode) makes the call again through viem,
// which then returns or throws exactly as it would have.
// What the addon needs, by the transport's `request` function: the one value
// of the transport that a client keeps as it is (`client.transport.request`),
// so nothing of envio/viem's is on the client or its transport.
const nativeCallsByRequest = new WeakMap();
export const nativeCallsOf = (transport) => nativeCallsByRequest.get(transport?.request);

// viem's request headers: Basic credentials from the URL, the JSON content
// type, then `fetchOptions.headers`.
const requestHeaders = (url, fetchOptions) => {
  const headers = {};
  try {
    const parsed = new URL(url);
    if (parsed.username)
      headers.authorization = `Basic ${btoa(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)}`;
  } catch {}
  headers["content-type"] = "application/json";
  new Headers(fetchOptions?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  const flat = [];
  for (const name in headers) flat.push(name, headers[name]);
  return flat;
};

const urlWithoutCredentials = (url) => {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
};

// JSON-RPC methods that read: sent from Rust, and sent again through viem
// on any failure. A method that writes (eth_sendRawTransaction, ...) always
// goes through viem, which sends it once.
const readMethods = new Set([
  "eth_blockNumber", "eth_call", "eth_chainId", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance",
  "eth_getBlockByHash", "eth_getBlockByNumber", "eth_getBlockReceipts", "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber", "eth_getCode", "eth_getLogs", "eth_getProof", "eth_getStorageAt",
  "eth_getTransactionByBlockHashAndIndex", "eth_getTransactionByBlockNumberAndIndex", "eth_getTransactionByHash",
  "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas", "eth_blobBaseFee", "net_version",
  "web3_clientVersion", "debug_traceTransaction", "debug_traceCall", "debug_traceBlockByNumber", "debug_traceBlockByHash",
  "trace_transaction", "trace_block", "trace_filter", "trace_call", "trace_replayTransaction", "trace_replayBlockTransactions",
]);

// The responses the addon already got for the requests viem's `replayed`
// transport (below) is making, by request: its `fetch` answers with the
// response of a request in its body. Found by the body, not by async
// context: with a JSON-RPC batch, viem's fetch runs in its batch timer,
// which carries no context under fake timers and that of the first replay
// under real ones.
const replayedResponses = new Map();
const replayKey = (method, params) => viem.stringify([method, params ?? null]);
const replayFetch = (url, init) => {
  let request;
  try {
    request = JSON.parse(init.body);
  } catch {
    return fetch(url, init);
  }
  // The answers of the requests in the body: one batch can hold requests
  // of several, which viem made again in its batch's wait.
  const responses = new Set();
  for (const { method, params } of Array.isArray(request) ? request : [request])
    for (const response of replayedResponses.get(replayKey(method, params)) ?? []) responses.add(response);
  if (responses.size === 0) return fetch(url, init);
  const replyTos = [...responses].map((response) => response.replyTo);
  if (responses.size > 1 && replyTos.every((replyTo) => replyTo !== undefined)) {
    const response = respondWith(request, replyTos);
    if (response !== undefined) return response;
  }
  return [...responses][0](url, init);
};

// The requests the addon sent that failed in this pass of `deliver`, each
// with what viem's request made again for it looks like, and those requests
// made again so far. They start together once the pass's actions have made
// them all, in the order the addon sent the requests: viem batches them
// again in the order they start, and its actions get to them each after
// its own number of awaits. A call viem batches through multicall3 gets
// there in a timer that its scheduler set by then, so they start in a timer
// set after it: viem's first attempts failed together, and so its retries
// of them are made together.
let failedOfPass;
let replaysOfPass;
const noteFailed = (failed) => {
  if (failedOfPass === undefined) {
    failedOfPass = [];
    replaysOfPass = [];
    setImmediate(() => setTimeout(startReplays, 0));
  }
  failedOfPass.push(failed);
};
const startReplays = () => {
  const replays = replaysOfPass.sort((a, b) => (a.order === b.order ? 0 : a.order < b.order ? -1 : 1));
  failedOfPass = replaysOfPass = undefined;
  // viem's retries are made in the order the failures reach it, and a
  // reply answered without viem's fetch fails sooner than a response it
  // reads: only a pass of replies alone skips that fetch.
  const direct = replays.every((replay) => replay.response.reply !== undefined);
  for (const replay of replays) replay.start(direct);
};
// The id of the failed request that viem's request `args` makes again; last
// where none matches (an aggregate3 call viem's multicall makes of parts).
const failedIdOf = (args) => {
  let json;
  for (const failed of failedOfPass) {
    if (failed.method !== args.method) continue;
    if (failed.to === undefined) {
      json ??= args.params === undefined ? undefined : viem.stringify(args.params);
      if (json === failed.json) return failed.id;
      continue;
    }
    const [call, block] = Array.isArray(args.params) ? args.params : [];
    if (call?.data === failed.data && call?.to?.toLowerCase() === failed.to.toLowerCase() && block === failed.block) return failed.id;
  }
  return Infinity;
};

// The transports one `http()` makes share, by URL and timeout, their
// batches, as viem's share theirs (viem's `fallback` makes its transports
// again for each request), and so the addon's endpoint that keeps them.
const withNativeCalls = (config, makeTransport) => {
  const sharedByUrl = new Map();
  return (params) => withNativeCallsOf(config, makeTransport(params), params, sharedByUrl);
};

const withNativeCallsOf = (config, transport, params, sharedByUrl) => {
  const { fetchOptions, methods, onFetchRequest, raw, batch } = config;
  const plainFetchOptions = fetchOptions === undefined || Object.keys(fetchOptions).every((key) => key === "headers");
  if (onFetchRequest === undefined && methods === undefined && !raw && plainFetchOptions) {
    const { batchSize = 1000, wait = 0 } = typeof batch === "object" ? batch : {};
    const key = `${transport.value.url} ${transport.config.timeout}`;
    let shared = sharedByUrl.get(key);
    if (shared === undefined) {
      // viem's request with the response the addon got. Its batch waits no
      // more: the request already did, and the requests of one answer are
      // made together.
      const replayBatch = batch && { ...(typeof batch === "object" ? batch : {}), wait: 0 };
      shared = {
        calls: {
          url: transport.value.url,
          fetchOptions,
          timeout: transport.config.timeout,
          batchSize: batch ? batchSize : 0,
          wait,
          maxResponseBodySize: config.maxResponseBodySize ?? defaultMaxResponseBodySize,
          endpoint: undefined,
          // The timers of its batches, by batch (-1: the JSON-RPC batch).
          timers: undefined,
          flushing: false,
        },
        replayTransport: httpTransport(transport.value.url, { ...config, batch: replayBatch, fetchFn: replayFetch }),
      };
      sharedByUrl.set(key, shared);
    }
    const { calls } = shared;
    // viem retries and deduplicates around this request, as around its own.
    const viemRequest = transport.config.request;
    const replayed = shared.replayTransport(params).config.request;
    // `id`: the failed request's, where known.
    // A reply the addon already read: what viem's http transport makes of
    // it, without its fetch. Its hooks and `raw` see the fetch, so with
    // them viem makes it.
    const answersReply = !raw && onFetchRequest === undefined && config.onFetchResponse === undefined;
    const replay = (args, options, response, id) => {
      const start = (direct) => {
        if (direct && answersReply) {
          const { error, result } = JSON.parse(response.reply);
          if (error) throw new viem.RpcRequestError({ body: { method: args.method, params: args.params }, error, url: transport.value.url });
          return result;
        }
        const key = replayKey(args.method, args.params);
        const responses = replayedResponses.get(key) ?? [];
        responses.push(response);
        replayedResponses.set(key, responses);
        const done = () => {
          responses.splice(responses.indexOf(response), 1);
          if (responses.length === 0 && replayedResponses.get(key) === responses) replayedResponses.delete(key);
        };
        const replying = replayed(args, options);
        replying.then(done, done);
        return replying;
      };
      // A promise as deep either way: viem's retries of these requests are
      // made in the order their failures reach it.
      const started = new Promise((resolve) =>
        failedOfPass === undefined
          ? resolve(response.reply !== undefined)
          : replaysOfPass.push({ order: id ?? failedIdOf(args), response, start: resolve }),
      );
      return started.then(start);
    };
    const request = (args, options) => {
      const { method, params } = args;
      if (options?.signal !== undefined) {
        const answer = replaying.get(options.signal);
        if (answer === undefined) {
          // The app's own signal, which only viem's fetch takes, or one
          // that keeps a request off the native path: viem sends it, as it
          // would without one (viem batches requests by their signal).
          return viemRequest(args, options.signal === viemOnly ? undefined : options);
        }
        // The first attempt of a request an action already made natively
        // fails as the native request did, batched with the requests of
        // that answer; viem's retries are sent as its others, below.
        if (firstAttempt(answer, args)) {
          // Adopted by a promise, as the replay of a request this
          // transport sent is by its `queued` promise: viem's retries are
          // made in the order the failures reach them.
          if (answer.response !== undefined) return new Promise((resolve) => resolve(replay(args, options, answer.response)));
          return Promise.reject(new viem.RpcRequestError({ body: { method, params }, error: answer.error, url: transport.value.url }));
        }
        options = undefined;
      }
      if (!readMethods.has(method)) return viemRequest(args, options);
      // With its answer's signal, as an action's call that shares the
      // answer: viem batches requests by signal, so the requests of one
      // answer, and only they, go out together again.
      const fallback = (answer) => {
        if (answer === undefined || !firstAttempt(answer, args)) return viemRequest(args, options);
        noteFailed({ id, method, json });
        return replay(args, { ...options, signal: requestOptionsOf(answer).signal }, answer.response, id);
      };
      let json;
      try {
        json = params === undefined ? undefined : viem.stringify(params);
      } catch {
        return fallback();
      }
      start();
      calls.endpoint ??= endpointOf(calls);
      const id = scheduled(calls, native.rpcRequest(calls.endpoint, method, json, Indexing.none));
      if (id === undefined) return fallback();
      return queued(calls, id, fallback, { method, params }, transport.value.url);
    };
    nativeCallsByRequest.set(request, calls);
    return viem.createTransport({ ...transport.config, request }, transport.value);
  }
  return transport;
};

// The id of a call the addon queued (`undefined` where it didn't), after
// doing what the addon asks in the bits above it: (re)start the JSON-RPC
// batch's timer (1) or a multicall batch's (2, with its id from bit 3), or
// send what is ready, in a microtask (4). The timers are viem's
// schedulers': `setTimeout` with their `wait`, so they fire in the order
// viem's would.
const TWO_32 = 4294967296;
const scheduled = (calls, packed, multicallWait = 0) => {
  if (packed === undefined || packed < TWO_32) return packed;
  const flags = Math.floor(packed / TWO_32);
  scheduleTimers(calls, flags, multicallWait);
  if (flags & 4 && !calls.flushing) {
    calls.flushing = true;
    queueMicrotask(() => {
      calls.flushing = false;
      native.rpcFlush(calls.endpoint);
    });
  }
  return packed - flags * TWO_32;
};
const scheduleTimers = (calls, flags, multicallWait) => {
  if (flags & 1) startTimer(calls, -1, calls.wait);
  if (flags & 2) startTimer(calls, flags >>> 3, multicallWait);
};
const startTimer = (calls, batch, wait) => {
  calls.timers ??= new Map();
  clearTimeout(calls.timers.get(batch));
  calls.timers.set(
    batch,
    setTimeout(() => {
      calls.timers.delete(batch);
      scheduleTimers(calls, native.rpcFire(calls.endpoint, batch), 0);
    }, wait),
  );
};

// Waits for request `id`'s answer.
const queued = (calls, id, fallback, rpcBody, rpcUrl) =>
  new Promise((resolve, reject) => {
    inFlight.set(id, [resolve, reject, undefined, undefined, calls.maxResponseBodySize, fallback, rpcBody, rpcUrl]);
  });

// A signal that never aborts: requests made with it skip the native path,
// so a call that failed natively is made by viem alone.
export const viemOnly = new AbortController().signal;

// Signals, each for one request the addon already made: its answer, a
// JSON-RPC error (`{ error }`) or what `responseOf` gives (`{ response }`).
// The transport fails its first attempt as that answer, so viem's request
// maps it and decides on retries as for its own.
const replaying = new WeakMap();

// The request options of viem's calls that answer with `answer`: one
// object, as viem batches calls by their options.
const requestOptionsOf = (answer) => {
  if (answer === undefined) return { signal: viemOnly };
  if (answer.requestOptions === undefined) {
    answer.requestOptions = { signal: new AbortController().signal };
    replaying.set(answer.requestOptions.signal, answer);
  }
  return answer.requestOptions;
};

// Whether viem's request options carry an answer the addon got: those of
// a call it already made.
export const answered = (requestOptions) => requestOptions?.signal !== undefined && replaying.has(requestOptions.signal);

// Whether viem's request `args` with `answer` is its first attempt, which
// answers with it; viem's retries are sent. viem retries with the same
// `args` object, and each call it makes has its own: two identical calls
// that share an answer are each a first attempt.
const firstAttempt = (answer, args) => {
  answer.answered ??= new WeakSet();
  if (answer.answered.has(args)) return false;
  answer.answered.add(args);
  return true;
};

// The addon's client for `calls`, made on its first request.
// The addon's endpoint of `calls`, dropped once `calls` is collected: its
// transports are gone, and with them every timer of its batches.
const endpoints = new FinalizationRegistry((endpoint) => native.rpcEndpointDrop(endpoint));
const endpointOf = (calls) => {
  const endpoint = native.rpcEndpoint(
    urlWithoutCredentials(calls.url),
    requestHeaders(calls.url, calls.fetchOptions),
    calls.timeout ?? 0,
    calls.batchSize,
    calls.maxResponseBodySize === false ? -1 : calls.maxResponseBodySize,
  );
  endpoints.register(calls, endpoint);
  return endpoint;
};

const start = () => {
  if (!started) {
    native.rpcInit(deliver, getCACertificates("default"));
    started = true;
  }
};

// Resolves to the decoded result, or to `fallback(requestOptions)`'s, which
// makes the call through viem with those request options (ones that replay
// what the addon got, if anything). `multicall` is the
// multicall3 contract to batch the call through, or undefined, with viem's
// `batch.multicall` options; `client`'s calls batch apart from those of
// other clients on the same transport, as viem's do.
export const sendCall = (client, calls, to, data, block, plan, fallback, multicall, multicallOptions) => {
  start();
  calls.endpoint ??= endpointOf(calls);
  const { batchSize = 1024, wait = 0 } = typeof multicallOptions === "object" ? multicallOptions : {};
  const id = scheduled(calls, native.rpcCall(calls.endpoint, to, data, block, plan, multicall, batchSize, client.uid), wait);
  if (id === undefined) return fallback({ signal: viemOnly });
  const retry = (answer, part) => {
    if (part !== undefined) answer.parts.set(partKey(block, to, data), JSON.parse(part));
    noteFailed({ id, method: "eth_call", to, data, block });
    return fallback(requestOptionsOf(answer));
  };
  return queued(calls, id, retry);
};

// How the addon indexes a request's result: not at all (the result comes as
// JSON text), its values, or its values and the checksummed address of each
// address topic of its logs, which only an action that decodes events reads.
export const Indexing = { none: 0, values: 1, valuesAndTopicAddresses: 2 };

// Sends `method` from Rust for an action that formats its result itself:
// resolves to an `IndexedReply`, to the parsed result where the addon could
// not index it, or, on any failure, to `fallback(signal)`'s, which makes the
// action through viem with `signal` on its requests (for a JSON-RPC error,
// one that replays it). `onReply` turns a reply into the action's result;
// where it throws, viem's action reads the same reply. `indexing` is one of
// `Indexing`'s indexed kinds; `dedupe`, viem's option of that name for the
// action's request.
export const sendIndexed = (calls, method, params, onReply, fallback, indexing = Indexing.values, dedupe = false) => {
  let json;
  try {
    json = viem.stringify(params);
  } catch {
    return fallback(viemOnly);
  }
  // As viem's request with `dedupe`: identical requests in flight share one.
  const key = dedupe ? `${indexing} ${method} ${json}` : undefined;
  let reply = key === undefined ? undefined : calls.requestsInFlight?.get(key);
  if (reply === undefined) {
    start();
    calls.endpoint ??= endpointOf(calls);
    const id = scheduled(calls, native.rpcRequest(calls.endpoint, method, json, indexing));
    if (id === undefined) return fallback(viemOnly);
    reply = queued(calls, id, (answer) => {
      noteFailed({ id, method, json });
      return new Unanswered(answer);
    });
    if (key !== undefined) {
      calls.requestsInFlight ??= new Map();
      calls.requestsInFlight.set(key, reply);
      const settled = () => calls.requestsInFlight.delete(key);
      reply.then(settled, settled);
    }
  }
  return reply.then((reply) => {
    if (reply instanceof Unanswered) return fallback(requestOptionsOf(reply.answer).signal);
    try {
      return onReply(reply);
    } catch (error) {
      if (error instanceof NotFound) throw error.error;
      // viem's request reads the same reply, and throws as viem would.
      const result = reply instanceof IndexedReply ? reply.parse() : reply;
      return fallback(requestOptionsOf(sharedReply(`{"result":${JSON.stringify(result)}}`)).signal);
    }
  });
};

// What a request the addon sent got where it has no reply to read: the
// answer, if any, that viem's request reads instead.
class Unanswered {
  constructor(answer) {
    this.answer = answer;
  }
}

// What `onReply` throws for an action whose result is missing: viem throws
// `error` too, so the action throws it without asking viem again.
export class NotFound {
  constructor(error) {
    this.error = error;
  }
}
