import fc from "fast-check";
import * as viem from "viem";
import { test } from "vitest";
import { formatAbiItem } from "viem/utils";
import { same } from "./differential.ts";
import { encoded, mutate, params } from "./abiArbitraries.ts";
import { hexish } from "./arbitraries.ts";

const runs = { numRuns: 3000 };

test("decodeAbiParameters matches viem on encodings and their mutations", () => {
  fc.assert(
    fc.property(encoded.chain(({ params, data }) => mutate(data).map((d) => ({ params, data: d }))), ({ params, data }) => {
      same("decodeAbiParameters", params, data);
      same("decodeAbiParameters", params, viem.hexToBytes(data as `0x${string}`));
    }),
    runs,
  );
});

test("decodeAbiParameters matches viem on arbitrary data", () => {
  fc.assert(fc.property(params, hexish, (ps, data) => same("decodeAbiParameters", ps, data)), runs);
});

test("decodeAbiParameters matches viem on malformed parameters", () => {
  const weird = fc.constantFrom<any>(
    [{ type: "tuple" }],
    [{ type: "tuple", components: [] }],
    [{ type: "uint256[0]" }],
    [{ type: "bytes0" }],
    [{ type: "bytes33" }],
    [{ type: "uint7" }],
    [{ type: "uint0256" }],
    [{ type: "foo" }],
    [{ type: 5 }],
    [{}],
    [null],
    [{ type: "tuple", components: [{ type: "uint256", name: "__proto__" }] }],
    [{ type: "tuple", components: [{ type: "uint256", name: "a" }, { type: "bool", name: "a" }] }],
    [{ type: "tuple", components: [{ type: "uint256", name: 7 }] }],
  );
  fc.assert(fc.property(weird, hexish, (ps, data) => same("decodeAbiParameters", ps, data)), runs);
});

const erc20 = [
  { type: "event", name: "Anon", anonymous: true, inputs: [{ type: "address", name: "a", indexed: true }, { type: "uint256", name: "b" }] },
  ...viem.parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event Named(string indexed label, bytes32 indexed id, int8 indexed small, (uint8 a, string b) data, uint256[] values)",
  "event Unnamed(address indexed, uint256, bool indexed)",
  "event Empty()",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function pair() view returns (uint112 reserve0, uint112 reserve1, uint32 ts)",
  "function noArgs() view",
  "function many((address a, uint256[] b)[] xs, string s) returns (bytes)",
  "function balanceOf(address owner, uint256 id) view returns (uint256)",
  ]),
] as const;

test("decodeEventLog matches viem", () => {
  const events = erc20.filter((x) => x.type === "event");
  const log = fc.constantFrom(...events).chain((event) =>
    fc.tuple(...event.inputs.map((input) => fc.oneof(
      // topics as viem encodes them, or as raw words
      fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => viem.bytesToHex(b)),
      fc.uint8Array({ minLength: 0, maxLength: 33 }).map((b) => viem.bytesToHex(b)),
    ))).chain((words) => encoded.map(({ data }) => {
      let selector: string | undefined;
      try {
        selector = viem.toEventSelector(formatAbiItem(event));
      } catch {}
      const indexed = event.inputs.map((x, i) => [x, i] as const).filter(([x]) => (x as any).indexed);
      return { topics: [selector, ...indexed.map(([, i]) => words[i])], data };
    })),
  );
  fc.assert(
    fc.property(log, fc.constantFrom(undefined, true, false), fc.constantFrom(undefined, "Transfer", "Anon"), (l, strict, eventName) =>
      same("decodeEventLog", { abi: erc20, ...l, strict, eventName }),
    ),
    runs,
  );
});

test("decodeEventLog matches viem on real encodings", () => {
  const logs = fc.tuple(
    fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => viem.bytesToHex(b)),
    fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => viem.bytesToHex(b)),
    fc.bigInt({ min: 0n, max: 2n ** 256n - 1n }),
  ).map(([from, to, value]) => ({
    topics: viem.encodeEventTopics({ abi: erc20, eventName: "Transfer", args: { from, to } }),
    data: viem.encodeAbiParameters([{ type: "uint256" }], [value]),
  }));
  fc.assert(fc.property(logs.chain((l) => mutate(l.data).map((data) => ({ ...l, data }))), (l) => same("decodeEventLog", { abi: erc20, ...l })), runs);
});

