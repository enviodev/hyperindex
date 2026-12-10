// Types for BigDecimal.js: arbitrary-precision decimals with the interface of
// bignumber.js 9. The interface is the same; the runtime is envio's own.

declare namespace BigDecimal {
  /** Rounding modes, also on the constructor as ROUND_UP (0) to ROUND_HALF_FLOOR (8). */
  type RoundingMode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** The rounding of the quotient in `mod`: ROUND_UP, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_EVEN or EUCLID (9). */
  type ModuloMode = 0 | 1 | 3 | 6 | 9;
  /** What every method accepts as a number. */
  type Value = string | number | bigint | Instance;

  /** The fields of a value, as bignumber.js exposes them. */
  interface Instance {
    /** Base 1e14 digits of the coefficient, or null for NaN and ±Infinity. */
    readonly c: number[] | null;
    /** The exponent of the first digit, or null for NaN and ±Infinity. */
    readonly e: number | null;
    /** 1 or -1, or null for NaN. */
    readonly s: number | null;
  }

  /** How toFormat writes a number. */
  interface Format {
    prefix?: string;
    decimalSeparator?: string;
    /** Separates groups of the integer part. */
    groupSeparator?: string;
    /** Digits per group in the integer part, from the point. */
    groupSize?: number;
    /** Digits per group beyond the first group, when not 0. */
    secondaryGroupSize?: number;
    fractionGroupSeparator?: string;
    /** Digits per group in the fraction, when not 0. */
    fractionGroupSize?: number;
    suffix?: string;
  }

  /** Settings of a constructor, given to `config`, `set` or `clone`. */
  interface Config {
    /** Decimal places of div, sqrt, pow with a negative exponent and base conversion. Default 20. */
    DECIMAL_PLACES?: number;
    /** Default rounding mode. Default 4 (ROUND_HALF_UP). */
    ROUNDING_MODE?: RoundingMode;
    /** Exponents at which toString switches to exponential notation: [-7, 21] by default. */
    EXPONENTIAL_AT?: number | [number, number];
    /** Exponents past which a value becomes ±Infinity or ±0: [-1e7, 1e7] by default. */
    RANGE?: number | [number, number];
    /** Whether `random` uses crypto.getRandomValues. Default false. */
    CRYPTO?: boolean;
    /** Default 1 (ROUND_DOWN): the remainder has the sign of the dividend, as with `%`. */
    MODULO_MODE?: ModuloMode;
    /** Significant digits of pow results, 0 for exact. Default 0. */
    POW_PRECISION?: number;
    /** Default format of toFormat. */
    FORMAT?: Format;
    /** Digits of bases other than 10. Default "0123456789abcdefghijklmnopqrstuvwxyz". */
    ALPHABET?: string;
  }
}

/** An immutable arbitrary-precision decimal number. Works with or without `new`. */
declare class BigDecimal implements BigDecimal.Instance {
  /** `n` read as a number, in `base` (2 to the alphabet's length) when given. */
  constructor(n: BigDecimal.Value, base?: number);

  readonly c: number[] | null;
  readonly e: number | null;
  readonly s: number | null;
  readonly _isBigNumber: true;

