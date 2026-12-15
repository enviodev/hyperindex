---
name: indexer-traces
description: >-
  Use when needing call trace data from transactions. HyperSync supports trace
  queries at the data layer. No handler-level trace API currently. Access
  traces via HyperSync client directly.
metadata:
  managed-by: envio
---

# Trace Indexing

## Current Status

HyperSync supports full trace queries at the data layer, but the Envio Indexer does not yet expose a handler-level trace API (like `onTrace`).

## HyperSync Trace Support

HyperSync can query traces with filtering by:
- `from` / `to`: sender/recipient addresses
- `address`: contract address
- `callType`: call, delegatecall, staticcall
- `type`: call, create, suicide, reward
- `sighash`: function signatures

Available trace fields: `From`, `To`, `CallType`, `Gas`, `Input`, `Value`, `GasUsed`, `Output`, `Subtraces`, `TraceAddress`, `TransactionHash`, `BlockNumber`, `Error`, and more.

## Workaround

For trace-dependent indexing, use the Effect API to fetch trace data from an RPC endpoint:

```ts
import { createEffect, S } from "envio";

const getTraces = createEffect(
  {
    name: "getTraces",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.schema({ blockNumber: S.number }),
    output: S.unknown,
    cache: true,
    rateLimit: false,
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => {
    // One RPC per chain: crossChain: false gives each chain its own cache.
    const res = await fetch(rpcUrlFor(context.chain.id), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "trace_block",
        params: [`0x${input.blockNumber.toString(16)}`],
        id: 1,
      }),
    });
    // Throw on a failed request so it is retried instead of cached as undefined.
    if (!res.ok) throw new Error(`trace_block: HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(`trace_block: ${json.error.message}`);
    return json.result;
  }
);
```

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
