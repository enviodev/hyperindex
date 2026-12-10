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
@new @module("../bigdecimal/BigDecimal.js") external fromBigInt: bigint => t = "BigDecimal"
@new @module("../bigdecimal/BigDecimal.js") external fromFloat: float => t = "BigDecimal"
@new @module("../bigdecimal/BigDecimal.js") external fromInt: int => t = "BigDecimal"
@new @module("../bigdecimal/BigDecimal.js") external fromStringUnsafe: string => t = "BigDecimal"
@send external isNaN: t => bool = "isNaN"
// The constructor reads a string it can't parse as NaN.
let fromString = (string): option<t> => {
  let bigDecimal = string->fromStringUnsafe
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
let schema =
  S.string
  ->S.setName("BigDecimal")
  ->S.transform(s => {
    parser: string =>
      switch string->fromString {
      | Some(bigDecimal) => bigDecimal
      | None => s.fail("The string is not valid BigDecimal")
      },
    // `toString` switches to exponent notation past 1e-7 and 1e21, which a
    // ClickHouse text column keeps as written; Postgres renders plain digits.
    serializer: bigDecimal => bigDecimal->toFixed,
  })