  abs(): BigDecimal;
  absoluteValue(): BigDecimal;
  /** 1, -1 or 0 as this is greater, less or equal; null if either is NaN. */
  comparedTo(n: BigDecimal.Value, base?: number): 1 | -1 | 0 | null;
  /** Rounded to `dp` decimal places. */
  decimalPlaces(dp: number, roundingMode?: BigDecimal.RoundingMode): BigDecimal;
  /** The number of decimal places, or null for NaN and ±Infinity. */
  decimalPlaces(): number | null;
  dp(dp: number, roundingMode?: BigDecimal.RoundingMode): BigDecimal;
  dp(): number | null;
  /** Divided by `n`, rounded to DECIMAL_PLACES. */
  div(n: BigDecimal.Value, base?: number): BigDecimal;
  dividedBy(n: BigDecimal.Value, base?: number): BigDecimal;
  /** The integer part of the quotient. */
  idiv(n: BigDecimal.Value, base?: number): BigDecimal;
  dividedToIntegerBy(n: BigDecimal.Value, base?: number): BigDecimal;
  /** To the integer power `n`, modulo `m` when given. */
  pow(n: BigDecimal.Value, m?: BigDecimal.Value): BigDecimal;
  exponentiatedBy(n: BigDecimal.Value, m?: BigDecimal.Value): BigDecimal;
  /** Rounded to an integer. */
  integerValue(rm?: BigDecimal.RoundingMode): BigDecimal;
  eq(n: BigDecimal.Value, base?: number): boolean;
  isEqualTo(n: BigDecimal.Value, base?: number): boolean;
  isFinite(): boolean;
  gt(n: BigDecimal.Value, base?: number): boolean;
  isGreaterThan(n: BigDecimal.Value, base?: number): boolean;
  gte(n: BigDecimal.Value, base?: number): boolean;
  isGreaterThanOrEqualTo(n: BigDecimal.Value, base?: number): boolean;
  isInteger(): boolean;
  lt(n: BigDecimal.Value, base?: number): boolean;
  isLessThan(n: BigDecimal.Value, base?: number): boolean;
  lte(n: BigDecimal.Value, base?: number): boolean;
  isLessThanOrEqualTo(n: BigDecimal.Value, base?: number): boolean;
  isNaN(): boolean;
  /** True for negative values, -0 and -Infinity. */
  isNegative(): boolean;
  isPositive(): boolean;
  /** True for 0 and -0. */
  isZero(): boolean;
  minus(n: BigDecimal.Value, base?: number): BigDecimal;
  /** The remainder of division by `n`, by MODULO_MODE. */
  mod(n: BigDecimal.Value, base?: number): BigDecimal;
  modulo(n: BigDecimal.Value, base?: number): BigDecimal;
  times(n: BigDecimal.Value, base?: number): BigDecimal;
  multipliedBy(n: BigDecimal.Value, base?: number): BigDecimal;
  negated(): BigDecimal;
  plus(n: BigDecimal.Value, base?: number): BigDecimal;
  /** Rounded to `significantDigits` digits. */
  precision(significantDigits: number, roundingMode?: BigDecimal.RoundingMode): BigDecimal;
  /** The number of significant digits; with `true`, an integer's trailing zeros count. */
  precision(includeZeros?: boolean): number;
  sd(significantDigits: number, roundingMode?: BigDecimal.RoundingMode): BigDecimal;
  sd(includeZeros?: boolean): number;
  /** Multiplied by 10^n. */
  shiftedBy(n: number): BigDecimal;
  /** The square root, rounded to DECIMAL_PLACES. */
  sqrt(): BigDecimal;
  squareRoot(): BigDecimal;
  /** Exponential notation with `decimalPlaces` digits after the point. */
  toExponential(decimalPlaces?: number, roundingMode?: BigDecimal.RoundingMode): string;
  /** Normal notation with `decimalPlaces` digits after the point. */
  toFixed(decimalPlaces?: number, roundingMode?: BigDecimal.RoundingMode): string;
  /** toFixed with the grouping and separators of `format` (default FORMAT). */
  toFormat(decimalPlaces: number, roundingMode: BigDecimal.RoundingMode, format?: BigDecimal.Format): string;
  toFormat(decimalPlaces: number, roundingMode?: BigDecimal.RoundingMode): string;
  toFormat(decimalPlaces?: number): string;
  toFormat(decimalPlaces: number, format: BigDecimal.Format): string;
  toFormat(format: BigDecimal.Format): string;
  /** [numerator, denominator]: the nearest fraction with a denominator up to `maxDenominator`. */
  toFraction(maxDenominator?: BigDecimal.Value): [BigDecimal, BigDecimal];
  toJSON(): string;
  toNumber(): number;
  /** `significantDigits` digits, in exponential notation if the integer part has more. */
  toPrecision(significantDigits: number, roundingMode?: BigDecimal.RoundingMode): string;
  toPrecision(): string;
  /** In `base` when given, else as valueOf without the sign of -0. */
  toString(base?: number): string;
  /** Exponential notation past EXPONENTIAL_AT; -0 shows its sign. */
  valueOf(): string;

  static readonly ROUND_UP: 0;
  static readonly ROUND_DOWN: 1;
  static readonly ROUND_CEIL: 2;
  static readonly ROUND_FLOOR: 3;
  static readonly ROUND_HALF_UP: 4;
  static readonly ROUND_HALF_DOWN: 5;
  static readonly ROUND_HALF_EVEN: 6;
  static readonly ROUND_HALF_CEIL: 7;
  static readonly ROUND_HALF_FLOOR: 8;
  static readonly EUCLID: 9;
  /** When true, invalid input throws instead of giving NaN, and so does a number with more than 15 significant digits. */
  static DEBUG?: boolean;

  /** A new constructor with its own settings. */
  static clone(config?: BigDecimal.Config): typeof BigDecimal;
  /** Changes the settings and returns them all. */
  static config(config?: BigDecimal.Config): Required<BigDecimal.Config>;
  static set(config?: BigDecimal.Config): Required<BigDecimal.Config>;
  static isBigNumber(value: any): value is BigDecimal;
  static max(...n: BigDecimal.Value[]): BigDecimal;
  static maximum(...n: BigDecimal.Value[]): BigDecimal;
  static min(...n: BigDecimal.Value[]): BigDecimal;
  static minimum(...n: BigDecimal.Value[]): BigDecimal;
  /** A value in [0, 1) with up to `decimalPlaces` (default DECIMAL_PLACES) decimal places. */
  static random(decimalPlaces?: number): BigDecimal;
  static sum(...n: BigDecimal.Value[]): BigDecimal;
}

declare function BigDecimal(n: BigDecimal.Value, base?: number): BigDecimal;

export { BigDecimal, BigDecimal as BigNumber };
export default BigDecimal;
