import fc from "fast-check";
import * as viem from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { test } from "vitest";
import { sameAsync } from "./differential.ts";
import { addressish, bytes, hexBytes, hexish, text } from "./arbitraries.ts";

const runs = { numRuns: 400 };
const key = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => viem.bytesToHex(b)).filter((k) => {
  try {
    privateKeyToAccount(k);
    return true;
  } catch {
    return false;
  }
});

// A real signature, its parts in each form viem takes, and mangled ones.
const signed = fc.tuple(key, hexBytes(32, 32)).map(([k, hash]) => {
  const account = privateKeyToAccount(k);
  return { account, hash };
});

const signatureForms = (sig: `0x${string}`) => {
  const parsed = viem.parseSignature(sig);
  return fc.oneof(
    fc.constant<unknown>(sig),
    fc.constant(viem.hexToBytes(sig)),
    fc.constant(sig.toUpperCase().replace("0X", "0x")),
    fc.constant({ r: parsed.r, s: parsed.s, yParity: parsed.yParity }),
    fc.constant({ r: parsed.r, s: parsed.s, v: parsed.v }),
    fc.constant({ r: parsed.r, s: parsed.s, v: BigInt(parsed.yParity!) + 37n }),
    fc.constant({ r: parsed.r, s: parsed.s, v: Number(parsed.yParity) + 37 }),
    fc.constant({ r: parsed.r, s: parsed.s, yParity: 2 }),
    fc.constant({ r: parsed.r.slice(0, 40), s: parsed.s }),
    fc.constant({ r: "0x", s: parsed.s, yParity: 0 }),
    fc.constant({ r: BigInt(parsed.r), s: parsed.s, yParity: 0 }),
    fc.tuple(fc.nat(131), fc.constantFrom(..."0123456789abcdefg")).map(([i, c]) => sig.slice(0, 2 + (i % 130)) + c + sig.slice(3 + (i % 130))),
    fc.integer({ min: 0, max: 40 }).map((v) => sig.slice(0, 130) + v.toString(16).padStart(2, "0")),
    fc.constant(sig.slice(0, 131)),
    fc.constant(sig + "00"),
    fc.constant(null),
  );
};

test("recoverAddress and recoverPublicKey match viem", async () => {
  await fc.assert(
    fc.asyncProperty(
      signed.chain(({ account, hash }) =>
        fc.constant(null).chain(() => fc.constant(account)).map(() => ({ account, hash })),
      ),
      async ({ account, hash }) => {
        const sig = await account.sign({ hash });
        const forms = fc.sample(signatureForms(sig), 16);
        for (const signature of forms) {
          for (const h of [hash, viem.hexToBytes(hash), hash.slice(0, 65), hash.toUpperCase().replace("0X", "0x")]) {
            await sameAsync("recoverAddress", { hash: h, signature });
            await sameAsync("recoverPublicKey", { hash: h, signature });
          }
        }
      },
    ),
    // Each run compares 128 recoveries, nearly all the time viem's own
    // secp256k1 in JS: 400 runs took 60 s on Node 24, the test timeout.
    { numRuns: 100 },
  );
});

test("recovery matches viem for any r, s, recovery bit and hash", async () => {
  const curveOrder = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const word = fc.oneof(fc.bigInt({ min: 0n, max: 2n ** 256n - 1n }), fc.constantFrom(0n, 1n, 7n, curveOrder - 1n, curveOrder, 2n ** 256n - 1n));
  const parity = fc.constantFrom<unknown>(0, 1, 27, 28, 2, "x", undefined, 0n);
  const hash = fc.oneof(hexBytes(0, 70), hexish, bytes, fc.constantFrom<unknown>(0, 1n, "abc", "0x123"));
  await fc.assert(
    fc.asyncProperty(word, word, parity, hash, async (r, s, yParity, h) => {
      const signature = { r: viem.numberToHex(r), s: viem.numberToHex(s), yParity };
      await sameAsync("recoverAddress", { hash: h, signature });
      await sameAsync("recoverPublicKey", { hash: h, signature });
      const compact = `0x${r.toString(16).padStart(64, "0")}${s.toString(16).padStart(64, "0")}1b`;
      await sameAsync("recoverAddress", { hash: h, signature: compact });
    }),
    { numRuns: 400 },
  );
});

test("recoverAddress matches viem on random signatures", async () => {
  await fc.assert(
    fc.asyncProperty(hexBytes(32, 32), fc.oneof(hexBytes(65, 65), hexish, bytes), async (hash, signature) => {
      await sameAsync("recoverAddress", { hash, signature });
    }),
    { numRuns: 1000 },
  );
});

test("message signatures match viem", async () => {
  await fc.assert(
    fc.asyncProperty(key, text, addressish, async (k, message, other) => {
      const account = privateKeyToAccount(k);
      const signature = await account.signMessage({ message });
      await sameAsync("recoverMessageAddress", { message, signature });
      await sameAsync("verifyMessage", { address: account.address, message, signature });
      await sameAsync("verifyMessage", { address: other, message, signature });
      await sameAsync("verifyMessage", { address: account.address.toLowerCase(), message: { raw: viem.stringToHex(message) }, signature });
      const hash = viem.hashMessage(message);
      await sameAsync("verifyHash", { address: account.address, hash, signature });
    }),
    runs,
  );
});
