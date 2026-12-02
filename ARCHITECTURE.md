# Fetching architecture

How a chain's data gets from a backend into the indexer, and where each piece
lives. Paths are relative to `packages/`.

## Layers

Imports point down. `cli/src/layers.rs` fails the build when a Rust file
imports from a layer above it.

| Layer | Rust (`cli/src/`) | ReScript (`envio/src/`) |
| --- | --- | --- |
| Loop | | `run/IndexerLoop`, `run/ChainState`, `fetching/ChainFetching` |
| Fetch planning: partitions, next queries, frontier | `fetching/` (`fetch_state.rs`, `optimized_partitions.rs`; `js.rs` is the napi surface) | `fetching/FetchState` (binding) |
| Source control: which source, retries | | `sources/SourceManager` |
| Heights: polled, or pushed by a stream | `sources/heights/` (`feed`, `stream`, `hypersync_sse`, `rpc_ws`, napi in `js`) | `sources/HeightFeed` (binding) |
| Source contract | `sources/failure.rs`, `sources/source.rs` | `sources/Source`, `sources/ChainSources`, `sources/SimulateSource` |
| Clients | `sources/evm_hypersync/`, `sources/evm_rpc/`, `sources/fuel_hypersync/`, `sources/svm_hypersync/` | |
| Chain data | `chain_buffer/` (`tables/`, `matching/`, `selection/`, `decode/`), `address_store/` | `chainBuffer/` (`ChainBuffer`, `BufferPage`, `ChainRegistrations`, `AddressStore`) |
| Ecosystems | `ecosystems/` (`evm/`, `fuel/`, `svm/`) | `ecosystems/` (`Evm`, `Fuel`, `Svm` and their `*EventItem` modules) |

The ecosystem modules import nothing from the runtime above them; the chain
data imports no source; nothing below fetch planning imports it; nothing below
the loop reads the environment.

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

Clients never retry or sleep themselves: every wait runs on SourceManager's
clock, which tests move by hand.

## Heights

Each source has a height feed (`cli/src/sources/heights/feed.rs`): it answers
waits for a height above a known one, polls the source while nothing covers it,
and keeps the source's height stream (HyperSync SSE or an RPC's `ws`
`newHeads`) connected through `stream.rs` once a realtime wait asks for one.
A production source's polls and streams never leave Rust.

The napi boundary is the `HeightFeed` class and its waiters. Everything the
feed asks of JavaScript goes through one `dispatch` function per feed: answer a
wait, ask a source implemented in JavaScript for its height, open or close that
source's stream. A call from JavaScript passes `dispatch`, and what it sets off
is dispatched before it returns, so JavaScript sees the same order it did when
the feed was ReScript. What the feed sets off on a Rust thread reaches
`dispatch` on a later turn, and the feed decides whether polling is still owed
only once JavaScript has had the answer.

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
