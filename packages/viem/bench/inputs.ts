// Deterministic inputs shared by the benchmarks and the fuzz tests' seeds.
export const DISTINCT = 1 << 16;

let seed = 0x9e3779b9;
// xorshift32: the same inputs every run, so results compare across runs.
export const nextU32 = (): number => {
  seed ^= seed << 13;
  seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed >>>= 0;
  return seed;
};

const HEX = "0123456789abcdef";
export const randomHex = (bytes: number): `0x${string}` => {
  let out = "0x";
  for (let i = 0; i < bytes * 2; i++) out += HEX[nextU32() & 15];
  return out as `0x${string}`;
};

export const many = <T>(make: (i: number) => T, count = DISTINCT): T[] =>
  Array.from({ length: count }, (_, i) => make(i));
