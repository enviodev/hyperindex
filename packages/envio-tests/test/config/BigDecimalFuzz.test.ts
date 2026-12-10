// Differential fuzz of envio's BigDecimal against the bignumber.js it was
// rewritten from: every method and static, under random configs, with special
// values and invalid arguments. Results, errors and the c/e/s fields must match.
import { expect, it } from "vitest";
import { BigDecimal } from "envio";
// @ts-expect-error The vendored original ships without its own types.
import BigNumberJs from "envio/src/bigdecimal/bignumber.mjs";

type Lib = any;
const ITERATIONS = 20000;

it("BigDecimal matches bignumber.js 9.3.1 on random operations", () => {
  // mulberry32: a seeded generator whose sequence doesn't repeat for 2^32 calls.
  let seed = 1;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const digits = (n: number) => Array.from({ length: n }, () => int(0, 9)).join("");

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
    if (rnd() < 0.15) cfg.EXPONENTIAL_AT = pick([5, [-3, 3], 1e9, [-20, 40]]);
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

  const describeResult = (r: any): string => {
    if (r !== null && typeof r === "object" && typeof r.isNaN === "function")
      return `${r.valueOf()}|${r.s}|${r.e}|${JSON.stringify(r.c)}`;
    if (Array.isArray(r)) return r.map(describeResult).join(",");
    return `${typeof r}:${String(r)}`;
  };
  const attempt = (f: () => unknown) => {
    try {
      return describeResult(f());
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  };

  const mismatches: string[] = [];
  const check = (label: string, run: (L: Lib, own: Lib) => unknown, BN: Lib, Subject: Lib) => {
    const expected = attempt(() => run(BN, BN));
    let result: any;
    const actual = attempt(() => (result = run(Subject, Subject)));
    if (expected !== actual) mismatches.push(`${label}: expected ${expected}, got ${actual}`);
    // Equal values must have equal fields, so that deep equality works: no
    // trailing zero in the coefficient.
    if (result?._c !== undefined && (result._c === 0n ? result._k !== 0 : result._c % 10n === 0n))
      mismatches.push(`${label}: not canonical ${result._c}e${-result._k}`);
  };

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

  for (let i = 0; i < ITERATIONS; i++) {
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
    // some values, e.g. 3405104519071851, and BigDecimal hands toFraction to it.
    if (method === "toFraction" && cfg.ROUNDING_MODE === 3) continue;
    const label = `${JSON.stringify(cfg)} (${String(x.v)}).${method}(${args.map((a) => (a === "Y" ? String(y.v) : String(a))).join(", ")})`;
    check(label, (L) => new L(make(x, L) ?? x.v)[method](...args.map((a) => (a === "Y" ? make(y, L) : a))), BN, Subject);
    if (i % 5 === 0) {
      const values = rnd() < 0.5
        ? [x, y, randomInput()]
        : Array.from({ length: int(1, 6) }, (): Input => ({ kind: "inst", v: randomDecimal() }));
      for (const fn of ["max", "min", "sum"])
        check(`${JSON.stringify(cfg)} ${fn}(${values.map((v) => String(v.v))})`, (L) => L[fn](...values.map((v) => make(v, L))), BN, Subject);
      check(`isBigNumber(${x.kind} ${String(x.v)})`, (L) => L.isBigNumber(make(x, L)), BN, Subject);
      // bignumber.js reads a BigDecimal through its c, e and s fields.
      check(`new BigNumber(${String(x.v)})`, (L) => new BN(new L(make(x, L) ?? x.v)), BN, Subject);
    }
  }
  expect(mismatches).toEqual([]);
});
