---
name: indexer-external-reads
description: >-
  Use when a handler reads external data: RPC calls, fetch requests, or any
  external I/O.
  Effect API with createEffect, S schema validation, context.effect(), preload
  optimization (handlers can run more than once), mode, timeout, retry, cache and rateLimit
  options, returning a failure, migrating an effect without mode. To send a
  webhook or a message after indexing, see indexer-durable-delivery.
metadata:
  managed-by: envio
---

# Reading external data (Effect API)

Envio starts handlers for many events early to find out what they need, and discards a run that waited for a row or an effect, or read what an earlier event then changed. So a handler can run many times per event, and only its last run counts. All external reads (fetch, RPC, APIs) MUST go through `createEffect` + `context.effect()`, whose result the later runs reuse, and sends through a delivery effect (`indexer-durable-delivery`). A plain `fetch` happens once per run: ten times or more per event where the id of a row depends on what earlier events change.

## Define and call

```ts
import { S, createEffect, indexer } from "envio";

const getOwner = createEffect(
  {
    name: "getOwner",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: { tokenId: S.bigint },
    output: S.nullable(S.string),
    cache: true,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => {
    const res = await fetch(`https://api.example.com/owner/${input.tokenId}`);
    if (res.status === 404) {
      context.cache = false;
      return null; // no owner: an answer, not an error
    }
    if (!res.ok) throw new Error(`Owner API: HTTP ${res.status}`); // may pass: retried
    return res.json();
  }
);

indexer.onEvent(
  { contract: "Token", event: "Transfer" },
  async ({ event, context }) => {
    const owner = await context.effect(getOwner, { tokenId: event.params.tokenId });
  }
);
```

## Failures, retry and timeout

In the first run for an event a call makes one attempt. If it fails, Envio discards that run, and the handler's next run calls the effect again.

In that run a failed attempt (a throw, a rejection, or `timeout` passing) is retried with `retry.backoff` until an attempt returns, and indexing waits for it. A function that keeps throwing blocks indexing, with a warning at most once a minute naming the effect, the input and the error.

- `timeout` limits one attempt. A timed-out attempt's later result is ignored, but the function itself is not stopped.
- `retry.backoff`: after the n-th failure the wait is `min(initial × factor^(n−1), max)`. Every attempt takes a `rateLimit` slot.
- Durations: `{ milliseconds, seconds, minutes, hours, days }`, at least one unit, each a whole number; several add up (`{ minutes: 1, seconds: 30 }` is 90 seconds). At most 1 day. A `Temporal.Duration` works too.
- `context.cache` starts from the effect's `cache` on every attempt.
- `createTestIndexer` ignores `retry`: a failure in the handler's run rejects `process()` with the function's error.

## Returning a failure

Throw for a failure that may pass (network error, rate limit, server error): it is retried. For one that will not pass for this input (a revert, "not found", bad data), catch it and return it through `output`, so the handler gets the value and decides:

```ts
// No answer is all the handler needs to know.
output: S.nullable(S.string),
// in the function:  context.cache = false; return null;

// The handler needs the reason.
output: S.union([
  { status: "ok" as const, symbol: S.string },
  { status: "failed" as const, reason: S.string },
]),
// in the function:  context.cache = false;
//                   return { status: "failed" as const, reason: "not an ERC-20 contract" };
```

A returned failure is an output like any other, so `cache: true` stores it and the function is never called again for that input. Set `context.cache = false` before returning a failure, unless it is certain to stay the same.

Never `try/catch` around `context.effect(...)` in a handler: branch on the returned value. In an event's first run the error you would catch is Envio's own, and `context` stops working after it.

## Migrating an effect without `mode`

`createEffect` without `mode` is deprecated, and the indexer names such effects in a warning at start. To migrate each:

1. Add `mode: "readWithSpeculativeInput"`, `crossChain`, `timeout` and `retry` as in the example above.
2. A throw is now retried without end and blocks indexing. Keep throwing for a failure that may pass; catch one that will not pass and return it through `output` (see "Returning a failure"), with `context.cache = false` unless it should be stored.
3. Remove `try/catch` around `context.effect(...)` in handlers and branch on the returned value. The call no longer throws there.

## Sending a message after the data is saved

For a webhook or a message to a queue or a chat that must go out once the data is saved, use `mode: "durableDeliveryAfterCommit"`: see the `indexer-durable-delivery` skill.

## Pass minimum input

`input` carries only what varies per call. Bake static config (URLs, tokens, channel IDs, env vars) into the effect body. Build payloads/strings inside the effect.

```ts
// ❌ input: { url, chatId, text }: config and pre-built strings leak into the call site
// ✅ input: { usd, blockNumber }: only the values that vary per call
```

Dedup is keyed by hash of `input`; leaner inputs dedupe better, validate faster, and let one effect serve many call sites.

## Schema (`S`)

`S.string`, `S.number`, `S.bigint`, `S.boolean`, `S.schema({ ... })`, `S.array(...)`, `S.union([..., null])`, `S.optional(...)`.
Full ref: https://raw.githubusercontent.com/DZakh/sury/refs/tags/v9.3.0/docs/js-usage.md

## RPC pattern (viem)

`envio` doesn't ship viem: add `viem` to the project's own `package.json` dependencies before importing it.

Always pass `{ batch: true }` to the transport. Runs started early call effects for many events concurrently, and batching collapses them into a few JSON-RPC requests instead of one request per read.

```ts
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  http,
} from "viem";

