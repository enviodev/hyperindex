/// <reference path="./src/bigdecimal/BigNumberModule.d.ts" />
import * as Sury from "rescript-schema";
import type { BigDecimal as BigDecimalT } from "./src/bigdecimal/BigDecimal.js";
export { BigDecimal } from "./src/bigdecimal/BigDecimal.js";

// Runtime value stubs used by the `S.*` namespace declarations further down
// so the exported `S.bigDecimal` / `S.bigint` consts pick up typed schemas.
// The implementations live in `index.js`, sourced from `.res.mjs` compiled
// output.
declare const bigDecimalSchema: Sury.Schema<BigDecimalT>;
declare const bigintSchema: Sury.Schema<bigint>;

/** Ethereum address: a 20-byte hex string prefixed with `0x`. */
export type Address = `0x${string}`;

/** A `0x`-prefixed hex string: a hash, a `bytes`/`bytesN` value, raw calldata. */
export type StrictHex = `0x${string}`;

/** The type of `bytes`/`bytesN` event params, block and transaction hashes and
 * other hex fields, and `Bytes` entity fields: plain `string` by default,
 * {@link StrictHex} with `strict_hex_type: true` in config.yaml. */
export type Hex = GlobalConfig extends { readonly strictHexType: true } ? StrictHex : string;

/** A value a `Json` entity field can hold. A `bigint` isn't JSON, so store its
 * decimal string with `.toString()`. Shadows the global `JSON` interface only
 * where imported; the `JSON` object itself is unaffected. */
export type JSON =
  | string
  | number
  | boolean
  | null
  | readonly JSON[]
  | { readonly [key: string]: JSON };

/** Structured logger bound to an event or handler context. Messages are
 * displayed in the console and the Envio Hosted Service. */
export type Logger = {
  readonly debug: (
    message: string,
    params?: Record<string, unknown> | Error
  ) => void;
  readonly info: (
    message: string,
    params?: Record<string, unknown> | Error
  ) => void;
  readonly warn: (
    message: string,
    params?: Record<string, unknown> | Error
  ) => void;
  readonly error: (
    message: string,
    params?: Record<string, unknown> | Error
  ) => void;
};

/** Handle for an external-call effect created via {@link createEffect}.
 * Effects provide automatic deduplication, error handling, and caching. */
export declare abstract class Effect<I, O> {
  protected opaque: I | O;
}

/** Calls an {@link Effect} with the given input and returns its output. A
 * delivery resolves at once with `undefined`. */
export type EffectCaller = <I, O>(
  effect: Effect<I, O>,
  // This is a hack to make the call complain on undefined
  // when it's not needed, instead of extending the input type.
  // Might be not needed if I misunderstand something in TS.
  input: I extends undefined ? undefined : I
) => Promise<O>;

/** The chain an Effect was called on. Available only on chain-scoped effects. */
export type EffectChain = {
  /** The chain id the effect handler was called on. */
  readonly id: number;
};

/** Context passed to an Effect's handler function. */
export type EffectContext = {
  /** Access the logger instance with the event as context. */
  readonly log: Logger;
  /** Call another Effect from inside this one. */
  readonly effect: EffectCaller;
  /** Whether to cache this call's result. Defaults to the effect's `cache`
   * option; set to `false` to skip caching for this specific invocation. */
  cache: boolean;
  /** The chain the effect was called on. Only available on chain-scoped
   * effects; accessing it on a cross-chain effect throws. */
  readonly chain: EffectChain;
};

/** Rate-limit window for an {@link Effect}. Strings resolve to common
 * durations; a plain `number` is treated as milliseconds. */
export type RateLimitDuration = "second" | "minute" | number;

/** Rate-limit configuration for an {@link Effect}. `false` disables rate
 * limiting; otherwise a `{calls, per}` pair caps invocations per duration. */
export type RateLimit =
  | false
  | { readonly calls: number; readonly per: RateLimitDuration };

/** @deprecated The options of an effect without `mode`. Use
 * {@link ReadWithSpeculativeInputOptions}. */
export type EffectOptions<Input, Output> = {
  /** The name of the effect. Used for logging and debugging. */
  readonly name: string;
  /** The input schema of the effect. */
  readonly input: Sury.Schema<Input>;
  /** The output schema of the effect. */
  readonly output: Sury.Schema<Output>;
  /** Rate limit for the effect. Set to `false` to disable or provide
   * `{calls, per: "second" | "minute"}` to enable. */
  readonly rateLimit: RateLimit;
  /** Whether the effect should be cached. */
  readonly cache?: boolean;
  /** Whether the effect's cache is shared across all chains. Defaults to
   * `true`, or to `false` when config.yaml sets
   * `disable_default_cross_chain: true`. Set to `false` to isolate the cache
   * and rate limiting per chain and enable `context.chain.id` inside the
   * handler. Changing this changes the effect's cache identity. */
  readonly crossChain?: boolean;
};

/** Arguments passed to the handler function of an {@link Effect}. */
export type EffectArgs<Input> = {
  readonly input: Input;
  readonly context: EffectContext;
};

/** Context passed to a delivery's function. */
export type DeliveryContext = {
  readonly log: Logger;
  /** The chain the delivery was called on. */
  readonly chain: EffectChain;
};

/** Arguments passed to a delivery's function. */
export type DeliveryArgs<Input> = {
  readonly input: Input;
  readonly context: DeliveryContext;
};

export const TestHelpers: {
  Addresses: {
    readonly mockAddresses: readonly [
      Address, Address, Address, Address, Address,
      Address, Address, Address, Address, Address,
      Address, Address, Address, Address, Address,
      Address, Address, Address, Address, Address,
    ];
    readonly defaultAddress: Address;
  };
};

/** Utility type to expand/flatten complex types for better IDE display. */
export type Prettify<T> = { [K in keyof T]: T[K] } & {};

/**
 * Operators for filtering entity fields in getWhere queries and event params in `where`.
 * In getWhere, only `id` and fields with `@index` in the schema can be queried at runtime.
 */
export type GetWhereOperator<T> = {
  /** Matches when the field equals the given value. */
  readonly _eq?: T;
  /** Matches when the field is greater than the given value. */
  readonly _gt?: T;
  /** Matches when the field is less than the given value. */
  readonly _lt?: T;
  /** Matches when the field is greater than or equal to the given value. */
  readonly _gte?: T;
  /** Matches when the field is less than or equal to the given value. */
  readonly _lte?: T;
  /** Matches when the field equals any of the given values. */
  readonly _in?: readonly T[];
};

/**
 * Constructs a getWhere filter type from an entity type.
 * Each field can be filtered using {@link GetWhereOperator} (`_eq`, `_gt`, `_lt`, `_gte`, `_lte`, `_in`).
 *
 * Note: only `id` and fields with `@index` in the schema can be queried at runtime.
 * Attempting to filter on a non-indexed field will throw a descriptive error.
 */
export type GetWhereFilter<E> = {
  [K in keyof E]?: GetWhereOperator<E[K]>;
};

type UnknownToOutput<T> = T extends Sury.Schema<unknown>
  ? Sury.Output<T>
  : T extends (...args: any[]) => any
  ? T
  : T extends unknown[]
  ? { [K in keyof T]: UnknownToOutput<T[K]> }
  : T extends { [k in keyof T]: unknown }
  ? Flatten<
      {
        [k in keyof T as HasUndefined<UnknownToOutput<T[k]>> extends true
          ? k
          : never]?: UnknownToOutput<T[k]>;
      } & {
        [k in keyof T as HasUndefined<UnknownToOutput<T[k]>> extends true
          ? never
          : k]: UnknownToOutput<T[k]>;
      }
    >
  : T;

type HasUndefined<T> = [T] extends [undefined]
  ? true
  : undefined extends T
  ? true
  : false;

// Utility to flatten the type into a single object
type Flatten<T> = T extends object
  ? { [K in keyof T as T[K] extends never ? never : K]: T[K] }
  : T;

type DurationUnits = {
  milliseconds: number;
  seconds: number;
  minutes: number;
  hours: number;
  days: number;
};
/** A length of time, at most 1 day, with Temporal's unit names. State at least
 * one unit, each a whole number; several units add up: `{ minutes: 1,
 * seconds: 30 }` is 90 seconds. A `Temporal.Duration` works too. */
export type Duration = {
  [Unit in keyof DurationUnits]: { readonly [K in Unit]: number } & {
    readonly [K in Exclude<keyof DurationUnits, Unit>]?: number;
  };
}[keyof DurationUnits];

/** How long to wait between attempts. After the n-th failed attempt the wait
 * is `min(initial × factor^(n−1), max)`. */
export type RetryBackoff = {
  /** The wait after the first failed attempt. */
  readonly initial: Duration;
  /** What each wait is multiplied by. At least 1: use 1 for a fixed wait, 2 to
   * double it after every failure. */
  readonly factor: number;
  /** The longest wait. */
  readonly max: Duration;
};

type EffectOptionsBase<Input> = {
  /** The name of the effect. Used for logging and debugging. */
  readonly name: string;
  /** The input schema of the effect. */
  readonly input: Input;
  /** Rate limit for the effect. Set to `false` to disable or provide
   * `{calls, per: "second" | "minute"}` to enable. Every attempt, a retry
   * included, counts against the limit. */
  readonly rateLimit: RateLimit;
  /** Whether the effect's cache and rate limit are shared across all chains.
   * `false` gives each chain its own cache and rate limit and makes
   * `context.chain.id` available: use it unless the result cannot depend on
   * the chain. Changing this changes the effect's cache identity. */
  readonly crossChain: boolean;
  /** Limits one attempt of the effect's function, from the moment it starts.
   * An attempt that takes longer fails, and its later result is ignored. The
   * function itself is not stopped. */
  readonly timeout: Duration;
};

/** Options of an effect that reads data for the handler that calls it:
 * `mode: "readWithSpeculativeInput"`. To load a whole batch at once, Envio
 * first runs the handlers ahead of time and calls the effect with the input
 * they ask for, which may differ from the final one. The handler then gets the
 * returned value, or calls the effect again if that early call failed. */
export type ReadWithSpeculativeInputOptions<Input, Output> = EffectOptionsBase<Input> & {
  readonly mode: "readWithSpeculativeInput";
  /** The output schema of the effect. */
  readonly output: Output;
  /** Whether a returned value is stored and reused for the same input. Off
   * when omitted. */
  readonly cache?: boolean;
  /** How a failed attempt is retried while the handler waits for it. */
  readonly retry: {
    readonly backoff: RetryBackoff;
    /**
     * A read is never given up: it is retried until its function returns, and
     * indexing waits for it. An error the function keeps throwing therefore blocks
     * indexing.
     *
     * Throw for a failure that may pass (network error, rate limit). For one that
     * will not pass for this input, catch it and return it through `output`:
     * `null` with `S.nullable(...)`, or a tagged union such as
     * `{ status: "ok", ... } | { status: "failed", reason }`. Set
     * `context.cache = false` first, unless the failure should be stored.
     */
    readonly giveUpAfter: "neverSoUnhandledErrorsBlockIndexing";
  };
};

/** Options of an effect that sends a webhook or a message after the block's
 * data is committed. The call is saved with that data and sent at least once,
 * also after a restart, so make the receiver idempotent. A delivery of a block
 * a reorg removes is not sent if it hasn't been yet. Keep `name` and `input`
 * while any delivery is pending: they are how the saved ones are sent. */
export type DurableDeliveryAfterCommitOptions<Input> = EffectOptionsBase<Input> & {
  readonly mode: "durableDeliveryAfterCommit";
  readonly crossChain: false;
  /** Deliveries can arrive in any order. */
  readonly ordering: "unordered";
  readonly output?: undefined;
  readonly cache?: undefined;
  /** How a failed attempt is retried. Indexing does not wait for it. */
  readonly retry: {
    readonly backoff: RetryBackoff;
    /** `"never"`, or how long after its first attempt a delivery is given up. */
    readonly giveUpAfter: "never" | Duration;
  };
};

/** Options of an effect defined without `mode`. */
export type DeprecatedReadWithSpeculativeInputOptions<Input, Output> = {
  /** The name of the effect. Used for logging and debugging. */
  readonly name: string;
  /** The input schema of the effect. */
  readonly input: Input;
  /** The output schema of the effect. */
  readonly output: Output;
  /** Rate limit for the effect. Set to false to disable or provide {calls: number, per: "second" | "minute"} to enable. */
  readonly rateLimit: RateLimit;
  /** Whether the effect should be cached. */
  readonly cache?: boolean;
  /** Whether the effect's cache is shared across all chains. Defaults to
   * `true`, or to `false` when config.yaml sets
   * `disable_default_cross_chain: true`. Set to `false` to isolate the cache
   * and rate limiting per chain and enable `context.chain.id` inside the
   * handler. */
  readonly crossChain?: boolean;
  // Refused here so an options object that isn't a literal, and so escapes
  // the excess-property check, can't fall through to this deprecated form.
  readonly mode?: undefined;
  readonly timeout?: undefined;
  readonly retry?: undefined;
};

// All the type gymnastics with generics to be able to
// define schema without an additional `S.schema` call in TS:
// createEffect({
//   input: undefined,
// })
// Instead of:
// createEffect({
//   input: S.schema(undefined),
// })
// The behaviour is inspired by Sury code:
// https://github.com/DZakh/sury/blob/551f8ee32c1af95320936d00c086e5fb337f59fa/packages/sury/src/S.d.ts#L344C1-L355C50
export function createEffect<
  IS,
  OS,
  I = UnknownToOutput<IS>,
  O = UnknownToOutput<OS>,
  // A hack to enforce that the inferred return type
  // matches the output schema type
  R extends O = O
>(
  options: ReadWithSpeculativeInputOptions<IS, OS>,
  handler: (args: EffectArgs<I>) => Promise<R>
): Effect<I, O>;
export function createEffect<IS, I = UnknownToOutput<IS>>(
  options: DurableDeliveryAfterCommitOptions<IS>,
  /** Sends the message. What it returns is ignored; a throw is retried. */
  handler: (args: DeliveryArgs<I>) => Promise<unknown>
): Effect<I, undefined>;
/**
 * @deprecated Use `mode: "readWithSpeculativeInput"`. To migrate an effect:
 *
 * 1. Add `mode`, `crossChain`, `timeout` and `retry`:
 *
 *      mode: "readWithSpeculativeInput",
 *      crossChain: false,
 *      timeout: { seconds: 10 },
 *      retry: {
 *        backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
 *        giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
 *      },
 *
 * 2. A throw is now retried without end, and indexing waits for it. Keep
 *    throwing for a failure that may pass (network error, rate limit). For one
 *    that will not pass for this input, catch it in the effect's function and
 *    return it through `output`: `null` with `S.nullable(...)`, or a tagged
 *    union such as `{ status: "ok", ... } | { status: "failed", reason }`. Set
 *    `context.cache = false` first, unless the failure should be stored.
 *
 * 3. Remove `try/catch` around `context.effect(...)` in handlers and branch on
 *    the returned value. The call no longer throws there.
 */
