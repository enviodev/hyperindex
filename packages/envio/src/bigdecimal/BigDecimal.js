// BigDecimal: arbitrary-precision decimal numbers on native BigInt, with the
// interface of bignumber.js 9: its methods, statics, config options, results
// and error messages, which handler code and its tests rely on.
//
// A finite value other than -0 is `_c * 10^-_k`, `_c` a BigInt with no trailing
// zero (zero is 0n at scale 0). Each value has exactly one form, so equal values
// have equal own fields and deep equality in tests works. NaN, ±Infinity and -0
// have `_c` null and the JS number they stand for in `_k`.
//
// `test/config/BigDecimalFuzz.test.ts` in envio-tests checks every method
// against bignumber.js under random configs.

const MAX = 1e9; // the bound of dp, sd, DECIMAL_PLACES, EXPONENTIAL_AT and RANGE
const MAX_SAFE_INTEGER = 9007199254740991;
const LIMB_DIGITS = 14; // bignumber.js keeps its coefficient `c` as base 1e14 limbs
const ERROR = "[BigNumber Error] ";
const TOO_MANY_DIGITS = ERROR + "Number primitive has more than 15 significant digits: ";
const DEFAULT_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const ROUNDING_MODES = ["ROUND_UP", "ROUND_DOWN", "ROUND_CEIL", "ROUND_FLOOR", "ROUND_HALF_UP",
  "ROUND_HALF_DOWN", "ROUND_HALF_EVEN", "ROUND_HALF_CEIL", "ROUND_HALF_FLOOR"];
const ROUND_DOWN = 1;
const ROUND_FLOOR = 3;
const EUCLID = 9;

// A value whose scale and coefficient are inside these bounds has an exponent
// within ±(SAFE_SCALE + 1000), so it needs no RANGE check when RANGE is wider.
const SAFE_SCALE = 4e6;
const SAFE_COEFFICIENT = 10n ** 1000n;
const NEGATIVE_SAFE_COEFFICIENT = -SAFE_COEFFICIENT;

const POW10 = [];
for (let i = 0; i <= 512; i++) POW10.push(10n ** BigInt(i));
const pow10 = (n) => (n <= 512 ? POW10[n] : 10n ** BigInt(n));

const digitsOf = (c) => (c < 0n ? -c : c).toString();
const TWO_POW_53 = 2n ** 53n;
// The number of decimal digits of c, without writing c in decimal: a hex
// length bounds the bit length, and powers of ten settle the estimate.
const digitCount = (c) => {
  if (c < 0n) c = -c;
  if (c < TWO_POW_53) return String(Number(c)).length;
  let n = Math.floor((c.toString(16).length - 1) * 4 * Math.LOG10E * Math.LN2);
  while (c >= pow10(n + 1)) n++;
  while (c < pow10(n)) n--;
  return n + 1;
};

// Throws bignumber.js's error unless `n` is an integer number in [min, max].
const intCheck = (n, min, max, name) => {
  if (n < min || n > max || n !== Math.floor(n)) {
    const problem = typeof n !== "number"
      ? " not a primitive number: "
      : n < min || n > max ? " out of range: " : " not an integer: ";
    throw Error(ERROR + (name || "Argument") + problem + String(n));
  }
};

// Whether a value rounded at a digit goes up a unit: `digit` is the first
// dropped digit, `rest` whether any later dropped digit is nonzero, `kept` the
// last kept digit. bignumber.js decides by these digits in every base, so an
// odd base rounds a half that spans two digits down.
const roundsUp = (digit, rest, kept, negative, rm, base) => {
  if (rm < 4) {
    if (digit === 0 && !rest) return false;
    return rm === 0 || rm === (negative ? ROUND_FLOOR : 2);
  }
  if (digit !== base / 2) return digit > base / 2;
  if (rest || rm === 4) return true;
  if (rm === 6) return kept % 2 === 1;
  return rm === (negative ? 8 : 7);
};

// n / d rounded to an integer, d > 0. `inexact` says the true dividend is a
// little larger in magnitude than n, by less than one unit.
const divRound = (n, d, rm, inexact) => {
  const q = n / d;
  const r = n - q * d;
  if (r === 0n && !inexact) return q;
  const negative = n < 0n;
  const away = negative ? q - 1n : q + 1n;
  if (rm < 4) return roundsUp(1, true, 0, negative, rm, 10) ? away : q;
  const twice = (r < 0n ? -r : r) * 2n;
  if (twice !== d) return twice > d ? away : q;
  const kept = Number((q < 0n ? -q : q) % 2n);
  return roundsUp(5, inexact, kept, negative, rm, 10) ? away : q;
};

// Digits with the radix point after the digit at exponent 0.
const fixedNotation = (digits, e, zero) => {
  if (e < 0) return zero + "." + zero.repeat(-e - 1) + digits;
  const len = digits.length;
  if (e + 1 > len) return digits + zero.repeat(e + 1 - len);
  if (e + 1 < len) return digits.slice(0, e + 1) + "." + digits.slice(e + 1);
  return digits;
};
const exponentialNotation = (digits, e) =>
  (digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits) + (e < 0 ? "e" : "e+") + e;

// bignumber.js's `c`: the digits in base 1e14 limbs, aligned so that a limb
// boundary falls at the units place.
const limbsOf = (digits, e) => {
  const limbs = [];
  let end = (((e % LIMB_DIGITS) + LIMB_DIGITS) % LIMB_DIGITS) + 1;
  for (let start = 0; start < digits.length; start = end, end += LIMB_DIGITS) {
    const limb = digits.slice(start, end);
    limbs.push(+(end > digits.length ? limb + "0".repeat(end - digits.length) : limb));
  }
  return limbs;
};
const digitsOfLimbs = (limbs) => {
  let digits = String(limbs[0]);
  for (let i = 1; i < limbs.length; i++) digits += String(limbs[i]).padStart(LIMB_DIGITS, "0");
  let end = digits.length;
  while (end > 1 && digits.charCodeAt(end - 1) === 48) end--;
  return digits.slice(0, end);
};

const isSpace = (ch) => /\s/.test(ch);
const isWordChar = (ch) => /\w/.test(ch);

// Leading whitespace and a leading `+` (before a digit, letter or point), and
// trailing whitespace, are ignored in a string bignumber.js doesn't read as is.
const trimInput = (str) => {
  let start = 0;
  while (start < str.length && isSpace(str[start])) start++;
  if (str[start] === "+" && start + 1 < str.length && (isWordChar(str[start + 1]) || str[start + 1] === ".")) start++;
  let end = str.length;
  while (end > start && isSpace(str[end - 1])) end--;
  return str.slice(start, end);
};

// `0x`, `0b` or `0o` after an optional `-`, followed by word characters and
// points only: [sign, base, rest], or undefined.
const basePrefix = (str) => {
  const negative = str[0] === "-";
  const at = negative ? 1 : 0;
  if (str[at] !== "0") return undefined;
  const letter = (str[at + 1] || "").toLowerCase();
  const base = letter === "x" ? 16 : letter === "b" ? 2 : letter === "o" ? 8 : 0;
  if (!base) return undefined;
  const rest = str.slice(at + 2);
  if (!rest || !isWordChar(rest[0])) return undefined;
  for (const ch of rest) if (!isWordChar(ch) && ch !== ".") return undefined;
  return [negative ? "-" : "", base, rest];
};

