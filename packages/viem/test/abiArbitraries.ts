// Random ABI parameter lists, values that fit them, and encodings of those
// values, plus mutations of the encodings that a decoder must reject or read
// the same way viem does.
import fc from "fast-check";
import * as viem from "viem";

export type Param = { type: string; name?: string; components?: Param[] };

const name = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("a", "b", "value", "x", "owner", "amount") },
  { weight: 1, arbitrary: fc.constantFrom("", "0", "constructor", "toString", "a b", "é") },
  { weight: 1, arbitrary: fc.constant(undefined) },
);

const sizes = Array.from({ length: 32 }, (_, i) => (i + 1) * 8);
const leafType = fc.oneof(
  fc.constantFrom("address", "bool", "string", "bytes", "uint", "int"),
  fc.constantFrom(...sizes).map((n) => `uint${n}`),
  fc.constantFrom(...sizes).map((n) => `int${n}`),
  fc.integer({ min: 1, max: 32 }).map((n) => `bytes${n}`),
);

const { param } = fc.letrec<{ param: Param; tuple: Param; leaf: Param }>((tie) => ({
  leaf: fc.record({ type: leafType, name }, { requiredKeys: ["type"] }),
  tuple: fc.record({
    type: fc.constant("tuple"),
    name,
    components: fc.array(tie("param"), { minLength: 1, maxLength: 3 }),
  }, { requiredKeys: ["type", "components"] }),
  param: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    { weight: 5, arbitrary: tie("leaf") },
    { weight: 1, arbitrary: tie("tuple") },
    {
      weight: 1,
      arbitrary: fc.tuple(tie("param"), fc.constantFrom("[]", "[1]", "[2]", "[3]")).map(([p, suffix]) => ({ ...p, type: `${p.type}${suffix}` })),
    },
  ),
}));
export { param };
export const params = fc.array(param, { maxLength: 4 });

const bits = (type: string) => Number(type.replace(/^u?int/, "") || 256);

export const valueOf = (p: Param): fc.Arbitrary<unknown> => {
  const array = /^(.*)\[(\d*)\]$/.exec(p.type);
  if (array) {
    const child = valueOf({ ...p, type: array[1] });
    const length = array[2] === "" ? undefined : Number(array[2]);
    return fc.array(child, length === undefined ? { maxLength: 3 } : { minLength: length, maxLength: length });
  }
  if (p.type === "tuple") {
    const parts = p.components!.map(valueOf);
    const named = p.components!.every((c) => c.name);
    if (!named) return fc.tuple(...parts);
    return fc.tuple(...parts).map((vs) => Object.fromEntries(p.components!.map((c, i) => [c.name, vs[i]])));
  }
  if (p.type === "address") return fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => viem.bytesToHex(b));
  if (p.type === "bool") return fc.boolean();
  if (p.type === "string") return fc.string({ unit: "grapheme", maxLength: 40 });
  if (p.type === "bytes") return fc.uint8Array({ maxLength: 70 }).map((b) => viem.bytesToHex(b));
  const fixed = /^bytes(\d+)$/.exec(p.type);
  if (fixed) return fc.uint8Array({ minLength: Number(fixed[1]), maxLength: Number(fixed[1]) }).map((b) => viem.bytesToHex(b));
  const n = bits(p.type);
  const signed = p.type.startsWith("int");
  const min = signed ? -(1n << BigInt(n - 1)) : 0n;
  const max = signed ? (1n << BigInt(n - 1)) - 1n : (1n << BigInt(n)) - 1n;
  const big = fc.bigInt({ min, max });
  return n <= 48 ? big.map(Number) : big;
};

/** A parameter list with an encoding of values for it. */
export const encoded = params.chain((ps) =>
  fc.tuple(...ps.map(valueOf)).map((values) => {
    let data: `0x${string}` = "0x";
    try {
      data = viem.encodeAbiParameters(ps as any, values as any);
    } catch {}
    // Some encodings viem writes are not hex (a value it passes through).
    if (!viem.isHex(data)) data = "0x";
    return { params: ps, data };
  }),
);

/** Changes to an encoding: flipped bytes, cut or extended data, a word set to a small number. */
export const mutate = (data: string) =>
  fc.oneof(
    { weight: 3, arbitrary: fc.constant(data) },
    { weight: 2, arbitrary: fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 })).map(([i, b]) => {
      const bytes = viem.hexToBytes(data as `0x${string}`);
      if (bytes.length) bytes[i % bytes.length] = b;
      return viem.bytesToHex(bytes);
    }) },
    { weight: 1, arbitrary: fc.nat().map((n) => data.slice(0, 2 + 2 * (n % Math.max(1, (data.length - 2) / 2)))) },
    { weight: 1, arbitrary: fc.uint8Array({ maxLength: 40 }).map((b) => data + Buffer.from(b).toString("hex")) },
    { weight: 2, arbitrary: fc.tuple(fc.nat(), fc.integer({ min: 0, max: 400 })).map(([i, n]) => {
      const words = Math.floor((data.length - 2) / 64);
      if (words === 0) return data;
      const w = i % words;
      return data.slice(0, 2 + 64 * w) + n.toString(16).padStart(64, "0") + data.slice(2 + 64 * (w + 1));
    }) },
    { weight: 1, arbitrary: fc.constant(data.toUpperCase().replace("0X", "0x")) },
  );
