// BigDecimal: the bignumber.js 9.3.1 interface, computed on native BigInt.
//
// A finite value other than -0 is stored as `_c * 10^-_k`, with no trailing
// zero in `_c` (and `_k` 0 for zero), so each value has exactly one form and
// equal values have equal own fields: deep equality in tests keeps working.
// NaN, ±Infinity and -0 are kept as a bignumber.js instance in `_b`. Whatever
// the fast path doesn't cover (those values, other bases, formatting, sqrt,
// non-default RANGE/POW_PRECISION/MODULO_MODE, argument errors) runs through
// the vendored bignumber.js configured the same way, so results and errors
// match it. `test/config/BigDecimalFuzz.test.ts` in envio-tests fuzzes the two
// against each other.
import BigNumber from "./bignumber.mjs";

const MAX = 1e9; // bignumber.js bound for dp, sd and rounding arguments
const DEFAULT_RANGE = 1e7; // bignumber.js default RANGE: exponents past ±1e7 overflow
// Aligning two scales further apart than this goes through bignumber.js, which
// compares exponents first instead of building a huge coefficient.
const MAX_ALIGN = 10000;
// A result scale past this may be outside RANGE, so bignumber.js decides it.
const MAX_SCALE = DEFAULT_RANGE / 4;
const scaleInRange = (k) => k < MAX_SCALE && k > -MAX_SCALE;
const NUMERIC = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const ROUNDING_MODES = ["ROUND_UP", "ROUND_DOWN", "ROUND_CEIL", "ROUND_FLOOR", "ROUND_HALF_UP",
  "ROUND_HALF_DOWN", "ROUND_HALF_EVEN", "ROUND_HALF_CEIL", "ROUND_HALF_FLOOR"];

const POW10 = [];
for (let i = 0; i <= 512; i++) POW10.push(10n ** BigInt(i));
const pow10 = (n) => (n <= 512 ? POW10[n] : 10n ** BigInt(n));

const isInt = (n, min, max) => typeof n === "number" && n >= min && n <= max && n === Math.floor(n);

// round(n / d), d > 0, under a bignumber.js rounding mode.
const divRound = (n, d, rm) => {
  const q = n / d;
  const r = n - q * d;
  if (r === 0n) return q;
  const neg = n < 0n;
  const away = neg ? q - 1n : q + 1n;
  switch (rm) {
    case 0: return away; // ROUND_UP
    case 1: return q; // ROUND_DOWN
    case 2: return neg ? q : away; // ROUND_CEIL
    case 3: return neg ? away : q; // ROUND_FLOOR
    default: {
      const twice = (r < 0n ? -r : r) * 2n;
      if (twice > d) return away;
      if (twice < d) return q;
      switch (rm) {
        case 4: return away; // ROUND_HALF_UP
        case 5: return q; // ROUND_HALF_DOWN
        case 6: return (q & 1n) === 0n ? q : away; // ROUND_HALF_EVEN
        case 7: return neg ? q : away; // ROUND_HALF_CEIL
        default: return neg ? away : q; // ROUND_HALF_FLOOR
      }
    }
  }
};

// Unsigned digits with the point `scale` places from the right.
const plain = (digits, scale) => {
  if (scale <= 0) return scale === 0 || digits === "0" ? digits : digits + "0".repeat(-scale);
  if (digits.length <= scale) return "0." + "0".repeat(scale - digits.length) + digits;
  return digits.slice(0, digits.length - scale) + "." + digits.slice(digits.length - scale);
};

// bignumber.js stores the coefficient as base 1e14 limbs.
const limbsToDigits = (c) => {
  let s = String(c[0]);
  for (let i = 1; i < c.length; i++) {
    const limb = String(c[i]);
    s += "00000000000000".slice(limb.length) + limb;
  }
  let end = s.length;
  while (end > 1 && s.charCodeAt(end - 1) === 48) end--;
  return s.slice(0, end);
};

// Every clone's prototype descends from Base, so a clone reads another's fields.
function Base() {}