test("decodeEventLog matches viem on data made only of integers, and on repeated or special arg names", () => {
  const abi = viem.parseAbi([
    "event Swap(address indexed sender, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
    "event Small(uint8 a, int8 b, uint48 c, int48 d, uint56 e, int56 f)",
    "event Unnamed(uint256 indexed, int16, uint256)",
    // Only uint words of more than 48 bits: decoded without the addon.
    "event Uints(uint256 indexed t, uint256 a, uint64 b, uint256 c)",
    "event Uint(uint256 indexed t, uint256 a)",
  ]).concat([
    { type: "event", name: "Keys", inputs: [{ type: "uint256", name: "a", indexed: true }, { type: "int8", name: "__proto__" }, { type: "uint256", name: "a" }] },
  ] as any);
  const word = fc.oneof(
    fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => viem.bytesToHex(b).slice(2)),
    fc.bigInt({ min: 0n, max: 2n ** 64n }).map((n) => n.toString(16).padStart(64, "0")),
    fc.bigInt({ min: 1n, max: 2n ** 64n }).map((n) => (2n ** 256n - n).toString(16)),
  );
  const log = fc.tuple(fc.constantFrom(...abi), fc.array(word, { minLength: 0, maxLength: 7 }), word).chain(([event, words, topic]) =>
    fc.oneof(
      mutate(`0x${words.join("")}`),
      fc.constantFrom(
        `0x${words.join("")}0`,
        `0x${words.join("")} `,
        ` 0x${words.join("")}`,
        `0x${words.join("").replace(/.$/, "g")}`,
        // A word ending in whitespace, which BigInt alone would ignore.
        `0x${words.join("").replace(/^(.{63})./, "$1 ")}`,
        `0x${words.join("").replace(/^(.{64})./, " ")}`,
      ),
    ).chain((data) =>
      fc.constantFrom(`0x${topic}`, `0x${topic.slice(1)} `, `0x ${topic.slice(1)}`, `0X${topic}`).map((indexed) => ({
        topics: [viem.toEventSelector(formatAbiItem(event)), indexed],
        data,
      })),
    ),
  );
  fc.assert(fc.property(log, fc.constantFrom(undefined, true, false), (l, strict) => same("decodeEventLog", { abi, ...l, strict })), runs);
});

test("parseEventLogs matches viem", () => {
  // Without the anonymous event: every log has at most one candidate event.
  const plain = erc20.filter((x) => !("anonymous" in x));
  const events = plain.filter((x) => x.type === "event") as any[];
  const word = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => viem.bytesToHex(b));
  // Calls checksum their logs' addresses eight at a time: some repeat, some don't.
  const address = fc.oneof(
    fc.constantFrom("0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"),
    fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => viem.bytesToHex(b)),
  );
  // A topic no address decodes from, uppercase digits, or none.
  const oddWord = fc.constantFrom(`0x${"zz".repeat(32)}`, "0x1234", `0x${"AB".repeat(32)}`, `0X${"ab".repeat(32)}`, "", `0x${"ab".repeat(33)}`);
  const real = fc.tuple(address, address, fc.bigInt({ min: 0n, max: 2n ** 256n - 1n })).map(([from, to, value]) => ({
    topics: viem.encodeEventTopics({ abi: plain, eventName: "Transfer", args: { from, to } }) as string[],
    data: viem.encodeAbiParameters([{ type: "uint256" }], [value]) as string,
  }));
  const named = fc.tuple(fc.constantFrom("a", "b"), fc.bigInt({ min: 0n, max: 3n })).map(([label, value]) => ({
    topics: viem.encodeEventTopics({ abi: plain, eventName: "Named", args: { label, id: `0x${"00".repeat(32)}`, small: 1 } }) as string[],
    data: viem.encodeAbiParameters([{ type: "tuple", components: [{ type: "uint8" }, { type: "string" }] }, { type: "uint256[]" }], [[1, "x"], [value]]) as string,
  }));
  const random = fc.tuple(fc.constantFrom(...events), fc.array(fc.oneof({ weight: 4, arbitrary: word }, { weight: 1, arbitrary: oddWord }), { maxLength: 4 }), encoded).map(([event, words, { data }]) => ({
    topics: [viem.toEventSelector(formatAbiItem(event)), ...words],
    data,
  }));
  const junk = fc.tuple(fc.array(word, { maxLength: 4 }), fc.constantFrom("0x", undefined, "0x1234")).map(([topics, data]) => ({ topics, data }));
  const log = fc.tuple(fc.oneof(real, named, random, junk), fc.boolean(), fc.nat(5)).map(([l, rpc, i]) => ({
    address: "0x3333333333333333333333333333333333333333",
    blockHash: `0x${"44".repeat(32)}`,
    blockNumber: rpc ? "0x10" : 16n,
    logIndex: rpc ? `0x${i.toString(16)}` : i,
    transactionHash: `0x${"55".repeat(32)}`,
    transactionIndex: rpc ? "0x1" : 1,
    removed: false,
    ...l,
  }));
  const args = fc.constantFrom(
    undefined,
    { from: "0x1111111111111111111111111111111111111111" },
    { from: ["0x2222222222222222222222222222222222222222", "0x1111111111111111111111111111111111111111"], to: null },
    { label: "a" },
    { value: 1n },
    { missing: 1 },
    [null, "0x2222222222222222222222222222222222222222"],
  );
  const eventName = fc.constantFrom(undefined, "Transfer", ["Named", "Approval"], "Anon");
  fc.assert(
    fc.property(fc.array(log, { maxLength: 24 }), fc.constantFrom(plain, erc20), args, eventName, fc.constantFrom(undefined, true, false), (logs, abi, args, eventName, strict) =>
      same("parseEventLogs", { abi, logs, args, eventName, strict }),
    ),
    runs,
  );
});

