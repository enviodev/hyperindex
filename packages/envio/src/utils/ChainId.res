// Chain ids are identifiers, never arithmetic operands, so the runtime
// representation is a plain JS number. ReScript's `int` would cap them at
// 2^31-1, which networks like Tron Shasta (2494104990) already exceed.
type t = float

// Widest scalar the internal chain-id columns need. Resolved by the CLI from
// the maximum active chain id and carried through the public config, so a
// resume against a schema built for the other mode is rejected instead of
// silently truncating ids.
type mode = | @as("int32") Int32 | @as("int64") Int64

let modeSchema = S.enum([Int32, Int64])

// Escapes for the boundaries that stay `int`: the handler-facing
// `context.chain.id` / `Envio.effectChain.id`, and int literals in configs and
// tests. Both are the identity at runtime — an `int` is already a JS number.
external fromInt: int => t = "%identity"
external toInt: t => int = "%identity"

let toString = (chainId: t) => chainId->Float.toString
let compare = (a: t, b: t) => a < b ? -1 : a > b ? 1 : 0

// PostgreSQL BIGINT and ClickHouse UInt64 columns come back as strings (a
// JS number can't hold their full range), so the parser accepts both and
// range-checks the result rather than trusting the driver. The upper bound is
// Number.MAX_SAFE_INTEGER: above it a chain id can't round-trip through JSON
// or a JS number at all.
let schema: S.t<t> = {
  let number =
    S.integer
    ->S.gte(Integer(0.))
    ->S.lte(Integer(9007199254740991.))
    // `S.integer` is an unboxed float, so the cast is the identity.
    ->(Utils.magic: S.t<S.integer> => S.t<t>)
  S.union([number, S.string->S.to(number)])
}

// Dicts keyed by chain id. JS coerces the number key to its decimal string,
// which is exactly what `toString` produces, so the two key forms interoperate.
module Dict = {
  @get_index external dangerouslyGetNonOption: (dict<'a>, t) => option<'a> = ""
  @set_index external set: (dict<'a>, t, 'a) => unit = ""
}

// Postgres returns BIGINT columns as strings, so raw (schema-less) reads of a
// chain-id column go through this instead of trusting the driver's type.
let parseOrThrow: unknown => t = S.compileParseOrThrow(~to=schema)
let normalizeOrThrow = (value: 'a): t => value->(Utils.magic: 'a => unknown)->parseOrThrow
