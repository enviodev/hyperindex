---
name: indexer-performance
description: >-
  Use when optimizing indexer speed or tuning sync performance. HyperSync,
  batch size, WebSocket realtime config, preload optimization, and running on
  Bun.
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

## Database Indexes

Add `@index` to schema fields for faster queries. See `indexer-schema` for full syntax (single-field, composite, DESC direction).

## Running on Bun

The indexer runs on Bun as well as Node.js. Pass `--bun`, or the `envio` bin runs on Node.js through its shebang:

```bash
bun --bun run dev      # or: bun --bun run start
```

Handlers load the same way: TypeScript, extensionless and `.js`-spelled imports, JSON imports, legacy decorators, and the project's `bignumber.js` resolving to envio's `BigDecimal`. Whether it's faster depends on the handlers: compare a sync of the same block range on both before switching. Tests run on Node.js through vitest either way.

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
