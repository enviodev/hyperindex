# Code base review: findings

Every finding below was reproduced from outside: a failing test in this folder (`<Name>_test.res`, run with
`cd packages/envio-tests && pnpm rescript && pnpm vitest run test/review/<Name>_test.res.mjs`), or a shell
script under `shell/` for CLI-only bugs. Each test asserts the correct behaviour, so it fails today and
passes once fixed. `Ch_*` needs `ENVIO_TEST_STORAGE=clickhouse`; `*Live*` tests need `ENVIO_API_TOKEN`.
The shell scripts were written against a scratch directory and still carry its paths.

Severity: **critical** = silent wrong data or data loss on a path users take; **high** = crash, hang or a
blocked common path; **medium** / **low** = narrower reach or a misleading message.
"Opinion" is the reviewer's view on whether it is a bug and what to do; "maintainer call" marks behaviour
that may be intended.

## Critical

| # | Finding | Repro | Root cause | Opinion |
|---|---|---|---|---|
| C1 | `uint` / `int` in an event signature (`Transfer(address indexed from, address indexed to, uint value)`) computes topic0 from the alias, so no log ever matches. No error. Also inside tuples. | `Cfg_EventSigUintAlias` | `config_parsing/abi_compat.rs` `sig_parser::parse_type` keeps the leaf text; `system_config.rs:2339` hashes it | Certain bug, small fix (canonicalise leaf types). Fix first. |
| C2 | An indexed struct or array event param is typed as the decoded value, but the handler receives the 32-byte topic hash. `simulate` hands tests the struct, so tests pass and production is wrong. Contract import then stores characters of the hash. | `Gen_IndexedDynamicParamType` | `codegen/codegen_templates.rs:307-313` ignores `p.indexed` | Certain bug. Emit a hex type for indexed tuple/array params and make simulate match. |
| C3 | Entity ids named after `Object.prototype` members (`constructor`, `toString`, `__proto__`, ...) read as missing, so a get-then-set handler overwrites the stored row; after a `getWhere` the write crashes (`indexes.forEach is not a function`). Ids often come from chain data (names, symbols). | `Hnd_ObjectKeyIds`, `Hnd_ObjectKeyIdsRestart` | Plain objects used as maps keyed by entity id: `LoadManager.res:161`, `LoadLayer.res:62-72`, `InMemoryTable.res:61,147,179`, `TestIndexer.res:178,416` | Certain bug. Fix the class: `Map` or null-prototype dicts for anything keyed by user data. |
| C4 | An entity id holding a NUL byte is stored stripped, so it is not found again after a restart or eviction and its state resets. Two ids differing only by NULs in one batch stop the indexer. | `Pg_NulId` | `storage/postgres/param.rs:36`, `write.rs:55` strip on the way in; memory keeps the original | Real bug; stripping itself is pinned as intended, the lost lookup is not. Normalise once at `set`, or refuse NUL in an id. |
| C5 | Two `createEffect` calls with the same `name` share one cache and one load function: the second effect returns the first one's output. | `Hnd_Effects` (shared name) | `EffectState.res` `getTable`, `LoadLayer.res:392` key by name; no duplicate check | Bug. Fail at registration (allowing the same module imported twice). |
| C6 | A reorg of the last indexed blocks is never rolled back once the head is more than `max_reorg_depth` (default 200) past them. Happens on restart after downtime (RPC and HyperSync), and on HyperSync also without a restart when the next height heard is that far ahead (source outage, stall). Orphaned entities stay, canonical events are never indexed. | `Run_RpcReorgWhileStopped`, `Lft_HyperSyncReorgWhileStopped`, `Lft_HyperSyncReorgWhileStoppedServed` | The comparison window slides with the new head: `fetching/chain.rs:348,460-468`, `chain_buffer/merge.rs:22-40`, `sources/evm_rpc/head_checks.rs:31`; stored hashes below it are never compared. A unit test pins the mechanism. | Real bug; an existing test shows the intent but only inside the window. Verify the stored tip's hash on resume and after any height jump larger than the depth. |

## High