export function createEffect<
  IS,
  OS,
  I = UnknownToOutput<IS>,
  O = UnknownToOutput<OS>,
  // A hack to enforce that the inferred return type
  // matches the output schema type
  R extends O = O
>(
  options: DeprecatedReadWithSpeculativeInputOptions<IS, OS>,
  handler: (args: EffectArgs<I>) => Promise<R>
): Effect<I, O>;

// Important! Should match the index.js file
export declare namespace S {
  export type Output<T> = Sury.Output<T>;
  export type Infer<T> = Sury.Output<T>;
  export type Input<T> = Sury.Input<T>;
  export type Schema<Output, Input = unknown> = Sury.Schema<Output, Input>;
  export const string: typeof Sury.string;
  export const address: Sury.Schema<Address, Address>;
  // export const evmChainId: Sury.Schema<EvmChainId, EvmChainId>;
  // export const fuelChainId: Sury.Schema<FuelChainId, FuelChainId>;
  // export const svmChainId: Sury.Schema<SvmChainId, SvmChainId>;
  export const jsonString: typeof Sury.jsonString;
  export const boolean: typeof Sury.boolean;
  export const int32: typeof Sury.int32;
  export const number: typeof Sury.number;
  export const bigint: typeof bigintSchema;
  export const never: typeof Sury.never;
  export const union: typeof Sury.union;
  export const object: typeof Sury.object;
  // Might change in a near future
  // export const custom: typeof Sury.custom;
  // Don't expose recursive for now, since it's too advanced
  // export const recursive: typeof Sury.recursive;
  export const transform: typeof Sury.transform;
  export const shape: typeof Sury.shape;
  export const refine: typeof Sury.refine;
  export const schema: typeof Sury.schema;
  export const record: typeof Sury.record;
  export const array: typeof Sury.array;
  export const tuple: typeof Sury.tuple;
  export const merge: typeof Sury.merge;
  export const optional: typeof Sury.optional;
  export function nullable<Output, Input>(
    schema: Sury.Schema<Output, Input>
  ): Sury.Schema<Output | null, Input | null>;
  export const bigDecimal: typeof bigDecimalSchema;
  export const unknown: typeof Sury.unknown;
  // Nullish type will change in "sury@10"
  // export const nullish: typeof Sury.nullish;
  export const assertOrThrow: typeof Sury.assertOrThrow;
  export const parseOrThrow: typeof Sury.parseOrThrow;
}

// ============== Indexer Config (Module Augmentation) ==============

/**
 * Internal augmentation surface populated by `.envio/types.d.ts` (via
 * codegen) so the project-bound aliases below resolve to concrete chain /
 * contract / entity / enum types.
 *
 * Do not augment manually. If a project-bound type like {@link Indexer},
 * {@link Entities}, or {@link EvmChainName} resolves to an error string,
 * run `envio codegen` (or your package manager's `codegen` script, e.g.
 * `pnpm codegen`) to regenerate `.envio/types.d.ts`.
 */
export interface Global {}

/** Lookup table extracted from {@link Global}. Empty when not yet augmented. */
type GlobalConfig = Global extends { config: infer C extends IndexerConfigTypes }
  ? C
  : {};

/** Error-message string returned by project-bound aliases when codegen has
 *  not run yet. Resolves to `string` so handler signatures stay assignable.
 *  Wording is package-manager-neutral: `envio init` lets users pick pnpm,
 *  npm, yarn, or bun, so the hint refers to the codegen invocation rather
 *  than a specific PM. */
type NotConfigured<TName extends string, THint extends string> =
  `${TName} is not available. ${THint} in config.yaml and run 'envio codegen'`;

type IsEmptyObject<T> = keyof T extends never ? true : false;

/**
 * Shape of the indexer configuration used internally for defineConfig.
 * This models only the subset of fields defineConfig consumes; the JSON
 * emitted by `envio config view` is a superset (enums, entities, per-chain
 * sources, event metadata, EVM global field selections, and other
 * serializer-only fields are intentionally omitted here).
 */
type IndexerConfig = {
  /** The indexer name. */
  name: string;
  /** The indexer description. */
  description?: string;
  /** Path to handlers directory for auto-loading (default: "src/handlers"). */
  handlers?: string;
  /** Target batch size for event processing (default: 5000). */
  fullBatchSize?: number;
  /** Whether to rollback on chain reorg (default: true). */
  rollbackOnReorg?: boolean;
  /** Whether to save full entity history (default: false). */
  saveFullHistory?: boolean;
  /** Whether raw events are enabled (default: false). */
  rawEvents?: boolean;
  /** EVM ecosystem configuration. */
  evm?: {
    /** Chain configurations keyed by chain name. */
    chains: Record<string, EvmChainConfig>;
    /** Contract configurations keyed by contract name. */
    contracts?: Record<string, EvmContractConfig>;
    /** Address format (default: "checksum"). */
    addressFormat?: "lowercase" | "checksum";
  };
  /** Fuel ecosystem configuration. */
  fuel?: {
    /** Chain configurations keyed by chain name. */
    chains: Record<string, FuelChainConfig>;
    /** Contract configurations keyed by contract name. */
    contracts?: Record<string, FuelContractConfig>;
  };
  /** SVM ecosystem configuration. */
  svm?: {
    /** Chain configurations keyed by chain name. */
    chains: Record<string, SvmChainConfig>;
  };
};

// ============== Contract Types ==============

/** EVM contract configuration. */
type EvmContractConfig = {
  /** The contract ABI. */
  readonly abi: unknown;
};

/** Fuel contract configuration. */
type FuelContractConfig = {
  /** The contract ABI. */
  readonly abi: unknown;
};

// ============== EVM Types ==============

/** EVM chain configuration (for IndexerConfig). */
type EvmChainConfig<Id extends number = number> = {
  /** The chain ID. */
  readonly id: Id;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock?: number;
  /** Number of blocks to keep for reorg handling (default: 200). */
  readonly maxReorgDepth?: number;
  /** Number of blocks behind the chain head to lag (default: 0). */
  readonly blockLag?: number;
  /** Once caught up, wait for this many new blocks before fetching them. Delays new events (default: 0). */
  readonly blockThrottle?: number;
};

/** EVM chain value (for runtime Indexer). */
type EvmChain<
  Id extends number = number,
  ContractName extends string = never
> = {
  /** The chain ID. */
  readonly id: Id;
  /** The chain name. */
  readonly name: string;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock: number | undefined;
  /** Whether all chains have entered real-time indexing mode (caught up to head,
   * or reached their configured endBlock for finite-range indexers). */
  readonly isRealtime: boolean;
} & {
  readonly [K in ContractName]: EvmContract<K>;
};

/** EVM contract (for runtime Indexer). */
type EvmContract<Name extends string = string> = {
  /** The contract name. */
  readonly name: Name;
  /** The contract ABI. */
  readonly abi: readonly unknown[];
  /** The contract addresses. */
  readonly addresses: readonly Address[];
};

/** Fuel contract (for runtime Indexer). */
type FuelContract<Name extends string = string> = {
  /** The contract name. */
  readonly name: Name;
  /** The contract ABI. */
  readonly abi: unknown;
  /** The contract addresses. */
  readonly addresses: readonly Address[];
};

// ============== Fuel Types ==============

/** Fuel chain configuration (for IndexerConfig). */
type FuelChainConfig<Id extends number = number> = {
  /** The chain ID. */
  readonly id: Id;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock?: number;
  /** Number of blocks behind the chain head to lag (default: 0). */
  readonly blockLag?: number;
  /** Once caught up, wait for this many new blocks before fetching them. Delays new events (default: 0). */
  readonly blockThrottle?: number;
};

/** Fuel chain value (for runtime Indexer). */
type FuelChain<
  Id extends number = number,
  ContractName extends string = never
> = {
  /** The chain ID. */
  readonly id: Id;
  /** The chain name. */
  readonly name: string;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock: number | undefined;
  /** Whether all chains have entered real-time indexing mode (caught up to head,
   * or reached their configured endBlock for finite-range indexers). */
  readonly isRealtime: boolean;
} & {
  readonly [K in ContractName]: FuelContract<K>;
};

// ============== SVM (Solana) Types ==============

/** SVM chain configuration (for IndexerConfig). */
type SvmChainConfig<Id extends number = number> = {
  /** The chain ID. */
  readonly id: Id;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock?: number;
  /** Number of blocks to keep for reorg handling (default: 200). */
  readonly maxReorgDepth?: number;
  /** Number of blocks behind the chain head to lag (default: 0). */
  readonly blockLag?: number;
  /** Once caught up, wait for this many new slots before fetching them. Delays new instructions (default: 0). */
  readonly blockThrottle?: number;
};

/** SVM chain value (for runtime Indexer). */
type SvmChain<Id extends number = number> = {
  /** The chain ID. */
  readonly id: Id;
  /** The chain name. */
  readonly name: string;
  /** The block number indexing starts from. */
  readonly startBlock: number;
  /** The block number indexing stops at (if configured). */
  readonly endBlock: number | undefined;
  /** Whether all chains have entered real-time indexing mode (caught up to head,
   * or reached their configured endBlock for finite-range indexers). */
  readonly isRealtime: boolean;
};

// ============== Indexer Type ==============

/** Minimal type constraint for IndexerFromConfig to allow usage without full IndexerConfig. */
type IndexerConfigTypes = {
  evm?: {
    chains: Record<string, { id: number }>;
    contracts?: Record<string, Record<string, { eventName: string }>>;
    eventFilters?: Record<string, Record<string, { readonly params: object }>>;
  };
  fuel?: {
    chains: Record<string, { id: number }>;
    contracts?: Record<string, Record<string, { eventName: string }>>;
  };
  svm?: { chains: Record<string, { id: number }> };
  entities?: Record<string, object>;
  // Union of the entity names whose rows belong to a single chain, or `never`.
  perChainEntities?: string;
  enums?: Record<string, string>;
  strictHexType?: true;
};

// ============== onEvent / contractRegister Types ==============

// Extract contracts type from config
type EvmContracts<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["evm"] extends { contracts: infer C extends Record<string, Record<string, any>> }
    ? C : {};

type FuelContracts<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["fuel"] extends { contracts: infer C extends Record<string, Record<string, any>> }
    ? C : {};

// Extract eventFilters type from config: a sibling lookup table that maps
// contract+event to the `where` filter shape `{ params: { ... } }`. Split
// out from `EvmContracts` so per-event entries stay focused on the event
// payload and keep the two lookup tables independently composable.
type EvmEventFilters<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["evm"] extends { eventFilters: infer F extends Record<string, Record<string, any>> }
    ? F : {};

type EvmEventFilter<
  Config extends IndexerConfigTypes,
  ContractName extends string,
  EventName extends string,
> = ContractName extends keyof EvmEventFilters<Config>
  ? EvmEventFilters<Config>[ContractName] extends infer ContractFilters extends Record<string, any>
    ? ContractFilters[EventName & keyof ContractFilters]
    : {}
  : {};

// Extract contract names for contract registration
type EvmContractNames<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["evm"] extends { contracts: Record<infer N, any> } ? N & string : never;

type FuelContractNames<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["fuel"] extends { contracts: Record<infer N, any> } ? N & string : never;

/** Event identity for onEvent/contractRegister calls. */
type EventIdentity<
  Contracts extends Record<string, Record<string, any>>,
  C extends keyof Contracts = keyof Contracts,
  E extends keyof Contracts[C] & string = keyof Contracts[C] & string
> = {
  /** The contract name as defined in config.yaml. */
  readonly contract: C;
  /** The event name as defined in the contract ABI. */
  readonly event: E;
  /** Whether to process all events (wildcard mode). */
  readonly wildcard?: boolean;
};

/**
 * Shared shape for handler contexts across ecosystems: logger, effect
 * caller, preload flag, chain state, and the entity operations map derived
 * from the project schema.
 */
type BaseHandlerContext<Config extends IndexerConfigTypes = GlobalConfig, ChainId = unknown> = {
  /** Access the logger instance. */
  readonly log: Logger;
  /** Call an Effect with the given input. */
  readonly effect: EffectCaller;
  /** True in the preload pass. Advanced: use it only if you know how preload optimization works
   * (https://docs.envio.dev/docs/HyperIndex/preload-optimization). A handler that branches on it
   * can get slower after an upgrade. */
  readonly isPreload: boolean;
  /** Chain state for the current event's chain. */
  readonly chain: {
    readonly id: ChainId;
    readonly isRealtime: boolean;
  };
} & {
  readonly [K in keyof ConfigEntities<Config>]: EntityOperations<ConfigEntities<Config>[K]>;
};

/** Context for onEvent handlers. Includes entity operations, logging, and chain info. */
export type EvmOnEventContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<
  BaseHandlerContext<Config, EvmChainIds<Config>>
>;

/** Context for onEvent handlers in Fuel ecosystem. */
export type FuelOnEventContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<
  BaseHandlerContext<Config, FuelChainIds<Config>>
>;

/** Context for `indexer.onSlot` handlers in SVM ecosystem. */
export type SvmOnSlotContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<
  BaseHandlerContext<Config, SvmChainIds<Config>>
>;

/** The entity's `id` type. `ID!`/`String!` ids are `string`; `Int!` is `number`
 * and `BigInt!` is `bigint`, so id-keyed operations accept the real scalar. */
type EntityId<Entity> = Entity extends { readonly id: infer Id } ? Id : string;

/** Entity operations available in handler contexts. */
type EntityOperations<Entity> = {
  readonly get: (id: EntityId<Entity>) => Promise<Entity | undefined>;
  readonly getOrThrow: (id: EntityId<Entity>, message?: string) => Promise<Entity>;
  readonly getWhere: (filter: GetWhereFilter<Entity>) => Promise<Entity[]>;
  readonly getOrCreate: (entity: Entity) => Promise<Entity>;
  readonly set: (entity: Entity) => void;
  readonly deleteUnsafe: (id: EntityId<Entity>) => void;
};

/** Where a chain had indexed to before the rollback. */
export type RollbackProgressBlockBefore = {
  readonly number: number;
};

/** Where the rollback left the chain: the last block it kept. Indexing goes on from the block after it. */
export type RollbackProgressBlockAfter = {
  readonly number: number;
};

