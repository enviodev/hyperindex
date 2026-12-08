// What `createEffect` accepts in each mode, as TypeScript and the runtime tell a
// user who gets an option wrong.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: effect-options
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`,
  ~schema=`
type Probe {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";
indexer.onEvent({ contract: "Token", event: "Transfer" }, async () => {});
`,
  ~test=`
import { describe, it } from "vitest";
import { createEffect, S } from "envio";

const read = {
  name: "getSymbol",
  mode: "readWithSpeculativeInput",
  crossChain: false,
  input: S.string,
  output: S.string,
  rateLimit: false,
  timeout: { seconds: 30 },
  retry: {
    backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
    giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
  },
} as const;

const delivery = {
  name: "notify",
  mode: "durableDeliveryAfterCommit",
  crossChain: false,
  input: S.string,
  rateLimit: false,
  timeout: { seconds: 30 },
  ordering: "unordered",
  retry: {
    backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
    giveUpAfter: { hours: 1 },
  },
} as const;

const fn = async () => "x";
const message = (define: () => unknown) => {
  try {
    define();
    return "defined";
  } catch (error) {
    return (error as Error).message;
  }
};

describe("createEffect", () => {
  it("defines a read and a deprecated effect", (t) => {
    // A duration of several units adds up.
    createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, max: { minutes: 1, seconds: 30 } } } }, fn);
    createEffect({ name: "legacy", input: S.string, output: S.string, rateLimit: false }, fn);
    t.expect("defined").toBe("defined");
  });

  it("explains every option it refuses", (t) => {
    t.expect({
      readGivesUp: message(() =>
        // @ts-expect-error A read never gives up.
        createEffect({ ...read, retry: { ...read.retry, giveUpAfter: { minutes: 5 } } }, fn)
      ),
      readNever: message(() =>
        // @ts-expect-error A read spells never differently.
        createEffect({ ...read, retry: { ...read.retry, giveUpAfter: "never" } }, fn)
      ),
      noTimeout: message(() => {
        const { timeout: _, ...options } = read;
        // @ts-expect-error timeout is required.
        return createEffect(options, fn);
      }),
      noRetry: message(() => {
        const { retry: _, ...options } = read;
        // @ts-expect-error retry is required.
        return createEffect(options, fn);
      }),
      noCrossChain: message(() => {
        const { crossChain: _, ...options } = read;
        // @ts-expect-error crossChain is required.
        return createEffect(options, fn);
      }),
      // @ts-expect-error retry can't be turned off.
      retryOff: message(() => createEffect({ ...read, retry: false }, fn)),
      // @ts-expect-error An empty duration.
      emptyTimeout: message(() => createEffect({ ...read, timeout: {} }, fn)),
      // @ts-expect-error An unknown unit.
      unknownUnit: message(() => createEffect({ ...read, timeout: { second: 30 } }, fn)),
      negativeUnit: message(() => createEffect({ ...read, timeout: { seconds: -5 } }, fn)),
      zeroTimeout: message(() => createEffect({ ...read, timeout: { seconds: 0 } }, fn)),
      subMillisecondTimeout: message(() => createEffect({ ...read, timeout: { milliseconds: 0.4 } }, fn)),
      tooLong: message(() =>
        createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, max: { days: 30 } } } }, fn)
      ),
      lowFactor: message(() =>
        createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, factor: 0.5 } } }, fn)
      ),
      maxBelowInitial: message(() =>
        createEffect(
          { ...read, retry: { ...read.retry, backoff: { initial: { minutes: 1 }, factor: 2, max: { seconds: 30 } } } },
          fn
        )
      ),
      // @ts-expect-error An unknown mode.
      unknownMode: message(() => createEffect({ ...read, mode: "read" }, fn)),
      // @ts-expect-error retry needs a mode.
      retryWithoutMode: message(() => createEffect({ name: "legacy", input: S.string, output: S.string, rateLimit: false, retry: read.retry }, fn)),
      // @ts-expect-error A delivery returns nothing.
      deliveryOutput: message(() => createEffect({ ...delivery, output: S.string }, async () => {})),
      // @ts-expect-error A read returns its value to the handler.
      readOrdering: message(() => createEffect({ ...read, ordering: "unordered" }, fn)),
      delivery: message(() => createEffect(delivery, async () => {})),
    }).toEqual({
      readGivesUp:
        'Effect "getSymbol": "retry.giveUpAfter" must be "neverSoUnhandledErrorsBlockIndexing" with mode "readWithSpeculativeInput". A read is retried until its function returns, and indexing waits for it. To give up on an input, catch the error in the effect\\'s function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.',
      readNever:
        'Effect "getSymbol": "retry.giveUpAfter" must be "neverSoUnhandledErrorsBlockIndexing" with mode "readWithSpeculativeInput". A read is retried until its function returns, and indexing waits for it. To give up on an input, catch the error in the effect\\'s function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.',
      noTimeout:
        'Effect "getSymbol": the option "timeout" is required with mode "readWithSpeculativeInput". It limits one attempt of the effect\\'s function. Example: timeout: { seconds: 30 }',
      noRetry:
        'Effect "getSymbol": the option "retry" is required with mode "readWithSpeculativeInput". It sets how a failed attempt is retried. Example: retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" }',
      noCrossChain:
        'Effect "getSymbol": the option "crossChain" is required with mode "readWithSpeculativeInput". false gives each chain its own cache and rate limit and makes context.chain.id available. Example: crossChain: false',
      retryOff:
        'Effect "getSymbol": "retry" cannot be turned off. State the policy, for example: retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" }',
      emptyTimeout:
        'Effect "getSymbol": "timeout" must state at least one unit, for example { seconds: 30 } or { minutes: 1, seconds: 30 }. Units: days, hours, minutes, seconds, milliseconds. Received: {}',
      unknownUnit:
        'Effect "getSymbol": "timeout" has the unknown unit "second". Units: days, hours, minutes, seconds, milliseconds.',
      negativeUnit: 'Effect "getSymbol": "timeout.seconds" must be a number of at least 0. Received: -5',
      zeroTimeout: 'Effect "getSymbol": "timeout" adds up to 0 ms. It must be longer than that.',
      subMillisecondTimeout: 'Effect "getSymbol": "timeout" adds up to 0 ms. It must be longer than that.',
      tooLong:
        'Effect "getSymbol": "retry.backoff.max" adds up to 2592000000 ms. The longest supported is 2147483647 ms, about 24 days.',
      lowFactor:
        'Effect "getSymbol": "retry.backoff.factor" must be a number of at least 1. Use 1 for a fixed wait, 2 to double it after every failure. Received: 0.5',
      maxBelowInitial:
        'Effect "getSymbol": "retry.backoff.max" (30000 ms) must not be shorter than "retry.backoff.initial" (60000 ms).',
      unknownMode:
        'Effect "getSymbol": unknown mode "read". Use mode: "readWithSpeculativeInput" for an effect that returns data to the handler, or mode: "durableDeliveryAfterCommit" for an effect that sends a message after the data is saved.',
      retryWithoutMode:
        'Effect "legacy": the option "retry" needs a mode. Add mode: "readWithSpeculativeInput" and state "crossChain", "timeout" and "retry". A throw is then retried without end, so return a failure that will not pass through "output".',
      deliveryOutput:
        'Effect "notify": the option "output" is not accepted with mode "durableDeliveryAfterCommit", because a delivery returns nothing to the handler. Remove "output".',
      readOrdering:
        'Effect "getSymbol": the option "ordering" is not accepted with mode "readWithSpeculativeInput", because a read returns its value to the handler that waits for it. Remove "ordering".',
      delivery:
        'Effect "notify": mode "durableDeliveryAfterCommit" is not supported yet in this version of envio. The options are valid; the mode works after an upgrade to a version that supports it.',
    });
  });
});
`,
)
