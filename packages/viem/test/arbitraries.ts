// Inputs that reach both the native fast paths and every fallback: valid
// values in each casing and size, and the malformed ones next to them.
import fc from "fast-check";

const hexDigit = fc.constantFrom(..."0123456789abcdefABCDEF");
export const digits = (min = 0, max = 80) => fc.string({ unit: hexDigit, minLength: min, maxLength: max });

export const hexBytes = (min = 0, max = 64) =>
  fc.uint8Array({ minLength: min, maxLength: max }).map((b) => `0x${Buffer.from(b).toString("hex")}`);

/** Strings near hex: valid, odd-length, uppercase, bad digits, bad prefix. */
/**
 * Hex with one digit swapped for a character above U+00FF whose low byte is
 * that digit: a Latin-1 read truncates it back into a valid digit.
 */
const wideDigit = (hex: string) =>
  fc.nat({ max: Math.max(0, hex.length - 3) }).map((i) => {
    const at = 2 + i;
    if (at >= hex.length) return `${hex}\u0161`;
    return hex.slice(0, at) + String.fromCharCode(0x100 | hex.charCodeAt(at)) + hex.slice(at + 1);
  });

export const hexish = fc.oneof(
  { weight: 4, arbitrary: digits().map((d) => `0x${d}`) },
  { weight: 1, arbitrary: digits().map((d) => `0X${d}`) },
  { weight: 1, arbitrary: digits() },
  { weight: 1, arbitrary: fc.tuple(digits(0, 10), fc.string({ maxLength: 3 }), digits(0, 10)).map(([a, b, c]) => `0x${a}${b}${c}`) },
  { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 20 }) },
  { weight: 1, arbitrary: digits(1, 70).chain((d) => wideDigit(`0x${d}`)) },
);

export const bytes = fc.oneof(
  fc.uint8Array({ maxLength: 80 }),
  fc.uint8Array({ maxLength: 80 }).map((b) => Buffer.from(b)),
);

const caseMix = (s: string) =>
  fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map((flags) =>
    [...s].map((c, i) => (flags[i] ? c.toUpperCase() : c.toLowerCase())).join(""),
  );

/** Address-shaped strings: every casing, wrong lengths, bad digits. */
export const addressish = fc.oneof(
  { weight: 4, arbitrary: hexBytes(20, 20) },
  { weight: 3, arbitrary: hexBytes(20, 20).chain((a) => caseMix(a.slice(2)).map((d) => `0x${d}`)) },
  { weight: 1, arbitrary: hexBytes(20, 20).map((a) => a.toUpperCase()) },
  { weight: 1, arbitrary: hexBytes(19, 21) },
  { weight: 1, arbitrary: digits(39, 41).map((d) => `0x${d}`) },
  { weight: 1, arbitrary: hexish },
  { weight: 1, arbitrary: hexBytes(20, 20).chain(wideDigit) },
);

/** Text with the code points UTF-8 conversion gets wrong: astral, lone surrogates. */
export const text = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.string({ unit: "grapheme", maxLength: 20 }),
  fc.string({ unit: "binary", maxLength: 20 }),
  fc.constantFrom("\ud800", "a\udc00b", "😀", "\u0000", "é"),
);

export const label = fc.oneof(
  text.filter((s) => !s.includes(".")),
  hexBytes(32, 32).map((h) => `[${h.slice(2)}]`),
  digits(64, 64).map((h) => `[${h}]`),
  digits(63, 65).map((h) => `[${h}]`),
);

export const ensName = fc.oneof(
  fc.array(label, { maxLength: 4 }).map((ls) => ls.join(".")),
  text,
);