/** Context for `indexer.onRollback` handlers. Entities are read-only and already rolled back. */
export type OnRollbackContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<
  {
    /** Access the logger instance. */
    readonly log: Logger;
    /** Call an Effect with the given input. */
    readonly effect: EffectCaller;
    /** True in the preload pass. Advanced: use it only if you know how preload optimization works
     * (https://docs.envio.dev/docs/HyperIndex/preload-optimization). A handler that branches on it
     * can get slower after an upgrade. */
    readonly isPreload: boolean;
    /** The chain the rollback moved. */
    readonly chain: {
      readonly id: EvmChainIds<Config> | FuelChainIds<Config> | SvmChainIds<Config>;
    };
  } & {
    readonly [K in keyof ConfigEntities<Config>]: Pick<
      EntityOperations<ConfigEntities<Config>[K]>,
      "get" | "getOrThrow" | "getWhere"
    >;
  }
>;

/** What `indexer.onRollback` receives for one chain the rollback moved. */
export type OnRollbackArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  readonly rollback: {
    readonly progressBlockBefore: RollbackProgressBlockBefore;
    readonly progressBlockAfter: RollbackProgressBlockAfter;
    /** The ids of the entities the rollback changed: restored to an earlier version, or removed.
     * Every entity is present, with an empty list when the rollback left it alone. Cross-chain
     * entities are included for every chain the rollback moved. */
    readonly changedEntityIds: {
      readonly [K in keyof ConfigEntities<Config>]: readonly EntityId<ConfigEntities<Config>[K]>[];
    };
  };
  readonly context: OnRollbackContext<Config>;
};

/** Contract registration handle. */
type ContractRegistration = {
  /** Register a new contract address for dynamic indexing. */
  readonly add: (address: Address) => void;
};

/** Context for contractRegister handlers. Chain object includes contract registration methods.
 * `isRealtime` is intentionally absent: contract registration runs during historical sync,
 * so the "realtime" distinction isn't meaningful and the runtime does not expose it. */
export type EvmContractRegisterContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<{
  readonly log: Logger;
  readonly chain: {
    readonly id: EvmChainIds<Config>;
  } & {
    readonly [K in EvmContractNames<Config>]: ContractRegistration;
  };
}>;

/** Context for contractRegister handlers in Fuel ecosystem. `isRealtime` is intentionally
 * absent. See EvmContractRegisterContext. */
export type FuelContractRegisterContext<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<{
  readonly log: Logger;
  readonly chain: {
    readonly id: FuelChainIds<Config>;
  } & {
    readonly [K in FuelContractNames<Config>]: ContractRegistration;
  };
}>;

// ============== onEvent / contractRegister Named Types ==============

/** Constraint: any event must have literal contractName and eventName fields. */
type EventLike = { readonly contractName: string; readonly eventName: string };

/** Scalar value or array of values, used by event filter fields to accept either a
 * single topic or multiple alternatives (OR semantics). */
export type SingleOrMultiple<T> = T | readonly T[];

// How filter types are named, for every ecosystem and handler:
// - `FieldFilter<T>`: the condition on one value.
// - `<Ecosystem><Table>Filter`: the conditions on one table's fields, the same
//   in every handler, e.g. `EvmTransactionFilter`.
// - `<Ecosystem><Method>Where`: what a handler's `where` option takes, e.g.
//   `EvmOnEventWhere`. `...WhereArgs` is what its callback is given and
//   `...WhereFilter` the filter object.

/** The condition a `where` puts on one event param, or one transaction or block
 * field: a value, a list of which any may match, or operators that must all
 * hold. Integers take every operator of {@link GetWhereOperator}; other types
 * only `_eq` and `_in`. An empty list or an `undefined` is rejected: leave the
 * key out to match any value. */
export type FieldFilter<T> =
  | SingleOrMultiple<T>
  | ([T] extends [bigint | number] ? GetWhereOperator<T> : Pick<GetWhereOperator<T>, "_eq" | "_in">);

/** EVM event type resolved by contract and event name. Union of all events when no generics provided.
 * The mapped form distributes `K in C` so disjoint event sets across contracts survive. Using
 * `EvmContracts<Config>[C][E]` directly would collapse to keys common to *all* contracts (often `never`). */
export type EvmOnEvent<
  Config extends IndexerConfigTypes = GlobalConfig,
  C extends keyof EvmContracts<Config> = keyof EvmContracts<Config>,
  E extends string = string
> = {
  [K in C]: EvmContracts<Config>[K][E & keyof EvmContracts<Config>[K]];
}[C];

/** The chain object passed into the EVM dynamic `where` callback form. Exposes
 * the chain `id` and each contract under its capitalized name (for a
 * `contractRegister`, only the event's own), with `addresses` standing for the
 * contract's addresses on this chain. */
export type EvmOnEventWhereChain<ContractName extends string> = {
  readonly id: number;
} & {
  /** Pass it as it is, as the value of an address field. It matches the
   * addresses from config.yaml and those a `contractRegister` adds, each from
   * the block it was registered at. */
  readonly [K in ContractName]: { readonly addresses: readonly Address[] };
};

/** Arguments passed to the EVM dynamic `where` callback form. Return an
 * `EvmOnEventWhereFilter` to apply a filter, or `true` / `false` to keep / skip
 * all events for that invocation. */
export type EvmOnEventWhereArgs<ContractName extends string> = {
  readonly chain: EvmOnEventWhereChain<ContractName>;
};

/** The transaction fields a `where` filters by: every one but the
 * lists and `l1FeeScalar`. A transaction without a value for a field, such as
 * the `to` of a contract creation, matches no filter on it. A field is fetched
 * for the filter without being listed in `fields`. */
export type EvmTransactionFilter = {
  readonly [K in Exclude<
    keyof EvmAllTransactionFields,
    "accessList" | "authorizationList" | "blobVersionedHashes" | "l1FeeScalar"
  >]?: FieldFilter<NonNullable<EvmAllTransactionFields[K]>>;
};

/** The block fields a `where` filters by: every one but `uncles`, and `number`,
 * which each handler takes its own range of. */
export type EvmBlockFilter = {
  readonly [K in Exclude<keyof EvmAllBlockFields, "number" | "uncles">]?: FieldFilter<
    NonNullable<EvmAllBlockFields[K]>
  >;
};

/** A single EVM `where` filter condition. `params` accepts either a single
 * AND-conjunction of parameter filters, or an array of them (OR semantics).
 * `transaction` and `block` filter by the transaction and the block the event
 * is in, and must hold as well. Events a filter rejects never reach
 * JavaScript. Values of an indexed parameter are also filtered by the data
 * source, so fewer logs are fetched. */
export type EvmOnEventWhereFilter<Params> = {
  readonly params?: Params | readonly Params[];
  readonly transaction?: EvmTransactionFilter;
  /** `number._gte` is the block the handler starts at. It overrides the
   * contract's `start_block`; `number` takes no other operator. */
  readonly block?: EvmBlockFilter & { readonly number?: { readonly _gte?: number } };
};

/** The `where` option value of `indexer.onEvent` / `indexer.contractRegister`
 * in the EVM ecosystem.
 *
 * TypeScript accepts either a static filter object or a dynamic callback.
 * The dynamic callback may return a boolean to keep (`true`) or skip (`false`)
 * all events on that invocation, or an `EvmOnEventWhereFilter` for narrowing. */
export type EvmOnEventWhere<Params, ContractName extends string> =
  | EvmOnEventWhereFilter<Params>
  | ((args: EvmOnEventWhereArgs<ContractName>) => EvmOnEventWhereFilter<Params> | boolean);

/** A single `where` filter condition of an anonymous EVM event. An anonymous
 * event's logs carry no signature topic: topic0 holds its first indexed
 * param. So every filter names values for that param (it's required in
 * `Params`). An empty list is rejected when the handler registers. */
export type EvmAnonymousOnEventWhereFilter<Params> = EvmOnEventWhereFilter<Params> & {
  readonly params: Params | readonly Params[];
};

/** The `where` option value of `indexer.onEvent` / `indexer.contractRegister`
 * for an anonymous EVM event. Required: without it the indexer would fetch
 * every log. The dynamic callback may return `false` to skip a chain, but
 * not `true`. */
export type EvmAnonymousOnEventWhere<Params, ContractName extends string> =
  | EvmAnonymousOnEventWhereFilter<Params>
  | ((args: EvmOnEventWhereArgs<ContractName>) => EvmAnonymousOnEventWhereFilter<Params> | false);

// The `where` option for an event's `eventFilters` entry: required for an
// anonymous event, optional otherwise.
type EvmOnEventWhereOption<Filter, ContractName extends string> =
  Filter extends { readonly anonymous: true; readonly params: infer P }
    ? { readonly where: EvmAnonymousOnEventWhere<P, ContractName> }
    : {
        readonly where?: EvmOnEventWhere<
          Filter extends { readonly params: infer P } ? P : {},
          ContractName
        >;
      };

/** The chain object passed into the Fuel dynamic `where` callback form. */
export type FuelOnEventWhereChain<ContractName extends string> = EvmOnEventWhereChain<ContractName>;
/** Arguments passed to the Fuel dynamic `where` callback form. */
export type FuelOnEventWhereArgs<ContractName extends string> = EvmOnEventWhereArgs<ContractName>;
/** A single Fuel `where` filter condition. Keyed on `block.height` instead
 * of `block.number`. Fuel events have no indexed params, so there's no
 * `params` filter. */
export type FuelOnEventWhereFilter = {
  readonly block?: {
    readonly height?: {
      readonly _gte?: number;
    };
  };
};
/** The `where` option value of `indexer.onEvent` / `indexer.contractRegister` in the Fuel ecosystem. */
export type FuelOnEventWhere<ContractName extends string> =
  | FuelOnEventWhereFilter
  | ((args: FuelOnEventWhereArgs<ContractName>) => FuelOnEventWhereFilter | boolean);

// When the matching ecosystem isn't configured, `EvmEvent` / `FuelEvent` resolve
// to the error-message string. Filter back to a structural `EventLike` so the
// default-bound option / handler aliases stay usable in non-configured cases.
type _ProjectEvmEvent = EvmEvent extends EventLike ? EvmEvent : never;
type _ProjectFuelEvent = FuelEvent extends EventLike ? FuelEvent : never;

// ============== EVM inline field selection ==============

/** Marks a block/transaction field the registration doesn't select. Reading such
 * a field is a type error; the message names the field and where to add it. */
export type FieldNotSelected<Message extends string> = { readonly __fieldNotSelected: Message };

// These build only the message. Wrapping `FieldNotSelected` here instead would
// make tsc and editors print the helper's name, e.g.
// `FieldNotSelectedMessage<"nonce", "block">`, in place of the message. The
// example uses single quotes so it prints without escapes.
type FieldNotSelectedMessage<Field extends string, Knob extends string> =
  `Field '${Field}' is not selected. Add it to the handler options: { ..., fields: { ${Knob}: ['${Field}'] } }`;

/** For a field that isn't itself selectable, like `lamports`: selecting any of
 * `ExampleField`'s siblings makes it readable. */
type FieldGroupNotSelectedMessage<
  Group extends string,
  Knob extends string,
  ExampleField extends string,
> = `Field '${Group}' is not selected. Add one of its fields to the handler options, e.g. { ..., fields: { ${Knob}: ['${ExampleField}'] } }`;

/** Every EVM block field, with the type it has once selected. Declared by hand
 * so the `fields` option types work in a project that never ran codegen; kept
 * in sync with the config-parsing enums by a test in `codegen_templates.rs`. */
export type EvmAllBlockFields = {
  readonly number: number;
  readonly timestamp: number;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly nonce: bigint | undefined;
  readonly sha3Uncles: Hex;
  readonly logsBloom: Hex;
  readonly transactionsRoot: Hex;
  readonly stateRoot: Hex;
  readonly receiptsRoot: Hex;
  readonly miner: Address;
  readonly difficulty: bigint | undefined;
  readonly totalDifficulty: bigint | undefined;
  readonly extraData: Hex;
  readonly size: bigint;
  readonly gasLimit: bigint;
  readonly gasUsed: bigint;
  readonly uncles: readonly Hex[] | undefined;
  readonly baseFeePerGas: bigint | undefined;
  readonly blobGasUsed: bigint | undefined;
  readonly excessBlobGas: bigint | undefined;
  readonly parentBeaconBlockRoot: Hex | undefined;
  readonly withdrawalsRoot: Hex | undefined;
  readonly l1BlockNumber: number | undefined;
  readonly sendCount: Hex | undefined;
  readonly sendRoot: Hex | undefined;
  readonly mixHash: Hex | undefined;
};

export type EvmAllTransactionFields = {
  readonly transactionIndex: number;
  readonly hash: Hex;
  readonly from: Address | undefined;
  readonly to: Address | undefined;
  readonly gas: bigint;
  readonly gasPrice: bigint | undefined;
  readonly maxPriorityFeePerGas: bigint | undefined;
  readonly maxFeePerGas: bigint | undefined;
  readonly cumulativeGasUsed: bigint;
  readonly effectiveGasPrice: bigint;
  readonly gasUsed: bigint;
  readonly input: Hex;
  readonly nonce: bigint;
  readonly value: bigint;
  readonly v: Hex | undefined;
  readonly r: Hex | undefined;
  readonly s: Hex | undefined;
  readonly contractAddress: Address | undefined;
  readonly logsBloom: Hex;
  readonly root: Hex | undefined;
  readonly status: number | undefined;
  readonly yParity: Hex | undefined;
  readonly accessList: readonly unknown[] | undefined;
  readonly maxFeePerBlobGas: bigint | undefined;
  readonly blobVersionedHashes: readonly Hex[] | undefined;
  readonly type: number | undefined;
  readonly l1Fee: bigint | undefined;
  readonly l1GasPrice: bigint | undefined;
  readonly l1GasUsed: bigint | undefined;
  readonly l1FeeScalar: number | undefined;
  readonly gasUsedForL1: bigint | undefined;
  readonly authorizationList: readonly unknown[] | undefined;
};

export type EvmBlockFieldName = keyof EvmAllBlockFields & string;
export type EvmTransactionFieldName = keyof EvmAllTransactionFields & string;

/** The `fields` option of `indexer.onEvent` / `indexer.contractRegister`.
 * Names the block and transaction fields this registration reads. Replaces
 * `field_selection` from `config.yaml` for this registration. Fields selected
 * there but not listed here are not readable. */
export type EvmFieldsSelection = {
  readonly block?: readonly EvmBlockFieldName[];
  readonly transaction?: readonly EvmTransactionFieldName[];
};

/** Included in every inline selection without being listed. `block.number` is
 * the item's own key, so it costs nothing extra. */
type EvmAlwaysSelectedBlockField = "number";

type SelectedFields<All, Selected extends string, Knob extends string> = {
  readonly [K in keyof All]: K extends Selected
    ? All[K]
    : FieldNotSelected<FieldNotSelectedMessage<K & string, Knob>>;
};

