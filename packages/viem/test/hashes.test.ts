import fc from "fast-check";
import { test } from "vitest";
import { same } from "./differential.ts";
import { addressish, bytes, ensName, hexBytes, hexish, label, text } from "./arbitraries.ts";

const to = fc.constantFrom(undefined, "hex", "bytes", "other");
const runs = { numRuns: 2000 };
// Values of no type a hash or ENS function takes, each a different way of
// being wrong.
const otherValue = fc.constantFrom(
  0,
  123,
  1n,
  true,
  null,
  {},
  ["a", "b"],
  new Int8Array([1]),
  new Uint8ClampedArray([1]),
  new ArrayBuffer(1),
  new DataView(new ArrayBuffer(1)),
  Symbol("s"),
);

for (const name of ["keccak256", "sha256", "ripemd160"]) {
  test(`${name} matches viem`, () => {
    fc.assert(fc.property(fc.oneof(hexish, bytes, text, fc.constant(undefined), otherValue), to, (value, t) => same(name, value, t)), runs);
  });
}

test("checksumAddress and getAddress match viem", () => {
  const chainId = fc.constantFrom<unknown>(undefined, 0, 1, 30, "30", 31n, -1, null);
  fc.assert(fc.property(fc.oneof(addressish, otherValue, fc.constant(Object("0x0000000000000000000000000000000000000001"))), chainId, (address, c) => {
    same("checksumAddress", address, c);
    same("getAddress", address, c);
  }), runs);
});

test("isAddress matches viem", () => {
  const options = fc.constantFrom(undefined, {}, { strict: true }, { strict: false }, { strict: undefined }, { strict: null }, null);
  const address = fc.oneof(addressish, otherValue, fc.constant(undefined), fc.constantFrom(Object("0x0000000000000000000000000000000000000001"), Object("0x00000000000000000000000000000000000000Ab")));
  fc.assert(fc.property(address, options, (a, o) => same("isAddress", a, o)), runs);
});

test("getContractAddress matches viem", () => {
  const nonce = fc.oneof(fc.bigInt({ min: -2n, max: 2n ** 70n }), fc.integer({ min: -1, max: 1000 }), fc.constant(undefined), hexish, otherValue, fc.constantFrom(true, false, 1.5, "abc"));
  fc.assert(fc.property(addressish, nonce, (from, n) => same("getContractAddress", { from, nonce: n })), runs);
  same("getContractAddress", null);
  same("getCreateAddress", null);
  same("getCreate2Address", null);
  const salt = fc.oneof(hexBytes(0, 33), hexish, fc.uint8Array({ maxLength: 33 }), text, otherValue);
  const hash = fc.oneof(hexBytes(0, 40), hexish, fc.uint8Array({ maxLength: 40 }), fc.uint8Array({ maxLength: 4 }).map((b) => Buffer.from(b)));
  fc.assert(fc.property(addressish, salt, hash, (from, s, h) => {
    same("getContractAddress", { from, salt: s, bytecodeHash: h, opcode: "CREATE2" });
    same("getContractAddress", { from, salt: s, bytecode: h, opcode: "CREATE2" });
    same("getCreate2Address", { from, salt: s, bytecodeHash: h });
    same("getCreate2Address", { from, salt: s });
  }), runs);
});

test("labelhash and namehash match viem", () => {
  fc.assert(fc.property(label, (l) => same("labelhash", l)), runs);
  fc.assert(fc.property(ensName, (n) => same("namehash", n)), runs);
  fc.assert(fc.property(otherValue, (value) => {
    same("labelhash", value);
    same("namehash", value);
  }));
  same("namehash", undefined);
  same("labelhash", undefined);
});

test("hashMessage matches viem", () => {
  const raw = fc.oneof(hexish, bytes, text, otherValue, fc.constantFrom("0x123", "0x0", "0x", "zz", "0xzz", "a0x12"));
  const message = fc.oneof(text, raw.map((raw) => ({ raw })), fc.constant({}), otherValue);
  fc.assert(fc.property(message, to, (m, t) => same("hashMessage", m, t)), runs);
});

test("signature hashes and selectors match viem", () => {
  const word = fc.constantFrom("function", "event", "error", "tuple", "uint", "int", "int8", "uint256", "bytes", "address", "indexed", "foo", "", " ", "(", ")", ",", "[]", "[2]", "é", "\ud800");
  const signature = fc.oneof(
    fc.array(word, { maxLength: 14 }).map((ws) => ws.join("")),
    fc.array(word, { maxLength: 14 }).map((ws) => ws.join(" ")),
    fc.constantFrom(
      "function transfer(address to, uint amount) returns (bool)",
      "event Swap(address indexed sender, (uint a, tuple(int b) c)[] d)",
      "Transfer(address,address,uint256)",
      "f(tuple(uint)[],int)",
      "0x12()",
    ),
    text,
  );
  const abiItem = fc.constantFrom(
    { type: "function", name: "transfer", inputs: [{ type: "address", name: "to" }, { type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
    { type: "event", name: "Swap", inputs: [{ type: "tuple", components: [{ type: "uint" }], indexed: true }] },
    { type: "error", name: "Bad", inputs: [] },
    { type: "function", name: "f" },
    { type: "constructor", inputs: [] },
    { name: "x" },
    {},
  );
  for (const name of ["toEventSelector", "toEventHash", "toFunctionHash", "toFunctionSelector"])
    fc.assert(fc.property(fc.oneof(signature, abiItem, otherValue), (s) => same(name, s)), runs);
});
