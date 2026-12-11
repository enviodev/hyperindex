# Fetching architecture

How a chain's data gets from a backend into the indexer, and where each piece
lives. Paths are relative to `packages/`.

## Layers

Imports point down. `cli/src/layers.rs` fails the build when a Rust file
imports from a layer above it.

| Layer | Rust (`cli/src/`) | ReScript (`envio/src/`) |
| --- | --- | --- |
| The indexer: storage, startup, building and starting each chain | `indexer/` (the one napi class, `Indexer`, in `mod.rs`; its storage methods in `storage.rs`; `start` and the running indexer's methods in `runtime.rs`) | `run/Indexer` (`make`), `bindings/StorageClient`, `run/Runtime` (`start`, the requests and answers) |
| Processing loop: batches, rollbacks, contractRegister runs, backfill to realtime | `processing/` (`indexer.rs`, `chain.rs`, `batch.rs`, `checkpoints.rs`; what it asks of JavaScript in `host.rs`) | answered in `run/RuntimeHost` |
| Fetch loop: cross-chain budget, each chain's queries and responses | `fetching/` (`fetcher.rs`, `chain.rs`) | |
| Fetch planning: partitions, next queries, frontier | `fetching/` (`fetch_state.rs`, `optimized_partitions.rs`; what a chain starts from in `chain_parts.rs`) | |
| Source control: which source, retries, new-block waits | `fetching/source_manager.rs` (its timing and the JavaScript-made sources cross in `source_manager_js.rs`) | |
| Heights: polled, or pushed by a stream | `sources/heights/` (`feed`, `stream`, `hypersync_sse`, `rpc_ws`) | |
| Source contract | `sources/data_source.rs`, `sources/failure.rs`, `sources/source.rs`, `sources/js_source.rs` | `sources/Source`, `sources/JsSource`, `sources/SimulateSource` |
| Clients | `sources/evm_hypersync/`, `sources/evm_rpc/`, `sources/fuel_hypersync/`, `sources/svm_hypersync/` | |
| Chain data | `chain_buffer/` (`tables/`, `matching/`, `selection/`, `decode/`), `address_store/` | `chainBuffer/` (`ChainBuffer`, `BufferPage`, `ChainRegistrations`, `AddressStore`) |
| Ecosystems | `ecosystems/` (`evm/`, `fuel/`, `svm/`) | `ecosystems/` (`Evm`, `Fuel`, `Svm` and their `*EventItem` modules) |

The ecosystem modules import nothing from the runtime above them; the chain
data imports no source; nothing below `processing/` imports it, and nothing
below `fetching/` imports that; nothing in Rust reads the environment but
`env.rs`.

## The processing loop

Rust leads. JavaScript holds one `Indexer`. `Indexer.make` opens the
storage, makes it fit the config and resumes where each chain starts and the
addresses it indexes, which stay in Rust; `indexer.start` takes each chain's
registrations and the sources JavaScript made for it, builds the chain's
address store, buffer, Rust sources and fetch state, and starts the loops. From then on JavaScript answers what the indexer asks through one
dispatch function. The
runtime decides when a batch runs and builds it, finds a reorg's depth and
rolls the chains back, runs contractRegister handlers over a chain's backlog,
and moves the run from backfill through FinalizingIndexes to realtime.

What it asks (`HostRequest` in `host.rs`) is only what JavaScript keeps: run a
batch's handlers and queue its write, run contractRegister handlers over items,
read and arm a rollback against storage and the in-memory store, finalize the
backfill, exit. Each request with an id waits for `Runtime.answer` with it; the
rest (stage chain metadata, arrived at the head, failed) it only takes note of.
An error answering a request goes to `HostState.errorExit`, which stops the
runtime.

The safe checkpoints and every chain's progress live in Rust; the committed
frontier, the pending writes and the in-memory store stay in ReScript. A batch
carries the blocks it covers, not checkpoint ids: handlers stamp each change
with its chain and block, and the write numbers the checkpoints from the
committed frontier (`storage/WriteCheckpoints`), then reports them back to Rust
once committed. Items cross as built columns, read into handler items in
JavaScript.

## The fetch loop

The whole loop runs in Rust. `Fetcher` hands out the indexer-wide buffer
budget each tick, furthest-behind chain first, and runs each chain's queries
and new-block waits on its `SourceManager`. A response merges into the chain's
buffer, updates its fetch state, and sets off what lies outside fetching as a
`FetchEvent` to the processing loop: processing, a contractRegister run, a
rollback, or a failure that stops the indexer.

Each chain's `ChainFetch` owns its fetch state and shares its buffer and
address store; the processing loop's `Chain` reads and changes the fetch state
through it, and tells it the facts fetching reads as they move: the processing
block number, the chain's density, and entry into the reorg threshold. On a
reorg that rolls back, fetching pauses and drops in-flight queries as it
detects it.

Both loops run on the JavaScript thread (`cli/src/js_thread.rs`): their tasks
are polled there one at a time, and what a step hands to JavaScript (a request,
a call to a JavaScript source) is delivered right after it. A task woken on the
JavaScript thread runs in that run, in wake order; one woken on another thread
waits for the next JavaScript turn, which runs them in their own wake order
after what the thread itself queued. The I/O a task awaits, a production source's request included, runs
on the tokio runtime, and a batch's items are built off the thread. A call from
JavaScript that wakes a loop (an answer, a source's answer) runs what it woke
before it returns.

## The source contract

Every production source is one Rust `Source`, built for a chain by
`indexer.start` from the chain's source config, and never reaches JavaScript.
Tests and the simulate source implement the calls in JS, as a `Source.t`,
which JavaScript makes and hands to `indexer.start`.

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

ReScript's `Clock.t` carries a Rust clock (`cli/src/clock.rs`), `Clock.real`
included, and hands it to Rust code that sleeps. Real time and randomness are
read on each side (`performance.now()` and `Math.random()`, `Instant` and a
seeded generator), and nothing crosses napi. In a test
the clock is virtual: one queue holds the timers both sides arm, and the
test's settle loop waits while Rust work on the clock is runnable or a call it
made to JavaScript hasn't run (`VirtualClock.busy`).

## Configuration

ReScript never reads the environment. Rust reads and validates every variable
the runtime uses in `cli/src/indexer_env.rs` (through `cli/src/env.rs`, the
one module that touches it), and `Config.fromPublic` takes the result as
`config.env` (`IndexerEnv.t`). Sources get theirs on each chain's source config
(`Config.hyperSync`, an RPC's `syncConfig`).

## Where the rest lives

ReScript (`envio/src/`): entry points (`Envio`, `Api`, `Bin`, `Main`, `Core`,
`Config`, `IndexerEnv`, `Internal`) sit at the root; `run/` is the process and
its host state (worker, supervisor, server, metrics, the runtime's binding and
what answers it); `processing/` runs handlers over a batch and keeps the in-memory
store; `handlers/` loads and registers user
code; `storage/` writes and reads (`storage/db/` holds tables and SQL);
`testing/` is `createTestIndexer` and simulate; `utils/` is shared primitives.

Rust (`cli/src/`): `storage/` is the storage service with its backends
(`postgres/`, `clickhouse/`, `columnar/`); `codegen/` renders the generated
project files; `config_parsing/` turns config.yaml into the config the runtime
reads; `executor/`, `cli_args/` and `commands.rs` are the CLI.
