---
name: indexer-configuration
description: >-
  Use when writing or editing config.yaml. Chain/contract structure, addresses,
  start_block, event selection, field_selection, custom event names, env vars,
  address_format, bytes_type, strict_hex_type, schema/output paths, YAML validation, and
  deprecated options.
metadata:
  managed-by: envio
---

# Config Reference (config.yaml)

## Structure Overview

```yaml
name: my-indexer
description: Optional description
schema: schema.graphql         # custom path (default: schema.graphql)
address_format: checksum       # checksum (default) | lowercase
bytes_type: hex                # hex (default) | uint8array, see bytes_type
strict_hex_type: true          # false (default) | true, see strict_hex_type

contracts:
  - name: MyContract                 # capitalized in handlers: `factory` is `Factory` there
    abi_file_path: ./abis/MyContract.json
    handler: ./src/EventHandlers.ts  # optional, auto-discovered from src/handlers/
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)

chains:
  - id: 1
    start_block: 0
    contracts:
      - name: MyContract
        address: "0x1234..."
```

Uses `chains` (not `networks`) and `max_reorg_depth` (not `confirmed_block_threshold`). Fuel has no `max_reorg_depth`: a Fuel chain never reorgs.

## Contract Addresses

```yaml
# Single address
- name: Token
  address: "0x1234..."

# Multiple addresses
- name: Token
  address:
    - "0xaaa..."
    - "0xbbb..."

# No address: wildcard indexing (all contracts matching ABI)
- name: Token
  # address omitted: indexes all matching events chain-wide

# Factory-registered: see indexer-factory skill
```

For proxied contracts, use the **proxy address** (where events emit), not the implementation.

## start_block

```yaml
chains:
  - id: 1
    start_block: 0            # 0 = HyperSync auto-detects first event block
    contracts:
      - name: Token
        address: "0x1234..."
        start_block: 18000000  # per-contract override (takes precedence)
```

`start_block: 0` with HyperSync skips empty blocks automatically.

## Custom Event Names

When two events share the same name (different signatures), disambiguate:

```yaml
events:
  - event: Transfer(address indexed from, address indexed to, uint256 value)
    name: TransferERC20
  - event: Transfer(address indexed from, address indexed to, uint256 indexed tokenId)
    name: TransferERC721
```

## field_selection

Selects transaction/block fields for every handler of an event, at the root
level (sibling to `contracts` and `chains`), or under an event entry. Prefer the
handler's `fields` option, which lists them next to the code that reads them:

```yaml
field_selection:
  transaction_fields: [hash, from]
  block_fields: [timestamp]
```

See the `indexer-transactions` skill for `fields` and the full field lists.

## bytes_type

How the `Bytes` scalar in schema.graphql reaches handlers and storage:

- `hex` (default): `0x`-prefixed hex strings, stored as text.
- `uint8array`: `Uint8Array` values in handlers, stored as raw bytes (`BYTEA` in
  Postgres, `String` in ClickHouse). Halves the storage of addresses and hashes.

```yaml
bytes_type: uint8array
```

Available on EVM and Fuel. SVM always uses `Uint8Array` and has no option.
Changing it changes the column types, so resync from scratch.

## strict_hex_type

Makes the `Hex` type from `envio` mean `` `0x${string}` `` instead of `string`,
so a plain `string` is rejected where a hex value is expected. `Hex` types bytes
params (including `where` filters and test `simulate` params), block and
transaction hashes, and `Bytes` fields. `StrictHex` is always `` `0x${string}` ``.

```yaml
strict_hex_type: true
```

Off by default; `envio init` turns it on for new projects. Available on EVM and
Fuel. Types only, so no resync is needed.

## Solana RPC fallback

A Solana chain syncs from HyperSync. Add `rpc` for the indexer to switch to when
HyperSync stalls or fails:

```yaml
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
    rpc: ${ENVIO_SOLANA_RPC_URL}  # or a list of `url` with optional `headers`
```

It is only a fallback: it sends one `getBlock` per slot, about 2 MB each on
mainnet, so use an endpoint with the quota for it. Some endpoints cut a
transaction's logs at 10 KB: `instruction.logs` then lacks the ones after it.

## Environment Variables

```yaml
rpc:
  - url: ${ENVIO_RPC_URL}                    # required, errors if missing
  - url: ${ENVIO_RPC_URL:-http://localhost:8545}  # with default value
  - url: ${ENVIO_RPC_URL:-${ENVIO_FALLBACK_RPC_URL}}  # nested: fall back to another var
```

Works in any string value in config. Set via the project's `.env` file (the directory `--directory` names, else the current one) or the shell environment, which wins; handlers read the same values from `process.env`. The default after `:-` (or `-`) may itself be a `${...}` expression and is only resolved when the default is actually used.

**IMPORTANT:** All environment variables MUST use the `ENVIO_` prefix (e.g., `ENVIO_RPC_URL`, not `RPC_URL`). The hosted service requires the `ENVIO_` prefix. Variables without it will not be available at runtime.

## Runtime Environment Variables

Set on the indexer process (not interpolated into config.yaml):

- `ENVIO_TUI`: `true` forces the terminal UI on, `false` forces it off. Unset (default) auto-disables under agents, CI, and non-TTY stdout, so plain `pnpm dev` produces line-buffered output suitable for log capture without manual intervention.

## YAML Validation

Add at top of file for IDE schema validation:

```yaml
# yaml-language-server: $schema=./node_modules/envio/evm.schema.json
```

## Deprecated Options (Do NOT Use)

- `loaders` / `preload_handlers`: replaced by async handler API
- `preRegisterDynamicContracts`: replaced by `contractRegistrations` in factory pattern
- `event_decoder`: removed
- `rpc_config`: replaced by `rpc:` under chains
- `unordered_multichain_mode`: removed

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
