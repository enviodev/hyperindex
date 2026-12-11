// The file with public API.
// Should be an entry point after we get rid of the generated project.
// Don't forget to keep index.d.ts in sync with this file.

type svmLamports = {
  pre: bigint,
  post: bigint,
}

type svmAccountToken = {
  mint: SvmTypes.Pubkey.t,
  owner: SvmTypes.Pubkey.t,
  decimals: int,
  preAmount?: bigint,
  postAmount?: bigint,
}

type svmAccountActivity = {
  address: SvmTypes.Pubkey.t,
  transactionAccountIndex?: int,
  isSigner?: bool,
  isWritable?: bool,
  lamports?: svmLamports,
  token?: svmAccountToken,
}

type svmInstructionAccount = {
  address: SvmTypes.Pubkey.t,
  accountName: string,
  instructionAccountIndex: int,
  activity?: svmAccountActivity,
}

type svmTransaction = {
  transactionIndex?: int,
  signature?: string,
  feePayer?: SvmTypes.Pubkey.t,
  success?: bool,
  err?: string,
  fee?: bigint,
  computeUnitsConsumed?: bigint,
  accountKeys?: array<SvmTypes.Pubkey.t>,
  recentBlockhash?: string,
  version?: string,
  allSignatures?: array<string>,
  accountActivities?: array<svmAccountActivity>,
}

type svmLog = {
  kind: string,
  message: string,
}

type svmBlock = {
  slot: int,
  time?: int,
  hash?: string,
  height?: int,
  parentSlot?: int,
  parentHash?: string,
  transactionCount?: int,
  failedTransactionCount?: int,
}

type svmInstruction = {
  programName: string,
  instructionName: string,
  discriminator: string,
  programId?: SvmTypes.Pubkey.t,
  data?: Uint8Array.t,
  path?: array<int>,
  isInner?: bool,
  // Decoded Borsh args; wide integers (u64/u128/i64/i128) are bigint, so the
  // tree is not valid JSON.
  args?: unknown,
  accounts?: dict<svmInstructionAccount>,
  accountArguments?: array<SvmTypes.Pubkey.t>,
  transaction?: svmTransaction,
  logs?: array<svmLog>,
  block?: svmBlock,
}

/** Arguments passed to handlers registered via `indexer.onInstruction`. */
type svmOnInstructionArgs<'context> = {
  instruction: svmInstruction,
  context: 'context,
}

type whereOperator<'fieldType> = {
  /** Matches entities where the field equals the given value. */
  _eq?: 'fieldType,
  /** Matches entities where the field is strictly greater than the given value. */
  _gt?: 'fieldType,
  /** Matches entities where the field is strictly less than the given value. */
  _lt?: 'fieldType,
  /** Matches entities where the field is greater than or equal to the given value. */
  _gte?: 'fieldType,
  /** Matches entities where the field is less than or equal to the given value. */
  _lte?: 'fieldType,
  /** Matches entities where the field equals any of the given values. */
  _in?: array<'fieldType>,
}

type logger = {
  debug: 'params. (string, ~params: {..} as 'params=?) => unit,
  info: 'params. (string, ~params: {..} as 'params=?) => unit,
  warn: 'params. (string, ~params: {..} as 'params=?) => unit,
  error: 'params. (string, ~params: {..} as 'params=?) => unit,
  errorWithExn: (string, exn) => unit,
}

@@warning("-30") // Duplicated type names (input)
type rec effect<'input, 'output>
@unboxed
and rateLimitDuration =
  | @as("second") Second
  | @as("minute") Minute
  | Milliseconds(int)
@unboxed
and rateLimit =
  | @as(false) Disable
  | Enable({calls: int, per: rateLimitDuration})