const client = createPublicClient({
  transport: http(process.env.ENVIO_RPC_URL, { batch: true }),
});

const getTokenMetadata = createEffect(
  {
    name: "getTokenMetadata",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.nullable(S.schema({ name: S.string, symbol: S.string, decimals: S.number })),
    cache: true,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input: address, context }) => {
    const args = { address: address as `0x${string}`, abi: ERC20_ABI };
    try {
      const [name, symbol, decimals] = await Promise.all([
        client.readContract({ ...args, functionName: "name" }),
        client.readContract({ ...args, functionName: "symbol" }),
        client.readContract({ ...args, functionName: "decimals" }),
      ]);
      return { name, symbol, decimals: Number(decimals) };
    } catch (error) {
      // A revert, or an address with no contract code, won't pass for this
      // address: return it. Anything else (network, rate limit) is thrown
      // and retried.
      const notAToken =
        error instanceof BaseError &&
        error.walk(
          (cause) =>
            cause instanceof ContractFunctionRevertedError ||
            cause instanceof ContractFunctionZeroDataError
        );
      if (notAToken) {
        context.cache = false;
        return null;
      }
      throw error;
    }
  }
);
```

## Options

| Option | Type | |
|---|---|---|
| `name` | `string` | required; at most 32 characters |
| `mode` | `"readWithSpeculativeInput" \| "durableDeliveryAfterCommit"` | required; a read, or a delivery (see `indexer-durable-delivery`) |
| `crossChain` | `boolean` | required; `false` for a delivery |
| `ordering` | `"unordered"` | required for a delivery; not for a read |
| `input` | `S.Schema` | required |
| `output` | `S.Schema` | required for a read; not allowed for a delivery |
| `cache` | `boolean` | `false`; not allowed for a delivery |
| `rateLimit` | `false \| { calls, per }` | required |
| `timeout` | duration | required |
| `retry` | `{ backoff: { initial, factor, max }, giveUpAfter }` | required; cannot be `false`. `giveUpAfter`: `"neverSoUnhandledErrorsBlockIndexing"` for a read; `"never"` or a duration (at most 1 day) for a delivery |

## crossChain (per-chain caching)

`crossChain` decides whether an input is cached and rate-limited once globally or once per chain. Every effect with a `mode` states it. Default to `false`.

- **`crossChain: false` (default):** a separate cache and rate-limit budget per chain, and `context.chain.id` is available in the effect. Use it for any on-chain read or per-chain RPC: pick the client by `context.chain.id` instead of passing the chain in the input. Each chain's cache stays independent, so adding or removing a chain never touches another chain's results.
- **`crossChain: true`:** one shared cache. Use it only when the result cannot depend on the chain, such as an off-chain API keyed by a symbol, and the saved calls matter.

```ts
// Result depends on the chain -> crossChain: false, read context.chain.id
const getBalance = createEffect(
  {
    name: "getBalance",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.bigint,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input: account, context }) => rpcFor(context.chain.id).getBalance(account)
);
```

A cross-chain effect can only call other cross-chain effects (it has no single chain to resolve a chain-scoped call against); a chain-scoped effect can call either. Changing an effect's `crossChain` or `name` starts a fresh cache.

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