test("decodeFunctionData and decodeFunctionResult match viem", () => {
  const functions = erc20.filter((x) => x.type === "function");
  const selectors = functions.map((f) => viem.toFunctionSelector(formatAbiItem(f)));
  const call = fc.tuple(fc.constantFrom(...selectors, "0xdeadbeef", "0x", "0x12"), encoded).chain(([selector, { data }]) =>
    mutate(data).map((d) => selector + d.slice(2)),
  );
  fc.assert(fc.property(call, (data) => same("decodeFunctionData", { abi: erc20, data })), runs);
  const names = fc.constantFrom(undefined, "transfer", "balanceOf", "pair", "noArgs", "many", "missing", "Transfer", "0x70a08231");
  fc.assert(
    fc.property(names, encoded.chain(({ data }) => mutate(data)), (functionName, data) =>
      same("decodeFunctionResult", { abi: erc20, functionName, data }),
    ),
    runs,
  );
});

test("the errors envio/viem throws itself are viem's, field for field", () => {
  const plain = viem.parseAbi([
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event Swap(address indexed sender, int256 amount0, int256 amount1)",
    "function balanceOf(address owner) view returns (uint256)",
    "function transfer(address to, uint256 amount) returns (bool)",
  ]);
  const transfer = viem.toEventSelector("Transfer(address,address,uint256)");
  const swap = viem.toEventSelector("Swap(address,int256,int256)");
  const word = `0x${"00".repeat(12)}${"ab".repeat(20)}`;
  for (const [topics, data] of [
    // A selector the ABI lacks.
    [[`0x${"12".repeat(32)}`, word, word], word],
    // An ERC-721 Transfer, its token id indexed, read with the ERC-20 ABI.
    [[transfer, word, word, word], "0x"],
    [[transfer, word, word], undefined],
    [[transfer, word, word], `0x${"01".repeat(31)}`],
    [[transfer, word, word], "0x123"],
    [[swap, word], `0x${"01".repeat(40)}`],
  ] as const)
    same("decodeEventLog", { abi: plain, topics, data });
  for (const data of ["0x", "0x00", `0x${"ff".repeat(31)}`, "0x1", `0x${"ff".repeat(31)}f`])
    same("decodeFunctionResult", { abi: plain, functionName: "balanceOf", data });
  for (const data of ["0x", "0x00", `0x${"ff".repeat(31)}`])
    same("decodeAbiParameters", viem.parseAbiParameters("uint256 a, string b"), data);
  for (const data of ["0x12345678", `0x12345678${"00".repeat(64)}`, "0xA9059CBB"]) same("decodeFunctionData", { abi: plain, data });
  const encodeParams = viem.parseAbiParameters("address a, bool b, uint8 c, int16 d, uint256[2] e, (bool x, address[] y) f");
  const valid = [`0x${"ab".repeat(20)}`, true, 1, -2n, [1n, 2n], { x: false, y: [] }] as const;
  const withValue = (i: number, value: unknown) => valid.map((v, j) => (j === i ? value : v));
  for (const values of [
    valid.slice(1),
    withValue(0, "0x1234"),
    withValue(0, `0x${"aB".repeat(20)}`),
    withValue(1, "true"),
    withValue(1, null),
    withValue(1, undefined),
    withValue(1, 1),
    withValue(2, 256),
    withValue(2, -1n),
    withValue(3, 32768n),
    withValue(3, -32769),
    withValue(4, [1n]),
    withValue(4, "12"),
    withValue(5, { x: "no", y: [] }),
    withValue(5, { x: true, y: ["0x12"] }),
    withValue(5, { x: true, y: "0x12" }),
    // The first invalid value decides, as in viem.
    [valid[0], "yes", 999, -2n, [1n], { x: false, y: [] }],
  ]) {
    same("encodeAbiParameters", encodeParams, values);
    same("encodeFunctionData", { abi: [{ type: "function", name: "f", inputs: encodeParams, outputs: [], stateMutability: "view" }], functionName: "f", args: values });
  }
  for (const address of ["0x1234", `0x${"g".repeat(40)}`, `0x${"ab".repeat(20)}0`, "", "0X" + "ab".repeat(20)]) {
    same("getAddress", address);
    same("getAddress", address, 1);
  }
});
