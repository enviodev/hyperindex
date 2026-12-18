// envio/viem/accounts: viem/accounts, its private key accounts signing with
// libsecp256k1 (see packages/viem). Each function here ports viem's
// (accounts/): the addon signs and derives keys, and noble, which viem signs
// with, takes the inputs the addon declines, so it returns and throws what
// viem does.
import * as viemAccounts from "./vendor/js/accounts.js";
import { bytesToHex, hexToBytes, isHex, numberToHex } from "./vendor/js/index.js";
import { hashAuthorization } from "./vendor/js/utils.js";
import { secp256k1 } from "./vendor/js/internal/secp256k1.js";
import { mnemonicToSeedSync } from "./vendor/js/internal/bip39.js";
import { hashMessage, hashTypedData, keccak256, serializeSignature, serializeTransaction, toHex } from "./index.js";
import { native } from "./native.js";

export * from "./vendor/js/accounts.js";

// What setSignEntropy set: noble then mixes it into each nonce, which the
// addon does not.
let extraEntropy = false;

// viem's (accounts/utils/sign.ts).
export function setSignEntropy(entropy) {
  if (!entropy) throw new Error("must be a `true` or a hex value.");
  extraEntropy = entropy;
}

// viem's (accounts/utils/sign.ts).
export async function sign({ hash, privateKey, to = "object" }) {
  const signed =
    extraEntropy === false && typeof hash === "string" && typeof privateKey === "string"
      ? native.sign(hash.slice(2), privateKey.slice(2))
      : undefined;
  if (signed === undefined) return nobleSign({ hash, privateKey, to });
  const r = `0x${signed.slice(0, 64)}`;
  const s = `0x${signed.slice(64, 128)}`;
  const yParity = signed.charCodeAt(128) - 48;
  if (to === "hex") return `${r}${signed.slice(64, 128)}${yParity === 0 ? "1b" : "1c"}`;
  const signature = { r, s, v: yParity ? 28n : 27n, yParity };
  if (to === "bytes") return serializeSignature({ ...signature, to });
  return signature;
}

// viem's sign, with noble.
const nobleSign = ({ hash, privateKey, to }) => {
  const { r, s, recovery } = secp256k1.sign(hash.slice(2), privateKey.slice(2), {
    lowS: true,
    extraEntropy: isHex(extraEntropy, { strict: false }) ? hexToBytes(extraEntropy) : extraEntropy,
  });
  const signature = { r: numberToHex(r, { size: 32 }), s: numberToHex(s, { size: 32 }), v: recovery ? 28n : 27n, yParity: recovery };
  if (to === "bytes" || to === "hex") return serializeSignature({ ...signature, to });
  return signature;
};

// The uncompressed public key of `privateKey` and its address, as viem
// derives them.
const keysOf = (privateKey) => {
  const keys = typeof privateKey === "string" ? native.publicKey(privateKey.slice(2)) : undefined;
  if (keys !== undefined) return { publicKey: keys.slice(0, 132), address: keys.slice(132) };
  const publicKey = bytesToHex(secp256k1.getPublicKey(privateKey.slice(2), false));
  return { publicKey, address: viemAccounts.publicKeyToAddress(publicKey) };
};

// viem's (accounts/utils/signMessage.ts).
export async function signMessage({ message, privateKey }) {
  return await sign({ hash: hashMessage(message), privateKey, to: "hex" });
}

// viem's (accounts/utils/signTypedData.ts).
export async function signTypedData(parameters) {
  const { privateKey, ...typedData } = parameters;
  return await sign({ hash: hashTypedData(typedData), privateKey, to: "hex" });
}

// viem's (accounts/utils/signAuthorization.ts).
export async function signAuthorization(parameters) {
  const { chainId, nonce, privateKey, to = "object" } = parameters;
  const address = parameters.contractAddress ?? parameters.address;
  const signature = await sign({ hash: hashAuthorization({ address, chainId, nonce }), privateKey, to });
  if (to === "object") return { address, chainId, nonce, ...signature };
  return signature;
}

// viem's (accounts/utils/signTransaction.ts).
export async function signTransaction(parameters) {
  const { privateKey, transaction, serializer = serializeTransaction } = parameters;
  const signableTransaction = (() => {
    // Sign the unsigned payload, without a signature set on the transaction
    // (e.g. one returned by `parseTransaction`).
    const unsigned = { ...transaction, r: undefined, s: undefined, v: undefined, yParity: undefined };
    // An EIP-4844 transaction is signed without its sidecars; the type is
    // inferred from `blobs` or `sidecars` when it is omitted.
    if (transaction.type === "eip4844" || typeof transaction.blobs !== "undefined" || typeof transaction.sidecars !== "undefined")
      return { ...unsigned, sidecars: false };
    return unsigned;
  })();
  const signature = await sign({ hash: keccak256(await serializer(signableTransaction)), privateKey });
  return await serializer(transaction, signature);
}

// viem's (accounts/utils/privateKeyToAddress.ts).
export function privateKeyToAddress(privateKey) {
  return keysOf(privateKey).address;
}

// viem's (accounts/privateKeyToAccount.ts).
export function privateKeyToAccount(privateKey, options = {}) {
  const { nonceManager } = options;
  const { publicKey, address } = keysOf(privateKey);
  const account = viemAccounts.toAccount({
    address,
    nonceManager,
    async sign({ hash }) {
      return sign({ hash, privateKey, to: "hex" });
    },
    async signAuthorization(authorization) {
      return signAuthorization({ ...authorization, privateKey });
    },
    async signMessage({ message }) {
      return signMessage({ message, privateKey });
    },
    async signTransaction(transaction, { serializer } = {}) {
      return signTransaction({ privateKey, transaction, serializer });
    },
    async signTypedData(typedData) {
      return signTypedData({ ...typedData, privateKey });
    },
  });
  return { ...account, publicKey, source: "privateKey" };
}

// viem's (accounts/hdKeyToAccount.ts).
export function hdKeyToAccount(hdKey_, { accountIndex = 0, addressIndex = 0, changeIndex = 0, path, ...options } = {}) {
  const hdKey = hdKey_.derive(path || `m/44'/60'/${accountIndex}'/${changeIndex}/${addressIndex}`);
  const account = privateKeyToAccount(toHex(hdKey.privateKey), options);
  return { ...account, getHdKey: () => hdKey, source: "hd" };
}

// viem's (accounts/mnemonicToAccount.ts).
export function mnemonicToAccount(mnemonic, { passphrase, ...hdKeyOpts } = {}) {
  const seed = mnemonicToSeedSync(mnemonic, passphrase);
  return hdKeyToAccount(viemAccounts.HDKey.fromMasterSeed(seed), hdKeyOpts);
}
