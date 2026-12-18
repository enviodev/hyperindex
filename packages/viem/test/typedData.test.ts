import fc from "fast-check";
import * as viem from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { test } from "vitest";
import { same, sameAsync } from "./differential.ts";
import { addressish, hexBytes, text } from "./arbitraries.ts";

const runs = { numRuns: 1500 };

const atomic = fc.constantFrom("address", "bool", "string", "bytes", "uint256", "uint8", "int32", "int256", "bytes32", "bytes4", "uint48", "uint", "uint7", "bytes0", "bytes33");
const fieldName = fc.constantFrom("a", "b", "name", "wallet", "amount", "data");

/** Up to three structs, each field atomic, a struct defined before it, or an array of either. */
const schema = fc.array(fc.array(fc.tuple(fieldName, atomic, fc.nat(4), fc.constantFrom("", "[]", "[2]", "[][1]")), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 3 }).map((structs) => {
  const types: Record<string, { name: string; type: string }[]> = {};
  structs.forEach((fields, i) => {
    types[`S${i}`] = fields.map(([name, type, ref, suffix]) => ({
      name,
      type: (i > 0 && ref < i && ref % 2 === 0 ? `S${ref}` : type) + suffix,
    }));
  });
  return { types, primaryType: `S${structs.length - 1}` };
});

const valueFor = (types: Record<string, { name: string; type: string }[]>, type: string, depth = 0): fc.Arbitrary<unknown> => {
  const array = /^(.*)\[(\d*)\]$/.exec(type);
  if (array) {
    const length = array[2] === "" ? undefined : Number(array[2]);
    return fc.oneof(
      { weight: 9, arbitrary: fc.array(valueFor(types, array[1], depth + 1), length === undefined ? { maxLength: 2 } : { minLength: length, maxLength: length }) },
      { weight: 1, arbitrary: fc.array(valueFor(types, array[1], depth + 1), { maxLength: 3 }) },
    );
  }
  if (types[type]) {
    if (depth > 4) return fc.constant({});
    return fc.tuple(...types[type].map((f) => valueFor(types, f.type, depth + 1))).map((vs) =>
      Object.fromEntries(types[type].map((f, i) => [f.name, vs[i]])),
    );
  }
  const junk = fc.constantFrom<unknown>(undefined, null, "", 1.5, -1, "0x", true, {});
  const good: fc.Arbitrary<unknown> = (() => {
    switch (type) {
      case "address": return fc.oneof(addressish, hexBytes(20, 20).map((a) => viem.checksumAddress(a as `0x${string}`)));
      case "bool": return fc.boolean();
      case "string": return text;
      case "bytes": return fc.oneof(hexBytes(0, 40), fc.uint8Array({ maxLength: 10 }));
      case "bytes32": return fc.oneof(hexBytes(32, 32), hexBytes(31, 33), hexBytes(32, 32).map((h) => h.toUpperCase().replace("0X", "0x")));
      case "bytes4": return hexBytes(3, 5);
      default: {
        if (!/^u?int\d*$/.test(type)) return hexBytes(0, 34);
        const bits = Number(type.replace(/^u?int/, "") || 256);
        const signed = type.startsWith("int");
        const lim = 1n << BigInt(bits);
        return fc.oneof(
          fc.bigInt({ min: signed ? -lim : -1n, max: lim }),
          fc.integer({ min: -1000, max: 1000 }),
          fc.constant(2 ** 60),
          fc.constant("5"),
        );
      }
    }
  })();
  return fc.oneof({ weight: 8, arbitrary: good }, { weight: 1, arbitrary: junk });
};

const domain = fc.record({
  name: fc.oneof(text, fc.constant(undefined), fc.constant(null), fc.constant(5)),
  version: fc.oneof(fc.constantFrom("1", "2"), fc.constant(undefined)),
  chainId: fc.oneof(fc.constantFrom(1, 10, 1n, 2n ** 70n, -1, "1"), fc.constant(undefined)),
  verifyingContract: fc.oneof(addressish, fc.constant(undefined)),
  salt: fc.oneof(hexBytes(32, 32), hexBytes(0, 33), fc.constant(undefined)),
}, { requiredKeys: [] });

const typedData = fc.tuple(schema, domain).chain(([{ types, primaryType }, d]) =>
  valueFor(types, primaryType).map((message) => ({ types, primaryType, domain: d, message })),
);

test("hashTypedData matches viem", () => {
  fc.assert(fc.property(typedData, (t) => same("hashTypedData", t)), runs);
});

test("hashTypedData matches viem with an explicit EIP712Domain type and odd inputs", () => {
  const types = {
    EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint64" }],
    Mail: [{ name: "to", type: "address" }, { name: "tags", type: "string[]" }],
  };
  const message = fc.record({ to: addressish, tags: fc.array(text, { maxLength: 3 }) });
  const odd = fc.constantFrom<any>(
    { types, primaryType: "Mail", domain: null, message: {} },
    { types, primaryType: "EIP712Domain", domain: { name: "x", chainId: 1 } },
    { types, primaryType: "Nope", domain: {}, message: {} },
    { types, primaryType: "toString", domain: {}, message: {} },
    { types: { "Bad Name": [] }, primaryType: "Bad Name", message: {} },
    { types: { uint7: [] }, primaryType: "uint7", message: {} },
    { types: { A: [{ name: "x", type: "toString" }] }, primaryType: "A", message: { x: 1 } },
    { types: { A: [{ name: "x", type: "uint256" }] }, primaryType: "A", message: "abc" },
    { types: { A: [{ name: "x", type: "uint256" }] }, primaryType: "A", message: null },
  );
  fc.assert(fc.property(fc.record({ name: text, chainId: fc.oneof(fc.constant(1), fc.bigInt({ min: 0n, max: 2n ** 65n })) }), message, (d, m) =>
    same("hashTypedData", { types, primaryType: "Mail", domain: d, message: m }),
  ), runs);
  fc.assert(fc.property(odd, (t) => same("hashTypedData", t)), { numRuns: 50 });
});

test("recoverTypedDataAddress and verifyTypedData match viem", async () => {
  const account = privateKeyToAccount("0x0123456789012345678901234567890123456789012345678901234567890123");
  const types = { Person: [{ name: "name", type: "string" }, { name: "wallet", type: "address" }] };
  await fc.assert(fc.asyncProperty(text, hexBytes(20, 20), addressish, async (name, wallet, other) => {
    const t = { types, primaryType: "Person" as const, domain: { name: "Test", chainId: 1 }, message: { name, wallet } };
    const signature = await account.signTypedData(t);
    await sameAsync("recoverTypedDataAddress", { ...t, signature });
    await sameAsync("verifyTypedData", { ...t, address: account.address, signature });
    await sameAsync("verifyTypedData", { ...t, address: other, signature });
  }), { numRuns: 200 });
});
