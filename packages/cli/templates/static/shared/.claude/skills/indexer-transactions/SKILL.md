---
name: indexer-transactions
description: >-
  Use when a handler needs transaction or block data, or must run on
  transactions themselves: indexer.onTransaction for every mined transaction a
  filter matches (wallet activity, calls to a contract, reverted calls), and
  the `fields` option that selects what event.transaction / event.block carry.
metadata:
  managed-by: envio
---

# Transactions and Block Data

## Transaction Handlers

`indexer.onTransaction` runs on every mined transaction its filter matches,
whether or not it emitted a log: a plain transfer from a wallet, a call to a
contract that logs nothing, a reverted call. No contract address or
`config.yaml` entry is needed beyond the chain itself.

```ts
import { indexer } from "envio";

indexer.onTransaction(
  {
    name: "TreasuryActivity",
    where: ({ chain }) =>
      chain.id === 1 && { transaction: { from: ["0x1111111111111111111111111111111111111111"], status: [0, 1] } },
    fields: { transaction: ["hash", "to", "value", "status"], block: ["timestamp"] },
  },
  async ({ transaction, context }) => {
    context.TreasuryTx.set({
      id: transaction.hash,
      to: transaction.to ?? "contract creation",
      value: transaction.value,
      reverted: transaction.status === 0,
      timestamp: transaction.block.timestamp,
    });
  },
);
```

`where` is required and runs once per configured chain at registration. Return
`false` to skip the chain, `true` to run on every succeeded transaction, or a
filter:

```ts
where: () => ({
  transaction: { to: [USDC, USDT], value: { _gt: 0n }, gasPrice: { _lt: 50_000_000_000n } },
  block: { timestamp: { _gte: 1_735_689_600 } },
})
```

- The operators and the filterable fields are those of an event's `transaction`
  and `block` filters: see the `indexer-filters` skill. Here `where` is always a
  callback.
- Listed values of `from`, `to`, `contractAddress`, `hash`, `type` and `status`
  narrow what HyperSync sends, so name one of the first five when you can.
- To run on calls of one function, filter on `to` and check the calldata's
  selector in the handler (`transaction.input.startsWith("0xa9059cbb")`, with
  `input` in `fields`). A call made inside another contract's call is not a
  transaction: use the event it emits instead.
- Without a `status`, a handler runs on succeeded transactions only: a reverted
  one emits no events, so it is opt-in. `status: [0, 1]` runs on every mined
  transaction, `status: 0` on reverted ones only.
- Several handlers may match one transaction: each runs, in registration order.

What the handler gets:

- The handler gets `{ transaction, context }`. `transaction` is an
  `EvmTransaction`, the type of `event.transaction` too, so one function can
  take either: `transaction.block.number` is always there, anything else,
  `transactionIndex`, `hash`, `from` and `to` included, is listed in `fields`,
  with the names below. A field the filter compares is fetched but readable
  only when listed. Reading an unlisted field is a type error.
- `context` is an event handler's: entities, effects, `log`, `chain.id`.
  The handler runs in the preload pass too, like an event handler.
- A transaction's handlers run before the event handlers of that transaction
  and after the events of earlier ones. Block handlers run last in the block.

Over RPC, whatever the filter, every block is read in full (100 blocks per
request page), and then a receipt for each transaction the rest of the filter
matched, to check its status. `status: [0, 1]` saves the receipts when no
receipt field (`status`, `gasUsed`, `effectiveGasPrice`, ...) is filtered by or
read.

Limits: EVM only. `chain.<Contract>.addresses` can't be used, list the
addresses. No block range: a handler runs from the chain's `start_block`, and
`block.number` can't be filtered by. A transaction handler can't register contracts. `raw_events`
rows are written for events only.

Testing: simulate a transaction as `{ transaction: {...}, block: {...} }`. Only
the fields given are set, so a filter on a field left out doesn't match;
`status` defaults to 1. `transactionIndex` defaults to the block's next free index and `hash` to one
made from the block number and that index. An event belongs to the block's
transaction at its `transaction.transactionIndex` (0 by default, settable when
the event selects it): it runs after that transaction's handlers and reads the
fields the transaction item and the transaction's other events give; a field
given twice must agree.

```ts
await indexer.process({
  chains: {
    1: {
      startBlock: 0,
      endBlock: 10,
      simulate: [
        {
          transaction: { from: "0x1111111111111111111111111111111111111111", to: "0xdAC17F958D2ee523a2206206994597C13D831ec7", input: "0xa9059cbb", value: 5n, status: 1 },
          block: { number: 3, timestamp: 1_700_000_003 },
        },
      ],
    },
  },
});
```

## Transaction and Block Data on Events

`event.transaction` and `event.block` carry only the fields the handler asks
for. List them in `fields`:

```ts
indexer.onEvent(
  {
    contract: "MyContract",
    event: "Transfer",
    fields: { transaction: ["hash", "from"], block: ["timestamp"] },
  },
  async ({ event, context }) => {
    event.transaction.hash; // string
    event.block.timestamp; // number
    event.transaction.gasUsed; // Type error: not listed in fields
  },
);
```

`event.block.number` is available without listing it.

Available on `indexer.onEvent`, `indexer.contractRegister` and
`indexer.onTransaction`. Two handlers on the same event can list different
fields.

Write the list inline, as above. To reuse one, declare it `as const`:

```ts
const txFields = { transaction: ["hash", "from"] } as const;

indexer.onEvent({ contract: "MyContract", event: "Transfer", fields: txFields }, handler);
```

## Selecting in config.yaml instead

`field_selection` applies to every handler of an event, or of every event when
placed at the root level. Prefer `fields` in the handler: the list sits next to
the code that reads it. A handler's `fields` overrides `field_selection`.

```yaml
field_selection:
  transaction_fields: [hash, from]
  block_fields: [timestamp]
```

## Available Transaction Fields

`transactionIndex`, `hash`, `from`, `to`, `gas`, `gasPrice`, `maxPriorityFeePerGas`, `maxFeePerGas`, `cumulativeGasUsed`, `effectiveGasPrice`, `gasUsed`, `input`, `nonce`, `value`, `v`, `r`, `s`, `contractAddress`, `logsBloom`, `root`, `status`, `yParity`, `accessList`, `maxFeePerBlobGas`, `blobVersionedHashes`, `type`, `l1Fee`, `l1GasPrice`, `l1GasUsed`, `l1FeeScalar`, `gasUsedForL1`, `authorizationList`

Some are chain-specific and read as `undefined` where they don't apply: the
`l1*` fields need an L2, `root` only appears on pre-Byzantium transactions.

## Available Block Fields

`event.block.number` is always available. The rest must be listed:

`timestamp`, `hash`, `parentHash`, `nonce`, `sha3Uncles`, `logsBloom`, `transactionsRoot`, `stateRoot`, `receiptsRoot`, `miner`, `difficulty`, `totalDifficulty`, `extraData`, `size`, `gasLimit`, `gasUsed`, `uncles`, `baseFeePerGas`, `blobGasUsed`, `excessBlobGas`, `parentBeaconBlockRoot`, `withdrawalsRoot`, `l1BlockNumber`, `sendCount`, `sendRoot`, `mixHash`

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