| # | Finding | Repro | Root cause | Opinion |
|---|---|---|---|---|
| H1 | A contract listed in two entries of one chain keeps only the last entry's addresses. | `Cfg_ContractListedTwiceOnChain` | `public_config.rs:609-621` collects into a map by name | Bug. Reject with a message pointing to an address list. |
| H2 | A contract or SVM program name starting lowercase cannot be used: types want the name as written, the runtime only knows it capitalized. `envio init contract-import --contract-name token` generates a project `envio start` refuses. Hits SVM hardest (`token_swap`). | `Cfg_LowercaseContractName`, `Gen_LowercaseContractName`, `Gen_LowercaseSvmProgramName`, `shell/Cli_repro.sh 4` | Runtime capitalizes (`public_config.rs:614`, `indexer/config.rs:503,613`); types and import templates don't agree | Bug today whichever side moves. Which spelling wins is a public-name decision: maintainer call. |
| H3 | Selecting `accessList` or `authorizationList` on HyperSync stops the indexer on the first transaction without one (any legacy tx; any non-7702 tx). | `Hs_LegacyTxAccessListLive`, `Hs_LegacyTxAuthorizationListLive` (control: `Hs_LegacyTxControlHashLive`) | `ecosystems/evm/fields.rs:351-355` treats a null list as a missing required field; a unit test pins a false assumption about HyperSync | Certain bug, confirmed against the live server. Move both to the nullable arm. |
| H4 | A chain with only `onBlock` handlers ignores `end_block` on a real run: handlers keep running to the head. `createTestIndexer` is correct. | `Buf_OnBlockOnlyEndBlock` | `fetching/fetch_state.rs:1739-1749` `buffer_block_number()` returns the raw known height when there are no partitions | Certain bug. Cap at `end_block` there. |
| H5 | Fuel `raw_events: true` stops the indexer on any LogData event holding a u64/u128/u256 ("Do not know how to serialize a BigInt") or logging `()`. | `Eco_FuelRawEventsLive` | `handlers/EventConfigBuilder.res` `buildFuelEventConfig` raw-params schema; `RawEvent.res` | Certain bug. Build the raw-event schema from the ABI type. |
| H6 | `envio start -d <relative dir>` and `envio dev -d <relative dir>` always fail: the directory is resolved twice. | `shell/Cli_repro.sh 1` | `executor/mod.rs` `build_start_command` + `Bin.res` chdir then `Config.setSource` | Certain bug. Canonicalise the project root first. |
| H7 | With `-d`, the runtime reads the launch directory's `.env`, the Docker/metrics code reads the project's. The indexer can write to the wrong database or schema. | `shell/Cli_repro.sh 2` | `IndexerEnv.res:6` `import 'dotenv/config'` at import time | Bug. Load `<project_root>/.env` once, after `-d` is resolved. |
| H8 | In a multichain indexer, a chain rolled back because of another chain's reorg misses its own not-yet-detected reorg: new-fork events in that span are never indexed. Narrow timing window. | `Proc_SiblingReorgLost` | Rollback drops the sibling's stored hashes above the target; the refetch has nothing to compare (`processing/indexer.rs`, `chain.rs`, `fetching/fetcher.rs`) | Real, silent, rare. Verify a sibling's dropped hashes with a block-hash lookup before dropping them. |
| H9 | `envio init fuel contract-import ... --all-events` scaffolds an indexer that cannot start (`Call` registered without wildcard). It is the command the e2e suite uses, with tests off. | `shell/Eco_repro_fuel_init_call.sh`, `shell/Cli_repro.sh 9` | `cli_args/interactive_init/fuel_prompts.rs:133-152` | Bug. Leave `Call` out of `--all-events`. |
| H10 | Split run (`ENVIO_PG_MAX_CONNECTIONS >= 4` with per-chain entities, as every init template sets) or `envio start --chain`: handlers see only the worker's own chains in `indexer.chainIds` / `indexer.chains`. Reading another chain's config crashes; iterating gets a subset. | `shell/Rst_repro.sh 1` | `run/Main.res:513` loads the worker config with isolated chains; `indexer/config.rs:573-606` | Bug: the same handler changes behaviour with an env var. Keep all chains in the user-facing object. |

## Medium

