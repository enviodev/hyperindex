---
name: indexer-schema
description: >-
  Use when defining or editing schema.graphql. Entity types, scalar types,
  enums, relationships, @derivedFrom, @index, @config directives, array rules,
  naming conventions, and schema-to-TypeScript type mapping.
metadata:
  managed-by: envio
---

# Schema Reference (schema.graphql)

## Entity Rules

- Every type is an entity — **no `@entity` decorator** (unlike TheGraph)
- Must have an `id` field first — `ID!` (recommended), or `String!`, `Int!`, `BigInt!`
- Names: 1-63 chars, alphanumeric + underscore, no reserved words
- Relationship fields use the **entity type directly**: `collection: NftCollection!` — **never** add `_id` in the schema field name
- The `_id` suffix only appears in TypeScript handlers (added by codegen): schema field `collection` → handler field `collection_id`, typed as the referenced entity's id

## Scalar Types

| Schema Type | TypeScript Type | Notes |
|-------------|----------------|-------|
| `ID!` | `string` | Recommended entity id; `String!`/`Int!`/`BigInt!` also allowed as id |
| `String!` | `string` | |
| `Int!` | `number` | |
| `Float!` | `number` | |
| `Boolean!` | `boolean` | |
| `BigInt!` | `bigint` | Use `@config(precision: N)` for custom precision |
| `BigDecimal!` | `BigDecimal` | Use `@config(precision: N, scale: M)`. Import it from `envio`; a handler's `bignumber.js` import is the same class, but a test file's is the npm package |
| `Bytes!` | `Hex` or `Uint8Array` | Depends on `bytes_type` in config.yaml: `hex` (the EVM/Fuel default) gives a hex-encoded `Hex` (a `string`, or `` `0x${string}` `` with `strict_hex_type: true`), `uint8array` gives a `Uint8Array` stored as raw bytes. SVM is always `Uint8Array` |
| `Timestamp!` | `Date` | |
| `Json!` | `JSON` | JSON values only — store a `bigint` as its `.toString()` |

## Enums

```graphql
enum Status {
  Active
  Inactive
  Paused
}

type Pool {
  id: ID!
  status: Status!
  allowedStatuses: [Status!]!  # enum arrays supported
}
```

## @derivedFrom

Virtual reverse-lookup — **cannot access in handlers**, only in API queries:

```graphql
type Pool {
  id: ID!
  swaps: [Swap!]! @derivedFrom(field: "pool")
}

type Swap {
  id: ID!
  pool: Pool!  # entity reference — field name matches @derivedFrom "field" arg
}
```

**Critical rules:**
- The `field` argument must match the **schema field name** on the child entity — which is the entity reference name (`"pool"`), **not** `"pool_id"`
- In TypeScript handlers, set this relationship using the `_id` suffix: `pool_id: poolEntity.id` — codegen transforms `pool: Pool!` → `pool_id` in the TypeScript type
- **Never write `pool_id: String!` in the schema when using `@derivedFrom(field: "pool")`.** The schema field must be `pool: Pool!`; the `_id` is a codegen artifact for handlers only

## @index

Single-field index for faster queries:

```graphql
type Transfer {
  id: ID!
  from: String! @index
  to: String! @index
  timestamp: BigInt! @index
}
```

Composite index with optional DESC direction:

```graphql
type Trade @index(fields: ["poolId", ["date", "DESC"]]) {
  id: ID!
  poolId: String!
  date: BigInt!
  volume: BigDecimal!
}
```

Covering index — `include` stores extra columns in the index without keying on them, so a query that reads only the key and included columns is answered from the index alone (a Postgres index-only scan):

```graphql
type Trade @index(fields: ["poolId", ["date", "DESC"]], include: ["volume"]) {
  id: ID!
  poolId: String!
  date: BigInt!
  volume: BigDecimal!
}
```

Partial index — `where` restricts the index to the rows that hold every condition, so it is smaller and cheaper to keep up to date than one over the whole table. Postgres can use it for a query whose own filter implies the conditions:

```graphql
type Trade @index(fields: ["poolId"], where: { isSettled: { _eq: false }, volume: { _gte: "1000" } }) {
  id: ID!
  poolId: String!
  isSettled: Boolean!
  volume: BigDecimal!
}
```