// Every clone's prototype descends from Base, so clones read each other's values.
function Base() {}

const makeBigDecimal = (configObject) => {
  let DECIMAL_PLACES = 20;
  let ROUNDING_MODE = 4;
  let TO_EXP_NEG = -7;
  let TO_EXP_POS = 21;
  let MIN_EXP = -1e7;
  let MAX_EXP = 1e7;
  let CRYPTO = false;
  let MODULO_MODE = 1;
  let POW_PRECISION = 0;
  let FORMAT = {
    prefix: "",
    groupSize: 3,
    secondaryGroupSize: 0,
    groupSeparator: ",",
    decimalSeparator: ".",
    fractionGroupSize: 0,
    fractionGroupSeparator: "\xA0",
    suffix: "",
  };
  let ALPHABET = DEFAULT_ALPHABET;
  let ALPHABET_IS_DECIMAL = true; // ALPHABET starts with 0-9
  let RANGE_IS_WIDE = true; // RANGE covers every value inside the SAFE_ bounds

  // Named BigNumber: code tells a bignumber.js value apart by constructor.name.
  function BigNumber(v, b) {
    if (!(this instanceof BigNumber)) return new BigNumber(v, b);
    const x = toValue(v, b);
    return x === v ? new Value(x._c, x._k) : x;
  }
  function Value(c, k) {
    this._c = c;
    this._k = k;
  }
  const P = Object.create(Base.prototype);
  BigNumber.prototype = Value.prototype = P;
  P.constructor = BigNumber;

  const nan = () => new Value(null, NaN);
  const infinity = (negative) => new Value(null, negative ? -Infinity : Infinity);
  const zero = (negative) => (negative ? new Value(null, -0) : new Value(0n, 0));

  // c * 10^-k, c without trailing zeros, with RANGE applied.
  const finite = (c, k) => {
    if (c === 0n) return new Value(0n, 0);
    if (RANGE_IS_WIDE && k < SAFE_SCALE && k > -SAFE_SCALE && c < SAFE_COEFFICIENT && c > NEGATIVE_SAFE_COEFFICIENT)
      return new Value(c, k);
    const e = digitCount(c) - 1 - k;
    if (e > MAX_EXP) return infinity(c < 0n);
    if (e < MIN_EXP) return zero(c < 0n);
    return new Value(c, k);
  };
  // As `finite`, stripping trailing zeros from c first.
  const canonical = (c, k) => {
    if (c === 0n) return new Value(0n, 0);
    if ((c & 1n) === 1n || c % 10n !== 0n) return finite(c, k);
    const digits = digitsOf(c);
    let end = digits.length;
    while (digits.charCodeAt(end - 1) === 48) end--;
    const stripped = BigInt(digits.slice(0, end));
    return finite(c < 0n ? -stripped : stripped, k - (digits.length - end));
  };
  // The integer c as a value, without RANGE: toFraction's parts aren't limited by it.
  const unlimitedInteger = (c) => {
    if (c === 0n) return new Value(0n, 0);
    let k = 0;
    while (c % 10n === 0n) {
      c /= 10n;
      k--;
    }
    return new Value(c, k);
  };
  // A value made under another RANGE, brought into this one.
  const inRange = (x) => {
    if (x._c === null || x._c === 0n) return x;
    if (RANGE_IS_WIDE && x._k < SAFE_SCALE && x._k > -SAFE_SCALE && x._c < SAFE_COEFFICIENT && x._c > NEGATIVE_SAFE_COEFFICIENT)
      return x;
    return finite(x._c, x._k);
  };

  // Value from the fields of a bignumber.js instance, or anything marked _isBigNumber.
  const fromFields = (s, e, c) => {
    if (!c || e > MAX_EXP) return s ? infinity(s < 0) : nan();
    if (e < MIN_EXP || c[0] === 0) return zero(s < 0);
    const digits = digitsOfLimbs(c);
    const coefficient = BigInt(digits);
    return new Value(s < 0 ? -coefficient : coefficient, digits.length - 1 - e);
  };

  // `-?(digits[.digits]|.digits)(e[+-]?digits)?` as a value, or undefined.
  const parseDecimal = (str) => {
    const len = str.length;
    const negative = str.charCodeAt(0) === 45;
    const start = negative ? 1 : 0;
    let i = start;
    let dot = -1;
    let digitCount = 0;
    for (; i < len; i++) {
      const ch = str.charCodeAt(i);
      if (ch >= 48 && ch <= 57) digitCount++;
      else if (ch === 46 && dot < 0) dot = i;
      else break;
    }
    if (digitCount === 0) return undefined;
    const end = i;
    let exponent = 0;
    if (i < len) {
      const ch = str.charCodeAt(i);
      if (ch !== 101 && ch !== 69) return undefined;
      let j = i + 1;
      const sign = str.charCodeAt(j);
      if (sign === 43 || sign === 45) j++;
      if (j === len) return undefined;
      for (; j < len; j++) {
        const d = str.charCodeAt(j);
        if (d < 48 || d > 57) return undefined;
      }
      exponent = Number(str.slice(i + 1));
    }
    const digits = dot < 0 ? str.slice(start, end) : str.slice(start, dot) + str.slice(dot + 1, end);
    let first = 0;
    while (digits.charCodeAt(first) === 48) first++;
    if (first === digits.length) return zero(negative);
    let last = digits.length;
    while (digits.charCodeAt(last - 1) === 48) last--;
    // The exponent of the first significant digit.
    const e = (dot < 0 ? end : dot) - start + exponent - first - 1;
    if (e > MAX_EXP) return infinity(negative);
    if (e < MIN_EXP) return zero(negative);
    const coefficient = BigInt(digits.slice(first, last));
    return new Value(negative ? -coefficient : coefficient, last - first - 1 - e);
  };

  // Strings bignumber.js reads besides plain decimals: Infinity, NaN, base
  // prefixes and surrounding whitespace. Anything else is NaN.
  const parseOther = (str, isNumber, b) => {
    const s = isNumber ? str : trimInput(str);
    if (s === "Infinity" || s === "-Infinity") return infinity(s[0] === "-");
    if (s === "NaN" || s === "-NaN") return nan();
    if (!isNumber) {
      let base;
      let t = s;
      const prefix = basePrefix(t);
      if (prefix) {
        base = prefix[1];
        if (!b || b == base) t = prefix[0] + prefix[2];
      }
      if (b) {
        base = b;
        // "1." reads as "1", ".1" as "0.1".
        const dot = t.indexOf(".");
        if (dot > 0 && dot === t.length - 1 && t.indexOf(".", 0) === dot) t = t.slice(0, -1);
        else if (dot === 0 && t.length > 1 && t.indexOf(".", 1) < 0) t = "0" + t;
      }
      if (str !== t) return toValue(t, base);
    }
    if (BigNumber.DEBUG) throw Error(ERROR + "Not a" + (b ? " base " + b : "") + " number: " + str);
    return nan();
  };

  const fromNumber = (v) => {
    if (Number.isSafeInteger(v)) {
      if (v === 0) return zero(Object.is(v, -0));
      return v % 10 !== 0 ? new Value(BigInt(v), 0) : canonical(BigInt(v), 0);
    }
    if (!Number.isFinite(v)) return v !== v ? nan() : infinity(v < 0);
    const str = String(v);
    if (BigNumber.DEBUG) {
      const magnitude = Math.abs(v);
      if (significantDigits(str) > 15 && (magnitude > MAX_SAFE_INTEGER || magnitude !== Math.floor(magnitude)))
        throw Error(TOO_MANY_DIGITS + v);
    }
    return parseDecimal(str);
  };
  const significantDigits = (str) => {
    let digits = str.replace(/^-/, "").replace(/e.*$/i, "").replace(".", "");
    digits = digits.replace(/^0+/, "").replace(/0+$/, "");
    return digits.length;
  };

  // The value of `v` read the way the BigNumber constructor reads it.
  const toValue = (v, b) => {
    if (b != null) return fromBase(v, b);
    if (v instanceof Base) return inRange(v);
    switch (typeof v) {
      case "string":
        return parseDecimal(v) ?? parseOther(v, false);
      case "number":
        return fromNumber(v);
      case "bigint":
        return canonical(v, 0);
    }
    if (v && v._isBigNumber === true) return fromFields(v.s, v.e, v.c);
    const str = String(v);
    return parseDecimal(str) ?? parseOther(str, false);
  };

  const alphabetMatchesDefault = (base) => ALPHABET.slice(0, base) === DEFAULT_ALPHABET.slice(0, base);
  const digitValueIn = (str, base) => {
    let n = 0n;
    const bigBase = BigInt(base);
    for (let i = 0; i < str.length; i++) n = n * bigBase + BigInt(ALPHABET.indexOf(str[i]));
    return n;
  };
  const digitsInBase = (n, base) => {
    if (n === 0n) return ALPHABET[0];
    if (base <= 36) {
      const str = n.toString(base);
      if (alphabetMatchesDefault(base)) return str;
      let out = "";
      for (const ch of str) out += ALPHABET[DEFAULT_ALPHABET.indexOf(ch)];
      return out;
    }
    const bigBase = BigInt(base);
    let out = "";
    for (; n > 0n; n /= bigBase) out = ALPHABET[Number(n % bigBase)] + out;
    return out;
  };

  // `v` written in base `b`. A fraction is rounded to DECIMAL_PLACES.
  const fromBase = (v, b) => {
    intCheck(b, 2, ALPHABET.length, "Base");
    if (b == 10 && ALPHABET_IS_DECIMAL) return roundToPlaces(toValue(v), DECIMAL_PLACES, ROUNDING_MODE);
    let str = String(v);
    const isNumber = typeof v === "number";
    let negative = false;
    if (isNumber) {
      if (!Number.isFinite(v)) return parseOther(str, true, b);
      negative = 1 / v < 0;
      if (negative) str = str.slice(1);
      if (BigNumber.DEBUG && str.replace(/^0\.0*|\./, "").length > 15) throw Error(TOO_MANY_DIGITS + v);
    } else if (str.charCodeAt(0) === 45) {
      negative = true;
      str = str.slice(1);
    }
    // Digits of the base, and one point that isn't the first character. A
    // string in one case may use the other case's letters.
    const digits = ALPHABET.slice(0, b);
    let dot = -1;
    let caseChanged = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (digits.indexOf(ch) >= 0) continue;
      if (ch === "." && i > 0 && dot < 0) {
        dot = i;
        continue;
      }
      if (ch !== "." && !caseChanged) {
        const upper = str.toUpperCase();
        const lower = str.toLowerCase();
        if (str === upper || str === lower) {
          str = str === upper ? lower : upper;
          caseChanged = true;
          dot = -1;
          i = -1;
          continue;
        }
      }
      return parseOther(String(v), isNumber, b);
    }
    if (dot < 0) {
      const n = digitValueIn(str, b);
      return n === 0n ? zero(negative) : canonical(negative ? -n : n, 0);
    }
    const n = digitValueIn(str.slice(0, dot) + str.slice(dot + 1), b);
    const denominator = BigInt(b) ** BigInt(str.length - dot - 1);
    const q = divRound((negative ? -n : n) * pow10(DECIMAL_PLACES), denominator, ROUNDING_MODE, false);
    return q === 0n ? zero(negative) : canonical(q, DECIMAL_PLACES);
  };

  // The absolute value of x, written in `base` with DECIMAL_PLACES digits after the point at most.
  const toBase = (x, base) => {
    const negative = x._c < 0n;
    const c = negative ? -x._c : x._c;
    if (x._k <= 0) return digitsInBase(c * pow10(-x._k), base);
    const bigBase = BigInt(base);
    const scaled = c * bigBase ** BigInt(DECIMAL_PLACES + 1);
    const denominator = pow10(x._k);
    let q = scaled / denominator;
    const rest = scaled % denominator !== 0n;
    const digit = Number(q % bigBase);
    q /= bigBase;
    if (roundsUp(digit, rest, Number(q % bigBase), negative, ROUNDING_MODE, base)) q += 1n;
    if (q === 0n) return ALPHABET[0];
    let digitsStr = digitsInBase(q, base);
    if (digitsStr.length <= DECIMAL_PLACES) digitsStr = ALPHABET[0].repeat(DECIMAL_PLACES + 1 - digitsStr.length) + digitsStr;
    let intPart = digitsStr.slice(0, digitsStr.length - DECIMAL_PLACES);
    let fraction = digitsStr.slice(digitsStr.length - DECIMAL_PLACES);
    let end = fraction.length;
    while (end > 0 && fraction[end - 1] === ALPHABET[0]) end--;
    fraction = fraction.slice(0, end);
    return fraction ? intPart + "." + fraction : intPart;
  };

  // The sign of a value: 1, -1, or 0 for NaN. -0 is negative.
  const signOf = (x) => (x._c !== null ? (x._c < 0n ? -1 : 1) : x._k !== x._k ? 0 : x._k > 0 ? 1 : -1);
  const isNaNValue = (x) => x._c === null && x._k !== x._k;
  const isFiniteValue = (x) => x._c !== null || x._k === 0;
  const isZeroValue = (x) => x._c === 0n || (x._c === null && x._k === 0);
  const isIntegerValue = (x) => x._c !== null ? x._k <= 0 : x._k === 0;
  const isOddInteger = (x) => x._c !== null && x._k === 0 && (x._c & 1n) === 1n;
  const exponentOf = (x) => digitCount(x._c) - 1 - x._k;
  const negate = (x) => {
    if (x._c === null) return x._k !== x._k ? nan() : x._k === 0 ? zero(false) : infinity(x._k > 0);
    return x._c === 0n ? zero(true) : finite(-x._c, x._k);
  };
  const absolute = (x) => {
    if (x._c === null) return x._k !== x._k ? nan() : x._k === 0 ? zero(false) : infinity(false);
    return x._c < 0n ? finite(-x._c, x._k) : inRange(x);
  };

  // c * 10^-k for both, compared: 1, -1 or 0.
  const compareFinite = (a, ka, b, kb) => {
    if (ka !== kb) {
      if (ka - kb > 64 || kb - ka > 64) {
        const sa = a < 0n ? -1 : a > 0n ? 1 : 0;
        const sb = b < 0n ? -1 : b > 0n ? 1 : 0;
        if (sa !== sb || sa === 0) return sa > sb ? 1 : sa < sb ? -1 : 0;
        const ea = digitCount(a) - 1 - ka;
        const eb = digitCount(b) - 1 - kb;
        if (ea !== eb) return (ea > eb) === (sa > 0) ? 1 : -1;
      }
      if (ka > kb) b *= pow10(ka - kb);
      else a *= pow10(kb - ka);
    }
    return a === b ? 0 : a > b ? 1 : -1;
  };
  // 1, -1, 0, or null when either is NaN. ±0 are equal.
  const compare = (x, y) => {
    if (x._c !== null && y._c !== null) return compareFinite(x._c, x._k, y._c, y._k);
    const xs = signOf(x);
    const ys = signOf(y);
    if (!xs || !ys) return null;
    const xz = isZeroValue(x);
    const yz = isZeroValue(y);
    if (xz || yz) return xz ? (yz ? 0 : -ys) : xs;
    if (xs !== ys) return xs;
    const xInfinite = x._c === null;
    if (xInfinite && y._c === null) return 0;
    return xInfinite ? xs : -xs;
  };

  // x + y, or x - y when `subtract`.
  const add = (x, y, subtract) => {
    const a = x._c;
    const b = y._c;
    if (a !== null && b !== null) {
      const bs = subtract ? -b : b;
      if (x._k === y._k) {
        const sum = a + bs;
        if (sum !== 0n) return canonical(sum, x._k);
        // Terms of opposite signs that cancel, 0 - 0 included, make -0 under
        // ROUND_FLOOR; 0 + 0 is 0.
        return (a !== 0n || subtract) && ROUNDING_MODE === ROUND_FLOOR ? zero(true) : zero(false);
      }
      if (a === 0n) return subtract ? finite(bs, y._k) : y;
      if (b === 0n) return inRange(x);
      // Terms at different scales neither cancel nor sum to a trailing zero:
      // the one at the larger scale ends in a nonzero digit there.
      if (x._k > y._k) return finite(a + bs * pow10(x._k - y._k), x._k);
      return finite(a * pow10(y._k - x._k) + bs, y._k);
    }
    const ys = subtract ? -signOf(y) : signOf(y);
    const xs = signOf(x);
    if (!xs || !ys) return nan();
    const xInfinite = !isFiniteValue(x);
    const yInfinite = !isFiniteValue(y);
    if (xInfinite || yInfinite) {
      if (xInfinite && yInfinite && xs !== ys) return nan();
      return infinity((xInfinite ? xs : ys) < 0);
    }
    const xz = isZeroValue(x);
    const yz = isZeroValue(y);
    if (xz && yz) return xs === ys ? zero(xs < 0) : zero(ROUNDING_MODE === ROUND_FLOOR);
    if (xz) return subtract ? negate(y) : y;
    return inRange(x);
  };

  const multiply = (x, y) => {
    const a = x._c;
    const b = y._c;
    if (a !== null && b !== null) {
      const c = a * b;
      if (c === 0n) return zero(a < 0n || b < 0n);
      return canonical(c, x._k + y._k);
    }
    const xs = signOf(x);
    const ys = signOf(y);
    if (!xs || !ys) return nan();
    const xz = isZeroValue(x);
    const yz = isZeroValue(y);
    if ((xz && !isFiniteValue(y)) || (yz && !isFiniteValue(x))) return nan();
    const negative = xs !== ys;
    return xz || yz ? zero(negative) : infinity(negative);
  };

  // Rounded to `dp` decimal places (dp may be negative). A tiny value rounds to
  // zero or one unit without building a huge power of ten.
  const roundScale = (x, dp, rm) => {
    const drop = x._k - dp;
    if (drop <= 0) return x;
    const negative = x._c < 0n;
    if (drop > 40 && drop > digitCount(x._c)) {
      return roundsUp(0, true, 0, negative, rm, 10) ? finite(negative ? -1n : 1n, dp) : zero(negative);
    }
    const c = divRound(x._c, pow10(drop), rm, false);
    return c === 0n ? zero(negative) : canonical(c, dp);
  };
  const roundToPlaces = (x, dp, rm) => (x._c === null || x._c === 0n ? x : roundScale(x, dp, rm));
  const roundToDigits = (x, sd, rm) => (x._c === null || x._c === 0n ? x : roundScale(x, sd - exponentOf(x) - 1, rm));

  // x / y to `dp` decimal places.
  const divide = (x, y, dp, rm) => {
    const a = x._c;
    const b = y._c;
    if (a === null || b === null || a === 0n || b === 0n) {
      const xs = signOf(x);
      const ys = signOf(y);
      const xz = isZeroValue(x);
      const yz = isZeroValue(y);
      const xInfinite = !isFiniteValue(x);
      const yInfinite = !isFiniteValue(y);
      if (!xs || !ys || (xz && yz) || (xInfinite && yInfinite)) return nan();
      return xz || yInfinite ? zero(xs !== ys) : infinity(xs !== ys);
    }
    const negative = (a < 0n) !== (b < 0n);
    const shift = dp + y._k - x._k;
    if (shift > 2000 || shift < -2000) {
      // The quotient lies in [10^(ea-eb-1), 10^(ea-eb+1)).
      const quotientExponent = exponentOf(x) - exponentOf(y);
      if (quotientExponent + 1 < -dp - 1) {
        return roundsUp(0, true, 0, negative, rm, 10) ? finite(negative ? -1n : 1n, dp) : zero(negative);
      }
      if (quotientExponent - 1 > MAX_EXP) return infinity(negative);
      // An exact quotient needs no digits beyond its own.
      if (x._k - y._k <= dp && a % b === 0n) return canonical(a / b, x._k - y._k);
    }
    let num = shift > 0 ? a * pow10(shift) : a;
    let den = shift < 0 ? b * pow10(-shift) : b;
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    const q = divRound(num, den, rm, false);
    return q === 0n ? zero(negative) : canonical(q, dp);
  };

  const modulo = (x, y) => {
    if (!isFiniteValue(x) || isNaNValue(y) || (isFiniteValue(y) && isZeroValue(y))) return nan();
    if (!isFiniteValue(y) || isZeroValue(x)) return inRange(x);
    if (MODULO_MODE === ROUND_DOWN && x._c !== null && y._c !== null) {
      const k = x._k > y._k ? x._k : y._k;
      const r = (x._c * pow10(k - x._k)) % (y._c * pow10(k - y._k));
      return r === 0n ? zero(x._c < 0n) : canonical(r, k);
    }
    // r = x - q * y, q being x / y rounded to an integer by the modulo mode.
    let q;
    if (MODULO_MODE === EUCLID) {
      q = divide(x, absolute(y), 0, ROUND_FLOOR);
      if (signOf(y) < 0) q = negate(q);
    } else {
      q = divide(x, y, 0, MODULO_MODE);
    }
    const r = add(x, multiply(q, y), true);
    if (isZeroValue(r) && MODULO_MODE === ROUND_DOWN) return zero(signOf(x) < 0);
    return r;
  };

  // The limbs of bignumber.js cut to `limbs`: the significant digits that
  // POW_PRECISION keeps during exponentiation.
  const truncateToLimbs = (x, limbs) => {
    if (x._c === null || x._c === 0n) return x;
    const digits = digitsOf(x._c);
    const e = digits.length - 1 - x._k;
    const keep = (((e % LIMB_DIGITS) + LIMB_DIGITS) % LIMB_DIGITS) + 1 + LIMB_DIGITS * (limbs - 1);
    if (digits.length <= keep) return x;
    let end = keep;
    while (digits.charCodeAt(end - 1) === 48) end--;
    const c = BigInt(digits.slice(0, end));
    return new Value(x._c < 0n ? -c : c, end - 1 - e);
  };

  const power = (x, nArg, mArg) => {
    const n = toValue(nArg);
    if (isFiniteValue(n) && !isIntegerValue(n)) throw Error(ERROR + "Exponent not an integer: " + valueString(n));
    const m = mArg != null ? toValue(mArg) : null;
    const nExponent = n._c !== null && n._c !== 0n ? exponentOf(n) : n._c === 0n || n._k === 0 ? 0 : null;
    const nIsBig = nExponent > 14;
    const nIsNegative = signOf(n) < 0;
    const nIsOdd = isOddInteger(n);
    const xIsUnit = x._c === 1n || x._c === -1n ? x._k === 0 : false;
    if (x._c === null || x._c === 0n || xIsUnit || n._c === null || n._c === 0n) {
      // NaN, ±Infinity, ±0, ±1, or an exponent of NaN, ±Infinity or ±0: the
      // JS result, with a big exponent reduced to its sign and parity.
      const exponent = nIsBig ? signOf(n) * (nIsOdd ? 1 : 2) : +valueString(n);
      const y = toValue(Math.pow(+valueString(x), exponent));
      return m ? modulo(y, m) : y;
    }

    let modularExponent = false;
    let keptLimbs = 0;
    if (m) {
      if (isNaNValue(m) || (isFiniteValue(m) && isZeroValue(m))) return nan();
      modularExponent = !nIsNegative && isIntegerValue(x) && isIntegerValue(m);
      if (modularExponent) x = modulo(x, m);
    } else if (nExponent > 9 && overflows(x, nIsBig)) {
      // ±x^n for n of 1e10 or more, where |x| is clearly away from 1.
      let result = signOf(x) < 0 && nIsOdd ? -0 : 0;
      if (exponentOf(x) > -1) result = 1 / result;
      return toValue(nIsNegative ? 1 / result : result);
    } else if (POW_PRECISION) {
      keptLimbs = Math.ceil(POW_PRECISION / LIMB_DIGITS + 2);
    }

    // Exponentiation by squaring, with the products cut or reduced the way bignumber.js does.
    let rest = n._c < 0n ? -n._c : n._c;
    if (n._k < 0) rest *= pow10(-n._k);
    if (!m && !keptLimbs && rest < 10000000000n && x._c !== null) {
      const y = exactPower(x, rest);
      return nIsNegative ? divide(new Value(1n, 0), y, DECIMAL_PLACES, ROUNDING_MODE) : y;
    }
    let y = new Value(1n, 0);
    for (;;) {
      if ((rest & 1n) === 1n) {
        y = multiply(y, x);
        if (!isFiniteValue(y)) break;
        if (keptLimbs) y = truncateToLimbs(y, keptLimbs);
        else if (modularExponent) y = modulo(y, m);
      }
      rest >>= 1n;
      if (rest === 0n) break;
      x = multiply(x, x);
      if (keptLimbs) x = truncateToLimbs(x, keptLimbs);
      else if (modularExponent) x = modulo(x, m);
    }
    if (modularExponent) return y;
    if (nIsNegative) y = divide(new Value(1n, 0), y, DECIMAL_PLACES, ROUNDING_MODE);
    if (m) return modulo(y, m);
    return keptLimbs ? roundToDigits(y, POW_PRECISION, ROUNDING_MODE) : y;
  };
  // x^n exactly, or ±Infinity or ±0 when out of RANGE: the result of squaring
  // with RANGE applied to each product, since |x^(2^i)| <= |x^n| when |x| > 1.
  const exactPower = (x, n) => {
    const negative = x._c < 0n && (n & 1n) === 1n;
    const digits = digitsOf(x._c);
    const e = digits.length - 1 - x._k;
    const log10 = Number(n) * (e + Math.log10(Number("0." + digits.slice(0, 17)) * 10));
    if (log10 > MAX_EXP + 2) return infinity(negative);
    if (log10 < MIN_EXP - 2) return zero(negative);
    return canonical(x._c ** n, x._k * Number(n));
  };
  // Whether x^n overflows or underflows for n of 1e10 or more (1e15 or more
  // when `big`), by bignumber.js's test on the leading digits of x.
  const overflows = (x, big) => {
    const e = exponentOf(x);
    if (e > 0 || e < -1) return true;
    const digits = digitsOf(x._c);
    if (e === 0) {
      return digits[0] > "1" || (big && Number(digits.slice(1, 15).padEnd(14, "0")) >= 24e7);
    }
    const lead = Number(digits.slice(0, 14).padEnd(14, "0"));
    return lead < 8e13 || (big && lead <= 9999975e7);
  };

  // floor(sqrt(n)) for n >= 0.
  const isqrt = (n) => {
    if (n < 2n) return n;
    let x = 1n << BigInt(Math.ceil((n.toString(16).length * 4) / 2));
    for (;;) {
      const next = (x + n / x) >> 1n;
      if (next >= x) return x;
      x = next;
    }
  };
  const squareRoot = (x) => {
    if (x._c === null) return x._k !== x._k || x._k === -Infinity ? nan() : x._k === 0 ? zero(true) : infinity(false);
    if (x._c < 0n) return nan();
    if (x._c === 0n) return zero(false);
    // sqrt(c * 10^-k) = sqrt(c) * 10^(-k/2), with k made even.
    let c = x._c;
    let k = x._k;
    if (k % 2 !== 0) {
      c *= 10n;
      k += 1;
    }
    // The result at DECIMAL_PLACES is sqrt(c) * 10^scale, rounded.
    const scale = DECIMAL_PLACES - k / 2;
    let q;
    if (scale >= 0) {
      const n = c * pow10(2 * scale + 2);
      const r = isqrt(n);
      q = divRound(r, 10n, ROUNDING_MODE, r * r !== n);
    } else {
      const r = isqrt(c);
      q = divRound(r, pow10(-scale), ROUNDING_MODE, r * r !== c);
    }
    return q === 0n ? zero(false) : canonical(q, DECIMAL_PLACES);
  };

  // What valueOf shows: exponential notation past EXPONENTIAL_AT, and -0.
  const valueString = (x) => {
    if (x._c === null && x._k !== 0) return x._k !== x._k ? "NaN" : x._k > 0 ? "Infinity" : "-Infinity";
    if (x._c === null || x._c === 0n) {
      // Zero's exponent is 0, which EXPONENTIAL_AT 0 shows as exponential.
      const str = TO_EXP_NEG === 0 || TO_EXP_POS === 0 ? "0e+0" : "0";
      return x._c === null ? "-" + str : str;
    }
    const digits = digitsOf(x._c);
    const e = digits.length - 1 - x._k;
    const str = e <= TO_EXP_NEG || e >= TO_EXP_POS ? exponentialNotation(digits, e) : fixedNotation(digits, e, "0");
    return x._c < 0n ? "-" + str : str;
  };

  // toFixed (mode 0, n decimal places), toExponential (mode 1, n significant
  // digits) and toPrecision (mode 2, n significant digits).
  const format = (x, n, rm, mode) => {
    if (rm == null) rm = ROUNDING_MODE;
    else intCheck(rm, 0, 8);
    if (x._c === null && x._k !== 0) return valueString(x);
    const nonzero = x._c !== null && x._c !== 0n;
    let str;
    if (n == null) {
      const digits = nonzero ? digitsOf(x._c) : "0";
      const e = nonzero ? digits.length - 1 - x._k : 0;
      str = mode === 1 || (mode === 2 && (e <= TO_EXP_NEG || e >= TO_EXP_POS))
        ? exponentialNotation(digits, e)
        : fixedNotation(digits, e, "0");
    } else {
      const r = mode === 0 ? roundToPlaces(x, n, rm) : roundToDigits(x, n, rm);
      const rounded = r._c !== null && r._c !== 0n;
      let digits = rounded ? digitsOf(r._c) : "0";
      const e = rounded ? digits.length - 1 - r._k : 0;
      if (mode === 1 || (mode === 2 && (n <= e || e <= TO_EXP_NEG))) {
        if (digits.length < n) digits += "0".repeat(n - digits.length);
        str = exponentialNotation(digits, e);
      } else {
        str = fixedNotation(digits, e, "0");
        const len = digits.length;
        // Zeros to show `n` decimal places (toFixed) or significant digits (toPrecision).
        let zeros;
        if (e + 1 > len) zeros = mode === 0 ? n : n - e - 1;
        else zeros = mode === 0 ? n - (len - e - 1) : n - len;
        if (zeros > 0) str += (e + 1 >= len ? "." : "") + "0".repeat(zeros);
      }
    }
    return nonzero && x._c < 0n ? "-" + str : str;
  };

  // INSTANCE METHODS

  P.toString = function (b) {
    const x = this;
    if (x._c === null && x._k !== 0) return valueString(x);
    const negative = signOf(x) < 0;
    let str;
    let showSign = x._c !== null && x._c !== 0n;
    if (b == null) {
      str = valueString(x._c === null ? zero(false) : absolute(x));
    } else if (b === 10 && ALPHABET_IS_DECIMAL) {
      const r = roundToPlaces(x, DECIMAL_PLACES, ROUNDING_MODE);
      showSign = r._c !== null && r._c !== 0n;
      str = showSign ? fixedNotation(digitsOf(r._c), exponentOf(r), "0") : "0";
    } else {
      intCheck(b, 2, ALPHABET.length, "Base");
      str = x._c === null || x._c === 0n ? ALPHABET[0] : toBase(x, b);
    }
    return negative && showSign ? "-" + str : str;
  };
  P.valueOf = P.toJSON = function () {
    return valueString(this);
  };
  P.absoluteValue = P.abs = function () {
    return absolute(this);
  };
  P.comparedTo = function (y, b) {
    return compare(this, toValue(y, b));
  };
  P.decimalPlaces = P.dp = function (dp, rm) {
    if (dp != null) {
      intCheck(dp, 0, MAX);
      if (rm == null) rm = ROUNDING_MODE;
      else intCheck(rm, 0, 8);
      return roundToPlaces(inRange(this), dp, rm);
    }
    if (this._c === null) return this._k === 0 ? 0 : null;
    return this._k > 0 ? this._k : 0;
  };
  P.dividedBy = P.div = function (y, b) {
    return divide(this, toValue(y, b), DECIMAL_PLACES, ROUNDING_MODE);
  };
  P.dividedToIntegerBy = P.idiv = function (y, b) {
    return divide(this, toValue(y, b), 0, ROUND_DOWN);
  };
  P.exponentiatedBy = P.pow = function (n, m) {
    return power(this, n, m);
  };
  P.integerValue = function (rm) {
    if (rm == null) rm = ROUNDING_MODE;
    else intCheck(rm, 0, 8);
    return roundToPlaces(inRange(this), 0, rm);
  };
  P.isEqualTo = P.eq = function (y, b) {
    return compare(this, toValue(y, b)) === 0;
  };
  P.isFinite = function () {
    return isFiniteValue(this);
  };
  P.isGreaterThan = P.gt = function (y, b) {
    return compare(this, toValue(y, b)) > 0;
  };
  P.isGreaterThanOrEqualTo = P.gte = function (y, b) {
    const r = compare(this, toValue(y, b));
    return r === 1 || r === 0;
  };
  P.isInteger = function () {
    return isIntegerValue(this);
  };
  P.isLessThan = P.lt = function (y, b) {
    return compare(this, toValue(y, b)) < 0;
  };
  P.isLessThanOrEqualTo = P.lte = function (y, b) {
    const r = compare(this, toValue(y, b));
    return r === -1 || r === 0;
  };
  P.isNaN = function () {
    return isNaNValue(this);
  };
  P.isNegative = function () {
    return signOf(this) < 0;
  };
  P.isPositive = function () {
    return signOf(this) > 0;
  };
  P.isZero = function () {
    return isZeroValue(this);
  };
  P.minus = function (y, b) {
    return add(this, toValue(y, b), true);
  };
  P.modulo = P.mod = function (y, b) {
    return modulo(this, toValue(y, b));
  };
  P.multipliedBy = P.times = function (y, b) {
    return multiply(this, toValue(y, b));
  };
  P.negated = function () {
    return negate(this);
  };
  P.plus = function (y, b) {
    return add(this, toValue(y, b), false);
  };
  P.precision = P.sd = function (sd, rm) {
    if (sd != null && sd !== true && sd !== false) {
      intCheck(sd, 1, MAX);
      if (rm == null) rm = ROUNDING_MODE;
      else intCheck(rm, 0, 8);
      return roundToDigits(inRange(this), sd, rm);
    }
    if (this._c === null) return this._k === 0 ? 1 : null;
    if (this._c === 0n) return 1;
    const n = digitCount(this._c);
    // With `true`, the zeros at the end of an integer count too.
    return sd && this._k < 0 ? n - this._k : n;
  };
  P.shiftedBy = function (k) {
    intCheck(k, -MAX_SAFE_INTEGER, MAX_SAFE_INTEGER);
    // Multiplies by 1e<k>, which is Infinity or 0 outside RANGE.
    if (k > MAX_EXP) return multiply(this, infinity(false));
    if (k < MIN_EXP) return multiply(this, zero(false));
    if (this._c === null) return multiply(this, new Value(1n, -k));
    return this._c === 0n ? zero(false) : finite(this._c, this._k - k);
  };
  P.squareRoot = P.sqrt = function () {
    return squareRoot(this);
  };
  P.toExponential = function (dp, rm) {
    if (dp != null) {
      intCheck(dp, 0, MAX);
      dp++;
    }
    return format(this, dp, rm, 1);
  };
  P.toFixed = function (dp, rm) {
    if (dp != null) intCheck(dp, 0, MAX);
    return format(this, dp, rm, 0);
  };
  P.toFormat = function (dp, rm, fmt) {
    if (fmt == null) {
      if (dp != null && rm && typeof rm == "object") {
        fmt = rm;
        rm = null;
      } else if (dp && typeof dp == "object") {
        fmt = dp;
        dp = rm = null;
      } else {
        fmt = FORMAT;
      }
    } else if (typeof fmt != "object") {
      throw Error(ERROR + "Argument not an object: " + fmt);
    }
    let str = this.toFixed(dp, rm);
    if (isFiniteValue(this)) {
      const [whole, fraction] = str.split(".");
      const negative = signOf(this) < 0;
      const separator = fmt.groupSeparator || "";
      const digits = negative ? whole.slice(1) : whole;
      // Groups of groupSize from the point, then of secondaryGroupSize when set.
      let primary = +fmt.groupSize;
      let secondary = +fmt.secondaryGroupSize;
      let len = digits.length;
      let lastGroup = 0;
      if (secondary) {
        lastGroup = primary;
        primary = secondary;
        len -= lastGroup;
      }
      let intPart = whole;
      if (primary > 0 && len > 0) {
        let i = len % primary || primary;
        intPart = digits.substr(0, i);
        for (; i < len; i += primary) intPart += separator + digits.substr(i, primary);
        if (lastGroup > 0) intPart += separator + digits.slice(i);
        if (negative) intPart = "-" + intPart;
      }
      if (fraction) {
        const size = +fmt.fractionGroupSize;
        let fractionPart = fraction;
        if (size) {
          const chunks = [];
          for (let i = 0; i < fraction.length; i += size) chunks.push(fraction.slice(i, i + size));
          fractionPart = chunks.join(fmt.fractionGroupSeparator || "");
        }
        str = intPart + (fmt.decimalSeparator || "") + fractionPart;
      } else {
        str = intPart;
      }
    }
    return (fmt.prefix || "") + str + (fmt.suffix || "");
  };
  // The fraction nearest to the value whose denominator is at most `md`
  // (default: exact), as [numerator, denominator]. Continued fractions.
  P.toFraction = function (md) {
    const x = this;
    let limit;
    if (md != null) {
      const n = toValue(md);
      const integer = isIntegerValue(n);
      if ((!integer && (isFiniteValue(n) || signOf(n) !== 1)) || compare(n, new Value(1n, 0)) < 0) {
        throw Error(ERROR + "Argument " + (integer ? "out of range: " : "not an integer: ") + valueString(n));
      }
      limit = n;
    }
    if (!isFiniteValue(x)) return new Value(x._c, x._k);
    const negative = signOf(x) < 0;
    const c = x._c === null ? 0n : x._c < 0n ? -x._c : x._c;
    // |x| = num / den with den = 10^places.
    const places = c === 0n ? 0 : x._k;
    let num = places < 0 ? c * pow10(-places) : c;
    let den = places > 0 ? pow10(places) : 1n;
    const exact = places > 0 ? den : 1n;
    let maxDenominator = exact;
    if (limit !== undefined && isFiniteValue(limit)) {
      const limitInt = limit._c * pow10(-limit._k);
      if (limitInt <= exact) maxDenominator = limitInt;
    }
    let n0 = 0n;
    let n1 = 1n;
    let d0 = 1n;
    let d1 = 0n;
    for (;;) {
      if (den === 0n) break;
      const q = num / den;
      const d2 = d0 + q * d1;
      if (d2 > maxDenominator) break;
      d0 = d1;
      d1 = d2;
      const n2 = n0 + q * n1;
      n0 = n1;
      n1 = n2;
      const r = num - q * den;
      num = den;
      den = r;
    }
    const step = (maxDenominator - d0) / d1;
    n0 += step * n1;
    d0 += step * d1;
    const signed = (v) => (v === 0n ? zero(negative) : unlimitedInteger(negative ? -v : v));
    const near = [signed(n1), unlimitedInteger(d1)];
    const far = [signed(n0), unlimitedInteger(d0)];
    // The nearer of the two, judged at twice the places of x.
    const distance = ([p, q]) => absolute(add(divide(p, q, places * 2, ROUNDING_MODE), x, true));
    const unbounded = () => {
      const savedMax = MAX_EXP;
      const savedWide = RANGE_IS_WIDE;
      MAX_EXP = Infinity;
      RANGE_IS_WIDE = false;
      try {
        return compare(distance(near), distance(far)) < 1;
      } finally {
        MAX_EXP = savedMax;
        RANGE_IS_WIDE = savedWide;
      }
    };
    return unbounded() ? near : far;
  };
  P.toNumber = function () {
    return +valueString(this);
  };
  P.toPrecision = function (sd, rm) {
    if (sd != null) intCheck(sd, 1, MAX);
    return format(this, sd, rm, 2);
  };
  P._isBigNumber = true;
  P[Symbol.toStringTag] = "BigNumber";
  P[Symbol.for("nodejs.util.inspect.custom")] = P.valueOf;
  // bignumber.js exposes its representation as a sign `s`, the exponent `e` of
  // the first digit and the digits `c` in base 1e14 limbs; computed on read.
  const field = (name, get) => Object.defineProperty(P, name, { get, configurable: true });
  field("s", function () {
    return signOf(this) || null;
  });
  field("e", function () {
    if (this._c === null) return this._k === 0 ? 0 : null;
    return this._c === 0n ? 0 : exponentOf(this);
  });
  field("c", function () {
    if (this._c === null) return this._k === 0 ? [0] : null;
    if (this._c === 0n) return [0];
    const digits = digitsOf(this._c);
    return limbsOf(digits, digits.length - 1 - this._k);
  });

  // STATICS

  BigNumber.clone = makeBigDecimal;
  ROUNDING_MODES.forEach((name, i) => (BigNumber[name] = i));
  BigNumber.EUCLID = EUCLID;

  BigNumber.config = BigNumber.set = function (obj) {
    if (obj != null) {
      if (typeof obj != "object") throw Error(ERROR + "Object expected: " + obj);
      const has = (p) => Object.prototype.hasOwnProperty.call(obj, p);
      let v;
      if (has("DECIMAL_PLACES")) {
        v = obj.DECIMAL_PLACES;
        intCheck(v, 0, MAX, "DECIMAL_PLACES");
        DECIMAL_PLACES = v;
      }
      if (has("ROUNDING_MODE")) {
        v = obj.ROUNDING_MODE;
        intCheck(v, 0, 8, "ROUNDING_MODE");
        ROUNDING_MODE = v;
      }
      if (has("EXPONENTIAL_AT")) {
        v = obj.EXPONENTIAL_AT;
        if (v && v.pop) {
          intCheck(v[0], -MAX, 0, "EXPONENTIAL_AT");
          intCheck(v[1], 0, MAX, "EXPONENTIAL_AT");
          TO_EXP_NEG = v[0];
          TO_EXP_POS = v[1];
        } else {
          intCheck(v, -MAX, MAX, "EXPONENTIAL_AT");
          TO_EXP_POS = v < 0 ? -v : v;
          TO_EXP_NEG = -TO_EXP_POS;
        }
      }
      if (has("RANGE")) {
        v = obj.RANGE;
        if (v && v.pop) {
          intCheck(v[0], -MAX, -1, "RANGE");
          intCheck(v[1], 1, MAX, "RANGE");
          MIN_EXP = v[0];
          MAX_EXP = v[1];
        } else {
          intCheck(v, -MAX, MAX, "RANGE");
          if (!v) throw Error(ERROR + "RANGE cannot be zero: " + v);
          MAX_EXP = v < 0 ? -v : v;
          MIN_EXP = -MAX_EXP;
        }
      }
      if (has("CRYPTO")) {
        v = obj.CRYPTO;
        if (v !== true && v !== false) throw Error(ERROR + "CRYPTO not true or false: " + v);
        if (v && !(typeof crypto != "undefined" && crypto && crypto.getRandomValues)) {
          CRYPTO = false;
          throw Error(ERROR + "crypto unavailable");
        }
        CRYPTO = v;
      }
      if (has("MODULO_MODE")) {
        v = obj.MODULO_MODE;
        intCheck(v, 0, 9, "MODULO_MODE");
        MODULO_MODE = v;
      }
      if (has("POW_PRECISION")) {
        v = obj.POW_PRECISION;
        intCheck(v, 0, MAX, "POW_PRECISION");
        POW_PRECISION = v;
      }
      if (has("FORMAT")) {
        v = obj.FORMAT;
        if (typeof v != "object") throw Error(ERROR + "FORMAT not an object: " + v);
        FORMAT = v;
      }
      if (has("ALPHABET")) {
        v = obj.ALPHABET;
        // At least two characters, all different, none of + - . or whitespace.
        const valid = typeof v == "string" && v.length > 1 && !/[+\-.\s]/.test(v) && new Set(v).size === v.length;
        if (!valid) throw Error(ERROR + "ALPHABET invalid: " + v);
        ALPHABET_IS_DECIMAL = v.slice(0, 10) === "0123456789";
        ALPHABET = v;
      }
      RANGE_IS_WIDE = MIN_EXP <= -(SAFE_SCALE + 1001) && MAX_EXP >= SAFE_SCALE + 1001;
    }
    return {
      DECIMAL_PLACES,
      ROUNDING_MODE,
      EXPONENTIAL_AT: [TO_EXP_NEG, TO_EXP_POS],
      RANGE: [MIN_EXP, MAX_EXP],
      CRYPTO,
      MODULO_MODE,
      POW_PRECISION,
      FORMAT,
      ALPHABET,
    };
  };

  // True for anything marked _isBigNumber; with DEBUG on, also checks that
  // its s, e and c fields are well formed.
  BigNumber.isBigNumber = function (v) {
    if (!v || v._isBigNumber !== true) return false;
    if (!BigNumber.DEBUG) return true;
    const { c, e, s } = v;
    if (Array.isArray(c)) {
      if ((s === 1 || s === -1) && e >= -MAX && e <= MAX && e === Math.floor(e)) {
        if (c[0] === 0) {
          if (e === 0 && c.length === 1) return true;
        } else if (String(c[0]).length === (((e % LIMB_DIGITS) + LIMB_DIGITS) % LIMB_DIGITS) + 1) {
          const wellFormed = c.every((limb) => limb >= 0 && limb < 1e14 && limb === Math.floor(limb));
          if (wellFormed && c[c.length - 1] !== 0) return true;
        }
      }
    } else if (c === null && e === null && (s === null || s === 1 || s === -1)) {
      return true;
    }
    throw Error(ERROR + "Invalid BigNumber: " + v);
  };

  // The first of the largest (`wins` -1) or smallest (`wins` 1) arguments;
  // NaN if any is NaN, and +0 over -0 for the largest.
  const extreme = (args, wins) => {
    let x = toValue(args[0]);
    for (let i = 1; i < args.length; i++) {
      const y = toValue(args[i]);
      const r = compare(x, y);
      if (isNaNValue(y) || r === wins || (r === 0 && signOf(x) === wins)) x = y;
    }
    return new Value(x._c, x._k);
  };
  BigNumber.maximum = BigNumber.max = function (...args) {
    return extreme(args, -1);
  };
  BigNumber.minimum = BigNumber.min = function (...args) {
    return extreme(args, 1);
  };

  // A value in [0, 1) with `dp` (default DECIMAL_PLACES) random decimal places.
  BigNumber.random = function (dp) {
    if (dp == null) dp = DECIMAL_PLACES;
    else intCheck(dp, 0, MAX);
    let digits = "";
    while (digits.length < dp) {
      let chunk;
      if (CRYPTO) {
        const word = new Uint32Array(1);
        do crypto.getRandomValues(word);
        while (word[0] >= 4e9);
        chunk = word[0] % 1e9;
      } else {
        chunk = Math.floor(Math.random() * 1e9);
      }
      digits += String(chunk).padStart(9, "0");
    }
    const c = BigInt(digits.slice(0, dp) || "0");
    if (c === 0n) return new Value(0n, 0);
    const str = c.toString();
    let end = str.length;
    while (str.charCodeAt(end - 1) === 48) end--;
    return new Value(BigInt(str.slice(0, end)), dp - (str.length - end));
  };

  BigNumber.sum = function (...args) {
    let total = toValue(args[0]);
    for (let i = 1; i < args.length; i++) total = add(total, toValue(args[i]), false);
    return total === args[0] ? new Value(total._c, total._k) : total;
  };

  if (configObject != null) BigNumber.set(configObject);
  return BigNumber;
};

export const BigDecimal = makeBigDecimal();
export { BigDecimal as BigNumber };
export default BigDecimal;
