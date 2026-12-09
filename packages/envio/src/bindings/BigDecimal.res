type rec t = {
  toString: unit => string,
  toFixed: int => string,
  plus: t => t,
  minus: t => t,
  times: t => t,
  div: t => t,
  isEqualTo: t => bool,
  gt: t => bool,
  gte: t => bool,
  lt: t => bool,
  lte: t => bool,
}

// Constructors
@new @module("bignumber.js") external fromBigInt: bigint => t = "default"
@new @module("bignumber.js") external fromFloat: float => t = "default"
@new @module("bignumber.js") external fromInt: int => t = "default"
@new @module("bignumber.js") external fromStringUnsafe: string => t = "default"
@send external isNaN: t => bool = "isNaN"

// bignumber.js reads text it can't parse as NaN rather than failing. "NaN"
// itself stays valid: it is how a NaN value is written to the store.
let fromString = (string: string): option<t> => {
  let bigDecimal = fromStringUnsafe(string)
  bigDecimal->isNaN && string !== "NaN" ? None : Some(bigDecimal)
}

// Methods
@send external toString: t => string = "toString"
@send external toFixed: t => string = "toFixed"
let toInt = (b: t): option<int> => b->toString->Int.fromString
@send external toNumber: t => float = "toNumber"

// Arithmetic Operations
@send external plus: (t, t) => t = "plus"
@send external minus: (t, t) => t = "minus"
@send external times: (t, t) => t = "multipliedBy"
@send external div: (t, t) => t = "dividedBy"
@send external sqrt: t => t = "sqrt"

// Comparison
@send external equals: (t, t) => bool = "isEqualTo"
let notEquals: (t, t) => bool = (a, b) => !equals(a, b)
@send external gt: (t, t) => bool = "isGreaterThan"
@send external gte: (t, t) => bool = "isGreaterThanOrEqualTo"
@send external lt: (t, t) => bool = "isLessThan"
@send external lte: (t, t) => bool = "isLessThanOrEqualTo"

// Utilities
let zero = fromInt(0)
let one = fromInt(1)
@send external decimalPlaces: (t, int) => t = "decimalPlaces"

// Serialization
@module("bignumber.js") external constructor: unknown = "default"

let schema: S.t<t> =
  S.string
  ->S.to(
    S.instance(constructor)->(Obj.magic: S.t<unknown> => S.t<t>),
    ~custom={
      decode: Sync(
        string =>
          switch string->fromString {
          | Some(bigDecimal) => bigDecimal
          | None => JsError.throwWithMessage("The string is not valid BigDecimal")
          },
      ),
      // `toString` switches to exponent notation past 1e-7 and 1e21, which a
      // ClickHouse text column keeps as written; Postgres renders plain digits.
      encode: Sync(bigDecimal => bigDecimal->toFixed),
    },
  )
  ->S.meta({name: "BigDecimal"})