/** Field names listed under `Knob`, or `never` when the key is absent or lists
 * nothing. Reads the value through `ListedArray` for the same reason that
 * type exists: an optional property doesn't satisfy a `Record<Knob, _>`
 * conditional, which would type every listed field as unselected for a
 * selection whose keys are optional. Element access rather than `infer`, which
 * falls back to its `string` constraint on an absent key, naming every field
 * as selected. */
type ListedFields<Fields, Knob extends string> = Extract<
  NonNullable<ListedArray<Fields, Knob>>,
  readonly unknown[]
>[number] &
  string;

/** The value listed under `Knob`, keeping optional keys (which a `Record<Knob, _>`
 * conditional would miss, since an optional property doesn't satisfy a required
 * one). `never` when the key is absent from the selection entirely. */
type ListedArray<Fields, Knob extends string> = Fields[Knob &
  keyof Fields];

/** True for an unbounded `T[]` / `readonly T[]`, false for a literal tuple,
 * and false for an absent key, so a selection that names only one knob passes. */
type IsWidenedArray<T> = [NonNullable<T>] extends [never]
  ? false
  : [NonNullable<T>] extends [readonly unknown[]]
    ? number extends NonNullable<T>["length"]
      ? true
      : false
    : false;

/** Rejected in place of the `fields` option when a selection isn't written as a
 * literal. Reading it as an array type would only tell us the field union, not
 * which fields this registration listed, so every field would type as selected
 * while the runtime selected a subset. */
export type EvmFieldsMustBeLiteral<Knob extends string> = {
  readonly __fieldsMustBeLiteral: `fields.${Knob} must be a literal array, so its element types name the selected fields. Write it inline, or annotate the variable with 'as const' instead of a field-name array type.`;
};

/** `unknown` (a no-op intersection) when every listed selection is a literal
 * array, otherwise the branded type that rejects the option. */
type FieldsLiteralCheck<Fields> = [Fields] extends [undefined]
  ? unknown
  : IsWidenedArray<ListedArray<Fields, "block">> extends true
    ? EvmFieldsMustBeLiteral<"block">
    : IsWidenedArray<ListedArray<Fields, "transaction">> extends true
      ? EvmFieldsMustBeLiteral<"transaction">
      : unknown;

/** A block narrowed to a fields selection: a registration's `fields` option, or
 * an event's `field_selection` in config.yaml. `number` is always selected. */
export type EvmBlock<Fields extends EvmFieldsSelection> = SelectedFields<
  EvmAllBlockFields,
  EvmAlwaysSelectedBlockField | ListedFields<Fields, "block">,
  "block"
>;

/** A transaction narrowed to a fields selection: a registration's `fields`
 * option, or an event's `field_selection` in config.yaml. Event and
 * transaction handlers get the same type, so one function can take either's. */
export type EvmTransaction<Fields extends EvmFieldsSelection> = SelectedFields<
  EvmAllTransactionFields,
  ListedFields<Fields, "transaction">,
  "transaction"
> & { readonly block: EvmBlock<Fields> };

/** Rebinds an event's `block`/`transaction` to an inline `fields` selection.
 * With no `fields` option the event type passes through, so the `config.yaml`
 * `field_selection` path is unaffected. */
export type EvmEventWithFields<Event extends EventLike, Fields> = [Fields] extends [EvmFieldsSelection]
  ? Omit<Event, "block" | "transaction"> & Pick<Event, keyof EventLike> & {
      readonly block: EvmBlock<Fields>;
      readonly transaction: EvmTransaction<Fields>;
    }
  : Event;

/** Options for registering an EVM onEvent handler. Contract and event literal names are derived from the Event type.
 * The conditional `Event extends EventLike` distributes over union members so that each member's
 * contractName/eventName pair is constrained together, preventing invalid cross-member pairings.
 * The `Params` generic carries the parameter filters' shape (looked up via `EvmEventFilters[C][E]["params"]`
 * by callers) so the `where` option enforces the same per-event narrowing as the inline handler signature. */
export type EvmOnEventOptions<
  Event extends EventLike = _ProjectEvmEvent,
  Params = {},
  Fields extends EvmFieldsSelection | undefined = undefined,
> = Event extends EventLike
  ? _EvmEventFilterOf<Event> extends { readonly anonymous: true }
    ? {
        readonly contract: Event["contractName"];
        readonly event: Event["eventName"];
        readonly wildcard?: boolean;
        readonly where: EvmAnonymousOnEventWhere<Params, Event["contractName"] & string>;
        /** Pass the selection's literal type as the `Fields` generic to get the
         * same narrowing `indexer.onEvent` infers from the call site. Defaults to
         * no selection: `EvmFieldsSelection` names no fields in particular, so an
         * options value declared without the generic would carry a selection
         * `onEvent` can only reject. */
        readonly fields?: Fields & FieldsLiteralCheck<Fields>;
      }
    : {
        readonly contract: Event["contractName"];
        readonly event: Event["eventName"];
        readonly wildcard?: boolean;
        readonly where?: EvmOnEventWhere<Params, Event["contractName"] & string>;
        /** Pass the selection's literal type as the `Fields` generic to get the
         * same narrowing `indexer.onEvent` infers from the call site. Defaults to
         * no selection: `EvmFieldsSelection` names no fields in particular, so an
         * options value declared without the generic would carry a selection
         * `onEvent` can only reject. */
        readonly fields?: Fields & FieldsLiteralCheck<Fields>;
      }
  : never;

// The project's `eventFilters` entry for an event, or `{}` when it has none.
type _EvmEventFilterOf<Event extends EventLike> =
  Event["contractName"] extends keyof EvmEventFilters
    ? Event["eventName"] extends keyof EvmEventFilters[Event["contractName"]]
      ? EvmEventFilters[Event["contractName"]][Event["eventName"]]
      : {}
    : {};

/** Handler function for an EVM onEvent registration. Context is provided as a separate generic so the project alias can bind it. */
export type EvmOnEventHandler<
  Event extends EventLike = _ProjectEvmEvent,
  Context = EvmOnEventContext,
> = (args: { event: Event; context: Context }) => Promise<void>;

/** Options for registering an EVM contractRegister handler. Same shape as EvmOnEventOptions. */
export type EvmContractRegisterOptions<
  Event extends EventLike = _ProjectEvmEvent,
  Params = {},
  Fields extends EvmFieldsSelection | undefined = undefined,
> = EvmOnEventOptions<Event, Params, Fields>;

/** Handler function for an EVM contractRegister registration. */
export type EvmContractRegisterHandler<
  Event extends EventLike = _ProjectEvmEvent,
  Context = EvmContractRegisterContext,
> = EvmOnEventHandler<Event, Context>;

/** Fuel event type resolved by contract and event name. Same distributive-mapped pattern as `EvmOnEvent`. */
export type FuelOnEvent<
  Config extends IndexerConfigTypes = GlobalConfig,
  C extends keyof FuelContracts<Config> = keyof FuelContracts<Config>,
  E extends string = string
> = {
  [K in C]: FuelContracts<Config>[K][E & keyof FuelContracts<Config>[K]];
}[C];

/** Options for registering a Fuel onEvent handler. Mirrors `EvmOnEventOptions`
 * but binds the `where` filter to `FuelOnEventWhere` so block ranges read
 * `block.height` (Fuel) instead of `block.number` (EVM). */
export type FuelOnEventOptions<
  Event extends EventLike = _ProjectFuelEvent,
> = Event extends EventLike
  ? {
      readonly contract: Event["contractName"];
      readonly event: Event["eventName"];
      readonly wildcard?: boolean;
      readonly where?: FuelOnEventWhere<Event["contractName"] & string>;
    }
  : never;

/** Handler function for a Fuel onEvent registration. */
export type FuelOnEventHandler<
  Event extends EventLike = _ProjectFuelEvent,
  Context = FuelOnEventContext,
> = EvmOnEventHandler<Event, Context>;

/** Options for registering a Fuel contractRegister handler. Same shape as
 * `FuelOnEventOptions` so the `where` filter uses `block.height`. */
export type FuelContractRegisterOptions<
  Event extends EventLike = _ProjectFuelEvent,
> = FuelOnEventOptions<Event>;

/** Handler function for a Fuel contractRegister registration. */
export type FuelContractRegisterHandler<
  Event extends EventLike = _ProjectFuelEvent,
  Context = FuelContractRegisterContext,
> = EvmOnEventHandler<Event, Context>;

// ============== EVM onBlock types ==============

/**
 * Structured filter object returned by an EVM `indexer.onBlock` `where`
 * predicate. `_every` alignment is relative to `_gte` (or the chain's
 * configured `startBlock` when `_gte` is omitted), preserving
 * `(blockNumber - startBlock) % _every === 0`.
 */
export type EvmOnBlockFilter = {
  readonly block?: {
    readonly number?: {
      /** Matches blocks whose number is greater than or equal to the given value. */
      readonly _gte?: number;
      /** Matches blocks whose number is less than or equal to the given value. */
      readonly _lte?: number;
      /** Match every Nth block. Alignment is relative to `_gte`. */
      readonly _every?: number;
    };
  };
};

/**
 * Return type of an EVM `indexer.onBlock` `where` predicate. The predicate
 * must explicitly return: an implicit `undefined` is not accepted.
 * - `false` → skip this chain entirely.
 * - `true` → register on the chain with no extra filter.
 * - {@link EvmOnBlockFilter} → register with the given range/stride.
 */
export type EvmOnBlockWhereResult = boolean | EvmOnBlockFilter;

/** Argument passed to an EVM `indexer.onBlock` `where` predicate. */
export type EvmOnBlockWhereArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Configured chain being evaluated. Use `chain.id` to branch per chain. */
  readonly chain: EvmChain<EvmChainIds<Config>, EvmContractNames<Config>>;
};

/** Context for EVM `indexer.onBlock` handlers. Alias of {@link EvmOnEventContext}. */
export type EvmOnBlockContext<Config extends IndexerConfigTypes = GlobalConfig> = EvmOnEventContext<Config>;

/** The `fields` option of `indexer.onBlock`: the block fields the handler
 * reads. The block number comes without being listed. */
export type EvmOnBlockFieldsSelection = Pick<EvmFieldsSelection, "block">;

type EvmOnBlockArgsFor<Fields extends EvmOnBlockFieldsSelection, Config extends IndexerConfigTypes> = {
  /** Block being processed: its number, plus the fields listed in the
      registration's `fields.block`. */
  readonly block: EvmBlock<Fields>;
  /** Handler context: entity operations, logger, effect caller, chain state. */
  readonly context: EvmOnBlockContext<Config>;
};

type EvmOnBlockHandlerFor<Fields extends EvmOnBlockFieldsSelection, Config extends IndexerConfigTypes> = (
  args: EvmOnBlockArgsFor<Fields, Config>,
) => Promise<void>;

type EvmOnBlockOptionsFor<Fields extends EvmOnBlockFieldsSelection, Config extends IndexerConfigTypes> = {
  /** Unique name for this block handler. Used as the key in error messages
      and in persisted progress tracking. */
  readonly name: string;
  /** Optional predicate evaluated once per configured chain at registration
      time. Return `false` to skip a chain, `true` to match every block, or
      a filter object to restrict by block number range and stride. */
  readonly where?: (args: EvmOnBlockWhereArgs<Config>) => EvmOnBlockWhereResult;
  /** Block fields this handler reads besides the number. Selecting any makes
      the indexer fetch every block the handler runs on. */
  readonly fields?: Fields & FieldsLiteralCheck<Fields>;
};

/** Arguments passed to an EVM block handler. Takes the registration's fields
 * selection, like {@link EvmBlock}. */
export type EvmOnBlockHandlerArgs<Fields extends EvmOnBlockFieldsSelection> =
  EvmOnBlockArgsFor<Fields, GlobalConfig>;

/** Handler function for an EVM `indexer.onBlock` registration. Takes the
 * registration's fields selection, so a standalone handler needs a single
 * annotation:
 *
 *     const handleBlock: EvmOnBlockHandler<typeof fields> =
 *       async ({ block, context }) => { ... };
 */
export type EvmOnBlockHandler<Fields extends EvmOnBlockFieldsSelection> =
  EvmOnBlockHandlerFor<Fields, GlobalConfig>;

/** Options for an EVM `indexer.onBlock` registration. */
export type EvmOnBlockOptions<Fields extends EvmOnBlockFieldsSelection = {}> =
  EvmOnBlockOptionsFor<Fields, GlobalConfig>;

// ============== EVM onTransaction types ==============

/** Context for onTransaction handlers in EVM ecosystem. */
export type EvmOnTransactionContext<Config extends IndexerConfigTypes = GlobalConfig> =
  EvmOnEventContext<Config>;

/**
 * The filter an EVM `indexer.onTransaction` `where` returns for a chain. Every
 * field given must match; one left out matches any value. HyperSync filters by
 * the listed values of `from`, `to`, `contractAddress`, `hash`, `type` and
 * `status` itself, so fewer transactions are fetched.
 */
export type EvmOnTransactionWhereFilter = {
  /** Without a `status`, the handler runs on succeeded transactions only: a
   * reverted one (`status` `0`) emits no events, so name it to run on it, as
   * `status: 0` or `status: [0, 1]`. HyperSync has a status for every
   * transaction. An RPC node has none before Byzantium (mainnet block
   * 4,370,000), so over RPC any filter but `[0, 1]` stops the indexer with an
   * error on those blocks. */
  readonly transaction?: EvmTransactionFilter;
  readonly block?: EvmBlockFilter;
};

/** Argument passed to an EVM `indexer.onTransaction` `where` predicate. Filter
 * values are static, so a contract's `addresses` can't be read here: list the
 * addresses instead. */
export type EvmOnTransactionWhereArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Configured chain being evaluated. Use `chain.id` to branch per chain. */
  readonly chain: EvmChain<EvmChainIds<Config>> & {
    readonly [K in EvmContractNames<Config>]: Omit<EvmContract<K>, "addresses">;
  };
};

/**
 * An EVM `indexer.onTransaction` `where` predicate, evaluated once per
 * configured chain at registration time. It returns:
 * - `false` → skip this chain.
 * - `true` → run on every succeeded transaction of the chain.
 * - {@link EvmOnTransactionWhereFilter} → run on the transactions it matches.
 */
export type EvmOnTransactionWhere<Config extends IndexerConfigTypes = GlobalConfig> = (
  args: EvmOnTransactionWhereArgs<Config>,
) => EvmOnTransactionWhereFilter | boolean;

/** Options for an EVM `indexer.onTransaction` registration. */
export type EvmOnTransactionOptions<
  Fields extends EvmFieldsSelection = {},
  Config extends IndexerConfigTypes = GlobalConfig,
