---
name: indexer-performance
description: >-
  Use when optimizing indexer speed or tuning sync performance. HyperSync,
  batch size, WebSocket realtime config, and what makes handlers slow.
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

## Handlers

Envio runs a handler once per event where it can, and starts it early and concurrently where it waits on effects or storage. To keep it fast:

- Don't read `context.isPreload` unless the handler needs it: every event then runs twice.
- Read entities that don't depend on each other together: `await Promise.all([context.Token.get(a), context.Pool.get(b)])`.
- Derive ids from the event (`${chainId}_${address}`) or from fields of an entity read before. Envio learns such ids and loads the rows ahead of the handlers.

## Database Indexes

Add `@index` to schema fields for faster queries. See `indexer-schema` for full syntax (single-field, composite, DESC direction).

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
