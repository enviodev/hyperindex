# HyperIndex

The contributor guide, for people and agents. A rule that a tool checks is not written here: the compiler, `pnpm lint`, clippy, the formatter and the push check each say what they want and how to fix it.

## Direction

- The runtime is moving from ReScript (`packages/envio/src`) to Rust (`packages/cli/src`). New runtime logic goes in Rust. ReScript changes are bindings, wiring and deletion. Judge a design against the all-Rust end state.
- Run state has one owner: the engine (`packages/cli/src/engine`) keeps it in one `IndexerState` behind one lock, taken only at entry points. Fetching keeps no state: it plans, executes and applies on what the engine lends it.
- The napi boundary (`#[napi]` exports and `Core.addon`) is internal, not a published API. Change both sides for the better shape, and keep its surface small.
- No in-place migrations: on a schema or config change the user resyncs from scratch. The exceptions are per chain (`packages/cli/src/indexer/resume_plan.rs`): `envio start --chain <id>` adds a chain new to config.yaml to an existing schema when it names only that chain, and `envio start --chain <id> --restart` deletes the chain's data and indexes it again under its current config. `packages/envio-tests/test/storage/Migration_test.res` states what a restart does with each kind of config change.

## A change

- Starts with a test that fails on `main`, driven from outside: real `config.yaml`, `schema.graphql` and handler source. Write it, run it and watch it fail before the first source edit. If it can't be reached from outside, say so before fixing. Link the issue above the case: `// https://github.com/enviodev/hyperindex/issues/N`.
- Does one thing, cleanly. Take the smallest fix that fits the architecture, never a workaround around an internal API. When the clean fix is a bigger rewrite, say what it would take and let the maintainer pick.
- Finishes in one pull request what it makes stale: docs, call sites, this file. A bug of the same class found in the same file is fixed with it and named in the description. Any other finding: ask once, with the list, whether to fix it here or later.
- Fixes the class, not the instance: a bug fix brings the lint or the type that stops the next one. A flaky check is fixed, never re-run.
- Names say what the thing does, spelled out, so a reader needs no other context: `entityIdToKey`, not `idKey`. Longer and clear beats short. A state or enum variant says what is happening or what it waits for: `WaitingForStorageWrites`, not `Waiting`; `RunningHandlers`, not `Running`. Types do the same: a domain type over a bare primitive, invalid states unrepresentable.
- Text a user reads (an error, CLI help, a log line) uses the user's words and names the next action. An AI agent should be able to act on it. Envio commands we print or document spell flags out: `--restart`, not `-r`.
- A user-visible change updates `packages/envio/index.d.ts` and the user skills under `packages/cli/templates/static/shared/.claude/skills` in the same pull request.
- A user skill holds what an agent needs before writing code. What a user learns only on hitting an error goes in the error message, which states the problem and the fix: never a skill. Steps for code the user must change, such as a migration a warning asks for, stay in the skill. Every skill line is context every user pays for.
- A test checks the whole value with one assert. A comment is for what the code cannot show: a constraint, an invariant, a quirk of something we don't own.

## Working with the maintainer

- Decide what is yours and say what you chose, tooling choices included. Ask only what is the maintainer's: a behaviour change, a public name, a default, scope, splitting or folding a pull request. Verify the facts first, and ask with the concrete case and a code example.
- Open a pull request when asked. Never merge or close one.
- Once it exists, keep it current without asking: watch CI and fix failures, merge `main` on a conflict, fix the review comments worth fixing and reply on every thread. After each push, update its description and the overview page. Name every new metric, env var, exported type, log line and config key in the description.
- A plan, in plan mode or asked for in chat, is extremely concise (sacrifice grammar), ends with unresolved questions if any, and finishes by running tests.
- The maintainer often dictates: read an odd word by sound ("code reddit" is CodeRabbit).

## Where things are

- Rust CLI: `packages/cli`. Runtime: `packages/envio`, with its tests in `packages/envio-tests`. Setup every contributor needs lives in the repo, not in one person's environment.
- Rust imports point down the layers that `packages/cli/src/layers.rs` checks: `packages/cli/src/engine` owns the run and runs batches, rollbacks and backfill to realtime; `packages/cli/src/fetching` plans each chain's queries and picks its source; `packages/cli/src/sources` holds the source contract, height feeds and the HyperSync and RPC clients; `packages/cli/src/chain_buffer` and `packages/cli/src/address_store` keep fetched chain data; `packages/cli/src/ecosystems` holds what differs for EVM, Fuel and SVM. Outside the layers, `packages/cli/src/storage` holds the Postgres and ClickHouse backends, and `packages/cli/src/codegen`, `packages/cli/src/config_parsing` and `packages/cli/src/executor` are the CLI. `packages/cli/src/indexer` runs the process: `run.rs` starts a run, `handler_threads.rs` opens the run to the JavaScript threads that run handlers (`packages/cli/src/engine/handler_threads.rs` decides when one starts, which chains it runs and when it ends), and `packages/cli/src/process_end.rs` is the only listener for the process ending. No handler runs on the main thread of `envio start`: `packages/cli/src/heap_guard.rs` can end a worker that takes all memory, and not the main thread. In ReScript, `packages/envio/src/run` is what a run asks of JavaScript (`CliHost.res`) and the binding to the Rust runtime, `HandlerThreads.res` starting the threads and `HandlerWorker.res` being one, `packages/envio/src/processing` runs handlers and keeps the in-memory store, `packages/envio/src/handlers` loads user code, `packages/envio/src/storage` writes and reads, and `packages/envio/src/testing` is `createTestIndexer` and simulate.
- Edit `packages/cli/templates/` or `packages/envio/`, never the output under `<project>/.envio/`. Read `.res` modules; ignore compiled `.js`.
- Credentials come from the environment: `ENVIO_API_TOKEN` is the HyperSync and HyperRPC token that `test/live/` and open-indexer-benchmark read. Run `env` before saying one is missing.
- `pnpm`, not `npm` or `npx`. A fresh checkout needs `pnpm install` once. A Rust change needs no manual build: the tests and the `envio` bin run `cargo build --lib` themselves, unless a prebuilt `envio-<platform>` package is installed, as it is in CI.
- One test: `cd packages/envio-tests && pnpm rescript && pnpm vitest run test/<area>/<Name>_test.res.mjs -t "name"`. Name the file: `-t` alone imports every test file, minutes against seconds. CI runs the full suite; locally run only what the change touches, and format only the files you changed.
