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

Envio starts handlers for many events early, so their rows and effects load together, and handles an event from its early run where nothing it read changed. To keep it fast:

- Read entities that don't depend on each other together: `await Promise.all([context.Token.get(a), context.Pool.get(b)])`.
- Derive ids from the event (`${chainId}_${address}`) or from fields of an entity read before. A random id, or one from a variable outside the handler, can't be loaded early: every event waits for storage.
- Don't use `context.isPreload`. Where any file in `src` names it, no early run is kept, whichever handler it is of.

## Database Indexes

Add `@index` to schema fields for faster queries. See `indexer-schema` for full syntax (single-field, composite, DESC direction).

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
