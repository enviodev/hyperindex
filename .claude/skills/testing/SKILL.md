---
name: testing
description: >-
  Use when writing, running or debugging a test in `packages/envio-tests` or
  `scenarios/`: which test rung to pick, the command for one test, virtual
  time, reading a run's captured logs.
---

# Testing

Reproduce from outside in: real `config.yaml`, `schema.graphql` and handler source, never a call into an internal module. Pick the highest rung that reproduces. Run it and watch it fail before touching the source: a test that passes has reproduced nothing yet.

## Rungs

1. **User API** (default). `InternalTestIndexer.fromUserApi(~configYaml, ~schema, ~handlers, ~test)`: user YAML, schema, handler and test source, type-checked and executed with the real `createTestIndexer()`. No codegen, no database. Copy `packages/envio-tests/test/testIndexer/TokenIndexer_test.res`.
2. **Scenario**. `Scenario.make(~configYaml, ~schema, ~handlers)`, then `scenario->Scenario.it("name", ~sources=[...], async (~indexer, ~source) => ...)`: the real indexer loop and real storage over a `ScriptedSource` per chain: Rust routes each reply it scripts to the chain's registrations. The source holds one chain and reports its block hashes as the real clients do, every block of the reorg window included. Fork it with `mock.reorg(~fromBlock)`, then script replies and lookups as usual: every later one reads the new chain. `RespondUnchecked` and `resolveGetBlockHashes` are only for a source that contradicts itself. For a bug in the loop itself: fetching, reorgs, batching, writes. Copy `packages/envio-tests/test/sources/NewBlockWait_test.res`. For the real Rust clients, serve the chain from local servers with `ServedEvmChain`, as in `packages/envio-tests/test/sources/SourceFailureMatrix_test.res`.
3. **End to end**. `scenarios/e2e_test` and `packages/e2e-tests`, for what the rungs above can't mock: Hasura, Docker, the CLI itself. CI runs them against real services.

Tests live in `packages/envio-tests/test/<area>/` by what they exercise: `sources/`, `fetching/`, `handlers/`, `reorgs/`, `storage/`, `run/`, `testIndexer/`, `config/`, `svm/`, `fuel/`, `e2e/`, and `live/` for real endpoints that need `ENVIO_API_TOKEN`.

## Commands

```bash
# from packages/envio-tests
pnpm rescript && pnpm vitest run test/sources/NewBlockWait_test.res.mjs
pnpm rescript && pnpm vitest run test/sources/NewBlockWait_test.res.mjs -t "test name"
ENVIO_TEST_STORAGE=clickhouse pnpm vitest run test/sources/NewBlockWait_test.res.mjs   # or `both`; Postgres is the default
pnpm lint
```

```bash
# from the repo root
(cd scenarios/e2e_test && pnpm exec envio codegen && pnpm test)
(cd scenarios/test_codegen && pnpm exec envio codegen && pnpm test)
pnpm test:cli
```

- Always name the test file. `-t` alone imports all of them before it filters: over three minutes against two seconds.
- `scenarios/test_codegen` type-checks the generated code.
- A Rust change needs no manual build: the `vitest` setup in `packages/envio-tests` and the `envio` bin each run `cargo build --lib` first, unless a prebuilt `envio-<platform>` package is installed, as it is in CI.
- `pnpm lint` takes about a second. The push check runs it, and CI runs it as the step "Lint test inputs" ahead of the tests.
- A change to fetching or a hot loop is measured with open-indexer-benchmark cases: old `main`, current `main`, the branch. The benchmark is its own repository, https://github.com/enviodev/open-indexer-benchmark: clone it outside this one and run a case with `node cases/<case>/run.ts envio`, which reads `ENVIO_API_TOKEN` from the environment. Its reliability suite rewrites the chain under the indexer and needs no token.

## Virtual time

Scenarios run the indexer's timers on a clock only the test moves: nothing the indexer schedules fires until `await indexer.advanceTime(ms)`.

- Answer a chain's first height: `await Scenario.resolveInitialHeight(~source=source(1), ~head=300)`.
- Name each height call at the step that causes it: `await mock.expectNewHeightCalls(n)`, or `expectNewHeightCallsAtLeast(n)` where jitter decides the count. Wait for queries the same way: `await mock.expectItemsQueries([...])`.
- Assert that something did not happen only after `await indexer.advanceTime(ms)` over the window it would happen in, `0` when no timer stands before it. It fires what is due and returns once nothing has moved for a while, Rust work and its calls into JavaScript included. It waits out a database call or a source's request still on the network for up to 2 s of real time before counting it as held by the test, so it also settles a run that the test holds on a storage call, which `waitUntilIdle` would wait out.
- A scenario on real servers keeps their I/O real and the indexer's timers virtual: poll for what the I/O brings with `Scenario.waitUntil` (or `Scenario.waitUntilAsync` for a condition that awaits, such as a metric), and advance the clock for the rest, with no real wait between steps. Copy `packages/envio-tests/test/sources/HeightStreamServed_test.res`.
- A mock that answers the indexer until it stops asking, such as a rollback's lookups and refetch, uses `Scenario.answerUntilSettled(~indexer, ~source, answer)`: it answers in waves, settling between them, and ends on the indexer's state rather than after a number of turns. `indexer.getRollbackReadyPromise()` settles first, so nothing needs a turn before it.
- The lint refuses the shortcuts, and each message names the replacement: a zero delay or a poll before a mock step, any other zero delay outside a poll (use `advanceTime(0)`; a `for` loop is a poll only where an `if` inside it guards the wait), real time in a scenario, a fixed real wait in a scenario test even with a `// Real time:` reason (only a poll may wait on real time), a real wait after `advanceTime`, a deadline poll written by hand (use `Scenario.waitUntil`), a handler that waits with `Utils.delay` outside a poll (time it with `indexer.delay` and `advanceTime`), a duration asserted as more than zero.
- A failure prints the clock's pending timers, its timeline and how far to advance. `ENVIO_TEST_SEED=<seed>` replays a run's jitter.

## Logs

Logs never reach the test output; each run captures its own. `indexer.infoAndAboveLogs()` gives info and above as `{msg, params}`, `indexer.allLogsAsJson()` every line, trace included. A failing run's message ends with `Logs: <path>`, a `.test-logs/*.jsonl` file: read it only when the failure needs it.

## ReScript in tests

- ReScript 12 syntax and docs, never ReasonML.
- `try`/`catch` is an expression: use its value, not a ref set inside it.