| # | Finding | Repro | Root cause | Opinion |
|---|---|---|---|---|
| M1 | `[Float!]!` elements are stored one unit in the last place off; scalar `Float!` is exact. | `Pg_FloatListPrecision` | `storage/postgres/write.rs:144` parses with serde_json without `float_roundtrip` | Certain bug, one-line fix. Check the ClickHouse path too. |
| M2 | `getWhere` `_eq`/`_in` on a `Json` field returns unequal documents (`[]` matches any object, `{}` matches `true`, `["a","b"]` matches `"ab"`). | `Sto_JsonGetWhereStructural` | `storage/db/EntityFilter.res:402-407` uses polymorphic `==` | Certain bug, one-line fix (compare the sorted document). |
| M3 | RPC: when a provider's real `eth_getLogs` limit is below what its error message is read as (bare "block range too large" → 2000), the same query is retried forever. | `Rpc_RangeLimit` | `sources/evm_rpc/classify.rs:113,170`, `mod.rs` `retry_result`, `source_manager.rs:1617` | Bug. Fall back to the multiplicative shrink when the suggestion is no narrower. |
| M4 | `context.chain.<Contract>.add()` on a chain that does not list the contract is stored and reported, then nothing is indexed and nothing says why. | `Fet_AddUnlistedContract` | `fetch_state.rs:1834-1843`, `ContractRegisterContext.res:33-58` | Bug in the silence. Warn or throw. |
| M5 | `add()` stops the indexer when every handler on the chain is wildcard ("No events to fetch for the dynamic contract registration"). | `Fet_AddOnlyWildcardHandlers` | `fetch_state.rs:1803-1809` | Bug; fix with M4 on one path. |
| M6 | A chain with only `onBlock` handlers ignores `block_lag`. | `Buf_OnBlockOnlyBlockLag` | Same as H4 | Fix with H4. |
| M7 | `full_batch_size: 0` and `ENVIO_INDEXING_MAX_BUFFER_SIZE=0` are accepted and the indexer never processes or fetches; `rateLimit: { calls: 0 }` on an effect waits forever. | `Proc_ZeroBatchSize`, `Fet_ZeroBufferSize`, `Hnd_Effects` (rate limit) | `processing/batch.rs` `make`; `indexer_env.rs:487`; `Envio.res` `createEffect` | Bugs of one class. Type them non-zero and reject at parse. |
| M8 | Effect names over ~50 characters: two that share a prefix read each other's cache or crash on create; a single one is never served from its cache after a restart. | `Hnd_EffectCachePg`, `Pg_EffectCacheLongName`, `Sto_EffectCacheLongNameRestart` | `effect_cache.rs:42`, `Internal.res` `EffectCache.toTableName`: no handling of Postgres's 63-byte limit | Bug. Reject long names or shorten with a hash as history tables do. |
| M9 | A cached effect with a large input (> ~2.7 kB) stops the indexer with advice about `@index` and `getWhere`. | `Hnd_EffectCachePg` | Cache row key is the whole serialised input | Bug. Key by digest, or refuse with an effect-specific message. |
| M10 | Effect input hash collides: `['a","b']` vs `["a","b"]`, and `5n` vs `"5"`. | `Hnd_Effects` | `utils/Utils.res:670-724` `Hash.makeOrThrow` | Bug, rare. Fixing changes cache keys: maintainer call on timing. |
| M11 | A handler's preload run can mutate the effect output its real run receives (`hops.pop()`). | `Hnd_Effects` | `InMemoryStore.getEffectOutputUnsafe` hands out one object | Likely unintended. Freeze, copy, or type the output readonly. |
| M12 | Under `createTestIndexer`, a handler reading `indexer.chains[id].<Contract>.addresses` never sees dynamically registered contracts. | `Hnd_HandlerReadsAddresses` | `Main.res` `buildChainsObject` falls back to config | Bug: tests diverge from production. |
| M13 | A `cache: false` effect output is memoised across batches until memory pressure or restart; the skill's own `getBalance(account)` example then returns a stale value. | `Hnd_EffectCachePg` | `InMemoryStore.setEffectOutput` | Looks designed: maintainer call. At minimum document it and fix the example. |
| M14 | `getWhere` range on a String field answers differently for committed and in-memory rows on a Postgres with a linguistic collation (the default image). | `Pg_GetWhereCollation` | `select.rs:102` has no `COLLATE`; memory compares code units | Bug hidden by CI's `C.UTF-8`. `COLLATE "C"`. |
| M15 | `getWhere` on an Int field with a fractional or over-32-bit bound (`_lt: Date.now()`) stops the indexer. | `Pg_GetWhereIntBound` | `LoadFilter.res:44-46` + `select.rs` bind as INTEGER | Bug. Cast or clamp. |
| M16 | Turning Hasura on for a schema created with `ENVIO_HASURA=false` breaks every write to `[BigInt!]!` / `[BigDecimal!]!` fields. With Hasura on, a range `getWhere` on such a field compares as text. | `Pg_HasuraToggleNumericArray`, `Sto_HasuraNumericArrayGetWhere` | `indexer/storage.rs:378` `numeric_array_as_text: hasura.is_some()` | Bugs. Record the choice in the schema; cast in the comparison. |
| M17 | ClickHouse-only entity: `getWhere` with a bound wider than a `@config(precision)` column throws and stops the indexer (a uint256 on the `precision: 76` the skill recommends). | `Ch_GetWhereVsPostgres` | `storage/clickhouse/select.rs` `decimal_ceiling`, `element` | Bug. Answer out-of-range bounds statically. |
| M18 | Basic-auth credentials in an RPC url appear in log lines and in a `/metrics` label. | `Hs_RpcUrlCredentialsInSourceName` | `sources/source.rs:212-218` `url_host` | Bug, small fix. |
| M19 | A HyperSync height endpoint that always fails (mistyped url, 404) is only logged at trace; the user sees "No new blocks detected". | `Hs_HeightEndpointFailing` | `sources/heights/feed.rs` `back_off` | Bug in the message. Escalate with the cause. |
| M20 | Nothing checks that an RPC url serves the configured chain id; another chain's events are indexed as this one. | `Rpc_ChainIdMismatch` | No `eth_chainId` call anywhere | Missing validation, cheap. Maintainer call. |
| M21 | A wildcard handler indexes chains where its contract is not listed. | `Cfg_WildcardUnlistedChain` | `indexer/config.rs:529-550` | Maintainer call; if intended, document it. |
| M22 | `where: { params: { from: [] } }` matches every event instead of none (the skill's per-chain whitelist pattern with a missing chain). | `Fet_EmptyWhere` | `indexer/registration.rs:593-595` | Maintainer call. `onTransaction` rejects an empty list; do the same. |
| M23 | Two logs in one block sharing a `logIndex` (per-transaction log indexes on some chains/RPCs): the second is silently dropped. | `Buf_DuplicateLogIndex` | `chain_buffer/tables/evm.rs:84` keys by (block, logIndex) | Fail loudly rather than tiebreak. Maintainer call. |
| M24 | SVM: an IDL older than the program drops every call it cannot lay out, with no log or metric. The repo's own Jupiter IDL decodes 0 of 18 live `route` calls. | `Svm_StaleIdlSilentSkipLive` | `chain_buffer/decode/svm.rs:62` | The skip is intended, the silence is not. Warn once per instruction. |
| M25 | Contract import generates projects that fail their own codegen or tests: anonymous events (e.g. DAI/MKR `LogNote`), a `chainId` param (leaves a half-written folder), `bool[]`, an address only inside a tuple, a non-zero start block. | `shell/Cli_repro.sh 5,6,8`, `shell/Gen_contract_import_repro.sh`, `shell/Cfg_repro_init.sh` | `codegen/contract_import_templates.rs` | Bugs. Skip or rename as `id` is renamed; run codegen before moving the staged project. |
| M26 | `envio dev` hangs when `HASURA_EXTERNAL_PORT` is not 8080. | `shell/Cli_repro.sh 3` | `executor/dev.rs:27-36` probes a hardcoded port | Bug. Delete the second check. |
| M27 | The agent init prompt's command is rejected (`explorer -b 1`); `--all-events` before `explorer` still prompts; `--api-token` help is wrong. | `shell/Cli_repro.sh 10` | `executor/init.rs`, `clap_definitions.rs`, `evm_prompts.rs:149-150` | Bugs on the first-run path for agents. |
| M28 | Skill examples that fail: `const _exhaustive: never = chain.id` (indexer-filters), `block_fields: [timestamp]` (indexer-configuration). | `Cfg_FiltersSkillExhaustiveChainId`, `Cfg_ConfigParsing` | `index.d.ts` types `chain.id` as `number`; no `timestamp` variant | Fix the skills, or type `chain.id` as the union. |
| M29 | Editing `full_batch_size` or `description` makes a restart refuse to resume. | `Proc_ResumeTuningKnobs` | `indexer/resume_plan.rs` diffs the whole public config | Maintainer call; these keys don't affect stored data. |
| M30 | `raw_events: true` stores garbage for indexed array/struct params (the hash split into characters). | `Run_RawEventsIndexedDynamicParam` | `handlers/EventConfigBuilder.res:118-122` `buildParamsSchema` | Clear bug, small fix; same root as C2. |
| M31 | Under `envio start` / `envio dev`, error stacks from TypeScript handlers point at the wrong line (source maps applied twice on current Node 22). Correct under vitest. | `Run_HandlerStackLine.test.ts` | `TsModuleHooks.mjs:37-42` wraps Node's own default formatter | Real bug. Wrap only a foreign formatter. |
| M32 | An `onBlock` `where` of the wrong outer shape (`{ number: { _every: 100 } }` without the `block` wrapper, or extra keys) is silently read as "every block". | `Lft_OnBlockWhereShape` | `ecosystems/Evm.res:33-35` `onBlockFilterSchema` is not strict (same in `Fuel.res`, `Svm.res`) | Bug: `onEvent` and `onTransaction` reject the same mistake. Make the wrappers strict. |
| M33 | `S.unknown` is declared in `index.d.ts` but missing at runtime: `createEffect({ input: S.unknown })` type-checks, then fails with "Expected undefined". | `Rst_SchemaUnknown` | `index.js` `S` object has no `unknown` key | Certain bug, one line; add a test that every declared `S` key exists. |
| M34 | The erc20 init template credits the balance on a self-transfer (`from == to`): both accounts are read before either write. | `Rst_Erc20TemplateSelfTransfer` | `templates/static/erc20_template/typescript/src/handlers/ERC20.ts` | Bug in the template users copy. Check the other language variants. |
| M35 | `raw_events: true` with the `authorizationList` transaction field stops the indexer on the first EIP-7702 transaction ("Do not know how to serialize a BigInt"). Verified with a scripted source, not a live client. | `Fin_RawEventsAuthorizationList` | `ecosystems/RawEvent.res:1-18` stringifies only top-level bigints | Bug. Serialise recursively, ideally in Rust. |
| M36 | A cached effect whose `S.optional(...)` output was `undefined` is called again after every restart (stored as NULL, read back as `null`, rejected by the schema). | `Fin_EffectCacheOutputs` | `Internal.res:680-689`, `LoadLayer.res:421-438` | Bug, small fix. |
| M37 | The external-calls init template's `pnpm test` calls a public RPC (viem's default when the env var is unset), so it fails on a 429 or offline; its "falls back to 18" comment is false. | `shell/Fin_repro.sh 1` | `external_calls_template/.../UniswapV3Factory.ts` | Bug in the template. Build a client only when the env var is set. |

