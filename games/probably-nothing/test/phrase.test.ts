import { createECDH, createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3";
import { mnemonicToSeedSync, validateMnemonic } from "bip39";
import { expect, it } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";

const PHRASE = CHAPTERS.flatMap((chapter) => chapter.seedWords).join(" ");
const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HARDENED = 0x80000000;

const toBytes = (value: bigint) => Buffer.from(value.toString(16).padStart(64, "0"), "hex");
const toNumber = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
function publicKey(key: Buffer, format: "compressed" | "uncompressed"): Buffer {
  const curve = createECDH("secp256k1");
  curve.setPrivateKey(key);
  return curve.getPublicKey(null, format);
}

/** The address a wallet shows for m/44'/60'/0'/0/<account>: BIP32, by hand, so no wallet library is needed. */
function addressOf(phrase: string, account: number): string {
  let node = createHmac("sha512", "Bitcoin seed").update(mnemonicToSeedSync(phrase)).digest();
  for (const index of [44 + HARDENED, 60 + HARDENED, HARDENED, 0, account]) {
    const [key, chainCode] = [node.subarray(0, 32), node.subarray(32)];
    const position = Buffer.alloc(4);
    position.writeUInt32BE(index);
    const parent = index >= HARDENED ? Buffer.concat([Buffer.alloc(1), key]) : publicKey(key, "compressed");
    const next = createHmac("sha512", chainCode).update(Buffer.concat([parent, position])).digest();
    node = Buffer.concat([toBytes((toNumber(next.subarray(0, 32)) + toNumber(key)) % CURVE_ORDER), next.subarray(32)]);
  }
  const hash = keccak_256(publicKey(node.subarray(0, 32), "uncompressed").subarray(1));
  return `0x${Buffer.from(hash.subarray(12)).toString("hex")}`;
}

it("the words on the brass plates are a real phrase, in the order they are found", () => {
  expect({ phrase: PHRASE, isValid: validateMnemonic(PHRASE) }).toEqual({
    phrase: "never type this phrase into any window that will ask you first",
    isValid: true,
  });
});

// Everybody has these words, so whatever is sent there is gone. The game must not show anybody where.
it("the address behind the phrase is nowhere in the game", () => {
  // The first account of the phrase every development chain uses, which shows the derivation is right.
  const known = addressOf("test test test test test test test test test test test junk", 0);
  const addresses = Array.from({ length: 10 }, (_, account) => addressOf(PHRASE, account).slice(2));
  const root = new URL("../", import.meta.url);
  const files = ["src", "server", "shared", "scripts", "public/data", "test"]
    .flatMap((folder) => readdirSync(new URL(`${folder}/`, root), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`);
  const giveaways = [...files, new URL("README.md", root), new URL("index.html", root)].filter((file) => {
    const text = readFileSync(file, "utf8").toLowerCase();
    return addresses.some((address) => text.includes(address));
  });
  expect({ known, giveaways }).toEqual({ known: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", giveaways: [] });
});