> = {
  /** Unique name for this transaction handler. Used in logs and error
      messages. */
  readonly name: string;
  readonly where: EvmOnTransactionWhere<Config>;
  /** Block and transaction fields this handler reads besides `block.number`,
      with the same names as an event handler's `fields`. */
  readonly fields?: Fields & FieldsLiteralCheck<Fields>;
};

/** Handler function for an EVM `indexer.onTransaction` registration. Takes the
 * registration's fields selection, so a standalone handler needs a single
 * annotation:
 *
 *     const handleTransaction: EvmOnTransactionHandler<typeof fields> =
 *       async ({ transaction, context }) => { ... };
 */
export type EvmOnTransactionHandler<Fields extends EvmFieldsSelection = {}> = (args: {
  transaction: EvmTransaction<Fields>;
  context: EvmOnTransactionContext;
}) => Promise<void>;

// ============== Fuel event fields ==============

/** The block and transaction fields a Fuel registration reads. Fuel selects
 * none yet: every field is always present. It keeps `FuelBlock` and
 * `FuelTransaction` shaped like `EvmBlock` and `SvmBlock`. */
export type FuelFieldsSelection = {};

/** The block a Fuel event was recorded in. */
export type FuelBlock<Fields extends FuelFieldsSelection> = { id: Hex; height: number; time: number };

/** The transaction that triggered a Fuel event. */
export type FuelTransaction<Fields extends FuelFieldsSelection> = { id: Hex };

// ============== Fuel onBlock types ==============

/**
 * Structured filter object returned by a Fuel `indexer.onBlock` `where`
 * predicate. `_every` alignment is relative to `_gte` (or the chain's
 * configured `startBlock` when `_gte` is omitted), preserving
 * `(blockNumber - startBlock) % _every === 0`.
 */
export type FuelOnBlockFilter = {
  readonly block?: {
    readonly height?: {
      /** Matches blocks whose height is greater than or equal to the given value. */
      readonly _gte?: number;
      /** Matches blocks whose height is less than or equal to the given value. */
      readonly _lte?: number;
      /** Match every Nth block. Alignment is relative to `_gte`. */
      readonly _every?: number;
    };
  };
};

/**
 * Return type of a Fuel `indexer.onBlock` `where` predicate. The predicate
 * must explicitly return: an implicit `undefined` is not accepted.
 * - `false` → skip this chain.
 * - `true` → register on the chain with no extra filter.
 * - {@link FuelOnBlockFilter} → register with the given range/stride.
 */
export type FuelOnBlockWhereResult = boolean | FuelOnBlockFilter;

/** Argument passed to a Fuel `indexer.onBlock` `where` predicate. */
export type FuelOnBlockWhereArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Configured chain being evaluated. Use `chain.id` to branch per chain. */
  readonly chain: FuelChain<FuelChainIds<Config>, FuelContractNames<Config>>;
};

/** Context for Fuel `indexer.onBlock` handlers. Alias of {@link FuelOnEventContext}. */
export type FuelOnBlockContext<Config extends IndexerConfigTypes = GlobalConfig> = FuelOnEventContext<Config>;

/** Arguments passed to a Fuel block handler. */
export type FuelOnBlockHandlerArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Block being processed. Contains the block height; extended fields are
      opt-in via `field_selection` in config.yaml. */
  readonly block: { readonly height: number };
  /** Handler context: entity operations, logger, effect caller, chain state. */
  readonly context: FuelOnBlockContext<Config>;
};

/** Handler function for a Fuel `indexer.onBlock` registration. */
export type FuelOnBlockHandler<Config extends IndexerConfigTypes = GlobalConfig> = (
  args: FuelOnBlockHandlerArgs<Config>,
) => Promise<void>;

/** Options for a Fuel `indexer.onBlock` registration. */
export type FuelOnBlockOptions<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Unique name for this block handler. Used as the key in error messages
      and in persisted progress tracking. */
  readonly name: string;
  /** Optional predicate evaluated once per configured chain at registration
      time. Return `false` to skip a chain, `true` to match every block, or
      a filter object to restrict by block height range and stride. */
  readonly where?: (args: FuelOnBlockWhereArgs<Config>) => FuelOnBlockWhereResult;
};

// ============== SVM onSlot types ==============

/**
 * Structured filter object returned by an SVM `indexer.onSlot` `where`
 * predicate. `_every` alignment is relative to `_gte` (or the chain's
 * configured `startBlock` when `_gte` is omitted), preserving
 * `(slot - startBlock) % _every === 0`.
 */
export type SvmOnSlotFilter = {
  readonly slot?: {
    /** Matches slots whose number is greater than or equal to the given value. */
    readonly _gte?: number;
    /** Matches slots whose number is less than or equal to the given value. */
    readonly _lte?: number;
    /** Match every Nth slot. Alignment is relative to `_gte`. */
    readonly _every?: number;
  };
};

/**
 * Return type of an SVM `indexer.onSlot` `where` predicate. The predicate
 * must explicitly return: an implicit `undefined` is not accepted.
 * - `false` → skip this chain.
 * - `true` → register on the chain with no extra filter.
 * - {@link SvmOnSlotFilter} → register with the given range/stride.
 */
export type SvmOnSlotWhereResult = boolean | SvmOnSlotFilter;

/** Argument passed to an SVM `indexer.onSlot` `where` predicate. */
export type SvmOnSlotWhereArgs<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Configured chain being evaluated. Use `chain.id` to branch per chain. */
  readonly chain: SvmChain<SvmChainIds<Config>>;
};

/** The `fields` option of `indexer.onSlot`: the fields of the slot's block the
 * handler reads. */
export type SvmOnSlotFieldsSelection = Pick<SvmFieldsSelection, "block">;

type SvmOnSlotArgsFor<Fields extends SvmOnSlotFieldsSelection, Config extends IndexerConfigTypes> = {
  /** Slot number being processed. */
  readonly slot: number;
  /** The slot's block: the fields listed in the registration's `fields.block`.
      Undefined on a slot the chain skipped, which produced no block. */
  readonly block: [Exclude<ListedFields<Fields, "block">, "slot">] extends [never]
    ? FieldNotSelected<FieldGroupNotSelectedMessage<"block", "block", "time">>
    : SvmBlock<Fields> | undefined;
  /** Handler context: entity operations, logger, effect caller, chain state. */
  readonly context: SvmOnSlotContext<Config>;
};

type SvmOnSlotHandlerFor<Fields extends SvmOnSlotFieldsSelection, Config extends IndexerConfigTypes> = (
  args: SvmOnSlotArgsFor<Fields, Config>,
) => Promise<void>;

type SvmOnSlotOptionsFor<Fields extends SvmOnSlotFieldsSelection, Config extends IndexerConfigTypes> = {
  /** Unique name for this slot handler. Used as the key in error messages
      and in persisted progress tracking. */
  readonly name: string;
  /** Optional predicate evaluated once per configured chain at registration
      time. Return `false` to skip a chain, `true` to match every slot, or
      a filter object to restrict by slot range and stride. */
  readonly where?: (args: SvmOnSlotWhereArgs<Config>) => SvmOnSlotWhereResult;
  /** Fields of the slot's block this handler reads. The handler still runs
      on a skipped slot, with no block. */
  readonly fields?: Fields & SvmFieldsLiteralCheck<Fields>;
};

/** Arguments passed to an SVM slot handler. Takes the registration's fields
 * selection, like {@link SvmBlock}. */
export type SvmOnSlotHandlerArgs<Fields extends SvmOnSlotFieldsSelection> =
  SvmOnSlotArgsFor<Fields, GlobalConfig>;

/** Handler function for an SVM `indexer.onSlot` registration. Takes the
 * registration's fields selection, so a standalone handler needs a single
 * annotation:
 *
 *     const handleSlot: SvmOnSlotHandler<typeof fields> =
 *       async ({ slot, block, context }) => { ... };
 */
export type SvmOnSlotHandler<Fields extends SvmOnSlotFieldsSelection> =
  SvmOnSlotHandlerFor<Fields, GlobalConfig>;

/** Options for an SVM `indexer.onSlot` registration. */
export type SvmOnSlotOptions<Fields extends SvmOnSlotFieldsSelection = {}> =
  SvmOnSlotOptionsFor<Fields, GlobalConfig>;

// ============== SVM onInstruction types ==============

export type SvmLogKind =
  | "invoke"
  | "success"
  | "failed"
  | "consumed"
  | "log"
  | "data"
  | (string & {});

export type SvmAllLogFields = {
  readonly kind: SvmLogKind;
  readonly message: string;
};

export type SvmAllAccountLamportsFields = {
  readonly pre: bigint;
  readonly post: bigint;
};

export type SvmAllAccountTokenActivityFields = {
  readonly mint: string;
  readonly owner: string;
  readonly decimals: number;
  readonly preAmount: bigint | undefined;
  readonly postAmount: bigint | undefined;
};

export type SvmAllAccountActivityFields = {
  readonly address: string;
  readonly transactionAccountIndex: number;
  readonly isSigner: boolean;
  readonly isWritable: boolean;
  readonly lamports: SvmAllAccountLamportsFields | undefined;
  readonly token: SvmAllAccountTokenActivityFields | undefined;
};

export type SvmAllBlockFields = {
  readonly slot: number;
  readonly time: number;
  readonly hash: string;
  readonly height: number;
  readonly parentSlot: number;
  readonly parentHash: string;
  /** How many non-vote transactions the slot holds, failed ones included.
   *  HyperSync doesn't store votes. A block that stored none counts zero.
   *  Only `indexer.onSlot` can select it for now. */
  readonly transactionCount: number;
  /** How many of the slot's non-vote transactions failed. Only
   *  `indexer.onSlot` can select it for now. */
  readonly failedTransactionCount: number;
};

/** All SVM parent-transaction fields. Handler `fields.transaction` narrows
 *  this via {@link SvmTransaction}; `accountActivities` is implied by
 *  `fields.accountActivity`. */
export type SvmAllTransactionFields = {
  readonly transactionIndex: number;
  readonly signature: string;
  readonly feePayer: string;
  readonly success: boolean;
  readonly err: string | undefined;
  readonly fee: bigint;
  readonly computeUnitsConsumed: bigint | undefined;
  /** Every account the transaction resolves to: the static keys, then the
   *  address lookup tables' writable then readonly addresses. A transaction's
   *  account indexes address this list. */
  readonly accountKeys: readonly string[];
  readonly recentBlockhash: string;
  readonly version: string | undefined;
  readonly allSignatures: readonly string[];
};

export type SvmInstructionFieldName =
  | "args"
  | "accounts"
  | "accountArguments"
  | "programId"
  | "data"
  | "path"
  | "isInner";
export type SvmTransactionFieldName =
  | "transactionIndex"
  | "signature"
  | "feePayer"
  | "success"
  | "err"
  | "fee"
  | "computeUnitsConsumed"
  | "accountKeys"
  | "recentBlockhash"
  | "version"
  | "allSignatures";
export type SvmAccountActivityFieldName =
  | "address"
  | "transactionAccountIndex"
  | "isSigner"
  | "isWritable"
  | "lamports.pre"
  | "lamports.post"
  | "token.mint"
  | "token.owner"
  | "token.decimals"
  | "token.preAmount"
  | "token.postAmount";
export type SvmBlockFieldName =
  | "slot"
  | "time"
  | "hash"
  | "height"
  | "parentSlot"
  | "parentHash"
  | "transactionCount"
  | "failedTransactionCount";
export type SvmLogFieldName = "kind" | "message";

export type SvmFieldsSelection = {
  readonly instruction?: readonly SvmInstructionFieldName[];
  readonly transaction?: readonly SvmTransactionFieldName[];
  readonly accountActivity?: readonly SvmAccountActivityFieldName[];
  readonly block?: readonly SvmBlockFieldName[];
  readonly log?: readonly SvmLogFieldName[];
};

/** A {@link SvmFieldsSelection} with every field selected.
 *
 * Type-level only: its knobs are field-name arrays rather than literals, so it
 * describes a payload (`SvmInstruction<SvmAllFieldsSelection>`) but can't be
 * passed as a registration's `fields` value. */
export type SvmAllFieldsSelection = {
  readonly instruction: readonly SvmInstructionFieldName[];
  readonly transaction: readonly SvmTransactionFieldName[];
  readonly accountActivity: readonly SvmAccountActivityFieldName[];
  readonly block: readonly SvmBlockFieldName[];
  readonly log: readonly SvmLogFieldName[];
};

type SvmFieldsLiteralCheck<Fields> = [Fields] extends [undefined]
  ? unknown
  : IsWidenedArray<ListedArray<Fields, "instruction">> extends true
    ? EvmFieldsMustBeLiteral<"instruction">
    : IsWidenedArray<ListedArray<Fields, "transaction">> extends true
      ? EvmFieldsMustBeLiteral<"transaction">
      : IsWidenedArray<ListedArray<Fields, "accountActivity">> extends true
        ? EvmFieldsMustBeLiteral<"accountActivity">
        : IsWidenedArray<ListedArray<Fields, "block">> extends true
          ? EvmFieldsMustBeLiteral<"block">
          : IsWidenedArray<ListedArray<Fields, "log">> extends true
            ? EvmFieldsMustBeLiteral<"log">
            : unknown;

/** `unknown` (a no-op intersection) unless `fields.block` lists a field only
 * `indexer.onSlot` serves, otherwise the branded type that rejects the
 * option. The counts take a query over every transaction of the slot, which
 * an instruction query can't share: its instruction selection would narrow
 * the transactions it returns. */
type SvmSlotOnlyFieldsCheck<Fields> = [
  Extract<ListedFields<Fields, "block">, "transactionCount" | "failedTransactionCount">,
] extends [infer SlotOnly extends string]
  ? [SlotOnly] extends [never]
    ? unknown
    : {
        readonly __slotOnlyField: `Field '${SlotOnly}' is not supported on indexer.onInstruction yet. Select it in an indexer.onSlot handler instead.`;
      }
  : unknown;

type SvmActivityListed<Fields> =ListedFields<Fields, "accountActivity">;
type SvmActivityHas<Fields, Name extends string> = [SvmActivityListed<Fields>] extends [never]
  ? false
  : Name extends SvmActivityListed<Fields>
    ? true
    : false;

type SvmActivityField<Fields, Name extends string, T> = SvmActivityHas<
  Fields,
  Name
> extends true
  ? T
  : FieldNotSelected<FieldNotSelectedMessage<Name, "accountActivity">>;

/** The pre/post lamport balances of a {@link SvmAccountActivity}, narrowed to
 * the registration's fields selection. */
export type SvmAccountLamports<Fields extends SvmFieldsSelection> = [
  SvmActivityListed<Fields> & `lamports.${string}`,
] extends [never]
  ? FieldNotSelected<FieldGroupNotSelectedMessage<"lamports", "accountActivity", "lamports.pre">>
  : {
      readonly [K in keyof SvmAllAccountLamportsFields]: SvmActivityHas<Fields, `lamports.${K & string}`> extends true
        ? SvmAllAccountLamportsFields[K]
        : FieldNotSelected<FieldNotSelectedMessage<`lamports.${K & string}`, "accountActivity">>;
    } | undefined;