and effectOptions<'input, 'output> = {
  /** The name of the effect. Used for logging and debugging. */
  name: string,
  /** The input schema of the effect. */
  input: S.t<'input>,
  /** The output schema of the effect. */
  output: S.t<'output>,
  /** Rate limit for the effect. Set to false to disable or provide {calls: number, per: "second" | "minute"} to enable. */
  rateLimit: rateLimit,
  /** Whether the effect should be cached. */
  cache?: bool,
  /** Whether the effect's cache is shared across all chains. Defaults to `true`,
   or to `false` when config.yaml sets `disable_default_cross_chain: true`.
   Set to `false` to isolate the cache (and rate limiting) per chain and enable
   `context.chain.id` inside the handler. */
  crossChain?: bool,
}
and effectChain = {id: int}
and effectContext = {
  log: logger,
  effect: 'input 'output. (effect<'input, 'output>, 'input) => promise<'output>,
  mutable cache: bool,
  /** The chain the effect was called on. Only available on chain-scoped
   effects; accessing it on a cross-chain effect throws. */
  chain: effectChain,
}
and effectArgs<'input> = {
  input: 'input,
  context: effectContext,
}
@@warning("+30")

let durationToMs = (duration: rateLimitDuration) =>
  switch duration {
  | Second => 1000
  | Minute => 60000
  | Milliseconds(ms) => ms
  }

// The name becomes both a Postgres cache-table suffix and a .envio/cache file
// path segment. Path separators are excluded from the charset and a leading dot
// is disallowed, so a name can never be "." / ".." or otherwise traverse out of
// the cache dir; dots elsewhere are fine and keep existing names like
// "token.metadata" working, since the (name, scope) <-> table <-> path mapping
// stays reversible.
let effectNameRe = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/

let maxEffectNameLength = 32

// What the database records an effect's mode as.
let modeName = (mode: Internal.effectMode) =>
  switch mode {
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput => EffectOptions.readMode
  | DurableDeliveryAfterCommit(_) => EffectOptions.deliveryMode
  }

// Adds the effect to the active registration. Two reads may share a name, as
// they share its cache; a delivery is matched to its saved calls by name, so
// it must be the only effect under it.
let register = (effect: Internal.effect) =>
  switch EnvioGlobal.value.effects {
  | None => ()
  | Some(effects) =>
    let effects = effects->(Utils.magic: Map.t<string, unknown> => Map.t<string, Internal.effect>)
    switch effects->Map.get(effect.name) {
    | None => effects->Map.set(effect.name, effect)
    | Some(existing) =>
      switch (existing.mode->modeName, effect.mode->modeName) {
      | (existingMode, mode) if existingMode !== mode =>
        JsError.throwWithMessage(
          `Two effects are named "${effect.name}", one with mode "${EffectOptions.readMode}" and one with mode "${EffectOptions.deliveryMode}". An effect is saved in the database under its name. Rename one.`,
        )
      | (_, mode) if mode === EffectOptions.deliveryMode =>
        JsError.throwWithMessage(
          `Two effects with mode "${EffectOptions.deliveryMode}" are named "${effect.name}". A saved delivery is matched to its effect by name. Rename one.`,
        )
      | _ => ()
      }
    }
  }

