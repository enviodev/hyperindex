---
name: indexer-performance
description: >-
  Use when optimizing indexer speed or tuning sync performance. HyperSync,
  batch size, WebSocket realtime config, and preload optimization.
metadata:
  managed-by: envio
---

# Performance Tuning

## HyperSync (Default, Fastest)

HyperSync is the default data source for supported chains. Up to 2000x faster than RPC. No configuration needed: automatic for supported networks.

## Batch Size

```yaml
full_batch_size: 5000  # Target events per batch (default: 5000)
```

Reduce if handlers make many slow Effect API calls that can't be batched.

## WebSocket for Realtime Indexing

Add `ws:` for lower-latency new block detection via `eth_subscribe("newHeads")`:

```yaml
rpc:
  - url: ${ENVIO_RPC_ENDPOINT}
    ws: ${ENVIO_WS_ENDPOINT}
    for: realtime
```

## Hashing, Addresses and ABI Decoding in Handlers

`envio/viem` is viem with native (Rust) versions of its hot functions, same results and errors: `keccak256`, `getAddress`, `isAddress`, `checksumAddress`, `getContractAddress`, `namehash`, `labelhash`, `hashMessage`, `hashTypedData`, `decodeEventLog`, `parseEventLogs`, `decodeAbiParameters`, `decodeFunctionData`, `decodeFunctionResult`, `encodeAbiParameters`, `encodeFunctionData`, `encodeEventTopics`, `toEventSelector`, `toFunctionSelector`, `recoverAddress`, `recoverMessageAddress`, `verifyMessage` and more; `envio/viem/accounts` signs about 12x faster (`privateKeyToAccount`, `signMessage`, `signTransaction`, `signTypedData`). Swap the import:

```ts
import { decodeEventLog, getAddress, keccak256 } from "envio/viem"; // was "viem"
```

Pass the same `abi` / `types` object on every call (define it once at module level, don't mutate it): it is compiled on first use into lookup tables kept with that object. A client from `envio/viem`'s `createPublicClient` and `http` sends its reads from Rust, decodes `readContract` results and `getLogs`/`getContractEvents`/`getFilterChanges`/`getFilterLogs` logs natively, and builds `getBlock`, `getTransaction` and `getTransactionReceipt` results from the reply without `JSON.parse`; viem's actions built on these (`multicall`, `watchContractEvent`, `waitForTransactionReceipt`) use them too: 5-9x the calls per second of viem's client (about 40x less main-thread time per unbatched `readContract`). See `indexer-external-calls`.

## Database Indexes

Add `@index` to schema fields for faster queries. See `indexer-schema` for full syntax (single-field, composite, DESC direction).

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
