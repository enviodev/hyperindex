import fc from "fast-check";
import * as viem from "viem";
import { test } from "vitest";
import { same } from "./differential.ts";
import { params, valueOf, type Param } from "./abiArbitraries.ts";
import { addressish, hexish, text } from "./arbitraries.ts";

const runs = { numRuns: 3000 };

/** A value that fits `p`, or with some leaves swapped for near misses. */
const looseValueOf = (p: Param): fc.Arbitrary<unknown> => {
  const array = /^(.*)\[(\d*)\]$/.exec(p.type);
  if (array) {
    const child = looseValueOf({ ...p, type: array[1] });
    const length = array[2] === "" ? undefined : Number(array[2]);
    return fc.oneof(
      { weight: 8, arbitrary: fc.array(child, length === undefined ? { maxLength: 3 } : { minLength: length, maxLength: length }) },
      { weight: 1, arbitrary: fc.array(child, { maxLength: 4 }) },
      { weight: 1, arbitrary: fc.constant("not an array") },
    );
  }
  if (p.type === "tuple") {
    const parts = p.components!.map(looseValueOf);
    return fc.oneof(
      fc.tuple(...parts),
      fc.tuple(...parts).map((vs) => Object.fromEntries(p.components!.map((c, i) => [c.name ?? i, vs[i]]))),
      fc.constant(null),
    );
  }
  const near = (() => {
    if (p.type === "address") return addressish;
    if (p.type === "bool") return fc.constantFrom<unknown>(0, 1, "true");
    if (p.type === "string") return fc.oneof(text, fc.constant(5));
    if (p.type.startsWith("bytes")) return fc.oneof(hexish, fc.uint8Array({ maxLength: 4 }));
    return fc.oneof(fc.bigInt({ min: -(2n ** 257n), max: 2n ** 257n }), fc.constantFrom<unknown>(1.5, 2 ** 60, -1, "7", Number.NaN));
  })();
  return fc.oneof({ weight: 6, arbitrary: valueOf(p) }, { weight: 1, arbitrary: near });
};

test("encodeAbiParameters matches viem", () => {
  fc.assert(
    fc.property(params.chain((ps) => fc.tuple(fc.constant(ps), fc.tuple(...ps.map(looseValueOf)))), ([ps, values]) =>
      same("encodeAbiParameters", ps, values),
    ),
    runs,
  );
  fc.assert(fc.property(params, fc.array(fc.anything(), { maxLength: 3 }), (ps, values) => same("encodeAbiParameters", ps, values)), { numRuns: 500 });
});

const abi = [
  { type: "event", name: "Anon", anonymous: true, inputs: [{ type: "address", name: "a", indexed: true }] },
  ...viem.parseAbi([
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event Tagged(string indexed tag, bytes indexed blob, bytes32 indexed id)",
    "event Listed(uint256[] indexed ids, (uint8 a) indexed t)",
    "event Small(int8 indexed i, bool indexed b, uint48 indexed u)",
    "event Overloaded(uint256 indexed a)",
    "event Overloaded(address indexed a)",
    "function transfer(address to, uint256 amount) returns (bool)",
    "function mint((address to, uint256[] ids) order, string memo)",
    "function noInputs()",
    "function over(uint256 a)",
    "function over(address a)",
  ]),
] as const;

test("encodeFunctionData matches viem", () => {
  const call = fc.oneof(
    fc.record({ functionName: fc.constant("transfer"), args: fc.tuple(addressish, fc.oneof(fc.bigInt({ min: -1n, max: 2n ** 256n }), fc.constant(5))) }),
    fc.record({ functionName: fc.constant("mint"), args: fc.tuple(fc.record({ to: addressish, ids: fc.array(fc.bigInt({ min: 0n, max: 2n ** 70n }), { maxLength: 3 }) }), text) }),
    fc.record({ functionName: fc.constantFrom("noInputs", "missing", "over", "Transfer", "0xa9059cbb", undefined), args: fc.oneof(fc.constant(undefined), fc.tuple(fc.bigInt({ min: 0n, max: 10n }))) }),
  );
  fc.assert(fc.property(call, (c) => same("encodeFunctionData", { abi, ...c })), runs);
  fc.assert(fc.property(addressish, (a) => same("encodeFunctionData", { abi: [abi[7]], args: [a, 1n] })), { numRuns: 200 });
});

test("encodeEventTopics matches viem", () => {
  const arg = fc.oneof(addressish, text, hexish, fc.bigInt({ min: -200n, max: 2n ** 60n }), fc.boolean(), fc.constant(null), fc.constant(undefined), fc.array(addressish, { maxLength: 2 }));
  const args = fc.oneof(
    fc.constant(undefined),
    fc.array(arg, { maxLength: 3 }),
    fc.record({ from: arg, to: arg, tag: arg, blob: arg, id: arg, i: arg, b: arg, u: arg, a: arg, ids: arg, t: arg }, { requiredKeys: [] }),
  );
  const eventName = fc.constantFrom("Transfer", "Tagged", "Listed", "Small", "Overloaded", "Anon", "transfer", "missing", undefined);
  fc.assert(fc.property(eventName, args, (e, a) => same("encodeEventTopics", { abi, eventName: e, args: a })), runs);
});
