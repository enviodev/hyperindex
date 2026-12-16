// viem's `http` transport with its requests sent by the addon's HTTP client
// (packages/viem/src/rpc.rs) instead of `fetch`. viem's own transport does
// everything else, retries, batching, timeouts and errors, so it behaves as
// viem's; only the request itself leaves the JS thread, which is where
// `fetch` spends ~300µs of CPU per call.

import { getCACertificates } from "node:tls";
import * as viem from "./vendor/js/index.js";
import { native } from "./native.js";
import { IndexedReply, shapes } from "./format.js";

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

const deliver = (id, status, contentType, body, headers, statusText) => {
  // Shapes the addon numbered, for the indexed replies that follow.
  if (status === 7) return void shapes.push(...contentType);
  const request = inFlight.get(id);
  if (request === undefined) return;
  inFlight.delete(id);
  const [resolve, reject, signal, onAbort, maxResponseBodySize, fallback, rpcBody, rpcUrl, viaFetch] = request;
  if (status === 2) return resolve(body.length > 1 ? body : body[0]);
  if (status === 3) return resolve(fallback());
  if (status === 4) return resolve(JSON.parse(body));
  if (status === 6) return resolve(new IndexedReply(body, headers));
  // What viem's http transport throws for a JSON-RPC error reply; for an
  // action's own request (no `rpcUrl`), viem's action is made with the
  // error to replay.
  if (status === 5)
    return rpcUrl === undefined
      ? resolve(fallback(JSON.parse(body)))
      : reject(new viem.RpcRequestError({ body: rpcBody, error: JSON.parse(body), url: rpcUrl }));
  signal?.removeEventListener("abort", onAbort);
  // No connection: nothing was sent, so `fetch` may make the request instead.
  if (status === 8 && viaFetch !== undefined) return resolve(viaFetch());
  if (status === 0 || status === 8) reject(new TypeError("fetch failed", { cause: new Error(body) }));
  else if (status === 1)
    reject(new viem.ResponseBodyTooLargeError({ maxSize: maxResponseBodySize, size: Number(body) }));
  else {
    const responseHeaders = headers === undefined ? new SuccessHeaders(contentType) : new Headers(pairsOf(headers));
    resolve(new NativeResponse(status, statusText ?? "", responseHeaders, body));
  }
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

export function http(url, config = {}) {
  // A caller's own fetch or response hook expects the real `fetch`, and so do
  // Node's proxy and certificate settings.
  if (config.fetchFn !== undefined || config.onFetchResponse !== undefined || fetchHasNetworkSettings()) {
    return viem.http(url, config);
  }
  const { maxResponseBodySize = defaultMaxResponseBodySize } = config;
  return withNativeCalls(config, viem.http(url, { ...config, maxResponseBodySize: false, fetchFn: nativeFetch(maxResponseBodySize) }));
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

const withNativeCalls = (config, makeTransport) => (params) => {
  const transport = makeTransport(params);
  const { fetchOptions, methods, onFetchRequest, raw, batch } = config;
  const plainFetchOptions = fetchOptions === undefined || Object.keys(fetchOptions).every((key) => key === "headers");
  if (onFetchRequest === undefined && methods === undefined && !raw && plainFetchOptions) {
    const { batchSize = 1000, wait = 0 } = typeof batch === "object" ? batch : {};
    const calls = {
      url: transport.value.url,
      fetchOptions,
      timeout: transport.config.timeout,
      batchSize: batch ? batchSize : 0,
      wait,
      maxResponseBodySize: config.maxResponseBodySize ?? defaultMaxResponseBodySize,
      endpoint: undefined,
      scheduled: false,
    };
    // viem retries and deduplicates around this request, as around its own.
    const viemRequest = transport.config.request;
    const request = (args, options) => {
      const { method, params } = args;
      if (options?.signal !== undefined) {
        // The first attempt of a request an action already made natively
        // fails with its error, as the native request below would have.
        const error = replaying.get(options.signal);
        if (error === undefined) return viemRequest(args, options);
        replaying.delete(options.signal);
        return Promise.reject(new viem.RpcRequestError({ body: { method, params }, error, url: transport.value.url }));
      }
      if (!readMethods.has(method)) return viemRequest(args, options);
      const fallback = () => viemRequest(args, options);
      let json;
      try {
        json = params === undefined ? undefined : viem.stringify(params);
      } catch {
        return fallback();
      }
      start();
      calls.endpoint ??= endpointOf(calls);
      const id = native.rpcRequest(calls.endpoint, method, json, Indexing.none);
      if (id === undefined) return fallback();
      return queued(calls, id, fallback, 0, false, { method, params }, transport.value.url);
    };
    nativeCallsByRequest.set(request, calls);
    return viem.createTransport({ ...transport.config, request }, transport.value);
  }
  return transport;
};

// Schedules the endpoint's flush, as viem schedules its batches: after
// `delay` ms where some batch waits, else in a microtask; then waits for
// request `id`.
const queued = (calls, id, fallback, delay, waits, rpcBody, rpcUrl) => {
  if (!calls.scheduled) {
    calls.scheduled = true;
    const flush = () => {
      calls.scheduled = false;
      native.rpcFlush(calls.endpoint);
    };
    if (waits || calls.batchSize > 0) setTimeout(flush, delay + (calls.batchSize > 0 ? calls.wait : 0));
    else queueMicrotask(flush);
  }
  return new Promise((resolve, reject) => {
    inFlight.set(id, [resolve, reject, undefined, undefined, undefined, fallback, rpcBody, rpcUrl]);
  });
};

// A signal that never aborts: requests made with it skip the native path,
// so a call that failed natively is made by viem alone.
export const viemOnly = new AbortController().signal;

// Signals, each for one request whose JSON-RPC error the addon already
// received: the transport fails its first attempt with that error, so
// viem's request maps it and decides on retries as for its own.
const replaying = new WeakMap();

// The addon's client for `calls`, made on its first request.
const endpointOf = (calls) =>
  native.rpcEndpoint(urlWithoutCredentials(calls.url), requestHeaders(calls.url, calls.fetchOptions), calls.timeout ?? 0, calls.batchSize, calls.maxResponseBodySize === false ? -1 : calls.maxResponseBodySize);

const start = () => {
  if (!started) {
    native.rpcInit(deliver, getCACertificates("default"));
    started = true;
  }
};

// Resolves to the decoded result, or to `fallback()`'s. `multicall` is the
// multicall3 contract to batch the call through, or undefined, with viem's
// `batch.multicall` options.
export const sendCall = (calls, to, data, block, plan, fallback, multicall, multicallOptions) => {
  start();
  calls.endpoint ??= endpointOf(calls);
  const { batchSize = 1024, wait = 0 } = typeof multicallOptions === "object" ? multicallOptions : {};
  const id = native.rpcCall(calls.endpoint, to, data, block, plan, multicall, batchSize);
  if (id === undefined) return fallback();
  // viem waits for the multicall batch, then for the JSON-RPC batch.
  return queued(calls, id, fallback, multicall !== undefined ? wait : 0, multicall !== undefined);
};

// How the addon indexes a request's result: not at all (the result comes as
// JSON text), its values, or its values and the checksummed address of each
// address topic of its logs, which only an action that decodes events reads.
export const Indexing = { none: 0, values: 1, valuesAndTopicAddresses: 2 };

// Sends `method` from Rust for an action that formats its result itself:
// resolves to an `IndexedReply`, to the parsed result where the addon could
// not index it, or, on any failure, to `fallback(signal)`'s, which makes the
// action through viem with `signal` on its requests (for a JSON-RPC error,
// one that replays it). `onReply` turns a reply into the action's result,
// and any error it throws is also viem's to make again. `indexing` is one of
// `Indexing`'s indexed kinds.
export const sendIndexed = (calls, method, params, onReply, fallback, indexing = Indexing.values) => {
  let json;
  try {
    json = viem.stringify(params);
  } catch {
    return fallback(viemOnly);
  }
  start();
  calls.endpoint ??= endpointOf(calls);
  const id = native.rpcRequest(calls.endpoint, method, json, indexing);
  if (id === undefined) return fallback(viemOnly);
  let fellBack = false;
  const viaViem = (error) => {
    fellBack = true;
    if (error === undefined) return fallback(viemOnly);
    const signal = new AbortController().signal;
    replaying.set(signal, error);
    return fallback(signal);
  };
  return queued(calls, id, viaViem, 0, false).then((reply) => {
    if (fellBack) return reply;
    try {
      return onReply(reply);
    } catch (error) {
      if (error instanceof NotFound) throw error.error;
      return fallback(viemOnly);
    }
  });
};

// What `onReply` throws for an action whose result is missing: viem throws
// `error` too, so the action throws it without asking viem again.
export class NotFound {
  constructor(error) {
    this.error = error;
  }
}