/** The token activity of a {@link SvmAccountActivity}, narrowed to the
 * registration's fields selection. */
export type SvmAccountTokenActivity<Fields extends SvmFieldsSelection> = [SvmActivityListed<Fields> & `token.${string}`] extends [never]
  ? FieldNotSelected<FieldGroupNotSelectedMessage<"token", "accountActivity", "token.mint">>
  : {
      readonly [K in keyof SvmAllAccountTokenActivityFields]: SvmActivityHas<Fields, `token.${K & string}`> extends true
        ? SvmAllAccountTokenActivityFields[K]
        : FieldNotSelected<FieldNotSelectedMessage<`token.${K & string}`, "accountActivity">>;
    } | undefined;

/** An account activity of a {@link SvmTransaction}, narrowed to the
 * registration's fields selection. */
export type SvmAccountActivity<Fields extends SvmFieldsSelection> = {
  readonly address: string;
  readonly transactionAccountIndex: SvmActivityField<Fields, "transactionAccountIndex", number>;
  readonly isSigner: SvmActivityField<Fields, "isSigner", boolean>;
  readonly isWritable: SvmActivityField<Fields, "isWritable", boolean>;
  readonly lamports: SvmAccountLamports<Fields>;
  readonly token: SvmAccountTokenActivity<Fields>;
};

type SvmInstrListed<Fields> = ListedFields<Fields, "instruction">;
type SvmInstrField<Fields, Name extends SvmInstructionFieldName, T> = Name extends SvmInstrListed<Fields>
  ? T
  : FieldNotSelected<FieldNotSelectedMessage<Name, "instruction">>;

/** A named account of a {@link SvmInstruction}. Its `activity` narrows to the
 * registration's fields selection. */
export type SvmInstructionAccount<
  Fields extends SvmFieldsSelection,
  Name extends string = string,
> = {
  readonly address: string;
  readonly accountName: Name;
  readonly instructionAccountIndex: number;
  readonly activity:
    | ([SvmActivityListed<Fields>] extends [never]
        ? FieldNotSelected<FieldGroupNotSelectedMessage<"activity", "accountActivity", "isSigner">>
        : SvmAccountActivity<Fields>)
    | undefined;
};

type SvmNamedAccounts<
  Acc extends Readonly<Record<string, unknown>>,
  Fields extends SvmFieldsSelection,
> = {
  readonly [K in keyof Acc]: SvmInstructionAccount<Fields, K & string>;
};

/** The parent transaction of a {@link SvmInstruction}, narrowed to the
 * registration's fields selection. */
export type SvmTransaction<Fields extends SvmFieldsSelection> = {
  readonly [K in keyof SvmAllTransactionFields]: K extends ListedFields<Fields, "transaction">
    ? SvmAllTransactionFields[K]
    : FieldNotSelected<FieldNotSelectedMessage<K & string, "transaction">>;
} & {
  readonly accountActivities: [SvmActivityListed<Fields>] extends [never]
    ? FieldNotSelected<FieldGroupNotSelectedMessage<"accountActivities", "accountActivity", "isSigner">>
    : readonly SvmAccountActivity<Fields>[];
};

/** The block of a {@link SvmInstruction}, narrowed to the registration's
 * fields selection. `slot` is always selected. */
export type SvmBlock<Fields extends SvmFieldsSelection> = {
  readonly [K in keyof SvmAllBlockFields]: K extends "slot"
    ? SvmAllBlockFields[K]
    : K extends ListedFields<Fields, "block">
      ? SvmAllBlockFields[K]
      : FieldNotSelected<FieldNotSelectedMessage<K & string, "block">>;
};

/** A log of a {@link SvmInstruction}, narrowed to the registration's fields
 * selection. */
export type SvmLog<Fields extends SvmFieldsSelection> = {
  readonly kind: "kind" extends ListedFields<Fields, "log">
    ? SvmLogKind
    : FieldNotSelected<FieldNotSelectedMessage<"kind", "log">>;
  readonly message: "message" extends ListedFields<Fields, "log">
    ? string
    : FieldNotSelected<FieldNotSelectedMessage<"message", "log">>;
};

type SvmAnyProgramInstruction = {
  readonly args: unknown;
  readonly accounts: Readonly<Record<string, string>>;
};

type SvmSelectedInstruction<Fields extends SvmFieldsSelection, ProgInstr> = {
  readonly programName: string;
  readonly instructionName: string;
  readonly discriminator: string;
  readonly programId: SvmInstrField<Fields, "programId", string>;
  readonly data: SvmInstrField<Fields, "data", Uint8Array>;
  readonly path: SvmInstrField<Fields, "path", readonly number[]>;
  readonly isInner: SvmInstrField<Fields, "isInner", boolean>;
  readonly args: SvmInstrField<
    Fields,
    "args",
    ProgInstr extends { readonly args: infer A } ? A : unknown
  >;
  readonly accounts: SvmInstrField<
    Fields,
    "accounts",
    ProgInstr extends { readonly accounts: infer Acc extends Readonly<Record<string, unknown>> }
      ? SvmNamedAccounts<Acc, Fields>
      : SvmNamedAccounts<Readonly<Record<string, string>>, Fields>
  >;
  readonly accountArguments: SvmInstrField<Fields, "accountArguments", readonly string[]>;
  readonly logs: [ListedFields<Fields, "log">] extends [never]
    ? FieldNotSelected<FieldGroupNotSelectedMessage<"logs", "log", "message">>
    : readonly SvmLog<Fields>[];
  readonly transaction: SvmTransaction<Fields>;
  readonly block: SvmBlock<Fields>;
};

type SvmConfiguredInstruction<Program extends string, Instruction extends string> = [
  Program,
] extends [never]
  ? SvmAnyProgramInstruction
  : Program extends keyof SvmProgramsT
    ? Instruction extends keyof SvmProgramsT[Program]
      ? SvmProgramsT[Program][Instruction]
      : SvmAnyProgramInstruction
    : SvmAnyProgramInstruction;

/** The `instruction` payload of an `indexer.onInstruction` handler. `Fields`
 * must be the registration's fields selection (use `typeof fields` on a
 * `const fields = {...} as const satisfies SvmFieldsSelection`, or
 * {@link SvmAllFieldsSelection}). Pass the config-declared program and
 * instruction names to type `args` and `accounts`. */
export type SvmInstruction<
  Fields extends SvmFieldsSelection,
  Program extends keyof SvmProgramsT & string = never,
  Instruction extends keyof SvmProgramsT[Program] & string = never,
> = SvmSelectedInstruction<Fields, SvmConfiguredInstruction<Program, Instruction>>;

type SvmOnInstructionArgsFor<Instr, Config extends IndexerConfigTypes> = {
  readonly instruction: Instr;
  readonly context: SvmOnSlotContext<Config>;
};

type SvmOnInstructionHandlerFor<Instr, Config extends IndexerConfigTypes> = (
  args: SvmOnInstructionArgsFor<Instr, Config>,
) => Promise<void>;

/** Arguments passed to handlers registered via `indexer.onInstruction`.
 * Takes the same type arguments as {@link SvmInstruction}. */
export type SvmOnInstructionHandlerArgs<
  Fields extends SvmFieldsSelection,
  Program extends keyof SvmProgramsT & string = never,
  Instruction extends keyof SvmProgramsT[Program] & string = never,
> = SvmOnInstructionArgsFor<SvmInstruction<Fields, Program, Instruction>, GlobalConfig>;

/** The named accounts of a configured instruction. Falls back to an open
 * record when the instruction carries no resolved schema, so its filter keys
 * are unconstrained rather than unusable. */
type SvmAccountsOf<Program extends string, Instruction extends string> =
  SvmConfiguredInstruction<Program, Instruction>["accounts"];

/** The decoded args of a configured instruction. */
type SvmArgsOf<Program extends string, Instruction extends string> =
  SvmConfiguredInstruction<Program, Instruction>["args"];

/** One AND-group of account narrowings: every named account must match one of
 * its listed pubkeys. Names are the instruction's own account names. */
export type SvmAccountsFilter<Accounts> = {
  readonly [K in keyof Accounts]?: FieldFilter<string>;
};

// What a `where` takes for one decoded arg. `T` is the arg as a handler reads
// it, where a `null` stands for an option's none.
type SvmArgFilter<T> = [T] extends [string | boolean | bigint | number | Uint8Array]
  ? FieldFilter<T>
  : [T] extends [readonly unknown[]]
    ? never
    : [T] extends [object]
      ? { readonly [K in keyof T]?: SvmArgFilter<NonNullable<T[K]>> }
      : never;

/** The decoded args a `where` filters by: integers, booleans, strings, pubkeys,
 * bytes, enums whose variants have no fields, by name, and options of those. A
 * struct's fields are named inside it. An option's `null` matches no filter.
 * Floats, lists and enums with fields can't be filtered by: check them in the
 * handler. */
export type SvmArgsFilter<Args> = [unknown] extends [Args]
  ? Readonly<Record<string, unknown>>
  : { readonly [K in keyof Args]?: SvmArgFilter<NonNullable<Args[K]>> };

/** The fields of an instruction's transaction a `where` filters by. `success`
 * and `err` aren't among them, as only succeeded transactions are fetched, nor
 * are the lists. A transaction without a value for a field matches no filter on
 * it. A field is fetched for the filter without being listed in `fields`. */
export type SvmTransactionFilter = {
  readonly [K in Exclude<
    keyof SvmAllTransactionFields,
    "success" | "err" | "accountKeys" | "allSignatures"
  >]?: FieldFilter<NonNullable<SvmAllTransactionFields[K]>>;
};

/** The block fields a `where` filters by: every one but `slot`, which each
 * handler takes its own range of, and the transaction counts. */
export type SvmBlockFilter = {
  readonly [K in Exclude<
    keyof SvmAllBlockFields,
    "slot" | "transactionCount" | "failedTransactionCount"
  >]?: FieldFilter<SvmAllBlockFields[K]>;
};

/** The `where` option value of `indexer.onInstruction`. Everything given must
 * match. Instructions a filter rejects never reach JavaScript, and those
 * `accounts` and `isInner` reject aren't fetched. */
export type SvmOnInstructionWhere<Accounts, Args = unknown> = {
  /** Match only inner (CPI-invoked) or only outer instructions. Absent
   * matches both. */
  readonly isInner?: boolean;
  /** One group of account narrowings, or several of which any may match. */
  readonly accounts?: SvmAccountsFilter<Accounts> | readonly SvmAccountsFilter<Accounts>[];
  readonly args?: SvmArgsFilter<Args>;
  readonly transaction?: SvmTransactionFilter;
  /** `slot._gte` is the slot the handler starts at. It overrides the program's
   * `start_block`; `slot` takes no other operator. */
  readonly block?: SvmBlockFilter & { readonly slot?: { readonly _gte?: number } };
};

/** Options for an SVM `indexer.onInstruction` registration. */
export type SvmOnInstructionOptions<
  P extends string = string,
  I extends string = string,
  Fields extends SvmFieldsSelection = {},
> = {
  /** Program name as declared under `chains[].programs[].name` in
   * `config.yaml`. */
  readonly program: P;
  /** Instruction name from the program's IDL, or from
   * `chains[].programs[].instructions[].name` when the layout is inline. */
  readonly instruction: I;
  readonly fields?: Fields & SvmFieldsLiteralCheck<Fields> & SvmSlotOnlyFieldsCheck<Fields>;
  readonly where?: SvmOnInstructionWhere<SvmAccountsOf<P, I>, SvmArgsOf<P, I>>;
};

/** Handler function for an SVM `indexer.onInstruction` registration. Takes
 * the same type arguments as {@link SvmInstruction}, so a standalone handler
 * needs a single annotation:
 *
 *     const handleSwap: SvmOnInstructionHandler<typeof fields, "Swapper", "swap"> =
 *       async ({ instruction, context }) => { ... };
 */
export type SvmOnInstructionHandler<
  Fields extends SvmFieldsSelection,
  Program extends keyof SvmProgramsT & string = never,
  Instruction extends keyof SvmProgramsT[Program] & string = never,
> = SvmOnInstructionHandlerFor<
  SvmInstruction<Fields, Program, Instruction>,
  GlobalConfig
>;

// ============== Indexer Types ==============

// Helper: Check if an ecosystem is configured. Single-ecosystem indexers only.
// See `SingleEcosystemChains` for how the result is consumed.
type HasEvm<Config> = "evm" extends keyof Config ? true : false;
type HasFuel<Config> = "fuel" extends keyof Config ? true : false;
type HasSvm<Config> = "svm" extends keyof Config ? true : false;

// EVM ecosystem type: includes chains plus handler registration methods.
// NOTE: options use inline { contract: C; event: E } shape for TypeScript inference.
// Using EvmOnEventOptions<Contracts[C][E]> would break inference since C/E can't be
// derived from indexed access types. The named EvmOnEventOptions type is for end-user
// reference; the inline shape here is structurally identical.
type EvmEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "evm" extends keyof Config
    ? Config["evm"] extends {
        chains: infer Chains;
        contracts?: Record<infer ContractName, any>;
      }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all EVM chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: EvmChain<
                K,
                ContractName extends string ? ContractName : never
              >;
            } & {
              readonly [K in keyof Chains]: EvmChain<
                Chains[K]["id"],
                ContractName extends string ? ContractName : never
              >;
            };
            /**
             * Register a block handler. `where` is evaluated once per configured
             * chain at registration time; return `false` to skip a chain, `true`
             * to match every block, or an {@link EvmOnBlockFilter} describing a
             * block-number range and stride. Always available regardless of
             * whether `contracts` are configured. Block handlers don't need
             * any contract context.
             */
            readonly onBlock: <const F extends EvmOnBlockFieldsSelection = {}>(
              options: EvmOnBlockOptionsFor<F, Config>,
              handler: EvmOnBlockHandlerFor<F, Config>,
            ) => void;
            /**
             * Register a transaction handler: it runs on every mined
             * transaction its filter matches, whether or not it emitted a
             * log. `where` is evaluated once per configured chain at
             * registration time; return `false` to skip a chain, `true` to
             * run on every succeeded transaction, or an {@link EvmOnTransactionWhereFilter}.
             */
            readonly onTransaction: <const F extends EvmFieldsSelection = {}>(
              options: EvmOnTransactionOptions<F, Config>,
              handler: (args: {
                transaction: EvmTransaction<F>;
                context: EvmOnTransactionContext<Config>;
              }) => Promise<void>,
            ) => void;
          } & (Config["evm"] extends {
            contracts: infer Contracts extends Record<string, Record<string, any>>;
          }
            ? {
                /** Register an event handler. */
                readonly onEvent: <
                  C extends keyof Contracts & string,
                  E extends keyof Contracts[C] & string,
                  const F extends EvmFieldsSelection | undefined
                >(
                  options: {
                    readonly contract: C;
                    readonly event: E;
                    readonly wildcard?: boolean;
                    /** Block and transaction fields this handler reads. Replaces
                     * `field_selection` from `config.yaml` for this registration. */
                    readonly fields?: F & FieldsLiteralCheck<F>;
                  } & EvmOnEventWhereOption<EvmEventFilter<Config, C, E>, keyof Contracts & string>,
                  handler: EvmOnEventHandler<EvmEventWithFields<Contracts[C][E], F>, EvmOnEventContext<Config>>
                ) => void;
                /** Register a contract register handler for dynamic contract indexing. */
                readonly contractRegister: <
                  C extends keyof Contracts & string,
                  E extends keyof Contracts[C] & string,
                  const F extends EvmFieldsSelection | undefined
                >(
                  options: {
                    readonly contract: C;
                    readonly event: E;
                    readonly wildcard?: boolean;
                    /** Block and transaction fields this handler reads. Replaces
                     * `field_selection` from `config.yaml` for this registration. */
                    readonly fields?: F & FieldsLiteralCheck<F>;
                  } & EvmOnEventWhereOption<EvmEventFilter<Config, C, E>, C>,
                  handler: EvmContractRegisterHandler<EvmEventWithFields<Contracts[C][E], F>, EvmContractRegisterContext<Config>>
                ) => void;
              }
            : {})
        : never
      : never
    : never;

