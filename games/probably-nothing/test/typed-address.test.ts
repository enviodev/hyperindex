// A private key is 0x and 64 digits, so its first 42 characters look like an address.
import { expect, it } from "vitest";
import { NOT_AN_ADDRESS, pastedAddress, typedAddress } from "../src/cabin/typed-address.ts";

const ADDRESS = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const KEY = `0x${"ab".repeat(32)}`;
const typeAll = (text: string) => {
  const refusals: string[] = [];
  let address = "";
  for (const key of text) {
    const next = typedAddress(address, key);
    address = next.address;
    if (next.problem) refusals.push(next.problem);
  }
  return { address, refusals };
};

it("takes an address and nothing that may be a secret", () => {
  expect({
    pasted: [` ${ADDRESS}\n`, KEY, KEY.slice(2), "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"].map(pastedAddress),
    typed: typeAll(ADDRESS),
    typedTooFar: typeAll(KEY.slice(0, 43)),
    notHex: typeAll("0xz1"),
  }).toEqual({
    pasted: [{ address: ADDRESS, problem: "" }, ...Array(3).fill({ address: "", problem: NOT_AN_ADDRESS })],
    typed: { address: ADDRESS, refusals: [] },
    typedTooFar: { address: "", refusals: [NOT_AN_ADDRESS] },
    notHex: { address: "0x1", refusals: [] },
  });
});