let createEffect = (
  options: effectOptions<'input, 'output>,
  handler: effectArgs<'input> => promise<'output>,
) => {
  if !(effectNameRe->RegExp.test(options.name)) {
    JsError.throwWithMessage(
      `Invalid effect name "${options.name}". Effect names may contain letters, numbers, underscores, hyphens and dots (but must not start with a dot or contain a path separator), because the name is used as the cache table name and cache file path.`,
    )
  }
  if options.name === "__proto__" {
    JsError.throwWithMessage(`Invalid effect name "__proto__". It is a reserved JavaScript property name, so the effect's calls could not be listed under it. Choose another name.`)
  }

  // 63 (Postgres' identifier limit) - 6 ("envio_") - 16 (the digits of a
  // chain id) - 8 ("_effect_") = 33 for a per-chain cache table's name, one
  // spared.
  if options.name->String.length > maxEffectNameLength {
    JsError.throwWithMessage(
      `Invalid effect name "${options.name}": it is ${options.name
        ->String.length
        ->Int.toString} characters long. An effect name can have at most ${maxEffectNameLength->Int.toString} characters, so that its table name fits in the database. Shorten the name. A renamed effect starts with an empty cache.`,
    )
  }
  let mode = EffectOptions.parseOrThrow(
    ~name=options.name,
    options->(Utils.magic: effectOptions<'input, 'output> => dict<unknown>),
  )
  switch mode {
  | DeprecatedReadWithSpeculativeInput =>
    switch EnvioGlobal.value.deprecatedEffectNames {
    | Some(names) => names->Array.push(options.name)->ignore
    | None => ()
    }
  | ReadWithSpeculativeInput(_) | DurableDeliveryAfterCommit(_) => ()
  }
  let outputSchema = switch mode {
  // A delivery has no output; its cache table is never written.
  | DurableDeliveryAfterCommit(_) => S.unit->(Utils.magic: S.t<unit> => S.t<Internal.effectOutput>)
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    S.schema(_ => options.output)->(Utils.magic: S.t<S.t<'output>> => S.t<Internal.effectOutput>)
  }
  let itemSchema = S.schema((s): Internal.effectCacheItem => {
    id: s.matches(S.string),
    output: s.matches(outputSchema),
  })
  let effect: Internal.effect = {
    name: options.name,
    mode,
    handler: handler->(
      Utils.magic: (
        effectArgs<'input> => promise<'output>
      ) => Internal.effectHandlerArgs => promise<Internal.effectOutput>
    ),
    // This is the way to make the createEffect API
    // work without the need for users to call S.schema themselves,
    // but simply pass the desired object/tuple/etc.
    // If they pass a schem, it'll also work.
    input: S.schema(_ => options.input)->(
      Utils.magic: S.t<S.t<'input>> => S.t<Internal.effectInput>
    ),
    output: outputSchema,
    storageMeta: {
      outputSchema,
      itemSchema,
    },
    defaultShouldCache: switch options.cache {
    | Some(true) => true
    | _ => false
    },
    // Left unresolved: the config's `defaultCrossChain` fills it in when the
    // effect didn't state one, and the config isn't available here.
    crossChain: options.crossChain,
    rateLimit: switch options.rateLimit {
    | Disable => None
    | Enable({calls, per}) =>
      Some({
        callsPerDuration: calls,
        durationMs: per->durationToMs,
      })
    },
  }
  register(effect)
  effect->(Utils.magic: Internal.effect => effect<'input, 'output>)
}

type evmSimulateItem = {
  contract: string,
  event: string,
  params?: JSON.t,
  srcAddress?: Address.t,
  logIndex?: int,
  block?: Internal.evmBlockInput,
  transaction?: Internal.evmTransactionInput,
}

type svmSimulateItem = {
  program: string,
  instruction: string,
  slot?: int,
  path?: array<int>,
  programId?: string,
  data?: Uint8Array.t,
  isInner?: bool,
  args?: unknown,
  accounts?: dict<{address: string}>,
  accountArguments?: array<string>,
  logs?: array<{kind?: string, message?: string}>,
  block?: svmBlock,
  transaction?: unknown,
}

module TestHelpers = {
  module Addresses = {
    let mockAddresses =
      [
        "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
        "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
        "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
        "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
        "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
        "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
        "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f",
        "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720",
        "0xBcd4042DE499D14e55001CcbB24a551F3b954096",
        "0x71bE63f3384f5fb98995898A86B02Fb2426c5788",
        "0xFABB0ac9d68B0B445fB7357272Ff202C5651694a",
        "0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec",
        "0xdF3e18d64BC6A983f673Ab319CCaE4f1a57C7097",
        "0xcd3B766CCDd6AE721141F452C550Ca635964ce71",
        "0x2546BcD3c84621e976D8185a91A922aE77ECEc30",
        "0xbDA5747bFD65F08deb54cb465eB87D40e51B197E",
        "0xdD2FD4581271e230360230F9337D5c0430Bf44C0",
        "0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199",
      ]->Array.map(Address.unsafeFromString)
    let defaultAddress = mockAddresses->Array.getUnsafe(0)
  }
}
