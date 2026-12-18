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
import { createEffect, S, type Effect } from "envio";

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
  name: "notifySwap",
  mode: "durableDeliveryAfterCommit",
  crossChain: false,
  ordering: "unordered",
  input: S.string,
  rateLimit: false,
  timeout: { seconds: 10 },
  retry: {
    backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } },
    giveUpAfter: "never",
  },
} as const;

const fn = async () => "x";
// An annotation written before deliveries existed still compiles.
export const annotated: Effect<string, string> = createEffect({ ...read, name: "annotated" }, fn);
const send = async () => {};
// The shape of a Temporal.Duration, which Node 22 lacks: every Temporal unit
// is a getter on the prototype, none an own key.
const temporalLike = (units: Record<string, number>) => {
  const prototype = {};
  for (const unit of ["years", "months", "weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"]) {
    Object.defineProperty(prototype, unit, { get: () => units[unit] ?? 0 });
  }
  return Object.create(prototype) as { seconds: number };
};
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
    t.expect({
      severalUnits: message(() =>
        createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, max: { minutes: 1, seconds: 30 } } } }, fn)
      ),
      // https://github.com/enviodev/hyperindex/pull/1928#discussion_r4855153791
      backoffOfADay: message(() =>
        createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, max: { days: 1 } } } }, fn)
      ),
      timeoutOfADay: message(() => createEffect({ ...read, timeout: { days: 1 } }, fn)),
      temporalDuration: message(() => createEffect({ ...read, timeout: temporalLike({ seconds: 10 }) }, fn)),
      returnsNothing: message(() => createEffect({ ...read, input: undefined, output: undefined }, async () => undefined)),
      legacy: message(() => createEffect({ name: "legacy", input: S.string, output: S.string, rateLimit: false }, fn)),
      delivery: message(() => createEffect(delivery, send)),
      deliveryGivesUp: message(() =>
        createEffect({ ...delivery, name: "notifySwapBounded", retry: { ...delivery.retry, giveUpAfter: { days: 1 } } }, send)
      ),
      nameOf32: message(() => createEffect({ ...read, name: "getTokenMetadataFromRegistryOrNo" }, fn)),
    }).toEqual({
      severalUnits: "defined",
      backoffOfADay: "defined",
      timeoutOfADay: "defined",
      temporalDuration: "defined",
      returnsNothing: "defined",
      legacy: "defined",
      delivery: "defined",
      deliveryGivesUp: "defined",
      nameOf32: "defined",
    });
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
      noOutput: message(() => {
        const { output: _, ...options } = read;
        // @ts-expect-error output is required.
        return createEffect(options, fn);
      }),
      // @ts-expect-error crossChain is true or false.
      crossChainNotBoolean: message(() => createEffect({ ...read, crossChain: "yes" }, fn)),
      // @ts-expect-error retry can't be turned off.
      retryOff: message(() => createEffect({ ...read, retry: false }, fn)),
      // @ts-expect-error An empty duration.
      emptyTimeout: message(() => createEffect({ ...read, timeout: {} }, fn)),
      // @ts-expect-error An unknown unit.
      unknownUnit: message(() => createEffect({ ...read, timeout: { second: 30 } }, fn)),
      negativeUnit: message(() => createEffect({ ...read, timeout: { seconds: -5 } }, fn)),
      zeroTimeout: message(() => createEffect({ ...read, timeout: { seconds: 0 } }, fn)),
      fractionalUnit: message(() => createEffect({ ...read, timeout: { seconds: 1.5 } }, fn)),
      temporalWeeks: message(() => createEffect({ ...read, timeout: temporalLike({ weeks: 1 }) }, fn)),
      temporalZero: message(() => createEffect({ ...read, timeout: temporalLike({}) }, fn)),
      backoffOverADay: message(() =>
        createEffect({ ...read, retry: { ...read.retry, backoff: { ...read.retry.backoff, max: { days: 1, seconds: 1 } } } }, fn)
      ),
      timeoutOverADay: message(() => createEffect({ ...read, timeout: { hours: 25 } }, fn)),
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
      deliveryOutput: message(() => createEffect({ ...delivery, output: S.string }, send)),
      // @ts-expect-error A delivery is never cached.
      deliveryCache: message(() => createEffect({ ...delivery, cache: true }, send)),
      // @ts-expect-error A delivery is per chain.
      deliveryCrossChain: message(() => createEffect({ ...delivery, crossChain: true }, send)),
      deliveryNoOrdering: message(() => {
        const { ordering: _, ...options } = delivery;
        // @ts-expect-error ordering is required.
        return createEffect(options, send);
      }),
      deliveryGiveUpRead: message(() =>
        // @ts-expect-error A delivery spells never differently.
        createEffect({ ...delivery, retry: { ...delivery.retry, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" } }, send)
      ),
      deliveryNoRetry: message(() => {
        const { retry: _, ...options } = delivery;
        // @ts-expect-error retry is required.
        return createEffect(options, send);
      }),
      // @ts-expect-error retry can't be turned off.
      deliveryRetryOff: message(() => createEffect({ ...delivery, retry: false }, send)),
      deliveryGiveUpOverADay: message(() =>
        createEffect({ ...delivery, retry: { ...delivery.retry, giveUpAfter: { days: 1, seconds: 1 } } }, send)
      ),
      longName: message(() => createEffect({ ...read, name: "getTokenMetadataFromRegistryWithFallback" }, fn)),
      protoName: message(() => createEffect({ ...read, name: "__proto__" }, fn)),
    }).toEqual({
      readGivesUp:
        'Effect "getSymbol": "retry.giveUpAfter" must be "neverSoUnhandledErrorsBlockIndexing" with mode "readWithSpeculativeInput". A read is retried until its function returns, and indexing waits for it. To give up on an input, catch the error in the effect\\'s function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.',
      readNever:
        'Effect "getSymbol": "retry.giveUpAfter" must be "neverSoUnhandledErrorsBlockIndexing" with mode "readWithSpeculativeInput". A read is retried until its function returns, and indexing waits for it. To give up on an input, catch the error in the effect\\'s function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.',
      noTimeout:
        'Effect "getSymbol": the option "timeout" is required with mode "readWithSpeculativeInput". It limits one attempt of the effect\\'s function. Example: timeout: { seconds: 10 }',
      noRetry:
        'Effect "getSymbol": the option "retry" is required with mode "readWithSpeculativeInput". It sets how a failed attempt is retried. Example: retry: { backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } }, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" }',
      noCrossChain:
        'Effect "getSymbol": the option "crossChain" is required with mode "readWithSpeculativeInput". false gives each chain its own cache and rate limit and makes context.chain.id available. Example: crossChain: false',
      noOutput:
        'Effect "getSymbol": the option "output" is required with mode "readWithSpeculativeInput". It is the schema of the value the effect returns to the handler. Example: output: S.string',
      crossChainNotBoolean:
        'Effect "getSymbol": "crossChain" must be true or false. false gives each chain its own cache and rate limit and makes context.chain.id available. Received: "yes"',
      retryOff:
        'Effect "getSymbol": "retry" cannot be turned off. State the policy, for example: retry: { backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } }, giveUpAfter: "neverSoUnhandledErrorsBlockIndexing" }',
      emptyTimeout:
        'Effect "getSymbol": "timeout" must state at least one unit, for example { seconds: 10 } or { minutes: 1, seconds: 30 }. Units: days, hours, minutes, seconds, milliseconds. Received: {}',
      unknownUnit:
        'Effect "getSymbol": "timeout" has the unknown unit "second". Units: days, hours, minutes, seconds, milliseconds.',
      negativeUnit:
        'Effect "getSymbol": "timeout.seconds" must be a whole number of at least 0. For part of a unit, use a smaller unit, for example { milliseconds: 1500 }. Received: -5',
      zeroTimeout: 'Effect "getSymbol": "timeout" adds up to 0 ms. It must be longer than that.',
      fractionalUnit:
        'Effect "getSymbol": "timeout.seconds" must be a whole number of at least 0. For part of a unit, use a smaller unit, for example { milliseconds: 1500 }. Received: 1.5',
      temporalWeeks:
        'Effect "getSymbol": "timeout" has the unknown unit "weeks". Units: days, hours, minutes, seconds, milliseconds.',
      temporalZero: 'Effect "getSymbol": "timeout" adds up to 0 ms. It must be longer than that.',
      backoffOverADay: 'Effect "getSymbol": "retry.backoff.max" adds up to 86401000 ms. The longest supported is 1 day.',
      timeoutOverADay: 'Effect "getSymbol": "timeout" adds up to 90000000 ms. The longest supported is 1 day.',
      lowFactor:
        'Effect "getSymbol": "retry.backoff.factor" must be a number of at least 1. Use 1 for a fixed wait, 2 to double it after every failure. Received: 0.5',
      maxBelowInitial:
        'Effect "getSymbol": "retry.backoff.max" (30000 ms) must not be shorter than "retry.backoff.initial" (60000 ms).',
      unknownMode:
        'Effect "getSymbol": unknown mode "read". Use mode: "readWithSpeculativeInput" for a call whose result the handler needs, or mode: "durableDeliveryAfterCommit" for a message sent after the data is saved.',
      retryWithoutMode:
        'Effect "legacy": the option "retry" needs a mode. Add mode: "readWithSpeculativeInput" and state "crossChain", "timeout" and "retry". A throw is then retried without end, so return a failure that will not pass through "output".',
      deliveryOutput:
        'Effect "notifySwap": the option "output" is not allowed with mode "durableDeliveryAfterCommit". A delivery returns nothing to the handler. Remove "output".',
      deliveryCache:
        'Effect "notifySwap": the option "cache" is not allowed with mode "durableDeliveryAfterCommit". A delivery is never cached: every call is sent. Remove "cache".',
      deliveryCrossChain:
        'Effect "notifySwap": "crossChain" must be false with mode "durableDeliveryAfterCommit". Each chain saves and sends its own deliveries.',
      deliveryNoOrdering:
        'Effect "notifySwap": the option "ordering" is required with mode "durableDeliveryAfterCommit". Deliveries are sent in parallel and can arrive in any order. Write ordering: "unordered"',
      deliveryGiveUpRead:
        'Effect "notifySwap": "retry.giveUpAfter" must be "never" or a duration with mode "durableDeliveryAfterCommit". "never" retries a delivery until it succeeds. A duration, for example { hours: 1 }, drops the delivery once that long has passed since its first attempt.',
      deliveryNoRetry:
        'Effect "notifySwap": the option "retry" is required with mode "durableDeliveryAfterCommit". It sets how a failed attempt is retried. Example: retry: { backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } }, giveUpAfter: "never" }',
      deliveryRetryOff:
        'Effect "notifySwap": "retry" cannot be turned off. State the policy, for example: retry: { backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } }, giveUpAfter: "never" }',
      deliveryGiveUpOverADay:
        'Effect "notifySwap": "retry.giveUpAfter" adds up to 86401000 ms. The longest supported is 1 day.',
      longName:
        'Invalid effect name "getTokenMetadataFromRegistryWithFallback": it is 40 characters long. An effect name can have at most 32 characters, so that its table name fits in the database. Shorten the name. A renamed effect starts with an empty cache.',
      protoName:
        'Invalid effect name "__proto__". It is a reserved JavaScript property name, so the effect\\'s calls could not be listed under it. Choose another name.',
    });
  });
});
`,
)
