// viem's `http` transport with its requests sent by the addon's HTTP client
// (packages/viem/src/rpc.rs) instead of `fetch`. viem's own transport does
// everything else, retries, batching, timeouts and errors, so it behaves as
// viem's; only the request itself leaves the JS thread, which is where
// `fetch` spends ~300µs of CPU per call.

import * as viem from "viem";
import { native } from "./native.js";

const defaultMaxResponseBodySize = 10_485_760;

// Requests in flight by id: [resolve, reject, signal, onAbort].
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
  const request = inFlight.get(id);
  if (request === undefined) return;
  inFlight.delete(id);
  const [resolve, reject, signal, onAbort, maxResponseBodySize, fallback] = request;
  if (status === 2) return resolve(body.length > 1 ? body : body[0]);
  if (status === 3) return resolve(fallback());
  signal?.removeEventListener("abort", onAbort);
  if (status === 0) reject(new TypeError("fetch failed", { cause: new Error(body) }));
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
    native.rpcInit(deliver);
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
    inFlight.set(id, [resolve, reject, signal, onAbort, maxResponseBodySize]);
  });
};

export function http(url, config = {}) {
  // A caller's own fetch or response hook expects the real `fetch`.
  if (config.fetchFn !== undefined || config.onFetchResponse !== undefined) return viem.http(url, config);
  const { maxResponseBodySize = defaultMaxResponseBodySize } = config;
  return withNativeCalls(config, viem.http(url, { ...config, maxResponseBodySize: false, fetchFn: nativeFetch(maxResponseBodySize) }));
}

// --- calls answered in Rust ------------------------------------------------
//
// A transport from `http` above carries, under this key, what the addon
// needs to send `eth_call` itself: then `createPublicClient`'s `readContract`
// sends the call from Rust, which parses the reply and decodes the result,
// so JS sees only the decoded value. Any failure (an HTTP or RPC error, a
// revert, a result that doesn't decode) makes the call again through viem,
// which then returns or throws exactly as it would have.
export const nativeCalls = Symbol("envio/viem native calls");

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

const withNativeCalls = (config, makeTransport) => (params) => {
  const transport = makeTransport(params);
  const { fetchOptions, methods, onFetchRequest, raw, batch } = config;
  const plainFetchOptions = fetchOptions === undefined || Object.keys(fetchOptions).every((key) => key === "headers");
  if (onFetchRequest === undefined && methods === undefined && !raw && plainFetchOptions) {
    const { batchSize = 1000, wait = 0 } = typeof batch === "object" ? batch : {};
    transport.value = {
      ...transport.value,
      [nativeCalls]: {
        url: urlWithoutCredentials(transport.value.url),
        headers: requestHeaders(transport.value.url, fetchOptions),
        timeout: transport.config.timeout,
        batchSize: batch ? batchSize : 0,
        wait,
        endpoint: undefined,
        scheduled: false,
      },
    };
  }
  return transport;
};

const start = () => {
  if (!started) {
    native.rpcInit(deliver);
    started = true;
  }
};

// Resolves to the decoded result, or to `fallback()`'s.
export const sendCall = (calls, to, data, block, plan, fallback) => {
  start();
  calls.endpoint ??= native.rpcEndpoint(calls.url, calls.headers, calls.timeout ?? 0, calls.batchSize);
  const id = native.rpcCall(calls.endpoint, to, data, block, plan);
  if (id === undefined) return fallback();
  if (!calls.scheduled) {
    calls.scheduled = true;
    const flush = () => {
      calls.scheduled = false;
      native.rpcFlush(calls.endpoint);
    };
    if (calls.batchSize > 0) setTimeout(flush, calls.wait);
    else queueMicrotask(flush);
  }
  return new Promise((resolve, reject) => {
    inFlight.set(id, [resolve, reject, undefined, undefined, undefined, fallback]);
  });
};
