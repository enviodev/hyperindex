// viem tests that run.ts skips: each checks something envio/viem cannot be
// held to through viem's public API (an internal helper, internal state).
// Each skipped behaviour that is still observable from outside has a
// black-box equivalent in `blackbox/`.

export type Skip = {
  /** The test file, relative to viem's repository root. */
  file: string;
  /** The title as written in `test('<title>', ...)`. */
  test: string;
  reason: string;
  /**
   * What the skipped test does that later tests in its file depend on, run
   * in its place as a test of its own.
   */
  leaves?: string;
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
];