// Fuel ecosystem type: chains plus handler registration methods.
type FuelEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "fuel" extends keyof Config
    ? Config["fuel"] extends {
        chains: infer Chains;
        contracts?: Record<infer ContractName, any>;
      }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all Fuel chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: FuelChain<
                K,
                ContractName extends string ? ContractName : never
              >;
            } & {
              readonly [K in keyof Chains]: FuelChain<
                Chains[K]["id"],
                ContractName extends string ? ContractName : never
              >;
            };
            /** Register a Fuel block handler. See `EvmEcosystem.onBlock` for
             * `where` semantics; Fuel filters on `block.height`. Always
             * available regardless of whether `contracts` are configured. */
            readonly onBlock: (
              options: FuelOnBlockOptions<Config>,
              handler: FuelOnBlockHandler<Config>,
            ) => void;
          } & (Config["fuel"] extends {
            contracts: infer Contracts extends Record<string, Record<string, any>>;
          }
            ? {
                /** Register an event handler. */
                readonly onEvent: <
                  C extends keyof Contracts & string,
                  E extends keyof Contracts[C] & string
                >(
                  options: {
                    readonly contract: C;
                    readonly event: E;
                    readonly wildcard?: boolean;
                    readonly where?: FuelOnEventWhere<C>;
                  },
                  handler: FuelOnEventHandler<Contracts[C][E], FuelOnEventContext<Config>>
                ) => void;
                /** Register a contract register handler for dynamic contract indexing. */
                readonly contractRegister: <
                  C extends keyof Contracts & string,
                  E extends keyof Contracts[C] & string
                >(
                  options: {
                    readonly contract: C;
                    readonly event: E;
                    readonly wildcard?: boolean;
                    readonly where?: FuelOnEventWhere<C>;
                  },
                  handler: FuelContractRegisterHandler<Contracts[C][E], FuelContractRegisterContext<Config>>
                ) => void;
              }
            : {})
        : never
      : never
    : never;

// Surfaced when an SVM indexer configures no `programs`, so there's no
// instruction to register a handler for. Mirrors `CodegenRequiredHint`: the
// string literal becomes the argument type, so any `onInstruction` call fails
// with this text naming the fix.
type SvmNoProgramsHint =
  "Add at least one entry under `svm.programs` in config.yaml to register instruction handlers with onInstruction.";

// SVM ecosystem type: chains plus instruction + slot handler methods.
type SvmEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "svm" extends keyof Config
    ? Config["svm"] extends { chains: infer Chains }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all SVM chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: SvmChain<K>;
            } & {
              readonly [K in keyof Chains]: SvmChain<Chains[K]["id"]>;
            };
            /**
             * Register a slot handler. `where` is evaluated once per configured
             * chain at registration time; return `false` to skip a chain, `true`
             * to match every slot, or an {@link SvmOnSlotFilter} describing a
             * slot range and stride.
             */
            readonly onSlot: <const F extends SvmOnSlotFieldsSelection = {}>(
              options: SvmOnSlotOptionsFor<F, Config>,
              handler: SvmOnSlotHandlerFor<F, Config>,
            ) => void;
          } & (Config["svm"] extends {
            programs: infer Programs extends Record<string, Record<string, any>>;
          }
            ? {
                /**
                 * Register an instruction handler. `program` and `instruction`
                 * name an entry from the IDL or YAML. Dispatch uses that
                 * instruction's discriminator. Handler `fields` is the only
                 * source of payload selection.
                 */
                readonly onInstruction: <
                  P extends keyof Programs & string,
                  I extends keyof Programs[P] & string,
                  const F extends SvmFieldsSelection = {},
                >(
                  options: SvmOnInstructionOptions<P, I, F>,
                  handler: SvmOnInstructionHandlerFor<
                    SvmSelectedInstruction<F, Programs[P][I]>,
                    Config
                  >,
                ) => void;
              }
            : {
                /** No `programs` configured under `svm` in config.yaml, so
                 * there's nothing to register an instruction handler for. The
                 * rest parameter is typed as a string-literal hint so any call
                 * site fails with a message naming the fix. */
                readonly onInstruction: (
                  ...hint: SvmNoProgramsHint[]
                ) => void;
              })
        : never
      : never
    : never;

// Surfaced when the indexer has no configured ecosystem, typically because
// `envio codegen` hasn't been run yet, so `Global` isn't augmented and
// `GlobalConfig` resolves to `{}`. The handler methods are still present so
// IDE autocomplete shows them; their rest parameter is typed as a
// string-literal hint so any call site fails with an error message that
// names codegen as the fix. A rest parameter (rather than a single one)
// avoids "Expected N arguments" errors masking the hint.
type CodegenRequiredHint =
  "Run 'envio codegen' to generate handler types from config.yaml. Without codegen, the indexer has no contracts, chains, or events to register handlers for.";
type CodegenRequiredFallback = {
  readonly onEvent: (...hint: CodegenRequiredHint[]) => void;
  readonly onInstruction: (...hint: CodegenRequiredHint[]) => void;
  readonly onBlock: (...hint: CodegenRequiredHint[]) => void;
  readonly onTransaction: (...hint: CodegenRequiredHint[]) => void;
  readonly onSlot: (...hint: CodegenRequiredHint[]) => void;
  readonly contractRegister: (...hint: CodegenRequiredHint[]) => void;
};

// Single-ecosystem chains live at the root of the indexer object alongside
// the handler-registration methods. Multi-ecosystem indexers aren't
// supported by the runtime, so there's no nested `evm` / `fuel` / `svm`
// namespace variant.
type SingleEcosystemChains<Config extends IndexerConfigTypes = GlobalConfig> =
  HasEvm<Config> extends true
    ? EvmEcosystem<Config>
    : HasFuel<Config> extends true
    ? FuelEcosystem<Config>
    : HasSvm<Config> extends true
    ? SvmEcosystem<Config>
    : CodegenRequiredFallback;

/** Indexer type resolved from config. */
export type IndexerFromConfig<Config extends IndexerConfigTypes = GlobalConfig> = Prettify<
  {
    /** The indexer name from config.yaml. */
    readonly name: string;
    /** The indexer description from config.yaml. */
    readonly description: string | undefined;
    /**
     * Register a handler that runs once for every chain a rollback moves back, for example on a
     * reorg with `rollback_on_reorg: true`. It runs at the start of the next batch, before that
     * batch's onEvent handlers, and reads entities as the rollback left them. It can't change
     * entities. A throw stops the indexer like an onEvent handler error.
     *
     * Like onEvent, it first runs in the preload pass: send messages through a delivery effect,
     * which sends after the data is saved, not on each run.
     * If the indexer stops before the rollback is saved, the rollback and this handler can run again
     * after a restart. `createTestIndexer` never rolls back, so it never runs this handler.
     */
    readonly onRollback: (handler: (args: OnRollbackArgs<Config>) => Promise<void>) => void;
  } & SingleEcosystemChains<Config>
>;

// ============== Test Indexer Types ==============

/** Simulate item type for EVM ecosystem. */
type EvmSimulateItem<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["evm"] extends { contracts: infer Contracts extends Record<string, Record<string, any>> }
    ? {
        [C in keyof Contracts]: {
          [E in keyof Contracts[C]]: {
            /** The contract name as defined in config.yaml. */
            contract: C;
            /** The event name as defined in the contract ABI. */
            event: E;
            /** Override the source address. Defaults to the first contract address.
             * Handlers run only if the address is indexed for the contract at the
             * item's block, or the handler is a wildcard. */
            srcAddress?: Address;
            /** Override the log index. Auto-increments by default. */
            logIndex?: number;
            /** Override block fields. */
            block?: Partial<Contracts[C][E]["block"]>;
            /** Override transaction fields. The event belongs to the block's
             * transaction at `transactionIndex` (0 by default, settable when
             * selected), sharing its fields with a simulated transaction and
             * other events there; a field given twice must agree. */
            transaction?: Partial<Omit<Contracts[C][E]["transaction"], "block">>;
            /** Event parameters as the handler reads them. A param left out
             * takes its type's zero value. An address may be a placeholder
             * such as `"0xalice"`. */
            params?: Partial<Contracts[C][E]["params"]>;
          };
        }[keyof Contracts[C]];
      }[keyof Contracts]
    : never;

/** A simulated transaction, which runs the transaction handlers whose filter
 * matches it. Besides `transactionIndex`, `hash` and `status` (`1` by
 * default), only the fields given are set, so a filter on a field left out
 * doesn't match. */
type EvmSimulateTransaction = {
  /** `transactionIndex` defaults to the block's next free index, and `hash`
   * to one made from the block number and that index. */
  transaction: Partial<EvmAllTransactionFields>;
  /** The transaction's block. Its number defaults to the previous item's. */
  block?: Partial<EvmAllBlockFields>;
};

/** Simulate item type for Fuel ecosystem. */
type FuelSimulateItem<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["fuel"] extends { contracts: infer Contracts extends Record<string, Record<string, any>> }
    ? {
        [C in keyof Contracts]: {
          [E in keyof Contracts[C]]: {
            /** The contract name as defined in config.yaml. */
            contract: C;
            /** The event name as defined in the contract ABI. */
            event: E;
            /** Override the source address. Defaults to the first contract address.
             * Handlers run only if the address is indexed for the contract at the
             * item's block, or the handler is a wildcard. */
            srcAddress?: Address;
            /** Override the log index. Auto-increments by default. */
            logIndex?: number;
            /** Override block fields. */
            block?: Partial<Contracts[C][E]["block"]>;
            /** Override transaction fields. */
            transaction?: Partial<Contracts[C][E]["transaction"]>;
            /** Event parameters. Keys match the event's parameter names. A param
             * left out takes its type's zero value. */
            params?: Partial<Contracts[C][E]["params"]>;
          };
        }[keyof Contracts[C]];
      }[keyof Contracts]
    : never;

/** Configuration for a single EVM chain in the test indexer. */
type EvmTestIndexerChainConfig<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** The block number to start processing from. Defaults to config startBlock or progressBlock+1. */
  startBlock?: number;
  /** The block number to stop processing at. Defaults to max simulate block number when simulate is provided. */
  endBlock?: number;
  /** Simulate items to process instead of fetching from real sources. */
  simulate?: (EvmSimulateItem<Config> | EvmSimulateBlock | EvmSimulateTransaction)[];
};

/** A simulated block header, read by the block handlers that select fields.
 * A block the handlers run on without one gets the defaults an event's block
 * gets. */
type EvmSimulateBlock = {
  /** Block fields, keyed by the names `fields.block` selects. */
  block: { readonly number: number } & Partial<EvmAllBlockFields>;
};

/** Configuration for a single Fuel chain in the test indexer. */
type FuelTestIndexerChainConfig<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** The block number to start processing from. Defaults to config startBlock or progressBlock+1. */
  startBlock?: number;
  /** The block number to stop processing at. Defaults to max simulate block height when simulate is provided. */
  endBlock?: number;
  /** Simulate items to process instead of fetching from real sources. */
  simulate?: FuelSimulateItem<Config>[];
};

/** Simulate item type for SVM ecosystem. */
type SvmSimulateItem<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["svm"] extends { programs: infer Programs extends Record<string, Record<string, any>> }
    ? {
        [P in keyof Programs]: {
          [I in keyof Programs[P]]: {
            /** Program name as declared under `chains[].programs[].name`. */
            program: P;
            /** Instruction name as declared under the program. */
            instruction: I;
            /** Override the slot. Defaults to the previous item's slot, or the start block. */
            slot?: number;
            /** Instruction path in the CPI tree. Defaults to the transaction's next top-level path: `[0]`, then `[1]`, and so on. */
            path?: readonly number[];
            /** Override the program id. Defaults to the configured `program_id`. */
            programId?: string;
            /** Raw instruction data. Defaults to the discriminator followed by the Borsh-encoded `args`. */
            data?: Uint8Array;
            /** Whether this is a CPI-invoked inner instruction. */
            isInner?: boolean;
            /** Decoded args. Keys match the instruction's arg names. An arg left out takes its type's zero value. */
            args?: Programs[P][I] extends { args: infer A } ? Partial<A> : unknown;
            /** Named accounts. Keys match the instruction's account names. */
            accounts?: Programs[P][I] extends { accounts: infer Acc extends Record<string, unknown> }
              ? { readonly [K in keyof Acc]?: { readonly address: string } }
              : Record<string, { readonly address: string }>;
            /** Positional account addresses, zipped onto IDL names when `accounts` is omitted. */
            accountArguments?: readonly string[];
            /** Logs scoped to this instruction. */
            logs?: readonly { readonly kind?: string; readonly message?: string }[];
            /** Override block fields. */
            block?: Partial<SvmAllBlockFields>;
            /** Override transaction fields. `accountActivities` are joined onto named accounts at process time. */
            transaction?: Partial<SvmAllTransactionFields> & {
              readonly accountActivities?: readonly {
                readonly address: string;
                readonly transactionAccountIndex?: number;
                readonly isSigner?: boolean;
                readonly isWritable?: boolean;
                readonly lamports?: {
                  readonly pre?: bigint;
                  readonly post?: bigint;
                };
                readonly token?: {
                  readonly mint?: string;
                  readonly owner?: string;
                  readonly decimals?: number;
                  readonly preAmount?: bigint;
                  readonly postAmount?: bigint;
                };
              }[];
            };
          };
        }[keyof Programs[P]];
      }[keyof Programs]
    : never;

