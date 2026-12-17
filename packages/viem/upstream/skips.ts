// viem tests that run.ts skips: each checks something envio/viem cannot be
// held to through viem's public API (an internal helper, internal state).
// Each skipped behaviour that is still observable from outside has a
// black-box equivalent in `blackbox/`.

export type Skip = {
  /** The test file, relative to viem's repository root. */
  file: string;
  /** The title as written in `test('<title>', ...)`. */
  test: string;
  /**
   * The title, as written, of the `describe` block the test is in, where
   * the file has another test of that title before it.
   */
  describe?: string;
  reason: string;
  /**
   * What the skipped test does that later tests in its file depend on, run
   * in its place as a test of its own.
   */
  leaves?: string;
  /**
   * An assertion, as written in the test, that is taken out instead of the
   * test being skipped: the rest of the test runs.
   */
  drops?: string;
};

// viem's multicall tests that spy on, or mock, its own readContract
// module, which envio/viem's multicall doesn't call: it sends aggregate3
// natively. test/client.test.ts compares multicalls' requests and results
// with viem's: concurrent ones, split by batch size, and failing ones.
const multicallSpies = [
  "default",
  "batches concurrent multicalls",
  "does not batch incompatible concurrent multicalls",
  "preserves concurrent failure boundaries",
  "respects batch size across concurrent multicalls",
  "args: batchSize",
  // Twice: once with allowFailure.
  "`aggregate3` call failure",
  "`aggregate3` call failure",
];

// viem's batch call tests, through an envio/viem client, count the requests
// of viem's client with a spy on its `request`, which the envio/viem client
// doesn't call: the count is dropped and the results are checked.
// test/client.test.ts compares the HTTP requests of batched calls with
// viem's.
const callBatchSpies = [
  "default",
  "args: blockNumber",
  "args: no address, no data, aggregate3 sig, other properties",
  "contract revert",
  "client config",
  "no chain on client",
  "chain not configured with multicall",
  "args: stateOverride",
];

// viem's call tests that mock the request of viem's client, whose result
// is then the mock's: through an envio/viem client, it is the node's.
const callMocks = [
  { test: "args: requestOptions" },
  { test: "args: requestOptions abort error is not wrapped" },
  { describe: "batch call (deployless: %s)", test: "args: requestOptions" },
  { describe: "batch call (deployless: %s)", test: "args: stateOverride for multicall address" },
];

export const skips: Skip[] = [
  ...multicallSpies.map((test) => ({
    file: "src/actions/public/multicall.test.ts",
    test,
    reason: "spies on viem's own readContract module, which envio/viem's multicall doesn't call",
    // Its reset of every mock, the mocked error helpers of viem's setup
    // included, is what later tests' error snapshots print.
    ...(test === "args: batchSize" ? { leaves: "vi.resetAllMocks()" } : {}),
  })),
  {
    file: "src/clients/transports/http.test.ts",
    test: "behavior: dedupe",
    // test/client.test.ts compares deduplicated requests with viem's.
    reason: "expects request ids from viem's own counter, which the test resets; envio/viem's native requests count on a counter of their own",
  },
  ...callBatchSpies.map((test) => ({
    file: "src/actions/public/call.test.ts",
    test,
    describe: "batch call (deployless: %s)",
    reason: "counts the requests of viem's client, which the envio/viem client doesn't make",
    drops: "expect(spy).toBeCalledTimes",
  })),
  ...callMocks.map((test) => ({
    file: "src/actions/public/call.test.ts",
    ...test,
    reason: "mocks the request of viem's client, which the envio/viem client doesn't call",
  })),
  {
    file: "src/actions/public/call.test.ts",
    test: "default",
    describe: "getRevertErrorData",
    reason: "tests getRevertErrorData, a helper of viem's call module that envio/viem doesn't export, with the vendored viem's error classes the test is given",
  },
];