## Low

| # | Finding | Repro |
|---|---|---|
| L1 | Unquoted address with leading zero bytes, any mistake inside `rpc:`, and an all-digit header value all fail with "did not match any variant of untagged enum". | `Cfg_ConfigParsing` |
| L2 | `${VAR}` inside a YAML comment is interpolated and fails the config. | `Cfg_ConfigParsing` |
| L3 | `handler` / `abi_file_path` on a chain contract that references a global one is silently ignored. | `Cfg_ConfigParsing` |
| L4 | Panics instead of config errors: a `function`-typed event param; `event E(() a)`. | shell, see reports |
| L5 | `fallback_stall_timeout` is accepted and documented in the JSON schema but read nowhere. | grep |
| L6 | RPC option errors name camelCase keys with no chain or url (`backoffMultiplicative must be in ...`). | `Rpc_SyncConfig` |
| L7 | A selected field the provider spells non-canonically (`status: "0x01"`, block `nonce: "0x0"`) retries forever with "indexing continues correctly once retried". | `Rpc_FieldEdges` |
| L8 | A 429 with `x-ratelimit-reset: 0` is retried with no wait. | `Hs_RateLimitZeroReset` |
| L9 | RPC `headers` are not sent on the `ws` handshake. | `Hs_RpcWsHeaders` |
| L10 | Duplicate event param names, an entity named like a scalar (`Timestamp`), and `extend type` are accepted and then misbehave or are dropped. | `Gen_SchemaAndEventNameChecks` |
| L11 | Entity or enum names colliding with internal tables or with each other's Postgres type are accepted (`raw_events` writes into the internal table). | `Pg_ReservedTableNames` |
| L12 | A Timestamp before year 1 is refused by Postgres with a raw error. | `Pg_TimestampBeforeYearOne` |
| L13 | ClickHouse: Float `_in: [0]` misses a stored `-0`; an `Infinity` bound throws; a Timestamp bound outside 1900..2299 is silently clamped. | `Ch_GetWhereVsPostgres` |
| L14 | `_meta.eventsProcessed` is rounded past 16.7M events (`::float4`). | `Sto_MetaEventsProcessedPrecision` |
| L15 | `envio_progress_events` over-counts when a second reorg lands in the first batch after a rollback. | `Proc_ReorgMidBatchCounter` |
| L16 | A simulate item at an already-processed block gets a "never reached a handler" error that does not mention the block range. | `Fet_SimulateBelowProgress` |
| L17 | Fuel `--all-events` import fails when the ABI logs a struct named Transfer/Mint/Burn/Call. | shell, see H9 |
| L18 | SVM: Anchor 0.30+ account groups flatten to mixed-case names (`deposit_accountsOwner`); a simulated nested `path` defaults to `isInner: false`; a recursive IDL type is typed `unknown`. | `Svm_AnchorSnakeCaseGroupAccounts`, `Svm_SimulateNestedPathIsInner`, `Svm_RecursiveIdlTypeUnknown` |
| L19 | CLI: `init -d <path>` without `-n` uses the path as the project name and does not JSON-escape it; `init` refuses a folder holding `.git`; `local --start-block` / `--rpc-url` are ignored on HyperSync chains; an invalid `LOG_STRATEGY` prints a raw JS stack; `envio tools` exits 0 on error; `ENVIO_HASURA=0` is false for the runtime and true for Docker. | `shell/Cli_repro.sh 7,11,12` |
| L20 | The TUI shows the Hasura GraphQL link and admin secret when `ENVIO_HASURA=false`. | `shell/Rst_repro.sh 2` |
| L21 | `handlers:` pointing at a missing directory fails with "Nothing to fetch on chain 1" instead of naming the path. | `shell/Rst_repro.sh 3` |

