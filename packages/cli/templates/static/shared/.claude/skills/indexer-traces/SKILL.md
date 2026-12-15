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

// One RPC with trace_block per chain, e.g. RPC_URL_1 for Ethereum.
const rpcUrlFor = (chainId: number): string => {
  const url = process.env[`RPC_URL_${chainId}`];
  if (!url) throw new Error(`Set RPC_URL_${chainId} to an RPC with trace_block`);
  return url;
};

// One entry of a trace_block result (Parity/OpenEthereum format). Quantities
// such as gas and value are hex strings. Fields that only some trace types
// carry are optional, and reward traces have no transaction.
const traceSchema = S.schema({
  type: S.string, // "call" | "create" | "suicide" | "reward"
  action: S.schema({
    callType: S.optional(S.string),
    from: S.optional(S.string),
    to: S.optional(S.string),
    gas: S.optional(S.string),
    input: S.optional(S.string),
    value: S.optional(S.string),
    init: S.optional(S.string), // create
    creationMethod: S.optional(S.string), // create
    address: S.optional(S.string), // suicide
    refundAddress: S.optional(S.string), // suicide
    balance: S.optional(S.string), // suicide
    author: S.optional(S.string), // reward
    rewardType: S.optional(S.string), // reward
  }),
  result: S.optional(
    S.nullable(
      S.schema({
        gasUsed: S.string,
        output: S.optional(S.string),
        address: S.optional(S.string), // create
        code: S.optional(S.string), // create
      })
    )
  ),
  error: S.optional(S.string),
  subtraces: S.number,
  traceAddress: S.array(S.number),
  blockNumber: S.number,
  transactionHash: S.optional(S.nullable(S.string)),
  transactionPosition: S.optional(S.nullable(S.number)),
});

const getTraces = createEffect(
  {
    name: "getTraces",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.schema({ blockNumber: S.number }),
    output: S.array(traceSchema),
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