const makeBigDecimal = (config) => {
  const BN = BigNumber.clone();
  // Settings the fast path reads, kept in step with BN by `config`.
  let DP, RM, EXP_NEG, EXP_POS, native, modDown, powExact;
  const readConfig = () => {
    const cfg = BN.config();
    DP = cfg.DECIMAL_PLACES;
    RM = cfg.ROUNDING_MODE;
    EXP_NEG = cfg.EXPONENTIAL_AT[0];
    EXP_POS = cfg.EXPONENTIAL_AT[1];
    native = cfg.RANGE[0] === -DEFAULT_RANGE && cfg.RANGE[1] === DEFAULT_RANGE;
    modDown = cfg.MODULO_MODE === 1;
    powExact = cfg.POW_PRECISION === 0;
    return cfg;
  };

  function BigDecimal(n, b) {
    if (!(this instanceof BigDecimal)) return new BigDecimal(n, b);
    let x = b === undefined && native ? coerce(n) : undefined;
    if (x === undefined) x = adopt(new BN(n instanceof Base ? toBN(n) : n, b));
    if (x._c !== undefined) {
      this._c = x._c;
      this._k = x._k;
    } else this._b = x._b;
  }
  // Code that tells a BigNumber apart by `constructor.name` keeps working.
  Object.defineProperty(BigDecimal, "name", { value: "BigNumber" });
  const P = BigDecimal.prototype;
  Object.setPrototypeOf(P, Base.prototype);

  const fast = (c, k) => {
    const x = Object.create(P);
    x._c = c;
    x._k = k;
    return x;
  };
  // The one stored form of c * 10^-k: no trailing zero in c.
  const canonical = (c, k) => {
    if (c === 0n) return fast(0n, 0);
    if (BigInt.asUintN(1, c) === 1n || c % 10n !== 0n) return fast(c, k);
    const neg = c < 0n;
    const digits = (neg ? -c : c).toString();
    let end = digits.length;
    while (digits.charCodeAt(end - 1) === 48) end--;
    const stripped = BigInt(digits.slice(0, end));
    return fast(neg ? -stripped : stripped, k - (digits.length - end));
  };
  const slow = (bn) => {
    const x = Object.create(P);
    x._b = bn;
    return x;
  };
  // A bignumber.js value as a BigDecimal, fast whenever it can be.
  const adopt = (bn) => {
    const c = bn.c;
    if (c === null || (c[0] === 0 && bn.s < 0)) return slow(bn);
    if (c[0] === 0) return fast(0n, 0);
    const digits = limbsToDigits(c);
    const coefficient = BigInt(digits);
    return fast(bn.s < 0 ? -coefficient : coefficient, digits.length - 1 - bn.e);
  };
  const negZero = () => slow(new BN(-0));
  // The bignumber.js fields of a fast value: sign, exponent, base 1e14 limbs.
  const fields = (x) => {
    if (x._c === 0n) return { _isBigNumber: true, s: 1, e: 0, c: [0] };
    const neg = x._c < 0n;
    const digits = (neg ? -x._c : x._c).toString();
    const e = digits.length - 1 - x._k;
    // The first limb holds the digits down to the units place modulo 14.
    let end = (((e % 14) + 14) % 14) + 1;
    const c = [];
    for (let start = 0; start < digits.length; start = end, end += 14) {
      const limb = digits.slice(start, end);
      c.push(+(end > digits.length ? limb + "0".repeat(end - digits.length) : limb));
    }
    return { _isBigNumber: true, s: neg ? -1 : 1, e, c };
  };
  // bignumber.js copies s, e and c from anything marked _isBigNumber.
  const toBN = (x) => (x._b !== undefined ? x._b : new BN(fields(x)));
  // A plain decimal string as a fast value, or undefined (also for -0).
  const parseFast = (str) => {
    if (!NUMERIC.test(str)) return undefined;
    const neg = str.charCodeAt(0) === 45;
    let ePos = str.indexOf("e");
    if (ePos === -1) ePos = str.indexOf("E");
    const mantissa = str.slice(neg ? 1 : 0, ePos === -1 ? str.length : ePos);
    const exp = ePos === -1 ? 0 : Number(str.slice(ePos + 1));
    // Past the RANGE bignumber.js turns the value into Infinity or zero.
    if (!(exp < MAX_SCALE && exp > -MAX_SCALE) || mantissa.length > MAX_SCALE) return undefined;
    const dot = mantissa.indexOf(".");
    const intPart = dot === -1 ? mantissa : mantissa.slice(0, dot);
    const frac = dot === -1 ? "" : mantissa.slice(dot + 1);
    const c = BigInt((intPart || "0") + frac);
    // -0 is left to bignumber.js: the fast form has no sign for zero.
    if (c === 0n) return neg ? undefined : fast(0n, 0);
    return canonical(neg ? -c : c, frac.length - exp);
  };
  // An argument as a fast value, or undefined to take the bignumber.js path.
  const coerce = (y) => {
    if (y instanceof Base) return y._c !== undefined ? y : undefined;
    switch (typeof y) {
      case "string":
        return parseFast(y);
      case "number":
        if (BN.DEBUG || !Number.isFinite(y) || Object.is(y, -0)) return undefined;
        if (!Number.isSafeInteger(y)) return parseFast(String(y));
        return y % 10 !== 0 ? fast(BigInt(y), 0) : canonical(BigInt(y), 0);
      case "bigint":
        return canonical(y, 0);
      default:
        return undefined;
    }
  };
  // Runs a method through bignumber.js and adopts the result.
  const viaBN = (x, method, args) => {
    const r = toBN(x)[method](...args.map((a) => (a instanceof Base ? toBN(a) : a)));
    return r instanceof BN ? adopt(r) : r;
  };
  const operand = (x, y, b) => (b === undefined && native && x._c !== undefined ? coerce(y) : undefined);
  const scalesClose = (x, o) => x._k - o._k <= MAX_ALIGN && o._k - x._k <= MAX_ALIGN;

  // A zero sum is -0 only when nonzero terms cancel under ROUND_FLOOR.
  const sum = (c, k, cancelled) => (c === 0n ? (cancelled && RM === 3 ? negZero() : fast(0n, 0)) : canonical(c, k));
  // Terms at different scales can't cancel or end in zero: the one at the
  // larger scale ends in a nonzero digit and the other is a multiple of 10
  // there. A zero term is at scale 0, so it is covered too.
  const add = (x, o, sign) => {
    const oc = sign ? o._c : -o._c;
    if (x._k === o._k) return sum(x._c + oc, x._k, sign ? x._c !== 0n && oc !== 0n : true);
    if (x._c === 0n) return oc === o._c ? o : fast(oc, o._k);
    if (oc === 0n) return x;
    if (x._k > o._k) return fast(x._c + oc * pow10(x._k - o._k), x._k);
    return fast(x._c * pow10(o._k - x._k) + oc, o._k);
  };
  P.plus = function (y, b) {
    const o = operand(this, y, b);
    if (o === undefined || !scalesClose(this, o)) return viaBN(this, "plus", [y, b]);
    return add(this, o, true);
  };
  P.minus = function (y, b) {
    const o = operand(this, y, b);
    if (o === undefined || !scalesClose(this, o)) return viaBN(this, "minus", [y, b]);
    return add(this, o, false);
  };
  // Zero products and quotients carry the sign of the operands.
  const signedZero = (x, o) => ((x._c < 0n) !== (o._c < 0n) ? negZero() : fast(0n, 0));
  P.multipliedBy = P.times = function (y, b) {
    const o = operand(this, y, b);
    if (o === undefined) return viaBN(this, "times", [y, b]);
    const c = this._c * o._c;
    if (c === 0n) return signedZero(this, o);
    if (!scaleInRange(this._k + o._k)) return viaBN(this, "times", [y, b]);
    // Coefficients without trailing zeros can still multiply to one (5 * 2).
    return canonical(c, this._k + o._k);
  };
  // this / o as num / den, with the quotient scaled by 10^scale.
  const ratio = (x, o, scale) => {
    const shift = scale + o._k - x._k;
    let num = shift > 0 ? x._c * pow10(shift) : x._c;
    let den = shift < 0 ? o._c * pow10(-shift) : o._c;
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    return [num, den];
  };
  P.dividedBy = P.div = function (y, b) {
    const o = operand(this, y, b);
    if (o === undefined || o._c === 0n || !scalesClose(this, o)) return viaBN(this, "div", [y, b]);
    const [num, den] = ratio(this, o, DP);
    const q = divRound(num, den, RM);
    return q === 0n ? signedZero(this, o) : canonical(q, DP);
  };
  P.dividedToIntegerBy = P.idiv = function (y, b) {
    const o = operand(this, y, b);
    if (o === undefined || o._c === 0n || !scalesClose(this, o)) return viaBN(this, "idiv", [y, b]);
    const [num, den] = ratio(this, o, 0);
    const q = num / den;
    return q === 0n ? signedZero(this, o) : canonical(q, 0);
  };
  P.modulo = P.mod = function (y, b) {
    const o = modDown ? operand(this, y, b) : undefined;
    if (o === undefined || o._c === 0n || !scalesClose(this, o)) return viaBN(this, "mod", [y, b]);
    const k = this._k > o._k ? this._k : o._k;
    const r = (this._c * pow10(k - this._k)) % (o._c * pow10(k - o._k));
    if (r === 0n) return this._c < 0n ? negZero() : fast(0n, 0);
    return canonical(r, k);
  };
  P.exponentiatedBy = P.pow = function (n, m) {
    if (m !== undefined || !native || !powExact || this._c === undefined || !isInt(n, 0, 1000) ||
      !scaleInRange(this._k * n))
      return viaBN(this, "pow", [n, m]);
    return canonical(this._c ** BigInt(n), this._k * n);
  };
  P.negated = function () {
    if (this._c === undefined) return slow(this._b.negated());
    return this._c === 0n ? negZero() : fast(-this._c, this._k);
  };
  P.absoluteValue = P.abs = function () {
    if (this._c === undefined) return adopt(this._b.abs());
    return this._c < 0n ? fast(-this._c, this._k) : this;
  };
  P.shiftedBy = function (k) {
    if (this._c === undefined || !native || !isInt(k, -MAX_SCALE, MAX_SCALE) || !scaleInRange(this._k - k))
      return viaBN(this, "shiftedBy", [k]);
    return this._c === 0n ? this : fast(this._c, this._k - k);
  };
  // Rounds to `dp` places; a negative value rounded to zero becomes -0.
  const round = (x, dp, rm) => {
    if (x._k <= dp) return x;
    const c = divRound(x._c, pow10(x._k - dp), rm);
    if (c === 0n) return x._c < 0n ? negZero() : fast(0n, 0);
    return canonical(c, dp);
  };
  const validRounding = (dp, rm) => (dp === undefined || isInt(dp, 0, MAX)) && (rm === undefined || isInt(rm, 0, 8));
  P.decimalPlaces = P.dp = function (dp, rm) {
    if (this._c === undefined || !validRounding(dp, rm)) return viaBN(this, "dp", [dp, rm]);
    if (dp === undefined) return this._k > 0 ? this._k : 0;
    return round(this, dp, rm === undefined ? RM : rm);
  };
  P.integerValue = function (rm) {
    if (this._c === undefined || !validRounding(undefined, rm)) return viaBN(this, "integerValue", [rm]);
    return round(this, 0, rm === undefined ? RM : rm);
  };
  const cmp = (x, o) => {
    let a = x._c, c = o._c;
    if (x._k > o._k) c *= pow10(x._k - o._k);
    else if (x._k < o._k) a *= pow10(o._k - x._k);
    return a === c ? 0 : a > c ? 1 : -1;
  };
  const comparison = (name, test) =>
    function (y, b) {
      const o = b === undefined && this._c !== undefined ? coerce(y) : undefined;
      if (o === undefined || !scalesClose(this, o)) return viaBN(this, name, [y, b]);
      return test(cmp(this, o));
    };
  P.comparedTo = comparison("comparedTo", (r) => r);
  P.isEqualTo = P.eq = comparison("eq", (r) => r === 0);
  P.isGreaterThan = P.gt = comparison("gt", (r) => r > 0);
  P.isGreaterThanOrEqualTo = P.gte = comparison("gte", (r) => r >= 0);
  P.isLessThan = P.lt = comparison("lt", (r) => r < 0);
  P.isLessThanOrEqualTo = P.lte = comparison("lte", (r) => r <= 0);
  P.isFinite = function () {
    return this._c !== undefined || this._b.isFinite();
  };
  P.isNaN = function () {
    return this._c === undefined && this._b.isNaN();
  };
  P.isInteger = function () {
    return this._c !== undefined ? this._k <= 0 : this._b.isInteger();
  };
  P.isNegative = function () {
    return this._c !== undefined ? this._c < 0n : this._b.isNegative();
  };
  P.isPositive = function () {
    return this._c !== undefined ? this._c >= 0n : this._b.isPositive();
  };
  P.isZero = function () {
    return this._c !== undefined ? this._c === 0n : this._b.isZero();
  };
  P.toFixed = function (dp, rm) {
    if (this._c === undefined || !validRounding(dp, rm)) return toBN(this).toFixed(dp, rm);
    const neg = this._c < 0n;
    let c = this._c, k = this._k;
    if (dp !== undefined && k > dp) {
      c = divRound(c, pow10(k - dp), rm === undefined ? RM : rm);
      k = dp;
    }
    let out = plain((c < 0n ? -c : c).toString(), k);
    if (dp !== undefined && dp > 0 && (k < dp)) out += (k <= 0 ? "." : "") + "0".repeat(k > 0 ? dp - k : dp);
    // A negative value keeps its sign even when rounded to zero.
    return neg ? "-" + out : out;
  };
  const toStringFast = (x) => {
    if (x._c === 0n) return "0";
    const neg = x._c < 0n;
    const digits = (neg ? -x._c : x._c).toString();
    const e = digits.length - 1 - x._k;
    const out = e <= EXP_NEG || e >= EXP_POS
      ? (digits.length > 1 ? digits[0] + "." + digits.slice(1) : digits) + (e < 0 ? "e-" : "e+") + (e < 0 ? -e : e)
      : plain(digits, x._k);
    return neg ? "-" + out : out;
  };
  P.toString = function (b) {
    if (this._c === undefined || b !== undefined) return toBN(this).toString(b);
    return toStringFast(this);
  };
  P.valueOf = P.toJSON = function () {
    return this._c === undefined ? this._b.valueOf() : toStringFast(this);
  };
  P.toNumber = function () {
    return +this.valueOf();
  };
  // Counts significant digits, or rounds to `sd` of them.
  P.precision = P.sd = function (sd, rm) {
    if (this._c === undefined) return viaBN(this, "sd", [sd, rm]);
    if (sd == null || sd === true || sd === false) {
      if (this._c === 0n) return 1;
      const digits = (this._c < 0n ? -this._c : this._c).toString().length;
      // With `true`, the zeros of an integer part count too.
      return sd === true && this._k < 0 ? digits - this._k : digits;
    }
    if (!native || !validRounding(sd, rm) || sd < 1 || this._c === 0n) return viaBN(this, "sd", [sd, rm]);
    const digits = (this._c < 0n ? -this._c : this._c).toString().length;
    const dp = sd - digits + this._k;
    if (this._k <= dp) return this;
    if (!scaleInRange(dp)) return viaBN(this, "sd", [sd, rm]);
    // Rounding to at least one significant digit never reaches zero.
    return canonical(divRound(this._c, pow10(this._k - dp), rm === undefined ? RM : rm), dp);
  };
  for (const method of ["squareRoot", "sqrt"]) {
    P[method] = function (...args) {
      return viaBN(this, method, args);
    };
  }
  for (const method of ["toExponential", "toFormat", "toFraction", "toPrecision"]) {
    P[method] = function (...args) {
      const r = toBN(this)[method](...args.map((a) => (a instanceof Base ? toBN(a) : a)));
      return Array.isArray(r) ? r.map((v) => (v instanceof BN ? adopt(v) : v)) : r;
    };
  }
  P._isBigNumber = true;
  P[Symbol.toStringTag] = "BigNumber";
  P[Symbol.for("nodejs.util.inspect.custom")] = P.valueOf;
  // bignumber.js exposes its representation as `c`, `e` and `s`; computed on read.
  for (const field of ["c", "e", "s"]) {
    Object.defineProperty(P, field, {
      get() {
        return this._b !== undefined ? this._b[field] : fields(this)[field];
      },
      configurable: true,
    });
  }

  const unwrap = (args) => args.map((a) => (a instanceof Base ? toBN(a) : a));
  BigDecimal.clone = (cfg) => makeBigDecimal(cfg);
  BigDecimal.config = BigDecimal.set = (cfg) => {
    BN.config(cfg);
    return readConfig();
  };
  // A BigDecimal carries _isBigNumber and c, e, s, which is all this checks.
  BigDecimal.isBigNumber = (v) => BN.isBigNumber(v);
  // The largest (wins 1) or smallest (wins -1) argument, with bignumber.js
  // deciding when one isn't a fast value.
  const maxOrMin = (name, wins) => (...args) => {
    if (args.length === 0 || !native) return adopt(BN[name](...unwrap(args)));
    let best = coerce(args[0]);
    for (let i = 1; i < args.length && best !== undefined; i++) {
      const o = coerce(args[i]);
      if (o === undefined || !scalesClose(best, o)) best = undefined;
      else if (cmp(o, best) === wins) best = o;
    }
    return best === undefined ? adopt(BN[name](...unwrap(args))) : fast(best._c, best._k);
  };
  BigDecimal.maximum = BigDecimal.max = maxOrMin("max", 1);
  BigDecimal.minimum = BigDecimal.min = maxOrMin("min", -1);
  // As bignumber.js: the first argument, plus each of the others in turn.
  BigDecimal.sum = (...args) => {
    let total = new BigDecimal(args[0]);
    for (let i = 1; i < args.length; i++) total = total.plus(args[i]);
    return total;
  };
  BigDecimal.random = (dp) => adopt(BN.random(dp));
  ROUNDING_MODES.forEach((name, i) => (BigDecimal[name] = i));
  BigDecimal.EUCLID = 9;
  Object.defineProperty(BigDecimal, "DEBUG", {
    get: () => BN.DEBUG,
    set: (v) => (BN.DEBUG = v),
    enumerable: true,
    configurable: true,
  });
  BigDecimal.BigNumber = BigDecimal.default = BigDecimal;
  readConfig();
  if (config !== undefined) BigDecimal.config(config);
  return BigDecimal;
};

const BigDecimal = makeBigDecimal();
export { BigDecimal, BigDecimal as BigNumber };
export default BigDecimal;
