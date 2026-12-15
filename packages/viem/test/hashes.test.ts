import fc from "fast-check";
import { test } from "vitest";
import { same } from "./differential.ts";
import { addressish, bytes, ensName, hexBytes, hexish, label, text } from "./arbitraries.ts";

const to = fc.constantFrom(undefined, "hex", "bytes", "other");
const runs = { numRuns: 2000 };

for (const name of ["keccak256", "sha256", "ripemd160"]) {
  test(`${name} matches viem`, () => {
    fc.assert(fc.property(fc.oneof(hexish, bytes, text, fc.constant(undefined)), to, (value, t) => same(name, value, t)), runs);
  });
}

test("checksumAddress and getAddress match viem", () => {
  const chainId = fc.constantFrom(undefined, 0, 1, 30);
  fc.assert(fc.property(addressish, chainId, (address, c) => {
    same("checksumAddress", address, c);
    same("getAddress", address, c);
  }), runs);
});

test("isAddress matches viem", () => {
  const options = fc.constantFrom(undefined, {}, { strict: true }, { strict: false }, { strict: undefined }, { strict: null }, null);
  fc.assert(fc.property(fc.oneof(addressish, fc.constant(123), fc.constant(undefined)), options, (a, o) => same("isAddress", a, o)), runs);
});

test("getContractAddress matches viem", () => {
  const nonce = fc.oneof(fc.bigInt({ min: -2n, max: 2n ** 70n }), fc.integer({ min: -1, max: 1000 }), fc.constant(undefined));
  fc.assert(fc.property(addressish, nonce, (from, n) => same("getContractAddress", { from, nonce: n })), runs);
  const salt = fc.oneof(hexBytes(0, 33), hexish, fc.uint8Array({ maxLength: 33 }), text);
  const hash = fc.oneof(hexBytes(0, 40), hexish, fc.uint8Array({ maxLength: 40 }), fc.uint8Array({ maxLength: 4 }).map((b) => Buffer.from(b)));
  fc.assert(fc.property(addressish, salt, hash, (from, s, h) => {
    same("getContractAddress", { from, salt: s, bytecodeHash: h, opcode: "CREATE2" });
    same("getContractAddress", { from, salt: s, bytecode: h, opcode: "CREATE2" });
    same("getCreate2Address", { from, salt: s, bytecodeHash: h });
  }), runs);
});

test("labelhash and namehash match viem", () => {
  fc.assert(fc.property(label, (l) => same("labelhash", l)), runs);
  fc.assert(fc.property(ensName, (n) => same("namehash", n)), runs);
  same("namehash", undefined);
  same("labelhash", undefined);
});

test("hashMessage matches viem", () => {
  const message = fc.oneof(text, hexish.map((raw) => ({ raw })), bytes.map((raw) => ({ raw })), fc.constant({}), fc.constant(null));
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
  for (const name of ["toEventSelector", "toEventHash", "toFunctionHash", "toFunctionSelector"])
    fc.assert(fc.property(signature, (s) => same(name, s)), runs);
});
