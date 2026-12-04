# Fetching architecture

How a chain's data gets from a backend into the indexer, and where each piece
lives. Paths are relative to `packages/`.

## Layers

Imports point down. `cli/src/layers.rs` fails the build when a Rust file
imports from a layer above it.

| Layer | Rust (`cli/src/`) | ReScript (`envio/src/`) |
| --- | --- | --- |
| Fetch loop: cross-chain budget, each chain's queries and responses | `fetching/` (`fetcher.rs`, `chain.rs`; napi in `fetcher_js.rs`) | `fetching/Fetcher` (binding), wired in `run/IndexerLoop` |
| Fetch planning: partitions, next queries, frontier | `fetching/` (`fetch_state.rs`, `optimized_partitions.rs`; a chain's parameters cross in `fetch_state_js.rs`) | `fetching/FetchState` (selection types, notices) |
| Source control: which source, retries, new-block waits | `fetching/source_manager.rs` (napi in `source_manager_js.rs`) | `sources/SourceManager` (binding) |
| Heights: polled, or pushed by a stream | `sources/heights/` (`feed`, `stream`, `hypersync_sse`, `rpc_ws`) | |
| Source contract | `sources/data_source.rs`, `sources/failure.rs`, `sources/source.rs`, `sources/js_source.rs` | `sources/Source`, `sources/JsSource`, `sources/ChainSources`, `sources/SimulateSource` |
| Clients | `sources/evm_hypersync/`, `sources/evm_rpc/`, `sources/fuel_hypersync/`, `sources/svm_hypersync/` | |
| Chain data | `chain_buffer/` (`tables/`, `matching/`, `selection/`, `decode/`), `address_store/` | `chainBuffer/` (`ChainBuffer`, `BufferPage`, `ChainRegistrations`, `AddressStore`) |
| Ecosystems | `ecosystems/` (`evm/`, `fuel/`, `svm/`) | `ecosystems/` (`Evm`, `Fuel`, `Svm` and their `*EventItem` modules) |

The ecosystem modules import nothing from the runtime above them; the chain
data imports no source; nothing below `fetching/` imports it; nothing in Rust
reads the environment but `env.rs`.

## The fetch loop

The whole loop runs in Rust. `Fetcher` hands out the indexer-wide buffer
budget each tick, furthest-behind chain first, and runs each chain's queries
and new-block waits on its `SourceManager`. A response merges into the chain's
buffer, updates its fetch state, and sets off what lies outside fetching as a
`Fetcher.event` to ReScript: processing, a contractRegister run, a rollback,
or a failure that stops the indexer.

ReScript's `ChainState` keeps the chain's processing state and holds one
handle for its fetching: Rust's `ChainFetch`, which owns the chain's fetch
state and shares its buffer and address store. Processing, rollback and
contractRegister read and change the fetch state through it. `ChainState`
tells it the three processing facts fetching reads as they move: the
processing block number, the chain's density, and entry into the reorg
threshold. `IndexerState` tells `Fetcher` the run's state: stop, reorg,
realtime. On a reorg that rolls back, Rust pauses fetching and drops in-flight
queries as it detects it, before ReScript hears of it.

While ReScript still changes that shared state in steps of its own (a batch,
a rollback, a contractRegister run), the loop runs on the JavaScript thread
(`cli/src/js_thread.rs`): its tasks are polled there one at a time, in the
order they woke, and what a step hands to JavaScript (a fetch event, a call to
a JavaScript source) is delivered right after it. A response is handled whole
between two JavaScript steps, as when the loop was ReScript's. The I/O a task
awaits, a production source's request included, runs on the tokio runtime. A
call from JavaScript that wakes the loop (a source's answer, a fetch tick)
runs what it woke before it returns.

## The source contract

Every production source is one Rust `Source`, built for a chain by
`ChainSources.fromConfig` from the chain's source config. ReScript wraps
it as a `Source.t`; tests and the simulate source implement `Source.t` in JS.

A call answers with a `Source.outcome`: a `result` and the `requestStats` the
call made, which count towards the source's metrics either way. An expected
failure is a `Source.failure`, which crosses napi as a tagged object in the
ReScript variant's own shape:

| Failure | SourceManager does |
| --- | --- |
| `RateLimited({resetMs})` | waits for the reset, asks again |
| `BehindHead({blockNumber})` | backs off quietly, fails over after 12 tries |
| `NarrowRange({toBlock, attemptedToBlock})` | asks again for the narrower range at once |
| `Backoff({message, backoffMillis?, cause?})` | waits `backoffMillis`, or its own schedule, and asks again |
| `WrongSourceForQuery({message})` | tries another source for this query |
| `Unusable({message, blockNumber?})` | stops using the source |

An exception escaping a source is a bug, and stops the indexer.

A source written in JavaScript (a test's `MockSource`, the `simulate` source)
reaches Rust through `JsSource`: every call crosses as a tagged object through
one dispatch function, on the JavaScript thread in the order the loop made
it, and the answer comes back with the call's id.

Clients never retry or sleep themselves: every wait runs on SourceManager's
clock, which tests move by hand.

## Heights

Each source has a height feed (`cli/src/sources/heights/feed.rs`): it answers
waits for a height above a known one, polls the source while nothing covers it,
and keeps the source's height stream (HyperSync SSE or an RPC's `ws`
`newHeads`) connected through `stream.rs` once a realtime wait asks for one.
A production source's polls and streams never leave Rust.

The feed has no napi surface of its own: `SourceManager` holds one per source
and waits on it directly.

## Time

Time is Rust's (`cli/src/clock.rs`). ReScript's `Clock.t` carries the Rust
clock it reads from, `Clock.real` included, and hands it to Rust code that
sleeps. In a test the clock is virtual: one queue holds the timers both sides
arm, and the test's settle loop waits while Rust work on the clock is runnable
or a call it made to JavaScript hasn't run (`VirtualClock.busy`).

## Configuration

ReScript never reads the environment. Rust reads and validates every variable
the runtime uses in `cli/src/indexer_env.rs` (through `cli/src/env.rs`, the
one module that touches it), and `Config.fromPublic` takes the result as
`config.env` (`IndexerEnv.t`). Sources get theirs on each chain's source config
(`Config.hyperSync`, an RPC's `syncConfig`).

## Where the rest lives

ReScript (`envio/src/`): entry points (`Envio`, `Api`, `Bin`, `Main`, `Core`,
`Config`, `IndexerEnv`, `Internal`) sit at the root; `run/` is the process and
its whole-indexer state (worker, supervisor, server, metrics); `processing/`
runs handlers over a batch and rolls back; `handlers/` loads and registers user
code; `storage/` writes and reads (`storage/db/` holds tables and SQL);
`testing/` is `createTestIndexer` and simulate; `utils/` is shared primitives.

Rust (`cli/src/`): `storage/` is the storage service with its backends
(`postgres/`, `clickhouse/`, `columnar/`); `codegen/` renders the generated
project files; `config_parsing/` turns config.yaml into the config the runtime
reads; `executor/`, `cli_args/` and `commands.rs` are the CLI.
