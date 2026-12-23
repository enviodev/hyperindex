---
name: indexer-filters
description: >-
  Use when a handler only cares about some of an event's logs, before writing
  an `if (...) return` in it. The `where` option filters by any event parameter,
  transaction field or block field with operators, static or per chain, and
  supports contract address filtering, and conditional enable/disable.
metadata:
  managed-by: envio
---

# Event Filters (`where`)

The `where` handler option filters events by their parameters, their transaction and their block. Works with or without `wildcard: true`.

The filter value is a `{ params?, transaction?, block? }` record, all of which must hold. `params` can be a **single object** (AND-conjunction across parameters) or an **array** of objects (OR across multiple AND-conjunctions). `block.number` (`block.height` on Fuel) takes a block range, see below.

## Single Object Form

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: { params: { from: ZERO_ADDRESS, to: WHITELISTED } },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

## Operators and Non-Indexed Parameters

Prefer `where` to an early `return` in the handler: a log it rejects never reaches JavaScript.

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    where: { params: { value: { _gte: 1_000_000n }, to: { _in: WHITELISTED } } },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

- Integers take `_eq`, `_gt`, `_lt`, `_gte`, `_lte`, `_in`. Other types take `_eq` and `_in`. Several operators on one parameter must all hold.
- `{ value: 1n }` is short for `{ value: { _eq: 1n } }`, and `{ to: [a, b] }` for `{ to: { _in: [a, b] } }`.
- Values of an **indexed** parameter (not ranges) also narrow what is fetched, so filter by one when the event has it, above all with `wildcard: true`.
- Non-indexed arrays and structs can't be filtered by.

## Transaction and Block Fields

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    where: {
      params: { value: { _gte: 1_000_000n } },
      transaction: { from: ROUTERS, gasPrice: { _lt: 50_000_000_000n } },
      block: { timestamp: { _gte: 1_735_689_600 } },
    },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

- EVM only. Takes the same operators as `params`, on every field but `uncles`, `accessList`, `authorizationList`, `blobVersionedHashes` and `l1FeeScalar`.
- A field used only in `where` needs no entry in `fields` or `field_selection`. To read it in the handler too, select it.
- A transaction without the field, such as `to` on a contract creation, matches no filter on it.
- These don't narrow what is fetched. Over RPC each event's transaction is still requested, so filter by `params` too when you can.

## Block Range

```ts
where: { block: { number: { _gte: 18_000_000, _lt: 19_000_000 } } }
```

- Takes `_gte`, `_gt`, `_lte`, `_lt`, which must all hold. The same range as `indexer.onBlock`.
- Unlike the other block fields it bounds the download: nothing is fetched for the event outside the range.
- The lower bound overrides the contract's `start_block` from `config.yaml`, even below it.
- `_every: N` keeps only events in every Nth block, which is rarely what you want. For periodic work use `indexer.onBlock` (see `indexer-blocks`).
- Leave a key out to leave that side open; `undefined` is rejected.

## Array Form: Static Filters (OR)

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: {
      params: [{ from: ZERO_ADDRESS }, { to: ZERO_ADDRESS }],
    },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

Each entry in the `params` array is **OR'd** together. Within a single entry, fields are **AND'd**. Arrays in a field position match **any** value in the array.

## Function Form: Dynamic Per-Chain

Return a filter based on the current `chain`. The callback receives `{ chain }` where `chain.id` is the chain ID and `chain.<ContractName>.addresses` exposes the indexed addresses of the event's own contract on that chain. Return `false` to skip the chain entirely (no events processed), or `true` to allow all events. To filter, return a `{params: ...}` object where `params` is a single record or an array of records:

```ts
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const WHITELISTED = {
  137: ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const],
  100: ["0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const],
};

indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => {
      if (chain.id !== 100 && chain.id !== 137) return false;
      return {
        params: [
          { from: ZERO_ADDRESS, to: WHITELISTED[chain.id] },
          { from: WHITELISTED[chain.id], to: ZERO_ADDRESS },
        ],
      };
    },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

## Function with `chain.<Contract>.addresses`: Filter by Registered Contracts

For dynamically registered contracts, use `chain.<ContractName>.addresses` to filter by their addresses. Only the event's own contract is exposed:

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => {
      if (chain.id !== 100 && chain.id !== 137) return false;
      return {
        params: [
          { from: ZERO_ADDRESS, to: chain.ERC20.addresses },
          { from: chain.ERC20.addresses, to: ZERO_ADDRESS },
        ],
      };
    },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

## Per-Event `startBlock` via `block.number._gte`

Use `where.block` as a sibling of `params` to restrict an event to blocks at or after a given number. Overrides the contract's `start_block` from `config.yaml`, useful for narrowing a single event without touching the whole contract.

Use a `switch` on `chain.id` to pick the `startBlock` only, so the shared `params` filter isn't duplicated per chain. The `default: never` branch makes TypeScript flag any chain added to `config.yaml` but not handled here:

```ts
indexer.onEvent(
  {
    contract: "ERC20",
    event: "Transfer",
    wildcard: true,
    where: ({ chain }) => {
      let startBlock: number;
      switch (chain.id) {
        case 1:
          startBlock = 18000000;
          break;
        case 8453:
          startBlock = 2000000;
          break;
        default: {
          // Exhaustiveness check: TypeScript errors here if a new chain ID
          // is added to config.yaml but not handled above.
          const _exhaustive: never = chain.id;
          return false;
        }
      }
      return {
        block: { number: { _gte: startBlock } },
        params: [{ from: chain.ERC20.addresses }, { to: chain.ERC20.addresses }],
      };
    },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

On Fuel, key the block range on `block.height` instead of `block.number`. A Fuel event's params can't be filtered by, so a Fuel `where` takes only `block`. SVM has no event handlers.

## Anonymous Events

An event declared `anonymous` in Solidity emits no signature topic: its first indexed parameter takes topic0. Declare it with the `anonymous` keyword in `config.yaml` (or let `"anonymous": true` in the ABI file mark it):

```yaml
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed sig, address indexed usr, bytes32 indexed arg1, bytes32 indexed arg2, bytes data) anonymous
```

Every registration of an anonymous event **must** have a `where` whose every `params` entry names values for the first indexed parameter. That's how the indexer selects its logs. A callback may return `false` to skip a chain.

```ts
indexer.onEvent(
  {
    contract: "Vat",
    event: "LogNote",
    where: { params: { sig: ["0x29ae8114", "0x7cdd3fde"] } },
  },
  async ({ event, context }) => {
    /* ... */
  },
);
```

## Filter Semantics

- Filter fields inside each `params` entry are the event's parameters
- Multiple entries in the `params` array → OR (match any)
- Multiple fields in one entry → AND (match all)
- Array value in a field → match any value in the array
- `transaction` and `block` → AND with the whole `params` filter
- `block.number` (EVM) / `block.height` (Fuel) / `block.slot` (SVM `onInstruction`) → the blocks the event is fetched from; a lower bound overrides the contract's `start_block`
- `return false` → skip the chain entirely (no events processed for that chain)
- `return true` → accept all events (no filtering, default topic0-only selection); not allowed for anonymous events

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