- Fields default to ASC; use `["field", "DESC"]` for descending
- `where` takes the `getWhere` operators (`_eq`, `_gt`, `_gte`, `_lt`, `_lte`, `_in`) on Boolean, Int, Float, BigInt, BigDecimal, String, ID, enum and entity fields (compared by id); a Boolean takes only `_eq`. A BigInt or BigDecimal too large for a GraphQL number is written as a string of its digits. `_is_null: true` / `_is_null: false` restricts it to the rows where an optional field of any type is unset or set, e.g. `where: { settledAt: { _is_null: false } }`. It is Postgres-only, combines with `include`, and never serves a `getWhere`: that needs an index over every row
- `include` takes plain field names (no direction), works with one or more key `fields`, and is Postgres-only. Keep included columns small: they are copied into the index, and an index entry is limited to about 2.7 kB
- IDs and `@derivedFrom` fields are automatically indexed
- Any non-derived field is queryable via `context.Entity.getWhere()`. Indexes are never created up front: `@index` fields are built together when the backfill finishes, before the indexer reports ready, and any field — marked or not — is indexed on the spot if a `getWhere` needs it earlier, pausing indexing while it builds

## @config

`BigInt` and `BigDecimal` are unbounded by default and hold any uint256/int256. `@config` caps their digits. Pick by what the field stores:

| Field stores | Declare |
|---|---|
| Raw on-chain amount: balance, supply, transfer value, liquidity, `sqrtPriceX96` | `BigInt!` (no `@config`: a uint256 has up to 78 digits) |
| Amount you sort, filter or `sum()` in ClickHouse, known to stay below 10^76 | `BigInt! @config(precision: 76)` |
| Price, rate or USD value with a fixed number of decimals | `BigDecimal! @config(precision: 30, scale: 18)` |
| Decimal of unknown size or decimals | `BigDecimal!` |
| Small integer: fee in bps, token decimals, tick | `Int!`, not `BigInt` |

- `precision` takes 1 to 1000 and `scale` 0 to 1000, whatever the entity is stored in; codegen refuses anything else. For a value too large for that, leave out `@config`.
- **Postgres** rounds a bounded value to `scale` decimals and stops the indexer on one with more than `precision − scale` whole digits.
- **ClickHouse** stores precision ≤ 76 (with scale ≤ precision) as a numeric `Decimal(P, S)`. Anything else is a `String`: cast it in SQL (`toUInt256(x)`, `toInt256(x)`, `toDecimal256(x, 18)`), keep it out of `clickhouse.orderBy`, and give an entity whose `BigInt` id is unbounded an `orderBy` of other fields.

## Array Rules

- Supported: `[Type!]!` — non-nullable elements, non-nullable array
- **Not supported**: `[Type]!` (nullable elements), nested arrays, `[Boolean!]!`, `[Timestamp!]!`
- Entity arrays require `@derivedFrom` — bare `[Swap!]!` without it causes a codegen error

## Example

```graphql
enum PoolType {
  UniswapV2
  UniswapV3
}

type Token {
  id: ID!
  symbol: String!
}

type Pool @index(fields: ["token0", "token1"]) {
  id: ID!
  poolType: PoolType!
  token0: Token!   # entity reference — handler uses token0_id
  token1: Token!   # entity reference — handler uses token1_id
  reserve0: BigInt!
  reserve1: BigInt!
  totalValueLocked: BigDecimal! @config(precision: 30, scale: 15)
  swaps: [Swap!]! @derivedFrom(field: "pool")  # "pool" matches Swap.pool field name
}

type Swap {
  id: ID!
  pool: Pool! @index   # entity reference — handler uses pool_id; @derivedFrom field arg = "pool"
  sender: String! @index
  amount0In: BigInt!
  amount1In: BigInt!
  timestamp: BigInt! @index
}
```

**Schema vs handler field names** (entity refs to `ID!`-keyed entities):

| Schema field | Schema type | TypeScript handler field |
|---|---|---|
| `pool` | `Pool!` | `pool_id: string` |
| `token0` | `Token!` | `token0_id: string` |
| `collection` | `NftCollection!` | `collection_id: string` |

Codegen appends `_id` to entity reference fields (never add it in the schema), typed as the referenced entity's id.

> If something is unclear, use the `envio-docs` skill to search and read the latest documentation.
