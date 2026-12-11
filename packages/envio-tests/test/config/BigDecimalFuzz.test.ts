// Differential fuzz of envio's BigDecimal against bignumber.js, whose
// interface it implements: every method and static, under random configs, with
// special values and invalid arguments. Results and errors must match.
import { expect, it } from "vitest";
import { BigDecimal } from "envio";
// The npm package: envio's redirect of `bignumber.js` doesn't reach a test
// file, which vite resolves. The first test fails if that ever changes.
import BigNumberJs from "bignumber.js";

type Lib = any;

// mulberry32: a seeded generator whose sequence doesn't repeat for 2^32 calls.
const randomSource = (seed: number) => {
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const digits = (n: number) => Array.from({ length: n }, () => int(0, 9)).join("");
  return { rnd, pick, int, digits };
};

const describeResult = (r: any): string => {
  if (r !== null && typeof r === "object" && typeof r.isNaN === "function")
    return `${r.valueOf()}`;
  if (Array.isArray(r)) return r.map(describeResult).join(",");
  if (r !== null && typeof r === "object") return JSON.stringify(r);
  if (Object.is(r, -0)) return "number:-0";
  return `${typeof r}:${String(r)}`;
};
const attempt = (f: () => unknown) => {
  try {
    return describeResult(f());
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
};
// NaN, ±Infinity and -0 have a null coefficient and their JS number as scale.
const isSpecial = (k: number) => k !== k || k === Infinity || k === -Infinity || Object.is(k, -0);

// Runs `run` on both libraries and records any difference, and any result not
// in its one canonical form (equal values must have equal fields for deep
// equality in tests).
const differences = () => {
  const mismatches: string[] = [];
  const check = (label: string, run: (L: Lib) => unknown, BN: Lib, Subject: Lib) => {
    const expected = attempt(() => run(BN));
    let result: any;
    const actual = attempt(() => (result = run(Subject)));
    if (expected !== actual) mismatches.push(`${label}: expected ${expected}, got ${actual}`);
    if (
      result?._c !== undefined &&
      (result._c === null ? !isSpecial(result._k) : result._c === 0n ? result._k !== 0 : result._c % 10n === 0n)
    )
      mismatches.push(`${label}: not canonical ${result._c}e${-result._k}`);
  };
  return { mismatches, check };
};

it("BigDecimal matches bignumber.js 9.3.1 on random operations", () => {
  const { rnd, pick, int, digits } = randomSource(1);
  const randomDecimal = () => {
    const sign = rnd() < 0.35 ? "-" : "";
    const r = rnd();
    if (r < 0.06) return sign + "0" + (rnd() < 0.5 ? "" : "." + "0".repeat(int(1, 4)));
    if (r < 0.15) return sign + digits(int(1, 3)) + "0".repeat(int(1, 8));
    // Short values, often a rounding tie.
    if (r < 0.4) return sign + digits(int(1, 3)) + (rnd() < 0.3 ? "" : "." + digits(int(0, 2)) + (rnd() < 0.5 ? "5" : digits(1)));
    const intPart = rnd() < 0.4 ? "0" : String(BigInt(digits(int(1, 18))));
    const frac = rnd() < 0.25 ? "" : "." + digits(int(1, 30)) + (rnd() < 0.2 ? "000" : "");
    const exp = rnd() < 0.12 ? "e" + pick(["", "+", "-"]) + int(0, 40) : "";
    return sign + intPart + frac + exp;
  };
  type Input = { kind: "raw" | "inst" | "foreign"; v: unknown };
  const randomInput = (): Input => {
    const r = rnd();
    if (r < 0.04)
      return {
        kind: "raw",
        v: pick([NaN, Infinity, -Infinity, -0, 0, "NaN", "-Infinity", "-0", "abc", "", " 12 ", "+5", "0x1f", ".5", "5.", null, undefined]),
      };
    if (r < 0.12) return { kind: "raw", v: pick([0.1, 0.5, -2.5, 1e21, 1.5e-10, 123456.789, 2 ** 53 + 2, -(2 ** 60), 7, -1000, 3e-7]) };
    if (r < 0.17) return { kind: "raw", v: BigInt(pick(["0", "-12", "1000", digits(25) || "1"])) };
    if (r < 0.45) return { kind: "inst", v: randomDecimal() };
    if (r < 0.5) return { kind: "foreign", v: randomDecimal() };
    return { kind: "raw", v: randomDecimal() };
  };
  const randomConfig = () => {
    const cfg: Record<string, unknown> = {};
    if (rnd() < 0.3) cfg.DECIMAL_PLACES = pick([0, 1, 5, 20, 40]);
    if (rnd() < 0.5) cfg.ROUNDING_MODE = int(0, 8);
    if (rnd() < 0.15) cfg.EXPONENTIAL_AT = pick([5, [-3, 3], 1e9, [-20, 40], 0]);
    if (rnd() < 0.08) cfg.MODULO_MODE = pick([0, 1, 3, 6, 9]);
    if (rnd() < 0.08) cfg.POW_PRECISION = pick([0, 5, 30]);
    if (rnd() < 0.05) cfg.RANGE = pick([[-50, 50], 30]);
    return cfg;
  };
  const dpArg = () => pick([undefined, int(0, 30), int(0, 3), int(0, 3), -1, 1.5, 1e10]);
  const rmArg = () => pick([undefined, undefined, int(0, 8), 9, 2.5]);
  const binary = ["plus", "minus", "times", "multipliedBy", "div", "dividedBy", "idiv", "dividedToIntegerBy",
    "mod", "modulo", "comparedTo", "eq", "isEqualTo", "gt", "isGreaterThan", "gte", "isGreaterThanOrEqualTo",
    "lt", "isLessThan", "lte", "isLessThanOrEqualTo"];
  const methodArgs: Record<string, () => unknown[]> = {
    abs: () => [], absoluteValue: () => [], negated: () => [], sqrt: () => [], squareRoot: () => [],
    isFinite: () => [], isInteger: () => [], isNaN: () => [], isNegative: () => [], isPositive: () => [],
    isZero: () => [], toJSON: () => [], valueOf: () => [], toNumber: () => [],
    toString: () => (rnd() < 0.85 ? [] : [pick([2, 10, 16, 36, 1])]),
    decimalPlaces: () => [dpArg(), rmArg()], dp: () => [dpArg(), rmArg()],
    toFixed: () => [dpArg(), rmArg()], integerValue: () => [rmArg()],
    precision: () => [pick([undefined, true, true, false, null, int(1, 30), int(1, 5), 0, 1.5]), rmArg()],
    sd: () => [pick([undefined, true, int(1, 30)]), rmArg()],
    toPrecision: () => [pick([undefined, int(1, 30)]), rmArg()], toExponential: () => [dpArg(), rmArg()],
    toFormat: () => [dpArg(), rmArg()], toFraction: () => (rnd() < 0.5 ? [] : [pick([10, 1000, "7"])]),
    shiftedBy: () => [pick([int(-40, 40), int(-40, 40), 0, 1.5, 1e8, -1e8])],
    pow: () => [pick([int(0, 12), int(0, 12), int(-4, -1), 0.5]), rnd() < 0.1 ? "7" : undefined],
    exponentiatedBy: () => [int(0, 6)],
  };
  for (const m of binary) methodArgs[m] = () => (rnd() < 0.05 ? [pick(["ff", "101", "z"]), pick([16, 2, 36])] : ["Y"]);
  const methods = Object.keys(methodArgs);
  const { mismatches, check } = differences();

  // What code reads to tell a BigNumber apart from other objects.
  check(
    "identity",
    (L) => {
      const x = new L("1.5");
      return [x.constructor.name, Object.prototype.toString.call(x), x instanceof L, x.constructor === L, L.name].join();
    },
    BigNumberJs,
    BigDecimal,
  );
  check(
    "subclass",
    (L) => {
      class Amount extends L {
        label() {
          return "amount";
        }
      }
      const x = new Amount("-0");
      return [x.label(), x instanceof Amount, x.plus(1) instanceof Amount, x.constructor.name, x.toNumber()];
    },
    BigNumberJs,
    BigDecimal,
  );

  // Every rounding mode on ties and their neighbours, which random values
  // seldom hit.
  const near = ["0.5", "1.5", "2.5", "1.25", "1.35", "0.05", "9.95", "1.49", "1.51", "0.45", "123.455", "7"];
  for (let rm = 0; rm <= 8; rm++) {
    const BN = BigNumberJs.clone({ ROUNDING_MODE: rm, DECIMAL_PLACES: 1 });
    const Subject = (BigDecimal as Lib).clone({ ROUNDING_MODE: rm, DECIMAL_PLACES: 1 });
    for (const v of near.flatMap((v) => [v, "-" + v])) {
      for (const [name, run] of Object.entries({
        "dp(0)": (x: Lib) => x.dp(0), "dp(1)": (x: Lib) => x.dp(1), "dp(2)": (x: Lib) => x.dp(2),
        "toFixed(0)": (x: Lib) => x.toFixed(0), "toFixed(1)": (x: Lib) => x.toFixed(1),
        "integerValue()": (x: Lib) => x.integerValue(), "sd(1)": (x: Lib) => x.sd(1), "sd(2)": (x: Lib) => x.sd(2),
        "toPrecision(2)": (x: Lib) => x.toPrecision(2), "div(4)": (x: Lib) => x.div(4), "div(-8)": (x: Lib) => x.div(-8),
      }))
        check(`ROUNDING_MODE ${rm} (${v}).${name}`, (L) => run(new L(v)), BN, Subject);
    }
  }

  // Signed zeros under every rounding mode: the sign of a zero sum depends on
  // ROUND_FLOOR, and random values seldom cancel exactly.
  const operands = ["0", "-0", "1", "-1"];
  for (let rm = 0; rm <= 8; rm++) {
    const BN = BigNumberJs.clone({ ROUNDING_MODE: rm });
    const Subject = (BigDecimal as Lib).clone({ ROUNDING_MODE: rm });
    for (const a of operands)
      for (const b of operands)
        for (const op of ["plus", "minus", "times", "div", "mod"])
          check(`ROUNDING_MODE ${rm} (${a}).${op}(${b})`, (L) => new L(a)[op](b), BN, Subject);
  }

  for (let i = 0; i < 20000; i++) {
    const cfg = randomConfig();
    const BN = BigNumberJs.clone(cfg);
    const Subject = (BigDecimal as Lib).clone(cfg);
    if (rnd() < 0.03) BN.DEBUG = Subject.DEBUG = true;
    const make = (input: Input, L: Lib) =>
      input.kind === "inst" ? new L(input.v) : input.kind === "foreign" ? new BigNumberJs(input.v) : input.v;
    const x = randomInput();
    const y = randomInput();
    const method = pick(methods);
    const args = methodArgs[method]!();
    // bignumber.js 9.3.1 never returns from toFraction under ROUND_FLOOR for
    // some values, e.g. 3405104519071851. BigDecimal does.
    if (method === "toFraction" && cfg.ROUNDING_MODE === 3) continue;
    const label = `${JSON.stringify(cfg)} (${String(x.v)}).${method}(${args.map((a) => (a === "Y" ? String(y.v) : String(a))).join(", ")})`;
    check(label, (L) => new L(make(x, L) ?? x.v)[method](...args.map((a) => (a === "Y" ? make(y, L) : a))), BN, Subject);
    if (i % 5 === 0) {
      const values = rnd() < 0.5
        ? [x, y, randomInput()]
        : Array.from({ length: int(1, 6) }, (): Input => ({ kind: "inst", v: randomDecimal() }));
      for (const fn of ["max", "min", "sum"])
        check(`${JSON.stringify(cfg)} ${fn}(${values.map((v) => String(v.v))})`, (L) => L[fn](...values.map((v) => make(v, L))), BN, Subject);
      // A bignumber.js value isn't a BigDecimal.
      if (x.kind !== "foreign") check(`isBigNumber(${x.kind} ${String(x.v)})`, (L) => L.isBigNumber(make(x, L)), BN, Subject);
      // bignumber.js reads a BigDecimal through its string, which writes -0 as 0.
      check(`new BigNumber(${String(x.v)})`, (L) => {
        const value = new L(make(x, L) ?? x.v);
        return value.isZero() ? "zero" : new BN(value);
      }, BN, Subject);
    }
  }
  expect({ oracleIsNpm: BigNumberJs !== BigDecimal, mismatches }).toEqual({ oracleIsNpm: true, mismatches: [] });
});

it("BigDecimal matches bignumber.js 9.3.1 on bases, alphabets, config and formats", () => {
  const { rnd, pick, int, digits } = randomSource(2);
  const alphabets = [
    "0123456789abcdefghijklmnopqrstuvwxyz",
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    "01",
    "abcdefghij",
    "9876543210",
  ];
  const randomDecimal = () =>
    (rnd() < 0.35 ? "-" : "") +
    (rnd() < 0.4 ? "0" : String(BigInt(digits(int(1, 20))))) +
    (rnd() < 0.3 ? "" : "." + digits(int(1, 25))) +
    (rnd() < 0.2 ? "e" + pick(["", "+", "-"]) + int(0, 60) : "");
  // A string in `base`, sometimes in the other case, with a stray character or a prefix.
  const inBase = (alphabet: string, base: number) => {
    const chars = [...alphabet.slice(0, base)];
    let s = Array.from({ length: int(0, 12) }, () => pick(chars)).join("");
    if (rnd() < 0.4) s += "." + Array.from({ length: int(0, 8) }, () => pick(chars)).join("");
    if (rnd() < 0.15) s = s.toUpperCase();
    if (rnd() < 0.05) s += pick(["!", ".", " ", "z", "Z", "_"]);
    if (rnd() < 0.3) s = "-" + s;
    if (rnd() < 0.05) s = pick([" ", "+", "0x", "0b", "0o", "-0x", " +"]) + s + pick(["", " "]);
    return s;
  };
  const oddValues = [
    " 12 ", "+5", "+.5", "+-5", "- 5", "0x1f", "0X1F", "-0x1F", "0b101", "0b101.1", "0o17", "0x", "0xg", "0x1f.8",
    "1.", ".1", ".", "-.", "1e", "1e+", "e5", "1.2.3", "Infinity", "-Infinity", "+Infinity", " NaN ", "-NaN",
    "infinity", "1e1000000000", "1e-1000000000", "-1e10000001", "1e-10000008", "\t7\n", "1_000", "-0.000e5",
    "00012.3400", "1E5", 0.1 + 0.2, 1e21, -0, 2 ** 31, -(2 ** 31), 2 ** 53 + 2, 1 / 3, 5e-324, 12345678901234567,
  ];
  const randomFormat = () => {
    const f: Record<string, unknown> = {};
    if (rnd() < 0.5) f.prefix = pick(["$", "", "<"]);
    if (rnd() < 0.7) f.groupSize = pick([0, 1, 2, 3, 4]);
    if (rnd() < 0.5) f.secondaryGroupSize = pick([0, 1, 2, 3]);
    if (rnd() < 0.6) f.groupSeparator = pick([",", " ", ""]);
    if (rnd() < 0.6) f.decimalSeparator = pick([".", ",", ""]);
    if (rnd() < 0.5) f.fractionGroupSize = pick([0, 1, 2, 3, 5, -1, 1.5]);
    if (rnd() < 0.5) f.fractionGroupSeparator = pick([" ", "_", ""]);
    if (rnd() < 0.4) f.suffix = pick(["%", "", " USD"]);
    return f;
  };
  const randomConfigArgument = () => {
    if (rnd() < 0.05) return pick([null, undefined, 5, "x", true]);
    const cfg: Record<string, unknown> = {};
    if (rnd() < 0.3) cfg.DECIMAL_PLACES = pick([0, 3, 20, -1, 1.5, 1e9 + 1, "5", NaN]);
    if (rnd() < 0.3) cfg.ROUNDING_MODE = pick([0, 4, 8, 9, -1, 2.5, "1"]);
    if (rnd() < 0.2) cfg.EXPONENTIAL_AT = pick([0, 5, -5, [-3, 3], [3, 3], [-3, -3], [0, 0], 1e9 + 1, "5", [1], [], null]);
    if (rnd() < 0.2) cfg.RANGE = pick([0, 30, -30, [-50, 50], [0, 5], [-5, 0], [-1, 1], 1e9 + 1, null]);
    if (rnd() < 0.1) cfg.CRYPTO = pick([false, 1, "true", undefined]);
    if (rnd() < 0.15) cfg.MODULO_MODE = pick([0, 1, 3, 9, 10, -1]);
    if (rnd() < 0.15) cfg.POW_PRECISION = pick([0, 5, -1, 1e9 + 1]);
    if (rnd() < 0.1) cfg.FORMAT = pick([randomFormat(), "x", 5]);
    if (rnd() < 0.15) cfg.ALPHABET = pick([...alphabets, "0", "", "0123456789+", "01.", "0 1", "0011", 12, null]);
    return cfg;
  };
  const { mismatches, check } = differences();

  // An invalid option after RANGE throws once RANGE is set, which random
  // config arguments seldom combine.
  for (const argument of [{ RANGE: 1, CRYPTO: 1 }, { RANGE: [-1, 1], MODULO_MODE: 10 }, { RANGE: 2, FORMAT: 5 }])
    check(`config(${JSON.stringify(argument)}) then arithmetic`, (L) => {
      const C = L.clone();
      try {
        C.config(argument);
      } catch {}
      return [C(123), C(99).times(2), C("1.5").plus("9.9")];
    }, BigNumberJs, BigDecimal);

  for (let i = 0; i < 6000; i++) {
    const alphabet = rnd() < 0.6 ? alphabets[0]! : pick(alphabets);
    const cfg: Record<string, unknown> = { ALPHABET: alphabet };
    if (rnd() < 0.4) cfg.DECIMAL_PLACES = pick([0, 1, 3, 10, 20, 40]);
    if (rnd() < 0.5) cfg.ROUNDING_MODE = int(0, 8);
    if (rnd() < 0.15) cfg.EXPONENTIAL_AT = pick([[-3, 3], 1e9, 0]);
    const BN = BigNumberJs.clone(cfg);
    const Subject = (BigDecimal as Lib).clone(cfg);
    if (rnd() < 0.2) BN.DEBUG = Subject.DEBUG = true;
    const both = (label: string, run: (L: Lib) => unknown) =>
      check(`${JSON.stringify(cfg)}${BN.DEBUG ? " DEBUG" : ""} ${label}`, run, BN, Subject);

    switch (i % 6) {
      case 0: {
        const base = rnd() < 0.1 ? pick([1, alphabet.length + 1, 2.5, "16", 10]) : int(2, alphabet.length);
        const v = rnd() < 0.85 ? inBase(alphabet, typeof base === "number" && base >= 2 && base <= alphabet.length ? Math.floor(base) : 2) : pick(oddValues);
        both(`new(${JSON.stringify(v)}, ${base})`, (L) => new L(v, base));
        break;
      }
      case 1: {
        const v = randomDecimal();
        const base = rnd() < 0.1 ? pick([1, 37, 2.5, "16", null, 10]) : pick([2, 3, 7, 8, 10, 16, int(2, alphabet.length)]);
        both(`(${v}).toString(${base})`, (L) => new L(v).toString(base));
        break;
      }
      case 2: {
        const argument = randomConfigArgument();
        both(`config(${JSON.stringify(argument)})`, (L) => {
          const before = new L("123.4");
          let error = "";
          try {
            L.config(argument);
          } catch (e) {
            error = (e as Error).message;
          }
          return [error, L.config(), new L("12345.6789").times(7).toFormat(), new L(0).toString(), new L("-1e-9").toPrecision(), new L(123), new L(99).times(2), before.toString()];
        });
        break;
      }
      case 3: {
        const v = rnd() < 0.2 ? pick(["NaN", "Infinity", "-0", "0"]) : randomDecimal();
        const format = randomFormat();
        const dp = pick([undefined, null, int(0, 8)]);
        const rm = pick([undefined, null, int(0, 8)]);
        const args = pick([[], [dp], [dp, rm], [dp, rm, format], [format], [dp, format], [dp, rm, "x"], [null, null, format]]);
        both(`(${v}).toFormat(${JSON.stringify(args)})`, (L) => new L(v).toFormat(...args));
        both(`FORMAT ${JSON.stringify(format)} (${v}).toFormat(${dp})`, (L) => new (L.clone({ FORMAT: format }))(v).toFormat(dp));
        break;
      }
      case 4: {
        // Arithmetic and comparison across a bignumber.js value and one of the
        // library's own, in both directions.
        const a = randomDecimal();
        const b = randomDecimal();
        const op = pick(["plus", "minus", "times", "div", "comparedTo", "eq", "lt"]);
        // bignumber.js reads a BigDecimal through its string, which writes -0 as 0.
        const unsignedZeroB = b.replace(/^-(?=[0.]*(e|$))/, "");
        both(`bignumber.js (${a}).${op}(${unsignedZeroB})`, (L) => new BigNumberJs(a)[op](new L(unsignedZeroB)));
        both(`(${a}).${op}(bignumber.js ${b})`, (L) => new L(a)[op](new BigNumberJs(b)));
        // A result takes the receiver's settings, not the argument's clone's.
        both(`(${a}).${op}(other clone ${b}).div(3)`, (L) => {
          const r = L.clone({ DECIMAL_PLACES: 2 })(a)[op](L.clone({ DECIMAL_PLACES: 5 })(b));
          return typeof r === "object" ? r.div(3) : r;
        });
        break;
      }
      case 5: {
        const v = pick(oddValues);
        both(`new(${JSON.stringify(v)})`, (L) => new L(v));
        both(`1.plus(${JSON.stringify(v)})`, (L) => new L(1).plus(v));
        if (typeof v === "string") both(`new(${JSON.stringify(v)}, 16)`, (L) => new L(v, 16));
        break;
      }
    }
  }
  expect(mismatches).toEqual([]);
});