## Not confirmed (worth a look)

- SVM HyperSync log rows whose `instruction_address` never matches the call rows, so every handler got `logs: []` in the slot checked. Looks upstream.
- Effect cache rows (and possibly the table) lost when the cache connection drops while the batch commit lands.
- `ENVIO_PG_SCHEMA` is not validated; a quote in it would break several SQL sites.
- A possible stuck rollback seen on three fuzz seeds, probably the same missing-hash mechanism as H8.
- Hasura container left pointing at the old database when `ENVIO_PG_HOST` / `ENVIO_PG_PORT` change (needs Docker).
- `ENVIO_PG_MAX_CONNECTIONS=4000000000` aborts on a failed allocation instead of a validation error; `MAX_PARTITION_SIZE=0` errors without naming the variable.
- Two RPC urls on one host share the source name `RPC (host)`, merging their metrics; `get_block_hashes` may retry an unusable failure forever.
- `polling_interval: 0` polling with no sleep; `result: null` for an empty `eth_getLogs` treated as malformed.

## Coverage

Sixteen review passes over four waves read the Rust CLI and runtime (`packages/cli/src`), the ReScript runtime
(`packages/envio/src`), `index.d.ts`, the init templates and the user skills. Not read by anyone:
`packages/build-envio` (release packaging), the `#[cfg(test)]` halves of the Rust files, part of `clock.rs`
(the virtual clock), `tui/logo.rs`, and parts of `chain_buffer/tables/table.rs`. Not exercised: Docker
container paths (no Docker here), interactive `envio init` prompts, and `--package-manager npm|yarn|bun`.

The reviewers left these behind on the local test services: Postgres database `envio-review-pg-en` (needed by
`Pg_GetWhereCollation`) and schemas `fin_*` in `envio-dev`; ClickHouse databases `fin_ch_2`, `fin_ch_4`.
