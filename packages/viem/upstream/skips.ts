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
};

export const skips: Skip[] = [];
