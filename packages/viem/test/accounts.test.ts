// envio/viem/accounts against viem/accounts: what each signer returns or
// throws, for keys and hashes of every form.
import fc from "fast-check";
import * as viem from "viem";
import * as viemAccounts from "viem/accounts";
import * as envioAccounts from "envio/viem/accounts";
import * as vendoredAccounts from "envio/viem/vendor/js/accounts.js";
import { expect, test } from "vitest";
import { hexBytes, text } from "./arbitraries.ts";
import { errorValue } from "./differential.ts";

const runs = { numRuns: 300 };

type Outcome = { value: unknown } | { error: unknown };
const outcome = async (run: () => unknown): Promise<Outcome> => {
  try {
    return { value: await run() };
  } catch (e: any) {
    return { error: errorValue(e) };
  }
};
const describe = (args: unknown) =>
  JSON.stringify(args, (_, x) => (typeof x === "bigint" ? `${x}n` : x instanceof Uint8Array ? `Uint8Array(${Buffer.from(x).toString("hex")})` : x)).slice(0, 1000);

/** `run` with viem/accounts and with envio/viem/accounts: both must agree. */
const same = async (run: (accounts: typeof viemAccounts) => unknown, label: unknown) => {
  const expected = await outcome(() => run(viemAccounts));
  const actual = await outcome(() => run(envioAccounts as unknown as typeof viemAccounts));
  expect(actual, describe(label)).toEqual(expected);
};

const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const keyOf = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
// Keys of every form: valid ones, the curve's edges, wrong lengths, case and
// prefixes, non-strings.
const key = fc.oneof(
  { weight: 6, arbitrary: fc.bigInt({ min: 1n, max: order - 1n }).map(keyOf) },
  { weight: 1, arbitrary: fc.constantFrom(keyOf(0n), keyOf(1n), keyOf(order - 1n), keyOf(order), keyOf(order + 1n), keyOf(2n ** 256n - 1n)) },
  { weight: 1, arbitrary: fc.bigInt({ min: 1n, max: order - 1n }).map((n) => keyOf(n).toUpperCase()) },
  { weight: 1, arbitrary: fc.bigInt({ min: 1n, max: order - 1n }).map((n) => `ab${keyOf(n).slice(2)}`) },
  { weight: 1, arbitrary: fc.bigInt({ min: 1n, max: order - 1n }).map((n) => keyOf(n).slice(2)) },
  { weight: 1, arbitrary: hexBytes(0, 40) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(`0x${"zz".repeat(32)}`, viem.hexToBytes(keyOf(5n)), 5n, undefined, null) },
);
const hash = fc.oneof(
  { weight: 6, arbitrary: hexBytes(32, 32) },
  { weight: 1, arbitrary: hexBytes(32, 32).map((h) => h.toUpperCase()) },
  { weight: 1, arbitrary: hexBytes(0, 40) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(`0x${"zz".repeat(32)}`, viem.hexToBytes(keyOf(7n)), undefined) },
);
const to = fc.constantFrom<any>(undefined, "object", "hex", "bytes", "other");

test("sign, signMessage and privateKeyToAddress match viem's for keys and hashes of every form", async () => {
  await fc.assert(
    fc.asyncProperty(key, hash, to, text, async (privateKey: any, hash: any, to, message) => {
      await same((a) => a.sign({ hash, privateKey, to }), { privateKey, hash, to });
      await same((a) => a.signMessage({ message, privateKey }), { privateKey, message });
      await same((a) => a.privateKeyToAddress(privateKey), { privateKey });
    }),
    runs,
  );
});

const typedData = {
  domain: { name: "Ether Mail", version: "1", chainId: 1, verifyingContract: "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC" },
  types: {
    Person: [
      { name: "name", type: "string" },
      { name: "wallet", type: "address" },
    ],
    Mail: [
      { name: "from", type: "Person" },
      { name: "to", type: "Person" },
      { name: "contents", type: "string" },
    ],
  },
  primaryType: "Mail",
} as const;
const address = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => viem.getAddress(viem.bytesToHex(b)));