/** A simulated slot's block, read by the slot handlers that select fields.
 * A slot not given one is skipped: those handlers get no block there. */
type SvmSimulateBlock = {
  /** Block fields, keyed by the names `fields.block` selects. */
  block: { readonly slot: number } & Partial<SvmAllBlockFields>;
};

/** Configuration for a single SVM chain in the test indexer. */
type SvmTestIndexerChainConfig<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** The slot number to start processing from. Defaults to config startBlock or progressBlock+1. */
  startBlock?: number;
  /** The slot number to stop processing at. Defaults to max simulate slot when simulate is provided. */
  endBlock?: number;
  /** Simulate items to process instead of fetching from real sources. */
  simulate?: (SvmSimulateItem<Config> | SvmSimulateBlock)[];
};

/** Entity change value containing sets and/or deleted IDs. */
type EntityChangeValue<Entity> = {
  /** Entities that were created or updated. */
  readonly sets?: readonly Entity[];
  /** IDs of entities that were deleted. */
  readonly deleted?: readonly EntityId<Entity>[];
};

/** A dynamic contract address registration. */
type AddressRegistration = {
  /** The contract address. */
  readonly address: Address;
  /** The contract name. */
  readonly contract: string;
};

/** One `context.effect(...)` call of a handler. */
type EffectCall = {
  /** The value the handler passed. */
  readonly input: unknown;
  /** The value the handler received. Absent when the call failed or had not
   * resolved, and on a delivery. */
  readonly output?: unknown;
};

/** Extract entities from config. */
type ConfigEntities<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["entities"] extends Record<string, object> ? Config["entities"] : {};

/** Entity names whose rows belong to a single chain. */
type PerChainEntityNames<Config extends IndexerConfigTypes = GlobalConfig> =
  Config extends { perChainEntities: infer Names extends string } ? Names : never;

/** The row shape the chain-agnostic test-indexer operations exchange. A
 * per-chain entity's row is only identified together with its chain, so the
 * chain id travels alongside the entity fields. */
type TestIndexerEntityRow<
  Config extends IndexerConfigTypes,
  Name,
  Entity
> = Name extends PerChainEntityNames<Config>
  ? Entity & { readonly chainId: number }
  : Entity;

/** Entity operations available on test indexer for direct entity manipulation. */
type TestIndexerEntityOperations<Entity> = {
  /** Get an entity by ID. Resolves to undefined if not found. For a per-chain
   * entity, rejects when the id exists on several chains: use `getWhere` with
   * `chainId` to pick one. */
  readonly get: (id: EntityId<Entity>) => Promise<Entity | undefined>;
  /** Get an entity by ID or throw if not found. */
  readonly getOrThrow: (id: EntityId<Entity>, message?: string) => Promise<Entity>;
  /** Get all entities. */
  readonly getAll: () => Promise<Entity[]>;
  /** Get the entities matching a filter. For a per-chain entity the filter
   * accepts `chainId`, which is how an id present on several chains is
   * narrowed to one. */
  readonly getWhere: (filter: GetWhereFilter<Entity>) => Promise<Entity[]>;
  /** Set (create or update) an entity. */
  readonly set: (entity: Entity) => void;
};

/** A single change representing entity modifications at a specific block. */
type EntityChange<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** The block where the changes occurred. */
  readonly block: number;
  /** The chain ID. */
  readonly chainId: number;
  /** Number of events processed in this block. */
  readonly eventsProcessed: number;
  /** Dynamic contract address registrations for this block. */
  readonly addresses?: {
    readonly sets?: readonly AddressRegistration[];
  };
  /**
   * The `context.effect(...)` calls handlers made in this block, by effect
   * name, in call order. Absent when the block made no call.
   *
   * - Calls made from inside another effect's function and the preload pass
   *   are not listed.
   * - The same input called twice is two entries, though the function ran once.
   * - `input` is the value the handler passed, `output` the value it received,
   *   the same objects: a handler that mutates one changes the entry.
   *   No `output` on a call that failed, or that the handler did not await and
   *   that had not resolved.
   * - A delivery is listed as `{ input }`; its function is not run.
   */
  readonly effectCalls?: {
    readonly [effectName: string]: readonly EffectCall[];
  };
} & {
  readonly [K in keyof ConfigEntities<Config>]?: EntityChangeValue<
    ConfigEntities<Config>[K]
  >;
};


// Helper to extract chain IDs per ecosystem
type EvmChainIds<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["evm"] extends { chains: infer Chains }
    ? Chains extends Record<string, { id: number }>
      ? Chains[keyof Chains]["id"]
      : never
    : never;

type FuelChainIds<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["fuel"] extends { chains: infer Chains }
    ? Chains extends Record<string, { id: number }>
      ? Chains[keyof Chains]["id"]
      : never
    : never;

type SvmChainIds<Config extends IndexerConfigTypes = GlobalConfig> =
  Config["svm"] extends { chains: infer Chains }
    ? Chains extends Record<string, { id: number }>
      ? Chains[keyof Chains]["id"]
      : never
    : never;

// Per-ecosystem chain config mappings
type EvmTestChains<Config extends IndexerConfigTypes = GlobalConfig> =
  HasEvm<Config> extends true
    ? { [K in EvmChainIds<Config>]?: EvmTestIndexerChainConfig<Config> }
    : {};

type FuelTestChains<Config extends IndexerConfigTypes = GlobalConfig> =
  HasFuel<Config> extends true
    ? { [K in FuelChainIds<Config>]?: FuelTestIndexerChainConfig<Config> }
    : {};

type SvmTestChains<Config extends IndexerConfigTypes = GlobalConfig> =
  HasSvm<Config> extends true
    ? { [K in SvmChainIds<Config>]?: SvmTestIndexerChainConfig<Config> }
    : {};

/** Process configuration for the test indexer, with chains keyed by chain ID. */
export type TestIndexerProcessConfig<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Chain configurations keyed by chain ID. Each chain specifies start and end blocks. */
  chains: Prettify<
    EvmTestChains<Config> &
    FuelTestChains<Config> &
    SvmTestChains<Config>
  >;
};

// Per-ecosystem test-indexer ecosystem types: structurally the `chainIds +
// chains` slice of the real ecosystem types, but without the handler
// registration methods (the test indexer doesn't let you register new
// handlers, only run the existing ones over simulated or persisted data).
// Kept as a separate type family so the real and test surfaces can evolve
// independently without one silently lying about the other.
type EvmTestEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "evm" extends keyof Config
    ? Config["evm"] extends {
        chains: infer Chains;
        contracts?: Record<infer ContractName, any>;
      }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all EVM chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: EvmChain<
                K,
                ContractName extends string ? ContractName : never
              >;
            } & {
              readonly [K in keyof Chains]: EvmChain<
                Chains[K]["id"],
                ContractName extends string ? ContractName : never
              >;
            };
          }
        : never
      : never
    : never;

type FuelTestEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "fuel" extends keyof Config
    ? Config["fuel"] extends {
        chains: infer Chains;
        contracts?: Record<infer ContractName, any>;
      }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all Fuel chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: FuelChain<
                K,
                ContractName extends string ? ContractName : never
              >;
            } & {
              readonly [K in keyof Chains]: FuelChain<
                Chains[K]["id"],
                ContractName extends string ? ContractName : never
              >;
            };
          }
        : never
      : never
    : never;

type SvmTestEcosystem<Config extends IndexerConfigTypes = GlobalConfig> =
  "svm" extends keyof Config
    ? Config["svm"] extends { chains: infer Chains }
      ? Chains extends Record<string, { id: number }>
        ? {
            /** Array of all SVM chain IDs. */
            readonly chainIds: readonly Chains[keyof Chains]["id"][];
            /** Per-chain configuration keyed by chain name or ID. */
            readonly chains: {
              readonly [K in Chains[keyof Chains]["id"]]: SvmChain<K>;
            } & {
              readonly [K in keyof Chains]: SvmChain<Chains[K]["id"]>;
            };
          }
        : never
      : never
    : never;

// Test-side single-ecosystem chain selector, parallel to SingleEcosystemChains.
type SingleEcosystemTestChains<Config extends IndexerConfigTypes = GlobalConfig> =
  HasEvm<Config> extends true
    ? EvmTestEcosystem<Config>
    : HasFuel<Config> extends true
    ? FuelTestEcosystem<Config>
    : HasSvm<Config> extends true
    ? SvmTestEcosystem<Config>
    : CodegenRequiredFallback;

/**
 * Test indexer type resolved from config.
 * Allows running the indexer for specific block ranges and inspecting results.
 */
export type TestIndexerFromConfig<Config extends IndexerConfigTypes = GlobalConfig> = {
  /** Process blocks for the specified chains and return progress with checkpoints and changes. */
  process: (
    config: Prettify<TestIndexerProcessConfig<Config>>
  ) => Promise<{
    /** Changes happened during the processing. */
    readonly changes: readonly EntityChange<Config>[];
  }>;
} & SingleEcosystemTestChains<Config> & {
  /** Entity operations for direct manipulation outside of handlers. */
  readonly [K in keyof ConfigEntities<Config>]: TestIndexerEntityOperations<
    TestIndexerEntityRow<Config, K, ConfigEntities<Config>[K]>
  >;
};

// ============== Project-bound aliases (augmented via Global) ==============

// One place to read the augmented shape. `extends { … }` checks survive when
// GlobalConfig is `{}` (un-augmented). Direct `GlobalConfig["evm"]` indexing
// would be a type error in that fallback case.
type EvmChainsT     = GlobalConfig extends { evm:  { chains:    infer X extends Record<string, { id: number }> } } ? X : {};
type EvmContractsT  = GlobalConfig extends { evm:  { contracts: infer X extends Record<string, Record<string, any>> } } ? X : {};
type FuelChainsT    = GlobalConfig extends { fuel: { chains:    infer X extends Record<string, { id: number }> } } ? X : {};
type FuelContractsT = GlobalConfig extends { fuel: { contracts: infer X extends Record<string, Record<string, any>> } } ? X : {};
type SvmChainsT     = GlobalConfig extends { svm:  { chains:    infer X extends Record<string, { id: number }> } } ? X : {};
type SvmProgramsT   = GlobalConfig extends { svm:  { programs:  infer X extends Record<string, Record<string, any>> } } ? X : {};
type EntitiesT      = GlobalConfig extends { entities: infer X extends Record<string, object> } ? X : {};
type EnumsT         = GlobalConfig extends { enums: infer X extends Record<string, any> } ? X : {};

/** Union of all configured EVM chain names. */
export type EvmChainName     = IsEmptyObject<EvmChainsT>     extends true ? NotConfigured<"EvmChainName",     "Configure EVM chains">      : keyof EvmChainsT     & string;
/** Union of all configured EVM contract names. */
export type EvmContractName  = IsEmptyObject<EvmContractsT>  extends true ? NotConfigured<"EvmContractName",  "Configure EVM contracts">   : keyof EvmContractsT  & string;
/** Union of all configured Fuel chain names. */
export type FuelChainName    = IsEmptyObject<FuelChainsT>    extends true ? NotConfigured<"FuelChainName",    "Configure Fuel chains">     : keyof FuelChainsT    & string;
/** Union of all configured Fuel contract names. */
export type FuelContractName = IsEmptyObject<FuelContractsT> extends true ? NotConfigured<"FuelContractName", "Configure Fuel contracts">  : keyof FuelContractsT & string;
/** Union of all configured SVM chain names. */
export type SvmChainName     = IsEmptyObject<SvmChainsT>     extends true ? NotConfigured<"SvmChainName",     "Configure SVM chains">      : keyof SvmChainsT     & string;

/** Union of all configured EVM chain IDs. */
export type EvmChainId  = IsEmptyObject<EvmChainsT>  extends true ? NotConfigured<"EvmChainId",  "Configure EVM chains">  : EvmChainsT [keyof EvmChainsT ]["id"];
/** Union of all configured Fuel chain IDs. */
export type FuelChainId = IsEmptyObject<FuelChainsT> extends true ? NotConfigured<"FuelChainId", "Configure Fuel chains"> : FuelChainsT[keyof FuelChainsT]["id"];
/** Union of all configured SVM chain IDs. */
export type SvmChainId  = IsEmptyObject<SvmChainsT>  extends true ? NotConfigured<"SvmChainId",  "Configure SVM chains">  : SvmChainsT [keyof SvmChainsT ]["id"];

/** Lookup an EVM event type by contract and event name. Without generics,
 *  resolves to the discriminated union of every EVM event in the project. */
export type EvmEvent<
  TContractName extends keyof EvmContractsT = keyof EvmContractsT,
  TEventName extends string = string,
> = IsEmptyObject<EvmContractsT> extends true
  ? NotConfigured<"EvmEvent", "Configure EVM contracts">
  : {
      [C in TContractName]: EvmContractsT[C][TEventName & keyof EvmContractsT[C]];
    }[TContractName];

/** Lookup a Fuel event type by contract and event name. Without generics,
 *  resolves to the discriminated union of every Fuel event in the project. */
export type FuelEvent<
  TContractName extends keyof FuelContractsT = keyof FuelContractsT,
  TEventName extends string = string,
> = IsEmptyObject<FuelContractsT> extends true
  ? NotConfigured<"FuelEvent", "Configure Fuel contracts">
  : {
      [C in TContractName]: FuelContractsT[C][TEventName & keyof FuelContractsT[C]];
    }[TContractName];

/** The indexer instance bound to this project's configuration. */
export type Indexer = IndexerFromConfig<GlobalConfig>;

/** The test indexer instance bound to this project's configuration. */
export type TestIndexer = TestIndexerFromConfig<GlobalConfig>;

/** Union of all entity names defined in `schema.graphql`. */
export type EntityName = keyof EntitiesT & string;
/** Lookup an entity type by name (e.g. `Entity<"Account">`). */
export type Entity<TName extends EntityName> = EntitiesT[TName];

/** Union of all enum names defined in `schema.graphql`. */
export type EnumName = keyof EnumsT & string;
/** Lookup an enum value type by name (e.g. `Enum<"AccountType">`). */
export type Enum<TName extends EnumName> = EnumsT[TName];

// ============== Runtime values ==============

/** The indexer instance. Register handlers with `indexer.onEvent`,
 *  `indexer.contractRegister`, `indexer.onBlock`, etc. */
export const indexer: Indexer;

/** Construct a {@link TestIndexer} for use in unit tests. */
export const createTestIndexer: () => TestIndexer;
