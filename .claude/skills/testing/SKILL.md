---
name: testing
description: >-
  Use when writing, running or debugging a test in `packages/black-box-tests`,
  `packages/envio-tests` or `scenarios/`: which test rung to pick, the command for one test, virtual
  time, reading a run's captured logs.
---

# Testing

Reproduce from outside in: real `config.yaml`, `schema.graphql` and handler source, never a call into an internal module. Pick the highest rung that reproduces. Run it and watch it fail before touching the source: a test that passes has reproduced nothing yet.

## Rungs

1. **User project** (default). `packages/black-box-tests`, plain TypeScript against the installed `envio`, which CI points at the published artifact. A project fixture, `fixtures/<name>/` with `config.yaml`, `schema.graphql`, `src/handlers/*.ts` and `test/*.test.ts`, goes through `envio codegen`, `tsc` and `vitest run` with `runProject`: copy `fixtures/reserved-names` and its case in `test/config/projects.test.ts`. A config codegen rejects is a `runCodegen` case asserting all of its output: copy `test/config/ConfigValidation.test.ts`.
2. **User API with internals**. `InternalTestIndexer.fromUserApi(~configYaml, ~schema, ~handlers, ~test)` in `packages/envio-tests`, only when the test also reads internal state, such as the parsed `Config.t`. No codegen, no database. Copy `packages/envio-tests/test/testIndexer/TokenIndexer_test.res`.
3. **Scenario**. `Scenario.make(~configYaml, ~schema, ~handlers)`, then `scenario->Scenario.it("name", ~sources=[...], async (~indexer, ~source) => ...)`: the real indexer loop and real storage over a `MockSource` per chain. For a bug in the loop itself: fetching, reorgs, batching, writes. Copy `packages/envio-tests/test/sources/NewBlockWait_test.res`. For the real Rust clients, serve the chain from local servers with `ServedEvmChain`, as in `packages/envio-tests/test/sources/SourceFailureMatrix_test.res`.
4. **End to end**. `scenarios/e2e_test` and `packages/e2e-tests`, for what the rungs above can't mock: Hasura, Docker, the CLI itself. CI runs them against real services.

Tests live in `packages/black-box-tests/test/<area>/` and `packages/envio-tests/test/<area>/` by what they exercise: `sources/`, `fetching/`, `handlers/`, `reorgs/`, `storage/`, `run/`, `testIndexer/`, `config/`, `svm/`, `fuel/`, `e2e/`, and `live/` for real endpoints that need `ENVIO_API_TOKEN`.

## Commands

```bash
# from packages/envio-tests
pnpm rescript && pnpm vitest run test/sources/NewBlockWait_test.res.mjs
pnpm rescript && pnpm vitest run test/sources/NewBlockWait_test.res.mjs -t "test name"
ENVIO_TEST_STORAGE=clickhouse pnpm vitest run test/sources/NewBlockWait_test.res.mjs   # or `both`; Postgres is the default
pnpm lint
```

```bash
# from packages/black-box-tests
pnpm vitest run test/config/ConfigValidation.test.ts
pnpm vitest run test/config/ConfigValidation.test.ts -t "test name"
pnpm test   # tsc, then every case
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
- The lint refuses the shortcuts, and each message names the replacement: a zero delay or a poll before a mock step, real time in a scenario, a handler that waits with `Utils.delay`, a duration asserted as more than zero.
- A failure prints the clock's pending timers, its timeline and how far to advance. `ENVIO_TEST_SEED=<seed>` replays a run's jitter.

## Logs

Logs never reach the test output; each run captures its own. `indexer.infoAndAboveLogs()` gives info and above as `{msg, params}`, `indexer.allLogsAsJson()` every line, trace included. A failing run's message ends with `Logs: <path>`, a `.test-logs/*.jsonl` file: read it only when the failure needs it.

## ReScript in tests

- ReScript 12 syntax and docs, never ReasonML.
- `try`/`catch` is an expression: use its value, not a ref set inside it.