test("signTypedData, signAuthorization and signTransaction match viem's", async () => {
  const transaction = fc.oneof(
    fc.record({ type: fc.constant("legacy"), chainId: fc.constantFrom(1, 10, undefined), nonce: fc.nat(1000), gasPrice: fc.bigInt({ min: 0n, max: 10n ** 12n }) }),
    fc.record({ type: fc.constant("eip2930"), chainId: fc.constantFrom(1, 10), nonce: fc.nat(1000), gasPrice: fc.bigInt({ min: 0n, max: 10n ** 12n }), accessList: fc.constant([]) }),
    fc.record({ chainId: fc.constantFrom(1, 10), nonce: fc.nat(1000), maxFeePerGas: fc.bigInt({ min: 0n, max: 10n ** 12n }), maxPriorityFeePerGas: fc.bigInt({ min: 0n, max: 10n ** 9n }) }),
    fc.record({
      type: fc.constant("eip7702"),
      chainId: fc.constant(1),
      maxFeePerGas: fc.constant(10n),
      authorizationList: fc.constant([{ address: "0x1111111111111111111111111111111111111111", chainId: 1, nonce: 0, r: keyOf(1n), s: keyOf(2n), yParity: 0 }]),
    }),
  );
  await fc.assert(
    fc.asyncProperty(key, address, text, fc.nat(2 ** 31), fc.nat(1000), to, transaction, fc.bigInt({ min: 0n, max: 10n ** 20n }), async (privateKey: any, wallet, name, chainId, nonce, to, tx, value) => {
      const message = { from: { name, wallet }, to: { name: "Bob", wallet }, contents: name };
      await same((a) => a.signTypedData({ ...typedData, message, privateKey }), { privateKey, message });
      await same((a) => a.signAuthorization({ address: wallet, chainId, nonce, privateKey, to }), { privateKey, wallet, chainId, nonce, to });
      await same((a) => a.signAuthorization({ contractAddress: wallet, chainId, nonce, privateKey }), { privateKey, wallet, chainId, nonce });
      const transaction = { ...tx, to: wallet, value, gas: 21000n } as any;
      await same((a) => a.signTransaction({ privateKey, transaction }), { privateKey, transaction });
      // A transaction already signed (as parseTransaction returns it) is signed again without its signature.
      await same((a) => a.signTransaction({ privateKey, transaction: { ...transaction, r: keyOf(3n), s: keyOf(4n), yParity: 1 } }), { privateKey, transaction });
      await same((a) => a.signTransaction({ privateKey, transaction, serializer: (t: any, s: any) => JSON.stringify([t.nonce, s ?? null], (_, x) => (typeof x === "bigint" ? `${x}` : x)) as any }), { privateKey, transaction });
    }),
    { numRuns: 150 },
  );
});

// An account, what each of its methods returns, and its other fields.
const used = async (account: any) => {
  const { sign, signAuthorization, signMessage, signTransaction, signTypedData, getHdKey, nonceManager, ...fields } = account;
  const hash = viem.keccak256("0x1234");
  return {
    keys: Object.keys(account),
    fields,
    nonceManager: nonceManager === undefined ? undefined : "set",
    hdKey: getHdKey?.().publicKey,
    sign: await outcome(() => sign({ hash })),
    signMessage: await outcome(() => signMessage({ message: "hello" })),
    signTypedData: await outcome(() => signTypedData({ ...typedData, message: { from: { name: "a", wallet: account.address }, to: { name: "b", wallet: account.address }, contents: "c" } })),
    signAuthorization: await outcome(() => signAuthorization({ address: account.address, chainId: 1, nonce: 2 })),
    signTransaction: await outcome(() => signTransaction({ chainId: 1, to: account.address, value: 1n, maxFeePerGas: 2n, gas: 21000n })),
    signTransactionSerialized: await outcome(() => signTransaction({ chainId: 1, gasPrice: 1n }, { serializer: (t: any, s: any) => `${t.chainId}:${s?.r}` })),
  };
};

test("privateKeyToAccount, hdKeyToAccount and mnemonicToAccount make the accounts viem's make", async () => {
  await fc.assert(
    fc.asyncProperty(key, fc.boolean(), async (privateKey: any, withNonceManager) => {
      const options = withNonceManager ? { nonceManager: viemAccounts.nonceManager } : undefined;
      await same(async (a) => used(a.privateKeyToAccount(privateKey, options)), { privateKey });
    }),
    runs,
  );
  const seed = viem.hexToBytes(keyOf(12345n));
  for (const options of [undefined, { accountIndex: 2 }, { addressIndex: 3, changeIndex: 1 }, { path: "m/44'/60'/0'/0/7" }, { path: "m/0" }, { nonceManager: viemAccounts.nonceManager }] as any[])
    await same(async (a) => used(a.hdKeyToAccount(a.HDKey.fromMasterSeed(seed), options)), { options });
  const mnemonic = "test test test test test test test test test test test junk";
  for (const options of [undefined, { addressIndex: 1 }, { passphrase: "x", path: "m/44'/60'/0'/0/2" }] as any[])
    await same(async (a) => used(a.mnemonicToAccount(mnemonic, options)), { options });
  await same(async (a) => used(a.mnemonicToAccount("not a mnemonic")), {});
});

test("envio/viem/accounts replaces viem's signing functions and re-exports the rest", async () => {
  const names = ["sign", "signMessage", "signTypedData", "signAuthorization", "signTransaction", "privateKeyToAccount", "privateKeyToAddress", "hdKeyToAccount", "mnemonicToAccount", "setSignEntropy"];
  expect(names.filter((name) => (envioAccounts as any)[name] === (vendoredAccounts as any)[name])).toEqual([]);
  // The rest of viem/accounts is the vendored viem's.
  expect(Object.keys(envioAccounts).filter((name) => !names.includes(name) && (envioAccounts as any)[name] !== (vendoredAccounts as any)[name])).toEqual([]);
});

test("each replaced function keeps viem's name and arity", () => {
  const replaced = Object.keys(envioAccounts).filter((name) => (envioAccounts as any)[name] !== (vendoredAccounts as any)[name]);
  const shape = (m: any) => replaced.map((k) => ({ k, type: typeof m[k], name: m[k]?.name, length: m[k]?.length }));
  expect(shape(envioAccounts)).toEqual(shape(viemAccounts));
});
