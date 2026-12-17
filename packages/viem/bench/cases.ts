// The benchmark cases: one per exported function and input shape that
// indexers call on a hot path.
import * as viem from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { many, randomHex, nextU32 } from "./inputs.ts";

export type Case = {
  name: string;
  fn: string;
  /** The viem subpath `fn` is exported from, when not viem's root: `accounts` is `viem/accounts` against `envio/viem/accounts`. */
  module?: "accounts";
  async?: boolean;
  /** Every input is invalid: the case times the call to the error it throws, the same error as viem's. */
  throws?: boolean;
  inputs: unknown[][];
};

const addresses = many(() => randomHex(20));
const words = many(() => randomHex(32));
const bigints = words.map((w) => BigInt(w));
const hot = <T>(xs: T[]) => xs.slice(0, 1024);
const lowerToMixed = addresses.map((a) => viem.checksumAddress(a));

const erc20 = viem.parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]);
const transferTopic = viem.toEventSelector("Transfer(address,address,uint256)");
const transferLogs = addresses.map((a, i) => ({
  abi: erc20,
  topics: [transferTopic, viem.pad(a), viem.pad(addresses[(i + 1) % addresses.length])],
  data: words[i],
}));
// Logs as eth_getLogs returns them, 100 per call.
const eventLogBatches = many(
  (batch) =>
    Array.from({ length: 100 }, (_, i) => {
      const { topics, data } = transferLogs[(batch * 100 + i) % transferLogs.length];
      return { address: addresses[i], blockHash: words[i], blockNumber: "0x10", data, logIndex: `0x${i.toString(16)}`, transactionHash: words[i + 1], transactionIndex: "0x0", removed: false, topics };
    }),
  256,
);
const swapAbi = viem.parseAbi([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);
const swapLogs = many((i) => ({
  abi: swapAbi,
  topics: viem.encodeEventTopics({ abi: swapAbi, eventName: "Swap", args: { sender: addresses[i], recipient: addresses[(i + 7) % addresses.length] } }),
  data: viem.encodeAbiParameters(
    viem.parseAbiParameters("int256, int256, uint160, uint128, int24"),
    [bigints[i] >> 130n, -(bigints[(i + 1) % bigints.length] >> 130n), bigints[i] >> 96n, bigints[i] >> 128n, (nextU32() % 1_000_000) - 500_000],
  ),
}), 4096);
const mixedParams = viem.parseAbiParameters("address a, uint256 b, int24 c, bytes d, (uint160 x, string y)[] e");
const mixedValues = many((i) => [addresses[i], bigints[i], (nextU32() % 1000) - 500, words[i], [{ x: 3n, y: "hello" }, { x: BigInt(i), y: "world!" }]] as const, 4096);
const mixedData = mixedValues.map((v) => viem.encodeAbiParameters(mixedParams, v as any));
const uintArrayParams = viem.parseAbiParameters("uint256[]");
const uintArrays = many((i) => [bigints.slice(i, i + 32)] as const, 1024);
const uintArrayData = uintArrays.map((v) => viem.encodeAbiParameters(uintArrayParams, v as any));
const transferCalldata = addresses.map((a, i) => viem.encodeFunctionData({ abi: erc20, functionName: "transfer", args: [a, bigints[i]] }));

const account = privateKeyToAccount(randomHex(32));
// Random words are valid secp256k1 keys but for about 1 in 2^128.
const privateKeys = many(() => randomHex(32), 1024);
const messageHashes = many((i) => viem.hashMessage(`message ${i}`), 256);
const signatures = await Promise.all(messageHashes.map((hash) => account.sign({ hash })));
const messageSignatures = await Promise.all(many((i) => account.signMessage({ message: `message ${i}` }), 256));
const typedData = (i: number) => ({
  domain: { name: "Ether Mail", version: "1", chainId: 1, verifyingContract: addresses[i] },
  types: {
    Person: [{ name: "name", type: "string" }, { name: "wallet", type: "address" }],
    Mail: [{ name: "from", type: "Person" }, { name: "to", type: "Person" }, { name: "contents", type: "string" }],
  },
  primaryType: "Mail" as const,
  message: { from: { name: "Cow", wallet: lowerToMixed[i] }, to: { name: "Bob", wallet: lowerToMixed[(i + 1) % addresses.length] }, contents: `Hello ${i}` },
});

export const cases: Case[] = [
  { name: "keccak256 32-byte hex", fn: "keccak256", inputs: words.map((w) => [w]) },
  { name: "keccak256 32-byte hex to bytes", fn: "keccak256", inputs: words.map((w) => [w, "bytes"]) },
  { name: "keccak256 Uint8Array", fn: "keccak256", inputs: hot(words).map((w) => [viem.hexToBytes(w)]) },
  { name: "sha256 32-byte hex", fn: "sha256", inputs: words.map((w) => [w]) },
  { name: "ripemd160 32-byte hex", fn: "ripemd160", inputs: words.map((w) => [w]) },
  { name: "getAddress lowercase", fn: "getAddress", inputs: addresses.map((a) => [a]) },
  { name: "getAddress lowercase (hot 1024)", fn: "getAddress", inputs: hot(addresses).map((a) => [a]) },
  { name: "checksumAddress", fn: "checksumAddress", inputs: addresses.map((a) => [a]) },
  { name: "isAddress checksummed", fn: "isAddress", inputs: lowerToMixed.map((a) => [a]) },
  { name: "isAddress lowercase", fn: "isAddress", inputs: addresses.map((a) => [a]) },
  { name: "getContractAddress CREATE", fn: "getContractAddress", inputs: addresses.map((a, i) => [{ from: a, nonce: BigInt(i) }]) },
  { name: "getContractAddress CREATE2", fn: "getContractAddress", inputs: addresses.map((a, i) => [{ from: a, salt: words[i], bytecodeHash: words[(i + 1) % words.length], opcode: "CREATE2" }]) },
  { name: "labelhash", fn: "labelhash", inputs: many((i) => [`label${i}`]) },
  { name: "namehash", fn: "namehash", inputs: many((i) => [`name${i}.envio.eth`]) },
  { name: "hashMessage string", fn: "hashMessage", inputs: many((i) => [`hello world ${i}`]) },
  { name: "toEventSelector signature", fn: "toEventSelector", inputs: many((i) => [`Event${i}(address indexed from, uint256 value)`]) },
  { name: "toFunctionSelector signature", fn: "toFunctionSelector", inputs: many((i) => [`function f${i}(address to, uint256 amount)`]) },
  { name: "decodeEventLog Transfer", fn: "decodeEventLog", inputs: transferLogs.map((l) => [l]) },
  { name: "parseEventLogs 100 Transfer logs", fn: "parseEventLogs", inputs: eventLogBatches.map((logs) => [{ abi: erc20, logs }]) },
  { name: "decodeEventLog UniswapV3 Swap", fn: "decodeEventLog", inputs: swapLogs.map((l) => [l]) },
  { name: "decodeAbiParameters mixed", fn: "decodeAbiParameters", inputs: mixedData.map((d) => [mixedParams, d]) },
  { name: "decodeAbiParameters uint256[32]", fn: "decodeAbiParameters", inputs: uintArrayData.map((d) => [uintArrayParams, d]) },
  { name: "encodeAbiParameters mixed", fn: "encodeAbiParameters", inputs: mixedValues.map((v) => [mixedParams, v]) },
  { name: "encodeAbiParameters uint256[32]", fn: "encodeAbiParameters", inputs: uintArrays.map((v) => [uintArrayParams, v]) },
  { name: "decodeFunctionData transfer", fn: "decodeFunctionData", inputs: transferCalldata.map((data) => [{ abi: erc20, data }]) },
  { name: "encodeFunctionData transfer", fn: "encodeFunctionData", inputs: addresses.map((a, i) => [{ abi: erc20, functionName: "transfer", args: [a, bigints[i]] }]) },
  { name: "decodeFunctionResult balanceOf", fn: "decodeFunctionResult", inputs: words.map((data) => [{ abi: erc20, functionName: "balanceOf", data }]) },
  { name: "encodeEventTopics Transfer", fn: "encodeEventTopics", inputs: addresses.map((a) => [{ abi: erc20, eventName: "Transfer", args: { from: a } }]) },
  { name: "encodePacked address,uint256", fn: "encodePacked", inputs: addresses.map((a, i) => [["address", "uint256"], [a, bigints[i]]]) },
  { name: "hashTypedData Mail", fn: "hashTypedData", inputs: many((i) => [typedData(i)], 4096) },
  { name: "recoverAddress", fn: "recoverAddress", async: true, inputs: messageHashes.map((hash, i) => [{ hash, signature: signatures[i] }]) },
  { name: "recoverMessageAddress", fn: "recoverMessageAddress", async: true, inputs: messageSignatures.map((signature, i) => [{ message: `message ${i}`, signature }]) },
  { name: "verifyMessage", fn: "verifyMessage", async: true, inputs: messageSignatures.map((signature, i) => [{ address: account.address, message: `message ${i}`, signature }]) },
  { name: "formatUnits 18", fn: "formatUnits", inputs: bigints.map((b) => [b >> 100n, 18]) },
  { name: "formatEther", fn: "formatEther", inputs: bigints.map((b) => [b >> 100n]) },
  { name: "parseUnits 18", fn: "parseUnits", inputs: bigints.map((b) => [viem.formatUnits(b >> 100n, 18), 18]) },
  { name: "hexToBigInt", fn: "hexToBigInt", inputs: words.map((w) => [w]) },
  { name: "hexToNumber", fn: "hexToNumber", inputs: words.map((w) => [w.slice(0, 12)]) },
  { name: "toHex bigint", fn: "toHex", inputs: bigints.map((b) => [b]) },
  { name: "hexToString", fn: "hexToString", inputs: many((i) => [viem.stringToHex(`hello world ${i}`)]) },
  { name: "toRlp", fn: "toRlp", inputs: addresses.map((a, i) => [[a, words[i], "0x01"]]) },
  { name: "sign", fn: "sign", module: "accounts", async: true, inputs: privateKeys.map((privateKey, i) => [{ hash: words[i], privateKey }]) },
  { name: "signMessage", fn: "signMessage", module: "accounts", async: true, inputs: privateKeys.map((privateKey, i) => [{ message: `message ${i}`, privateKey }]) },
  {
    name: "signTransaction eip1559",
    fn: "signTransaction",
    module: "accounts",
    async: true,
    inputs: privateKeys.map((privateKey, i) => [
      { privateKey, transaction: { chainId: 1, nonce: i, to: addresses[i], value: bigints[i] >> 192n, gas: 21000n, maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 10n ** 9n } },
    ]),
  },
  { name: "privateKeyToAccount", fn: "privateKeyToAccount", module: "accounts", inputs: privateKeys.map((privateKey) => [privateKey]) },
  { name: "privateKeyToAddress", fn: "privateKeyToAddress", module: "accounts", inputs: privateKeys.map((privateKey) => [privateKey]) },
  // The error path: inputs an indexer meets in practice, each thrown as viem's error.
  { name: "error: getAddress not hex", fn: "getAddress", throws: true, inputs: addresses.map((a) => [`${a.slice(0, 41)}z`]) },
  { name: "error: decodeEventLog unknown event", fn: "decodeEventLog", throws: true, inputs: transferLogs.map((l, i) => [{ ...l, topics: [words[i], ...l.topics.slice(1)] }]) },
  { name: "error: decodeEventLog ERC-721 Transfer with the ERC-20 ABI", fn: "decodeEventLog", throws: true, inputs: transferLogs.map((l, i) => [{ ...l, topics: [...l.topics, words[i]], data: "0x" }]) },
  { name: "error: decodeEventLog data too short", fn: "decodeEventLog", throws: true, inputs: transferLogs.map((l) => [{ ...l, data: l.data.slice(0, 40) }]) },
  { name: "error: decodeFunctionResult empty data", fn: "decodeFunctionResult", throws: true, inputs: [[{ abi: erc20, functionName: "balanceOf", data: "0x" }]] },
  { name: "error: decodeAbiParameters empty data", fn: "decodeAbiParameters", throws: true, inputs: [[mixedParams, "0x"]] },
  { name: "error: decodeFunctionData unknown selector", fn: "decodeFunctionData", throws: true, inputs: transferCalldata.map((data, i) => [{ abi: erc20, data: `${words[i].slice(0, 10)}${data.slice(10)}` }]) },
  { name: "error: encodeAbiParameters uint8 out of range", fn: "encodeAbiParameters", throws: true, inputs: bigints.map((b) => [viem.parseAbiParameters("uint8"), [256n + (b >> 200n)]]) },
  { name: "error: encodeFunctionData bad address", fn: "encodeFunctionData", throws: true, inputs: addresses.map((a, i) => [{ abi: erc20, functionName: "transfer", args: [a.slice(0, 40), bigints[i]] }]) },
];
