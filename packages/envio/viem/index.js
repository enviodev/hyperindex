// envio/viem: viem, with its hot functions run natively (packages/viem).
//
// Every export not defined below is viem's own. Each function defined below
// is envio/viem's for every input: it returns what viem's function of the
// same name returns and throws the error viem's throws, built from viem's
// error classes, without calling viem's function.
import * as viem from "./vendor/js/index.js";
import { native } from "./native.js";
import * as jsAbi from "./abi.js";
import { formatAbiItem } from "./vendor/js/utils.js";
// abitype's, which viem's signature hashes format an ABI item with.
import { formatAbiItem as formatAbiSignature } from "./vendor/js/internal/abitype.js";

export * from "./vendor/js/index.js";
export { http } from "./http.js";
import * as viemActions from "./vendor/js/actions.js";
import { Indexing, NotFound, answered, nativeCallsOf, sendCall, sendIndexed, viemOnly } from "./http.js";
import { IndexedReply, eventLogMergerOf, eventLogsOf, fillEventLog, formatContextsOf, formatList, formatObject, topicAddressesOf, viemFormat } from "./format.js";
import { celo, zksync } from "./vendor/js/internal/chain-formatters.js";

// Digests asked for as bytes are written here and copied out with `slice`.
// Off-heap (an explicit ArrayBuffer), so the native side can hold its address.
const scratch = new Uint8Array(new ArrayBuffer(64));
const SCRATCH_OUT = 2;

// --- hashes ---------------------------------------------------------------

// The native digests read a `0x` string of hex digits as its bytes, any
// other string as UTF-8 and a Uint8Array as is, and return undefined for
// anything else, which noble refuses with this error.
const notBytes = () => new Error("Uint8Array expected");

export function keccak256(value, to_) {
  const hash = native.keccak256(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 32);
  if (hash === undefined) throw notBytes();
  return hash;
}

export function sha256(value, to_) {
  const hash = native.sha256(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 32);
  if (hash === undefined) throw notBytes();
  return hash;
}

export function ripemd160(value, to_) {
  const hash = native.ripemd160(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 20);
  if (hash === undefined) throw notBytes();
  return hash;
}

// --- addresses ------------------------------------------------------------

// Keyed by the input as given, so a hit skips lowercasing too.
// The EIP-55 form of a 42-character string, or undefined when it isn't `0x`
// and 40 hex digits.
const checksumOf = (address) => native.checksumAddress(address);

export function checksumAddress(address_, chainId) {
  if (!chainId && typeof address_ === "string" && address_.length === 42) {
    const checksummed = checksumOf(address_);
    if (checksummed !== undefined) return checksummed;
  }
  // Any other string, or EIP-1191's checksum with a chain: the lowercase text
  // (after `${chainId}` and `0x` with a chain, else after its first two
  // characters) with each of its first 40 characters uppercased where its
  // nibble of the hash is 8 or more. Not a string: the TypeError viem's
  // `address_.toLowerCase()` throws.
  const lower = address_.toLowerCase();
  const hexAddress = chainId ? `${chainId}${lower}` : lower.substring(2);
  const hash = keccak256(viem.stringToBytes(hexAddress), "bytes");
  const address = (chainId ? hexAddress.substring(`${chainId}0x`.length) : hexAddress).split("");
  for (let i = 0; i < 40; i += 2) {
    if (hash[i >> 1] >> 4 >= 8 && address[i]) address[i] = address[i].toUpperCase();
    if ((hash[i >> 1] & 0x0f) >= 8 && address[i + 1]) address[i + 1] = address[i + 1].toUpperCase();
  }
  return `0x${address.join("")}`;
}

const addressRegex = /^0x[a-fA-F0-9]{40}$/;

export function getAddress(address, chainId) {
  if (typeof address === "string") {
    const checksummed = address.length === 42 ? checksumOf(address) : undefined;
    // Not `0x` and 40 hex digits: viem's isAddress fails it whatever the chain.
    if (checksummed === undefined) throw new viem.InvalidAddressError({ address });
    return chainId ? checksumAddress(address, chainId) : checksummed;
  }
  // A value whose text is an address passes viem's regex test.
  if (!addressRegex.test(address)) throw new viem.InvalidAddressError({ address });
  return checksumAddress(address, chainId);
}

export function isAddress(address, options) {
  const { strict = true } = options ?? {};
  if (typeof address === "string") {
    // A regex test of the 42 characters costs more than this whole native call.
    const kind = native.addressKind(address);
    return kind === 1 || kind === 2 || (kind === 3 && !strict);
  }
  // A value whose text is an address, as viem's regex test reads it.
  if (!addressRegex.test(address)) return false;
  if (!strict || address.toLowerCase() === address) return true;
  return checksumAddress(address) === address;
}

export function getContractAddress(opts) {
  if (opts.opcode === "CREATE2") return getCreate2Address(opts);
  return getCreateAddress(opts);
}

export function getCreateAddress(opts) {
  const from = opts.from;
  const nonce = opts.nonce;
  if (typeof from === "string" && typeof nonce === "bigint" && nonce >= 0n) {
    const address = native.createAddress(from, nonce);
    if (address !== undefined) return address;
  }
  // viem's steps, in its order: the RLP of the address and the nonce's
  // minimal bytes (none for zero).
  const fromBytes = viem.toBytes(getAddress(from));
  let nonceBytes = viem.toBytes(nonce);
  if (nonceBytes[0] === 0) nonceBytes = new Uint8Array([]);
  return getAddress(`0x${keccak256(viem.toRlp([fromBytes, nonceBytes], "bytes")).slice(26)}`);
}

export function getCreate2Address(opts) {
  const from = opts.from;
  const salt = opts.salt;
  if (typeof from === "string" && typeof salt === "string") {
    let bytecodeHash;
    if ("bytecodeHash" in opts) {
      bytecodeHash = opts.bytecodeHash;
    } else if (typeof opts.bytecode === "string") {
      bytecodeHash = keccak256(opts.bytecode, "bytes");
    }
    if (typeof bytecodeHash === "string" || bytecodeHash?.constructor === Uint8Array) {
      const address = native.create2Address(from, salt, bytecodeHash);
      if (address !== undefined) return address;
    }
  }
  // viem's steps, in its order, for every other input and its errors.
  const fromBytes = viem.toBytes(getAddress(from));
  const saltBytes = viem.pad(viem.isBytes(salt) ? salt : viem.toBytes(salt), { size: 32 });
  let bytecodeHash;
  if ("bytecodeHash" in opts) bytecodeHash = viem.isBytes(opts.bytecodeHash) ? opts.bytecodeHash : viem.toBytes(opts.bytecodeHash);
  else bytecodeHash = keccak256(opts.bytecode, "bytes");
  return getAddress(viem.slice(keccak256(viem.concat([viem.toBytes("0xff"), fromBytes, saltBytes, bytecodeHash])), 12));
}

// --- ENS ------------------------------------------------------------------

const zeroHash = `0x${"0".repeat(64)}`;

// viem's encodedLabelToLabelhash: `[<64 hex digits>]` stands for the hash
// it holds, digits as given; null for anything else.
const encodedLabelHash = (label) => {
  if (label.length !== 66 || label.indexOf("[") !== 0 || label.indexOf("]") !== 65) return null;
  const hash = `0x${label.slice(1, 65)}`;
  return hexRegex.test(hash) ? hash : null;
};

export function labelhash(label) {
  if (!label) return zeroHash;
  if (typeof label === "string" && label.charCodeAt(0) !== 91 /* [ */) return native.labelhash(label, false);
  // A label that isn't a string hashes as its text, as TextEncoder reads it.
  return encodedLabelHash(label) || keccak256(viem.stringToBytes(label));
}

export function namehash(name) {
  if (!name) return zeroHash;
  if (typeof name === "string") return native.namehash(name, false);
  // Anything else is split as viem splits it, with the error a value
  // without `split` throws.
  const labels = name.split(".");
  let result = new Uint8Array(32);
  for (let i = labels.length - 1; i >= 0; i -= 1) {
    const hashFromEncodedLabel = encodedLabelHash(labels[i]);
    const hashed = hashFromEncodedLabel ? viem.toBytes(hashFromEncodedLabel) : keccak256(viem.stringToBytes(labels[i]), "bytes");
    result = keccak256(viem.concat([result, hashed]), "bytes");
  }
  return viem.bytesToHex(result);
}

// --- messages -------------------------------------------------------------

export function hashMessage(message, to_) {
  const toBytes = to_ === "bytes";
  if (typeof message === "string") return native.hashMessage(message, toBytes);
  // Read as viem reads it, with its TypeError for a null message.
  const raw = message.raw;
  if (raw instanceof Uint8Array || (typeof raw === "string" && (raw.length & 1) === 0 && hexRegex.test(raw)))
    return native.hashRawMessage(raw, toBytes);
  return keccak256(prefixedMessageOf(raw), to_);
}

// viem's toPrefixedMessage of `{ raw }`, for a raw message that isn't bytes
// or hex of whole bytes: odd hex is padded to whole bytes, other text is
// joined as viem's concat joins it.
const prefixedMessageOf = (raw) => {
  const message = typeof raw === "string" ? (raw.length % 2 ? `0x0${raw.slice(2)}` : raw) : viem.bytesToHex(raw);
  return viem.concat([viem.stringToHex(`${viem.presignMessagePrefix}${viem.size(message)}`), message]);
};

// --- ABI decoding ---------------------------------------------------------
//
// Compiled plans and selector tables are cached per ABI object, on the
// assumption that an ABI is not mutated in place after its first use (viem
// reads it afresh on every call).

const planIds = new WeakMap();

native.init((...values) => values, scratch);

// `(a0, a1) => ({ "x": a0, "y": a1 })`: an object literal builds each decoded
// tuple, so every value of one tuple type shares a hidden class. The same
// key twice keeps its first position and its last value, as assignment does.
const objectBuilder = (keys) =>
  new Function(
    ...keys.map((_, i) => `a${i}`),
    `return { ${keys.map((k, i) => `${JSON.stringify(k)}: a${i}`).join(", ")} };`,
  );

// The native plan id for a parameter list, or -1 when viem has to decode it.
const planOf = (params) => {
  let id = planIds.get(params);
  if (id === undefined) {
    let json;
    try {
      json = JSON.stringify(params, ["type", "name", "components"]);
    } catch {}
    id = typeof json === "string" ? native.abiPlan(json) : -1;
    if (id >= 0) native.abiPlanBuilders(id, native.abiPlanKeys(id).map(objectBuilder));
    planIds.set(params, id);
  }
  return id;
};

// decodeAbiParameters without the fallback: undefined when not decoded.
const decodeNative = (params, data, offset) => {
  const id = planOf(params);
  return id < 0 ? undefined : native.abiDecode(id, data, offset);
};

const hexRegexLoose = /^0x[0-9a-fA-F]*$/;

// The byte size of `data` when it is a hex string shorter than one word,
// which viem's decodeAbiParameters refuses before reading it; else -1.
const shortDataSize = (data) => {
  if (typeof data !== "string" || data.length >= 66 || !hexRegexLoose.test(data)) return -1;
  return Math.ceil((data.length - 2) / 2);
};

// The error viem's decodeAbiParameters throws for `params` and `data` that
// is shorter than one word, or undefined.
const shortDataError = (params, data) => {
  const size = params.length > 0 ? shortDataSize(data) : -1;
  if (size === 0) return new viem.AbiDecodingZeroDataError();
  if (size > 0) return new viem.AbiDecodingDataSizeTooSmallError({ data, params, size });
  return undefined;
};

export function decodeAbiParameters(params, data) {
  if (Array.isArray(params)) {
    const values = decodeNative(params, data, 0);
    if (values !== undefined) return values;
    const error = shortDataError(params, data);
    if (error !== undefined) throw error;
  }
  return jsAbi.decodeAbiParameters(params, data);
}

// --- compiled ABIs --------------------------------------------------------
//
// An ABI is compiled once, on its first use, into flat tables (it is assumed
// not to change after that); the WeakMap from the ABI object to them is the
// one lookup a call makes, as viem's API passes the ABI itself each time.
// Selectors sit in a sorted Uint32Array of their first four bytes, searched
// by bisection, each match then checked against the whole selector as viem
// compares it. Names sit in a sorted array searched the same way. Everything
// else is an index into arrays that run alongside.
const compiledAbis = new WeakMap();
const compiledAbiOf = (abi) => {
  let compiled = compiledAbis.get(abi);
  if (compiled === undefined) {
    compiled = compileAbi(abi);
    compiledAbis.set(abi, compiled);
  }
  return compiled;
};

const hexValue = new Int8Array(128).fill(-1);
for (let i = 0; i < 16; i++) {
  hexValue["0123456789abcdef".charCodeAt(i)] = i;
  hexValue["0123456789ABCDEF".charCodeAt(i)] = i;
}

// The first four bytes after `0x` as a number, or -1.
const prefixOf = (hex) => {
  if (typeof hex !== "string" || hex.length < 10 || hex.charCodeAt(0) !== 48 || hex.charCodeAt(1) !== 120) return -1;
  let value = 0;
  for (let i = 2; i < 10; i++) {
    const c = hex.charCodeAt(i);
    const digit = c < 128 ? hexValue[c] : -1;
    if (digit < 0) return -1;
    value = value * 16 + digit;
  }
  return value;
};

// The first index of `key` in the sorted `keys`, or `keys.length` past them.
const lowerBound = (keys, key) => {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// Entries `[selector, value]` in ABI order as a table sorted by selector
// prefix, the first entry winning a repeated selector as viem's `find` does.
const selectorTable = (entries) => {
  const seen = new Set();
  const rows = [];
  for (const [selector, value] of entries) {
    const prefix = prefixOf(selector);
    if (prefix < 0 || seen.has(selector)) continue;
    seen.add(selector);
    rows.push({ prefix, selector, value });
  }
  rows.sort((a, b) => a.prefix - b.prefix);
  return {
    prefixes: Uint32Array.from(rows, (row) => row.prefix),
    selectors: rows.map((row) => row.selector),
    values: rows.map((row) => row.value),
  };
};

// The row of a table whose selector is `topic`, or -1.
const rowOfTopic = (table, topic) => {
  const prefix = prefixOf(topic);
  if (prefix < 0) return -1;
  const { prefixes, selectors } = table;
  for (let i = lowerBound(prefixes, prefix); i < prefixes.length && prefixes[i] === prefix; i++)
    if (selectors[i] === topic) return i;
  return -1;
};

// The row of a table whose 4-byte selector starts `data`, or -1.
const rowOfCalldata = (table, data) => {
  const prefix = prefixOf(data);
  if (prefix < 0) return -1;
  const { prefixes, selectors } = table;
  for (let i = lowerBound(prefixes, prefix); i < prefixes.length && prefixes[i] === prefix; i++)
    if (data.startsWith(selectors[i])) return i;
  return -1;
};

// A function row packs what decodeFunctionData reads first into one int:
// the native plan of its inputs (+1, so 0 is none) above 8 bits of their
// count (255 meaning 255 or more; 0, that viem returns no args).
const packFunction = (item) => {
  const { inputs } = item;
  const hasArgs = "inputs" in item && inputs && inputs.length > 0;
  if (!hasArgs) return 0;
  const plan = Array.isArray(inputs) ? planOf(inputs) : -1;
  return ((plan + 1) << 8) | Math.min(inputs.length, 255);
};

const tryOr = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

const compileAbi = (abi) => {
  const events = [];
  const functions = [];
  const byName = new Map();
  let functionItems = 0;
  for (const item of abi) {
    if (item?.type === "function") functionItems++;
    if (item?.type === "event" && "name" in item && !item.anonymous) {
      const selector = tryOr(() => toSignatureHash(formatAbiItem(item)), undefined);
      if (selector !== undefined) events.push([selector, item]);
    }
    if (item?.type === "function") {
      const selector = tryOr(() => toFunctionSelector(formatAbiItem(item)), undefined);
      if (selector !== undefined) functions.push([selector, item]);
    }
    if (item !== null && typeof item === "object" && "name" in item && typeof item.name === "string") {
      if (!byName.has(item.name)) byName.set(item.name, []);
      byName.get(item.name).push(item);
    }
  }
  const eventTable = selectorTable(events);
  const functionTable = selectorTable(functions);
  const names = [...byName.keys()].sort();
  return {
    events: eventTable,
    eventPlans: eventTable.values.map(eventPlan),
    functions: functionTable,
    functionRows: Int32Array.from(functionTable.values, packFunction),
    // Every function has a selector: calldata that selects none is one viem
    // finds no function for.
    allFunctions: functions.length === functionItems,
    names,
    // Per name: the ABI item when the name has exactly one, else null.
    nameItems: names.map((name) => (byName.get(name).length === 1 ? byName.get(name)[0] : null)),
    // Per name, for its one item: what each encoder or decoder needs.
    nameFunctions: names.map((name) => {
      const items = byName.get(name);
      const item = items.length === 1 && items[0].type === "function" ? items[0] : null;
      if (item === null) return null;
      return {
        item,
        selector: tryOr(() => toFunctionSelector(formatAbiItem(item)), undefined),
        outputsPlan: Array.isArray(item.outputs) ? planOf(item.outputs) : -1,
      };
    }),
    nameEvents: names.map((name) => {
      const items = byName.get(name);
      return items.length === 1 ? eventEncoderFor(items[0]) : null;
    }),
  };
};

// The index of `name` in a compiled ABI's names, or -1 (viem reads a name
// starting `0x` as a selector).
const nameIndexOf = (compiled, name) => {
  if (typeof name !== "string" || name.startsWith("0x")) return -1;
  const { names } = compiled;
  const i = lowerBound(names, name);
  return i < names.length && names[i] === name ? i : -1;
};

const topicRegex = /^0x[0-9a-fA-F]{64}$/;

// The BigInt of each of the `count` 32-byte words of `data` (`0x` and
// 64 * `count` characters), or `undefined` unless every one is hex digits.
const uintWordsOf = (data, count) => {
  if (count === 1) {
    const word = uintWordOf(data);
    return word === undefined ? undefined : [word];
  }
  if (data.charCodeAt(0) !== 48 || data.charCodeAt(1) !== 120) return undefined;
  const words = new Array(count);
  for (let i = 0; i < count; i++) {
    const word = uintWordOf(`0x${data.slice(2 + 64 * i, 66 + 64 * i)}`);
    if (word === undefined) return undefined;
    words[i] = word;
  }
  return words;
};

// The BigInt of `word`, `0x` and 64 characters, or `undefined` unless they
// are hex digits. BigInt reads `0x` and hex digits, and ignores whitespace
// only at either end: a word that starts with `0x` and ends in a hex digit
// has none.
const uintWordOf = (word) => {
  if (word.charCodeAt(0) !== 48 || word.charCodeAt(1) !== 120 || !isHexDigit(word.charCodeAt(65))) return undefined;
  try {
    return BigInt(word);
  } catch {
    return undefined;
  }
};

const isHexDigit = (code) => (code >= 48 && code <= 57) || ((code | 32) >= 97 && (code | 32) <= 102);
const arrayTypeRegex = /^(.*)\[(\d+)?\]$/;
const bytesRegex = /^bytes([1-9]|1[0-9]|2[0-9]|3[0-2])?$/;
const integerRegex =
  /^(u?int)(8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?$/;

const topicKind = (type) => {
  if (typeof type !== "string") return "decode";
  if (type === "string" || type === "bytes" || type === "tuple" || arrayTypeRegex.test(type)) return "hashed";
  if (type === "address") return "address";
  if (bytesRegex.test(type)) return "bytes";
  const integer = integerRegex.exec(type);
  if (integer?.[1] === "uint" && Number(integer[2] ?? 256) > 48) return "uint";
  return "decode";
};

// How to decode one event's logs, or null when viem has to.
const eventPlan = (item) => {
  const { inputs } = item;
  if (!Array.isArray(inputs) || !inputs.every((x) => typeof x === "object" && x !== null)) return null;
  const isUnnamed = inputs.some((x) => !("name" in x && x.name));
  const indexed = [];
  const nonIndexed = [];
  inputs.forEach((x, i) => {
    if ("indexed" in x && x.indexed) {
      const kind = topicKind(x.type);
      indexed.push({ param: x, argIndex: i, kind, planId: kind === "decode" ? planOf([x]) : -1 });
    } else nonIndexed.push(x);
  });
  // Address topics are checksummed together: the addon hashes up to eight
  // at once.
  const addressTopics = indexed.flatMap((index, i) => (index.kind === "address" ? [i] : []));
  const nonIndexedPlan = nonIndexed.length > 0 ? planOf(nonIndexed) : -1;
  // Data of only uint words of more than 48 bits, which viem decodes as the
  // BigInt of each 32-byte word: decoded here, without a call to the addon.
  const uintWords = nonIndexed.length > 0 && nonIndexed.every((x) => topicKind(x.type) === "uint") ? nonIndexed.length : 0;
  // The args object, keyed as viem assigns them: indexed inputs first.
  const keys = [...indexed.map((index) => index.param.name), ...nonIndexed.map((x) => x.name)];
  const buildArgs = isUnnamed
    ? null
    : new Function("t", "d", `return { ${keys.map((k, i) => `${JSON.stringify(k)}: ${i < indexed.length ? `t[${i}]` : `d[${i - indexed.length}]`}`).join(", ")} };`);
  return { name: item.name, inputs, isUnnamed, indexed, nonIndexed, nonIndexedPlan, uintWords, buildArgs, addressTopics };
};

const decodeTopic = (index, topic) => {
  const { param, kind, planId } = index;
  if (kind === "hashed") return topic;
  if (kind === "address") return native.topicAddress(topic);
  if (kind === "uint") return typeof topic === "string" && topic.length === 66 ? uintWordOf(topic) : undefined;
  if (kind !== "decode" && topicRegex.test(topic)) {
    return topic.slice(0, 2 + Number(param.type.slice(5)) * 2).toLowerCase();
  }
  if (kind === "decode") return planId < 0 ? undefined : native.abiDecode(planId, topic, 0)?.[0];
  return undefined;
};

export function decodeEventLog(parameters) {
  const { abi, data, strict, topics } = parameters;
  if ((strict ?? true) === true && Array.isArray(abi) && Array.isArray(topics) && topics[0]) {
    const compiled = compiledAbiOf(abi);
    const row = rowOfTopic(compiled.events, topics[0]);
    if (row >= 0) {
      const event = decodeEventOfRow(compiled, row, data, topics);
      if (event === DATA_MISMATCH) {
        const { nonIndexed } = compiled.eventPlans[row];
        const size = data && data !== "0x" ? shortDataSize(data) : 0;
        throw new viem.DecodeLogDataMismatch({ abiItem: compiled.events.values[row], data: size === 0 ? "0x" : data, params: nonIndexed, size });
      }
      if (event !== undefined) return event;
    } else if (plainEventsOf(abi, compiled)) {
      throw new viem.AbiEventSignatureNotFoundError(topics[0], { docsPath: "/docs/contract/decodeEventLog" });
    }
  }
  return jsAbi.decodeEventLog(parameters);
}

// The event a strict decodeEventLog returns for a log whose first topic
// selects `row` of `compiled`'s events, or `undefined` where viem's must
// decide (and maybe throw).
// `addresses`, when given, maps the address topics of this call's logs to
// their address, and `topicAddresses` has those of log `logIndex` of the
// reply they came from (see parseLogs).
// What decodeEventOfRow returns for a log whose topics decode and whose data
// is shorter than one word: viem's strict decode throws DecodeLogDataMismatch.
const DATA_MISMATCH = Symbol("data mismatch");

const decodeEventOfRow = (compiled, row, data, topics, addresses, topicAddresses, logIndex) => {
  const plan = compiled.eventPlans[row];
  if (plan === null) return undefined;
  const { indexed, addressTopics } = plan;
  const indexedValues = new Array(indexed.length);
  // This log's addresses, where no call checksummed them.
  let checksummed;
  if (addresses === undefined && addressTopics.length > 1) {
    const list = [];
    for (const i of addressTopics) {
      const topic = topics[i + 1];
      if (!topic) return undefined;
      list.push(topic);
    }
    checksummed = native.topicAddresses(list);
    if (checksummed === undefined) return undefined;
  }
  let address = 0;
  for (let i = 0; i < indexed.length; i++) {
    const topic = topics[i + 1];
    if (!topic) return undefined;
    const index = indexed[i];
    let value;
    if (index.kind !== "address") value = decodeTopic(index, topic);
    else if (checksummed !== undefined) value = checksummed[address++];
    else {
      const place = topicAddresses === undefined ? -1 : topicAddresses.placeOf(logIndex, i + 1);
      value = place >= 0 ? topicAddresses.bytes.latin1Slice(place, place + 42) : (addresses?.get(topic) ?? native.topicAddress(topic));
    }
    if (value === undefined) return undefined;
    indexedValues[i] = value;
  }
  let decoded;
  const { uintWords } = plan;
  if (uintWords > 0 && typeof data === "string" && data.length === 2 + 64 * uintWords) decoded = uintWordsOf(data, uintWords);
  if (decoded === undefined && plan.nonIndexed.length > 0) {
    decoded = data && data !== "0x" && plan.nonIndexedPlan >= 0 ? native.abiDecode(plan.nonIndexedPlan, data, 0) : undefined;
    if (decoded === undefined) return !data || data === "0x" || shortDataSize(data) > 0 ? DATA_MISMATCH : undefined;
  }
  if (plan.inputs.length === 0) return { eventName: plan.name, args: undefined };
  if (plan.buildArgs !== null) return { eventName: plan.name, args: plan.buildArgs(indexedValues, decoded) };
  // Unnamed inputs: an array, indexed values at their input positions and
  // the data's values filling the rest in order.
  const args = [];
  for (let i = 0; i < indexed.length; i++) args[indexed[i].argIndex] = indexedValues[i];
  let dataIndex = 0;
  for (let i = 0; i < plan.inputs.length; i++)
    if (args[i] === undefined && dataIndex < (decoded?.length ?? 0)) args[i] = decoded[dataIndex++];
  return { eventName: plan.name, args };
};

// Whether viem's parseEventLogs over `abi` decodes each log with at most
// one candidate event: every event named, not anonymous, with a selector
// of its own. Then a log's event is the one its first topic selects.
const plainEventsOf = (abi, compiled) => {
  if (compiled.plainEvents === undefined) {
    let events = 0;
    let plain = true;
    for (const item of abi) {
      if (item?.type !== "event") continue;
      events++;
      if (item.anonymous || !("name" in item) || !Array.isArray(item.inputs)) plain = false;
    }
    compiled.plainEvents = plain && compiled.events.selectors.length === events;
  }
  return compiled.plainEvents;
};

// Whether parseLogs decodes logs over `abi` itself, rather than viem's
// parseEventLogs, for logs without an `eventName` of their own.
const decodesItself = (abi, strict) => typeof strict === "boolean" && Array.isArray(abi) && plainEventsOf(abi, compiledAbiOf(abi));

// A reply's logs for parseLogs over `abi`, with the `merge` to pass it: each
// made with its event's keys where parseLogs decodes them itself.
const replyLogsOf = (reply, abi, strict) => {
  const slotted = decodesItself(abi, strict) ? eventLogsOf(reply) : undefined;
  if (slotted !== undefined) return { logs: slotted, merge: fillEventLog };
  const logs = formatList(reply, "log");
  return { logs, merge: logs === undefined ? undefined : eventLogMergerOf(reply) };
};

export function parseEventLogs(parameters) {
  return parseLogs(parameters, undefined, undefined);
}

// parseEventLogs, each result made by `merge(event, log)` where given: the
// logs then come from one reply, built by eventLogMergerOf's builder.
// `topicAddresses`, where given, has the addresses the addon checksummed
// for that reply's address topics (format.js's topicAddressesOf).
const parseLogs = (parameters, merge, topicAddresses) => {
  const { abi, args, logs, strict = true } = parameters;
  if (!decodesItself(abi, strict) || !Array.isArray(logs)) return jsAbi.parseEventLogs(parameters);
  const compiled = compiledAbiOf(abi);
  for (const log of logs) if (log?.eventName !== undefined) return jsAbi.parseEventLogs(parameters);
  const eventName = !parameters.eventName ? undefined : Array.isArray(parameters.eventName) ? parameters.eventName : [parameters.eventName];
  // Each log's event, and the address topics of all logs, checksummed in one
  // call: one call's logs often share addresses, and the addon hashes eight
  // at once.
  const formattedLogs = new Array(logs.length);
  const rows = new Int32Array(logs.length);
  const addresses = new Map();
  const pending = [];
  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    const formattedLog = typeof log.blockNumber === "string" ? viem.formatLog(log) : log;
    formattedLogs[i] = formattedLog;
    const { topics } = formattedLog;
    const row = rowOfTopic(compiled.events, topics[0]);
    rows[i] = row;
    if (row < 0) continue;
    const plan = compiled.eventPlans[row];
    if (plan === null || (eventName && !eventName.includes(plan.name))) continue;
    for (const index of plan.addressTopics) {
      const topic = topics[index + 1];
      if (topicAddresses !== undefined && topicAddresses.placeOf(i, index + 1) >= 0) continue;
      if (typeof topic === "string" && !addresses.has(topic)) {
        addresses.set(topic, undefined);
        pending.push(topic);
      }
    }
  }
  if (pending.length > 0) {
    const checksummed = native.topicAddresses(pending);
    // An invalid topic among them: each is checksummed, or not, on its own.
    if (checksummed !== undefined) for (let i = 0; i < pending.length; i++) addresses.set(pending[i], checksummed[i]);
  }
  const result = [];
  for (let i = 0; i < logs.length; i++) {
    const row = rows[i];
    if (row < 0) continue;
    const formattedLog = formattedLogs[i];
    const { topics, data } = formattedLog;
    const item = compiled.events.values[row];
    if (eventName && !eventName.includes(item.name)) continue;
    const { inputs } = item;
    let indexedInputs = 0;
    for (const input of inputs) if (input.indexed) indexedInputs++;
    let event;
    if (topics.length - 1 >= indexedInputs && (indexedInputs === inputs.length || (data && data !== "0x"))) {
      try {
        event =
          decodeEventOfRow(compiled, row, data, topics, addresses, topicAddresses, i) ??
          jsAbi.decodeEventLog({ abi, data, topics, strict: true });
      } catch {}
      // viem's strict decode throws for it.
      if (event === DATA_MISMATCH) event = undefined;
    }
    if (event === undefined) {
      if (strict) continue;
      // As viem: the event decoded leniently, or with no args.
      try {
        event = jsAbi.decodeEventLog({ abi, data, topics, strict: false });
      } catch {
        event = { eventName: item.name, args: inputs.some((x) => !("name" in x && x.name)) ? [] : {} };
      }
    }
    if (!includesArgs({ args: event.args, inputs, matchArgs: args, topics })) continue;
    result.push(merge !== undefined ? merge(event, formattedLog) : { ...event, ...formattedLog });
  }
  return result;
};

// viem's own (utils/abi/parseEventLogs.ts), for an event that is not anonymous.
function includesArgs(parameters) {
  const { args, inputs, matchArgs, topics } = parameters;
  if (!matchArgs) return true;
  if (!args) return false;
  const topicInputs = inputs.filter((input) => input.indexed).slice(0, topics.length - 1);
  function isEqual(input, value, arg) {
    try {
      if (input.type === "address") return viem.isAddressEqual(value, arg);
      if (topicInputs.includes(input) && (input.type === "string" || input.type === "bytes")) {
        const bytes = input.type === "string" ? viem.stringToBytes(value) : viem.toBytes(value);
        return keccak256(bytes) === arg;
      }
      if (typeof value === "string" && typeof arg === "string" && bytesRegex.test(input.type)) return value.toLowerCase() === arg.toLowerCase();
      if (integerRegex.test(input.type) && (typeof value === "number" || typeof value === "bigint") && (typeof arg === "number" || typeof arg === "bigint"))
        return BigInt(value) === BigInt(arg);
      return value === arg;
    } catch {
      return false;
    }
  }
  if (Array.isArray(args) && Array.isArray(matchArgs)) {
    return matchArgs.every((value, index) => {
      if (value === null || value === undefined) return true;
      const input = inputs[index];
      if (!input) return false;
      const value_ = Array.isArray(value) ? value : [value];
      return value_.some((value) => isEqual(input, value, args[index]));
    });
  }
  if (typeof args === "object" && !Array.isArray(args) && typeof matchArgs === "object" && !Array.isArray(matchArgs))
    return Object.entries(matchArgs).every(([key, value]) => {
      if (value === null || value === undefined) return true;
      const input = inputs.find((input) => input.name === key);
      if (!input) return false;
      const value_ = Array.isArray(value) ? value : [value];
      return value_.some((value) => isEqual(input, value, args[key]));
    });
  return false;
}

export function decodeFunctionData(parameters) {
  const { abi, data } = parameters;
  // An odd digit count slices differently from how the whole decodes.
  if (Array.isArray(abi) && typeof data === "string" && data.length >= 10 && (data.length & 1) === 0 && data.startsWith("0x")) {
    const compiled = compiledAbiOf(abi);
    const row = rowOfCalldata(compiled.functions, data);
    if (row >= 0) {
      const packed = compiled.functionRows[row];
      const { name } = compiled.functions.values[row];
      if ((packed & 0xff) === 0) return { functionName: name, args: undefined };
      const args = packed >>> 8 === 0 ? undefined : native.abiDecode((packed >>> 8) - 1, data, 4);
      if (args !== undefined) return { functionName: name, args };
    } else if (compiled.allFunctions) {
      throw new viem.AbiFunctionSignatureNotFoundError(data.slice(0, 10), { docsPath: "/docs/contract/decodeFunctionData" });
    }
  }
  return jsAbi.decodeFunctionData(parameters);
}

export function decodeFunctionResult(parameters) {
  const { abi, functionName, data } = parameters;
  if (Array.isArray(abi)) {
    let plan = -1;
    let item;
    if (!functionName) {
      item = abi[0];
      if (item?.type === "function" && Array.isArray(item.outputs)) plan = planOf(item.outputs);
    } else {
      const compiled = compiledAbiOf(abi);
      const name = nameIndexOf(compiled, functionName);
      if (name >= 0 && compiled.nameFunctions[name] !== null) ({ item, outputsPlan: plan } = compiled.nameFunctions[name]);
    }
    if (plan >= 0) {
      const values = native.abiDecode(plan, data, 0);
      if (values !== undefined) return values.length > 1 ? values : values[0];
      const error = shortDataError(item.outputs, data);
      if (error !== undefined) throw error;
    }
  }
  return jsAbi.decodeFunctionResult(parameters);
}

// --- signatures -----------------------------------------------------------

// The signer's public key (or, `asAddress`, its address) for a 32-byte hash
// and a signature in one of their usual forms, or anything but a string for
// recoverExactly to decide.
const recoverWith = (hash, signature, asAddress) => {
  if (typeof hash === "string" ? hash.length !== 66 : !(hash instanceof Uint8Array)) return undefined;
  if (typeof signature === "object" && signature !== null && "r" in signature && "s" in signature) {
    const { r, s, v, yParity } = signature;
    let bit;
    if (yParity === undefined && v !== undefined && v >= 35n) {
      // EIP-155 `v`: viem reads the parity of a bigint only.
      if (typeof v !== "bigint") return undefined;
      bit = v % 2n === 0n ? 1 : 0;
    } else {
      const n = Number(yParity ?? v);
      if (n === 0 || n === 1) bit = n;
      else if (n === 27) bit = 0;
      else if (n === 28) bit = 1;
      else return undefined;
    }
    return native.recoverParts(hash, r, s, bit, asAddress);
  }
  if (typeof signature === "string" ? signature.length !== 132 : !(signature instanceof Uint8Array)) return undefined;
  return native.recover(hash, signature, asAddress);
};

const curveOrder = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

// viem's recoverPublicKey, step for step and with each error noble throws,
// for any hash and signature: the hash (hex, or anything toHex takes) is
// truncated and reduced as noble's bits2int_modN does, and `r`, `s` and the
// recovery bit are checked as viem and noble check them, in their order.
const recoverExactly = (hash, signature, asAddress) => {
  const hashHex = viem.isHex(hash) ? hash : viem.toHex(hash);
  let r;
  let s;
  let recoveryBit;
  if (typeof signature === "object" && "r" in signature && "s" in signature) {
    const { r: r_, s: s_, v, yParity } = signature;
    // EIP-155 `v` (`chainId * 2 + 35 + yParity`): the parity of the bigint.
    if (yParity === undefined && v !== undefined && v >= 35n) recoveryBit = v % 2n === 0n ? 1 : 0;
    else recoveryBit = toRecoveryBit(Number(yParity ?? v));
    r = viem.hexToBigInt(r_);
    s = viem.hexToBigInt(s_);
  } else {
    const signatureHex = viem.isHex(signature) ? signature : viem.toHex(signature);
    if (viem.size(signatureHex) !== 65) throw new Error("invalid signature length");
    recoveryBit = toRecoveryBit(viem.hexToNumber(`0x${signatureHex.slice(130)}`));
    r = BigInt(`0x${signatureHex.substring(2, 66)}`);
    s = BigInt(`0x${signatureHex.substring(66, 130)}`);
  }
  inCurveOrder("r", r);
  inCurveOrder("s", s);
  const digest = hashDigestOf(hashHex.substring(2));
  const key = native.recoverParts(`0x${digest.toString(16).padStart(64, "0")}`, `0x${r.toString(16)}`, `0x${s.toString(16)}`, recoveryBit, asAddress);
  if (key === 1) throw new Error("Point is not on curve: Cannot find square root");
  if (key === 2) throw new Error("point at infinify");
  return key;
};

function toRecoveryBit(yParityOrV) {
  if (yParityOrV === 0 || yParityOrV === 1) return yParityOrV;
  if (yParityOrV === 27) return 0;
  if (yParityOrV === 28) return 1;
  throw new Error("Invalid yParityOrV value");
}

// noble's check of a signature's `r` and `s`: 1 <= n < the curve order.
const inCurveOrder = (title, n) => {
  if (!(n >= 1n && n < curveOrder)) throw new Error(`expected valid ${title}: 1 <= n < ${curveOrder}, got ${n}`);
};

// noble's bits2int_modN of the hash's hex digits: the leftmost 256 bits,
// modulo the curve order. Its hex reader refuses an odd digit count.
const hashDigestOf = (digits) => {
  let bytes;
  try {
    bytes = nobleHexToBytes(digits);
  } catch (e) {
    throw new Error(`msgHash must be hex string or Uint8Array, cause: ${e}`);
  }
  if (bytes.length > 8192) throw new Error("input is too large");
  const number = bytes.length === 0 ? 0n : BigInt(`0x${digits}`);
  const delta = bytes.length * 8 - 256;
  return (delta > 0 ? number >> BigInt(delta) : number) % curveOrder;
};

// noble's hexToBytes, with Node's own reader where it has one, as noble does.
const nobleHexToBytes = (hex) => {
  if (typeof Uint8Array.fromHex === "function") return Uint8Array.fromHex(hex);
  if (hex.length % 2) throw new Error(`hex string expected, got unpadded hex of length ${hex.length}`);
  return Buffer.from(hex, "hex");
};

export async function recoverPublicKey({ hash, signature }) {
  const key = recoverWith(hash, signature, false);
  return typeof key === "string" ? key : recoverExactly(hash, signature, false);
}

export async function recoverAddress({ hash, signature }) {
  const address = recoverWith(hash, signature, true);
  return typeof address === "string" ? address : recoverExactly(hash, signature, true);
}

export async function recoverMessageAddress({ message, signature }) {
  return recoverAddress({ hash: hashMessage(message), signature });
}

export async function verifyHash({ address, hash, signature }) {
  return viem.isAddressEqual(getAddress(address), await recoverAddress({ hash, signature }));
}

export async function verifyMessage({ address, message, signature }) {
  return viem.isAddressEqual(getAddress(address), await recoverMessageAddress({ message, signature }));
}

// --- EIP-712 --------------------------------------------------------------
//
// hashTypedData validates and encodes in one walk. Anything it does not
// recognise as valid ends the walk, and viem hashes (or throws) instead.
// Per `types` object (treated as immutable after first use), the schema's
// checks and type hashes are computed once.

const NOT_FAST = Symbol("not fast");
const zeros64 = "0".repeat(64);
const structNameRegex = /^[A-Za-z0-9_$:]+$/;
const solidityNameRegex = /^(u?int|bytes)[0-9]*$/;
const hexRegex = /^0x[0-9a-fA-F]*$/;

const isSolidityType = (type) =>
  type === "address" || type === "bool" || type === "string" || bytesRegex.test(type) || integerRegex.test(type);

const stripArraySuffix = (type) => {
  let end = type.length;
  while (type[end - 1] === "]") {
    const start = type.lastIndexOf("[", end - 2);
    if (start === -1 || !/^[0-9]*$/.test(type.slice(start + 1, end - 1))) break;
    end = start;
  }
  return type.slice(0, end);
};

// `keccak256(stringToHex(s))` without the hex, cached for repeated strings.
const keccakString = (s) => native.keccakUtf8(s, false);

const domainFieldsOf = (domain) => [
  domain?.name != null && { name: "name", type: "string" },
  domain?.version != null && { name: "version", type: "string" },
  domain?.chainId != null && { name: "chainId", type: "uint256" },
  domain?.verifyingContract != null && { name: "verifyingContract", type: "address" },
  domain?.salt != null && { name: "salt", type: "bytes32" },
].filter(Boolean);

const domainMaskOf = (domain) =>
  (domain.name != null ? 1 : 0) |
  (domain.version != null ? 2 : 0) |
  (domain.chainId != null ? 4 : 0) |
  (domain.verifyingContract != null ? 8 : 0) |
  (domain.salt != null ? 16 : 0);

// A schema: the merged `types`, checked as viem's validateTypedData checks
// struct names and field types, or null when that check throws.
// Per `types` object, a flat array of schemas indexed by the domain's field
// mask (0-31), slot 32 for a `types` that defines EIP712Domain itself.
const schemaOf = (userTypes, domain) => {
  let byMask = typedDataSchemas.get(userTypes);
  if (byMask === undefined) {
    byMask = new Array(33).fill(undefined);
    typedDataSchemas.set(userTypes, byMask);
  }
  const custom = Object.hasOwn(userTypes, "EIP712Domain");
  const slot = custom ? 32 : domainMaskOf(domain);
  let schema = byMask[slot];
  if (schema === undefined) {
    schema = buildSchema({ EIP712Domain: domainFieldsOf(domain), ...userTypes });
    byMask[slot] = schema;
  }
  return schema;
};
const typedDataSchemas = new WeakMap();

const buildSchema = (types) => {
  for (const type of Object.keys(types)) {
    if (!structNameRegex.test(type) || type === "address" || type === "bool" || type === "string" || solidityNameRegex.test(type)) return null;
    const struct = types[type];
    if (!Array.isArray(struct)) return null;
    for (const field of struct) {
      if (typeof field !== "object" || field === null || typeof field.type !== "string" || typeof field.name !== "string") return null;
      const base = stripArraySuffix(field.type);
      if (base === "int" || base === "uint") return null;
      if (!Object.hasOwn(types, base) && !isSolidityType(base)) return null;
    }
  }
  return { types, typeHashes: new Map(), structPlans: undefined };
};

const findTypeDependencies = (primaryType_, types, results) => {
  const primaryType = stripArraySuffix(primaryType_);
  if (results.has(primaryType) || types[primaryType] === undefined) return results;
  results.add(primaryType);
  for (const field of types[primaryType]) findTypeDependencies(field.type, types, results);
  return results;
};

const typeHashOf = (schema, primaryType) => {
  let hash = schema.typeHashes.get(primaryType);
  if (hash === undefined) {
    const { types } = schema;
    const unsorted = findTypeDependencies(primaryType, types, new Set());
    unsorted.delete(primaryType);
    let encoded = "";
    for (const type of [primaryType, ...Array.from(unsorted).sort()])
      encoded += `${type}(${types[type].map(({ name, type: t }) => `${t} ${name}`).join(",")})`;
    hash = native.keccakUtf8(encoded, false).slice(2);
    schema.typeHashes.set(primaryType, hash);
  }
  return hash;
};

// The 64 hex digits a field encodes to, or NOT_FAST.
const encodeTypedField = (schema, type, value) => {
  const { types } = schema;
  if (Object.hasOwn(types, type)) return structHashOf(schema, type, value);
  if (type === "string") return typeof value === "string" ? keccakString(value).slice(2) : NOT_FAST;
  if (type === "bytes") return keccak256(value).slice(2);
  if (type.endsWith("]")) {
    if (!Array.isArray(value)) return NOT_FAST;
    const open = type.lastIndexOf("[");
    const inner = type.slice(0, open);
    const length = type.slice(open + 1, -1);
    if (length && value.length !== Number.parseInt(length, 10)) return NOT_FAST;
    const isStruct = Object.hasOwn(types, inner);
    let words = "0x";
    for (const item of value) {
      if (isStruct && !item) return NOT_FAST;
      const word = encodeTypedField(schema, inner, item);
      if (word === NOT_FAST) return NOT_FAST;
      words += word;
    }
    return keccak256(words).slice(2);
  }
  if (type === "address") return native.addressWord(value, false) ?? NOT_FAST;
  if (type === "bool") {
    if (typeof value !== "boolean") return NOT_FAST;
    return value ? `${zeros64.slice(1)}1` : zeros64;
  }
  const integer = integerRegex.exec(type);
  if (integer) {
    if (!(typeof value === "bigint" || Number.isSafeInteger(value))) return NOT_FAST;
    const bits = BigInt(integer[2] ?? 256);
    const signed = integer[1] === "int";
    const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
    const min = signed ? -max - 1n : 0n;
    if (value > max || value < min) return NOT_FAST;
    const hex = (value < 0 ? (1n << 256n) + BigInt(value) : value).toString(16);
    return zeros64.slice(hex.length) + hex;
  }
  const bytes = bytesRegex.exec(type);
  if (bytes && bytes[1]) {
    if (typeof value !== "string" || value.length !== 2 + 2 * Number(bytes[1]) || !hexRegex.test(value)) return NOT_FAST;
    return value.slice(2).toLowerCase().padEnd(64, "0");
  }
  return NOT_FAST;
};

// Per struct type of a schema: its type hash and one encoder per field, so a
// call dispatches on no type strings.
const structPlanOf = (schema, primaryType) => {
  schema.structPlans ??= new Map();
  let plan = schema.structPlans.get(primaryType);
  if (plan === undefined) {
    const fields = schema.types[primaryType];
    plan = {
      prefix: `0x${typeHashOf(schema, primaryType)}`,
      names: fields.map((field) => field.name),
      encoders: fields.map((field) => fieldEncoderOf(schema, field.type)),
    };
    schema.structPlans.set(primaryType, plan);
  }
  return plan;
};

// `encodeTypedField` for one type, with the dispatch done once.
const fieldEncoderOf = (schema, type) => {
  if (Object.hasOwn(schema.types, type)) return (value) => structHashOf(schema, type, value);
  if (type === "string") return (value) => (typeof value === "string" ? keccakString(value).slice(2) : NOT_FAST);
  if (type === "address") return (value) => native.addressWord(value, false) ?? NOT_FAST;
  if (typeof type === "string" && !type.endsWith("]")) {
    const integer = integerRegex.exec(type);
    if (integer) {
      const bits = BigInt(integer[2] ?? 256);
      const signed = integer[1] === "int";
      const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
      const min = signed ? -max - 1n : 0n;
      return (value) => {
        if (!(typeof value === "bigint" || Number.isSafeInteger(value))) return NOT_FAST;
        if (value > max || value < min) return NOT_FAST;
        const hex = (value < 0 ? (1n << 256n) + BigInt(value) : value).toString(16);
        return zeros64.slice(hex.length) + hex;
      };
    }
  }
  return (value) => encodeTypedField(schema, type, value);
};

const structHashOf = (schema, primaryType, data) => {
  if (typeof data !== "object" || data === null) return NOT_FAST;
  const { prefix, names, encoders } = structPlanOf(schema, primaryType);
  let words = prefix;
  for (let i = 0; i < names.length; i++) {
    const word = encoders[i](data[names[i]]);
    if (word === NOT_FAST) return NOT_FAST;
    words += word;
  }
  return native.keccak256(words, false).slice(2);
};

// The message as one job program for `native.typedDataHash` (its format is
// in packages/viem/src/typed_data.rs): every keccak a struct, string or
// array needs becomes a job that the native side hashes level by level, in
// SIMD batches. A job's index and a count are one UTF-16 code unit each.
let program = "";
let jobCount = 0;
const MAX_UNIT = 0xffff;

const addJob = (job) => {
  if (jobCount === MAX_UNIT) return NOT_FAST;
  program += job;
  return `r${String.fromCharCode(jobCount++)}`;
};

const emitStruct = (schema, primaryType, data) => {
  if (typeof data !== "object" || data === null) return NOT_FAST;
  const plan = structPlanOf(schema, primaryType);
  plan.emitters ??= schema.types[primaryType].map((field) => fieldEmitterOf(schema, field.type));
  const { names, emitters } = plan;
  if (names.length > MAX_UNIT) return NOT_FAST;
  let job = `t${plan.prefix.slice(2)}${String.fromCharCode(names.length)}`;
  for (let i = 0; i < names.length; i++) {
    const piece = emitters[i](data[names[i]]);
    if (piece === NOT_FAST) return NOT_FAST;
    job += piece;
  }
  return addJob(job);
};

// One field's piece of a job: `w` and its word, `a` and an address's
// digits, or `r` and the job that hashes it.
const fieldEmitterOf = (schema, type) => {
  if (Object.hasOwn(schema.types, type)) return (value) => emitStruct(schema, type, value);
  if (type === "string")
    return (value) => {
      if (typeof value !== "string") return NOT_FAST;
      if (value.length > MAX_UNIT) return `w${keccakString(value).slice(2)}`;
      return addJob(`s${String.fromCharCode(value.length)}${value}`);
    };
  if (type === "address")
    return (value) =>
      typeof value === "string" && value.length === 42 && value.charCodeAt(0) === 48 && value.charCodeAt(1) === 120
        ? `a${value.slice(2)}`
        : NOT_FAST;
  if (type.endsWith("]")) {
    const open = type.lastIndexOf("[");
    const inner = type.slice(0, open);
    const length = type.slice(open + 1, -1);
    const expected = length ? Number.parseInt(length, 10) : -1;
    const isStruct = Object.hasOwn(schema.types, inner);
    const emitItem = fieldEmitterOf(schema, inner);
    return (value) => {
      if (!Array.isArray(value) || value.length > MAX_UNIT) return NOT_FAST;
      if (expected !== -1 && value.length !== expected) return NOT_FAST;
      let job = `h${String.fromCharCode(value.length)}`;
      for (const item of value) {
        if (isStruct && !item) return NOT_FAST;
        const piece = emitItem(item);
        if (piece === NOT_FAST) return NOT_FAST;
        job += piece;
      }
      return addJob(job);
    };
  }
  const encode = fieldEncoderOf(schema, type);
  return (value) => {
    const word = encode(value);
    return word === NOT_FAST ? NOT_FAST : `w${word}`;
  };
};

const typedDataProgramHash = (schema, domain, primaryType, message) => {
  program = "";
  jobCount = 0;
  const domainJob = emitStruct(schema, "EIP712Domain", domain);
  if (domainJob === NOT_FAST) return undefined;
  const messageJob = emitStruct(schema, primaryType, message);
  if (messageJob === NOT_FAST) return undefined;
  const hash = native.typedDataHash(`${program}F${domainJob[1]}${messageJob[1]}`);
  program = "";
  return hash;
};

export function hashTypedData(parameters) {
  const { domain = {}, message, primaryType, types } = parameters;
  if (
    typeof domain === "object" && domain !== null &&
    typeof types === "object" && types !== null &&
    typeof primaryType === "string" && primaryType !== "EIP712Domain"
  ) {
    const schema = schemaOf(types, domain);
    if (schema !== null && Object.hasOwn(schema.types, primaryType)) {
      // viem validates the whole message before it encodes any of it, so an
      // error the walk meets (from a `bytes` field, say) may not be the one
      // viem throws: the port of viem's decides.
      try {
        const hash = typedDataProgramHash(schema, domain, primaryType, message);
        if (hash !== undefined) return hash;
      } catch {}
    }
  }
  return jsAbi.hashTypedData(parameters);
}

export async function recoverTypedDataAddress(parameters) {
  const { domain, message, primaryType, signature, types } = parameters;
  return recoverAddress({ hash: hashTypedData({ domain, message, primaryType, types }), signature });
}

export async function verifyTypedData(parameters) {
  const { address, domain, message, primaryType, signature, types } = parameters;
  return viem.isAddressEqual(
    getAddress(address),
    await recoverTypedDataAddress({ domain, message, primaryType, signature, types }),
  );
}

// --- signature hashes -----------------------------------------------------

// viem exports this one function as each of the three names. An ABI item
// is formatted first; a signature viem can't normalize throws its error.
function toSignatureHash(fn) {
  const hash = native.signatureHash(typeof fn === "string" ? fn : formatAbiSignature(fn));
  if (hash === undefined) throw new viem.BaseError("Unable to normalize signature.");
  return hash;
}
export { toSignatureHash as toEventSelector, toSignatureHash as toEventHash, toSignatureHash as toFunctionHash };

export function toFunctionSelector(fn) {
  return toSignatureHash(fn).slice(0, 10);
}

// --- ABI encoding ---------------------------------------------------------
//
// viem's encoder, with each parameter list compiled once instead of per
// call, and address checks through the native checksum cache. A value it
// does not take as-is makes viem encode (or throw) instead.

const encodePlans = new WeakMap();

const compileEncode = (param) => {
  if (typeof param !== "object" || param === null || typeof param.type !== "string") return null;
  const { type } = param;
  const array = arrayTypeRegex.exec(type);
  if (array) {
    const length = array[2] ? Number(array[2]) : null;
    if (length === 0) return null;
    const child = compileEncode({ ...param, type: array[1] });
    if (child === null) return null;
    return { kind: "array", length, child, childType: array[1], dynamic: length === null || child.dynamic };
  }
  if (type === "tuple") {
    const { components } = param;
    if (!Array.isArray(components) || components.length === 0) return null;
    const compiled = [];
    for (const component of components) {
      const c = compileEncode(component);
      if (c === null) return null;
      c.name = component.name;
      compiled.push(c);
    }
    return { kind: "tuple", components: compiled, dynamic: compiled.some((c) => c.dynamic) };
  }
  if (type === "address" || type === "bool" || type === "string" || type === "bytes")
    return { kind: type, dynamic: type === "string" || type === "bytes" };
  const integer = integerRegex.exec(type);
  if (integer) {
    const bits = BigInt(integer[2] ?? 256);
    const signed = integer[1] === "int";
    const max = 2n ** (bits - (signed ? 1n : 0n)) - 1n;
    return { kind: "number", min: signed ? -max - 1n : 0n, max, signed, bytes: Number(bits) / 8, dynamic: false };
  }
  const bytes = bytesRegex.exec(type);
  if (bytes && bytes[1]) return { kind: "fixedBytes", size: Number(bytes[1]), dynamic: false };
  return null;
};

const encodePlanOf = (params) => {
  let plan = encodePlans.get(params);
  if (plan === undefined) {
    plan = [];
    for (let i = 0; i < params.length; i++) {
      const c = compileEncode(params[i]);
      if (c === null) {
        plan = null;
        break;
      }
      plan.push(c);
    }
    encodePlans.set(params, plan);
  }
  return plan;
};

const word = (value) => {
  const hex = value.toString(16);
  return zeros64.slice(hex.length) + hex;
};

// The last address encodeFast checked and its word, for one call's values
// only: a multicall's calls often share a target, and checking a
// checksummed address hashes it.
let checkedAddress = NOT_FAST;
let checkedAddressWord;

// Where encodeFast returns NOT_FAST at a value viem's encoder throws for,
// the error viem throws, else undefined: viem encodes values in the same
// order, so the first value encodeFast stops at is the one viem throws at.
let encodeError;
const failEncode = (error) => {
  encodeError = error;
  return NOT_FAST;
};

// The hex digits viem's `encode` writes for `value`, or NOT_FAST.
const encodeValue = (c, value) => {
  switch (c.kind) {
    case "address": {
      if (value === checkedAddress) return checkedAddressWord;
      const word = native.addressWord(value, false);
      if (word === undefined) return typeof value === "string" ? failEncode(() => new viem.InvalidAddressError({ address: value })) : NOT_FAST;
      checkedAddress = value;
      checkedAddressWord = word;
      return word;
    }
    case "bool":
      if (typeof value !== "boolean") {
        // An object's or symbol's text is viem's to make.
        if (value !== null && (typeof value === "object" || typeof value === "symbol" || typeof value === "function")) return NOT_FAST;
        return failEncode(() => new viem.BaseError(`Invalid boolean value: "${value}" (type: ${typeof value}). Expected: \`true\` or \`false\`.`));
      }
      return value ? `${zeros64.slice(1)}1` : zeros64;
    case "number": {
      if (!(typeof value === "bigint" || Number.isSafeInteger(value))) return NOT_FAST;
      if (value > c.max || value < c.min)
        return failEncode(
          () => new viem.IntegerOutOfRangeError({ max: c.max.toString(), min: c.min.toString(), signed: c.signed, size: c.bytes, value: value.toString() }),
        );
      const hex = (value < 0 ? (1n << 256n) + BigInt(value) : value).toString(16);
      return zeros64.slice(hex.length) + hex;
    }
    case "fixedBytes":
    case "bytes": {
      if (typeof value !== "string" || value.length % 2 !== 0 || !value.startsWith("0x") || value.indexOf("0x", 2) !== -1) return NOT_FAST;
      const data = value.slice(2);
      const length = data.length / 2;
      if (c.kind === "bytes") return word(length) + data.padEnd(Math.ceil(length / 32) * 64, "0");
      return length === c.size ? data.padEnd(64, "0") : NOT_FAST;
    }
    case "string": {
      if (typeof value !== "string") return NOT_FAST;
      const data = Buffer.from(value, "utf8").toString("hex");
      const remainder = data.length % 64;
      return word(data.length / 2) + data + (remainder ? zeros64.slice(remainder) : "");
    }
    case "array": {
      if (!Array.isArray(value)) return failEncode(() => new viem.InvalidArrayError(value));
      if (c.length !== null && value.length !== c.length)
        return failEncode(
          () => new viem.AbiEncodingArrayLengthMismatchError({ expectedLength: c.length, givenLength: value.length, type: `${c.childType}[${c.length}]` }),
        );
      const { child } = c;
      let data = "";
      if (child.dynamic) {
        let head = "";
        let offset = value.length * 32;
        for (let i = 0; i < value.length; i++) {
          const part = encodeValue(child, value[i]);
          if (part === NOT_FAST) return NOT_FAST;
          head += word(offset);
          data += part;
          offset += Math.ceil(part.length / 2);
        }
        data = head + data;
      } else {
        for (let i = 0; i < value.length; i++) {
          const part = encodeValue(child, value[i]);
          if (part === NOT_FAST) return NOT_FAST;
          data += part;
        }
      }
      return c.length === null ? word(value.length) + data : data;
    }
    case "tuple": {
      if (typeof value !== "object" || value === null) return NOT_FAST;
      const { components } = c;
      const isArray = Array.isArray(value);
      const parts = new Array(components.length);
      for (let i = 0; i < components.length; i++) {
        const part = encodeValue(components[i], value[isArray ? i : components[i].name]);
        if (part === NOT_FAST) return NOT_FAST;
        parts[i] = part;
      }
      if (c.dynamic) return encodeParts(components, parts);
      return parts.join("");
    }
  }
  return NOT_FAST;
};

const encodeParts = (compiled, parts) => {
  let offset = 0;
  for (let i = 0; i < parts.length; i++) offset += compiled[i].dynamic ? 32 : Math.ceil(parts[i].length / 2);
  let head = "";
  let tail = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (compiled[i].dynamic) {
      head += word(offset);
      tail += part;
      offset += Math.ceil(part.length / 2);
    } else head += part;
  }
  return head + tail;
};

// encodeAbiParameters without the fallback: the hex digits, or NOT_FAST.
const encodeFast = (params, values) => {
  encodeError = undefined;
  if (!Array.isArray(params) || !Array.isArray(values)) return NOT_FAST;
  if (params.length !== values.length)
    return failEncode(() => new viem.AbiEncodingLengthMismatchError({ expectedLength: params.length, givenLength: values.length }));
  const plan = encodePlanOf(params);
  if (plan === null) return NOT_FAST;
  checkedAddress = NOT_FAST;
  const parts = new Array(plan.length);
  for (let i = 0; i < plan.length; i++) {
    const part = encodeValue(plan[i], values[i]);
    if (part === NOT_FAST) return NOT_FAST;
    parts[i] = part;
  }
  return encodeParts(plan, parts);
};

export function encodeAbiParameters(params, values) {
  const data = encodeFast(params, values);
  if (data !== NOT_FAST) return `0x${data}`;
  if (encodeError !== undefined) throw encodeError();
  return jsAbi.encodeAbiParameters(params, values);
}

export function encodeFunctionData(parameters) {
  const { abi, args, functionName } = parameters;
  if (Array.isArray(abi) && !(abi.length === 1 && functionName?.startsWith?.("0x"))) {
    let item;
    let selector;
    if (functionName) {
      const compiled = compiledAbiOf(abi);
      const name = nameIndexOf(compiled, functionName);
      const entry = name >= 0 ? compiled.nameFunctions[name] : null;
      if (entry !== null) ({ item, selector } = entry);
    } else if (abi[0]?.type === "function") {
      item = abi[0];
      selector = tryOr(() => toFunctionSelector(formatAbiItem(item)), undefined);
    }
    if (item !== undefined && selector !== undefined) {
      if (!("inputs" in item && item.inputs)) return selector;
      const data = encodeFast(item.inputs, args ?? []);
      if (data !== NOT_FAST) return `${selector}${data}`;
      if (encodeError !== undefined) throw encodeError();
    }
  }
  return jsAbi.encodeFunctionData(parameters);
}

// One indexed argument's topic, as viem's encodeArg makes it.
// Per indexed param: a function from its value to its topic, or NOT_FAST.
const topicEncoders = new WeakMap();
const topicEncoderOf = (param) => {
  let encoder = topicEncoders.get(param);
  if (encoder !== undefined) return encoder;
  const { type } = param;
  if (type === "string") encoder = (value) => (typeof value === "string" ? keccakString(value) : NOT_FAST);
  else if (type === "bytes") encoder = (value) => keccak256(viem.toBytes(value));
  else if (type === "address") encoder = (value) => native.addressWord(value, true) ?? NOT_FAST;
  else if (type === "tuple" || arrayTypeRegex.test(type)) encoder = () => NOT_FAST;
  else {
    const plan = compileEncode(param);
    if (plan === null || plan.dynamic) encoder = () => NOT_FAST;
    else
      encoder = (value) => {
        const data = encodeValue(plan, value);
        return data === NOT_FAST ? NOT_FAST : `0x${data}`;
      };
  }
  topicEncoders.set(param, encoder);
  return encoder;
};
const encodeTopic = (param, value) => topicEncoderOf(param)(value);

const indexedInputsOf = (item) => {
  let inputs = indexedInputsByItem.get(item);
  if (inputs === undefined) {
    inputs = item.inputs.filter((param) => "indexed" in param && param.indexed);
    indexedInputsByItem.set(item, inputs);
  }
  return inputs;
};
const indexedInputsByItem = new WeakMap();

// An event item's indexed inputs and their topic encoders, or null when viem
// has to handle the item.
const eventEncoders = new WeakMap();
const eventEncoderFor = (item) => {
  if (!(item?.type === "event" && !item.anonymous && Array.isArray(item.inputs))) return null;
  let compiled = eventEncoders.get(item);
  if (compiled === undefined) {
    const indexedInputs = indexedInputsOf(item);
    const selector = tryOr(() => toSignatureHash(formatAbiItem(item)), undefined);
    compiled = { item, indexedInputs, encoders: indexedInputs.map(topicEncoderOf), selector };
    eventEncoders.set(item, compiled);
  }
  return compiled;
};

export function encodeEventTopics(parameters) {
  const { abi, eventName, args } = parameters;
  if (Array.isArray(abi)) {
    let compiled = null;
    if (!eventName) compiled = eventEncoderFor(abi[0]);
    else {
      const abiTables = compiledAbiOf(abi);
      const name = nameIndexOf(abiTables, eventName);
      if (name >= 0) compiled = abiTables.nameEvents[name];
    }
    if (compiled !== null) {
      const { item, indexedInputs, encoders } = compiled;
      const topics = [compiled.selector];
      // An item formatAbiItem rejects has no selector: viem throws for it.
      let ok = compiled.selector !== undefined;
      if (args) {
        const isArray = Array.isArray(args);
        // viem reads named args only when the object has one of its own.
        let named = false;
        if (!isArray) {
          for (const key in args) {
            if (Object.hasOwn(args, key)) {
              named = true;
              break;
            }
          }
        }
        if (isArray ? args.length > 0 : named) {
          for (let i = 0; ok && i < indexedInputs.length; i++) {
            const param = indexedInputs[i];
            const value = isArray ? args[i] : args[param.name];
            if (Array.isArray(value)) {
              const encoder = encoders[i];
              const list = new Array(value.length);
              for (let j = 0; ok && j < value.length; j++) {
                // viem's `map` keeps a hole a hole.
                if (!(j in value)) {
                  ok = false;
                  break;
                }
                const topic = encoder(value[j]);
                if (topic === NOT_FAST) ok = false;
                list[j] = topic;
              }
              topics.push(list);
            } else if (value === undefined || value === null) topics.push(null);
            else {
              const topic = encoders[i](value);
              if (topic === NOT_FAST) ok = false;
              topics.push(topic);
            }
          }
        }
      }
      if (ok) return topics;
    }
  }
  return jsAbi.encodeEventTopics(parameters);
}

// --- clients --------------------------------------------------------------

// viem's public client. Logs decode through envio's parseEventLogs,
// whatever the transport. Over `http` from envio/viem:
// - `readContract` sends the call from Rust (see http.js), batched through
//   multicall3 as viem would batch it, where viem would send it the same
//   way: no account, overrides, deployless multicall or chain request
//   format but Celo's and ZKsync's;
// - `getBlock`, `getTransaction`, `getTransactionReceipt` and `getLogs`
//   build their result from the reply as the addon indexed it (format.js),
//   where the chain has no formatter of its own for it, or OP Stack's,
//   Celo's or ZKsync's.
export function createPublicClient(parameters) {
  const { key = "public", name = "Public Client" } = parameters;
  const client = viem.createClient({ ...parameters, key, name, type: "publicClient" });
  // viem's `scope()` runs each extend again on a client whose requests carry
  // the scope's signal; the addon's would not, so a scope's reads are viem's.
  return client.extend((base) => publicActionsOf(base, base === client ? nativeCallsOf(client.transport) : undefined));
}

// viem's public actions bound to `client`, with these in their place:
// `getLogs`, `getContractEvents`, `getFilterChanges` and `getFilterLogs`,
// decoded by envio/viem, and, where `calls` sends the client's requests from
// Rust, the native reads. viem binds its actions to the client it extends,
// which has no actions, so each reaches the others through the module
// functions; here they are bound to that client with these (watchContractEvent
// calls getFilterChanges, multicall readContract, waitForTransactionReceipt
// getTransactionReceipt...), so they reach these.
const publicActionsOf = (client, calls) => {
  const getLogs = getLogsOf(client, calls, (parameters) => viemActions.getLogs(client, parameters));
  const actions = {
    getLogs,
    getContractEvents: (parameters) => getContractEvents(getLogs, parameters),
    getFilterChanges: filterLogsOf(client, calls, "eth_getFilterChanges"),
    getFilterLogs: filterLogsOf(client, calls, "eth_getFilterLogs"),
  };
  if (calls !== undefined) {
    const formatters = client.chain?.formatters;
    const contexts = formatContextsOf(formatters);
    // A call this path sends as viem's call would: no `from`, no formatter
    // that changes the request, no deployless multicall.
    const callsNatively =
      client.account === undefined &&
      addsNothingToACall(formatters?.transactionRequest) &&
      !(typeof client.batch?.multicall === "object" && client.batch.multicall.deployless);
    for (const [name, method, convert] of blockReads) actions[name] = blockReadOf(client, calls, name, method, convert, callsNatively);
    if (contexts.block) actions.getBlock = (parameters) => getBlockNatively(client, calls, contexts.block, parameters);
    if (contexts.transaction)
      actions.getTransaction = (parameters) => getTransactionNatively(client, calls, contexts.transaction, parameters);
    if (contexts.receipt)
      actions.getTransactionReceipt = (parameters) =>
        getTransactionReceiptNatively(client, calls, contexts.receipt, parameters);
    if (callsNatively) {
      const viemReadContract = (parameters) => viemActions.readContract(client, parameters);
      actions.readContract = (parameters) => readContractNatively(client, calls, viemReadContract, parameters);
      if (client.batch?.multicall) actions.call = (parameters) => callNatively(client, calls, parameters);
    }
  }
  const withOverrides = { ...client, ...actions };
  const rebound = viem.publicActions(withOverrides);
  rebound.multicall = multicallOf(withOverrides, rebound.multicall);
  return Object.assign(rebound, actions);
};

// viem's multicall (actions/public/multicall.ts), each contract's call
// encoded and its result decoded by envio/viem's encodeFunctionData and
// decodeFunctionResult, where the client batches no multicalls and the call
// is not deployless; otherwise `viemMulticall`.
const multicallOf = (client, viemMulticall) => async (parameters) => {
  const { account, authorizationList, allowFailure = true, blockHash, blockNumber, blockOverrides, blockTag, requireCanonical, stateOverride } =
    parameters;
  if (client.batch?.multicall || (parameters.deployless && !parameters.multicallAddress)) return viemMulticall(parameters);
  const contracts = parameters.contracts;
  const batchSize = parameters.batchSize ?? 1024;
  const multicallAddress = (() => {
    if (parameters.multicallAddress) return parameters.multicallAddress;
    if (client.chain) return viem.getChainContractAddress({ blockNumber, chain: client.chain, contract: "multicall3" });
    throw new Error("client chain not configured. multicallAddress is required.");
  })();
  const chunkedCalls = [[]];
  let currentChunk = 0;
  let currentChunkSize = 0;
  for (let i = 0; i < contracts.length; i++) {
    const { abi, address, args, functionName } = contracts[i];
    try {
      const callData = encodeFunctionData({ abi, args, functionName });
      currentChunkSize += (callData.length - 2) / 2;
      if (batchSize > 0 && currentChunkSize > batchSize && chunkedCalls[currentChunk].length > 0) {
        currentChunk++;
        currentChunkSize = (callData.length - 2) / 2;
        chunkedCalls[currentChunk] = [];
      }
      chunkedCalls[currentChunk].push({ allowFailure: true, callData, target: address });
    } catch (err) {
      const error = viem.getContractError(err, { abi, address, args, docsPath: "/docs/contract/multicall", functionName, sender: account });
      if (!allowFailure) throw error;
      chunkedCalls[currentChunk].push({ allowFailure: true, callData: "0x", target: address });
    }
  }
  // viem's getAction: the client's readContract, else viem's on the client.
  const readContract = client.readContract ?? ((parameters) => viemActions.readContract(client, parameters));
  const aggregate3Results = await Promise.allSettled(
    chunkedCalls.map((calls) =>
      readContract({
        address: multicallAddress,
        abi: viem.multicall3Abi,
        account,
        args: [calls],
        authorizationList,
        blockHash,
        blockNumber,
        blockOverrides,
        blockTag,
        functionName: "aggregate3",
        requireCanonical,
        stateOverride,
      }),
    ),
  );
  const results = [];
  for (let i = 0; i < aggregate3Results.length; i++) {
    const result = aggregate3Results[i];
    if (result.status === "rejected") {
      if (!allowFailure) throw result.reason;
      for (let j = 0; j < chunkedCalls[i].length; j++) results.push({ status: "failure", error: result.reason, result: undefined });
      continue;
    }
    const aggregate3Result = result.value;
    for (let j = 0; j < aggregate3Result.length; j++) {
      const { returnData, success } = aggregate3Result[j];
      const { callData } = chunkedCalls[i][j];
      const { abi, address, functionName, args } = contracts[results.length];
      try {
        if (callData === "0x") throw new viem.AbiDecodingZeroDataError();
        if (!success) throw new viem.RawContractError({ data: returnData });
        const result = decodeFunctionResult({ abi, args, data: returnData, functionName });
        results.push(allowFailure ? { result, status: "success" } : result);
      } catch (err) {
        const error = viem.getContractError(err, { abi, address, args, docsPath: "/docs/contract/multicall", functionName });
        if (!allowFailure) throw error;
        results.push({ error, result: undefined, status: "failure" });
      }
    }
  }
  if (results.length !== contracts.length) throw new viem.BaseError("multicall results mismatch");
  return results;
};

// Whether a chain's transactionRequest formatter leaves the request of a
// readContract this path takes (no fee, nonce or chain-specific fields) as
// viem's own formatter makes it: none, Celo's (a fee currency or CIP-64 fees
// only) and ZKsync's (EIP-712 fields only).
const addsNothingToACall = (formatter) =>
  formatter === undefined || formatter === celo.transactionRequest || formatter === zksync.transactionRequest;

// The client viem's call makes a call with: where the addon already made
// it (`requestOptions` with the answer it got), one that waits out no
// multicall batch, as the call already did, so viem's error and retries
// come when they would have; its calls still batch by that answer.
const callClientOf = (client, requestOptions) => {
  const multicall = client.batch?.multicall;
  if (!multicall || !answered(requestOptions)) return client;
  return { ...client, batch: { ...client.batch, multicall: { ...(typeof multicall === "object" ? multicall : {}), wait: 0 } } };
};

// `client`, its requests made with `signal`: for an action the addon
// failed (see sendIndexed).
const viemOnlyClient = (client, signal) => ({
  ...client,
  request: (args, options) => client.request(args, { ...options, signal }),
});

// The action's result from its reply, as viem's action makes it from the
// parsed reply: `notFound()` is thrown for a missing one.
const formatReply = (reply, context, notFound) => {
  if (reply instanceof IndexedReply) {
    const formatted = formatObject(reply, context);
    if (formatted !== undefined) return formatted;
    reply = reply.parse();
  }
  if (!reply) throw new NotFound(notFound());
  return viemFormat[context](reply);
};

// viem's getBlock (actions/public/getBlock.ts).
const getBlockNatively = async (client, calls, context, parameters) => {
  const fallback = (signal = viemOnly) => viemActions.getBlock(viemOnlyClient(client, signal), parameters);
  let method, params;
  try {
    const {
      blockHash,
      blockNumber,
      blockTag = client.experimental_blockTag ?? "latest",
      includeTransactions = false,
    } = parameters ?? {};
    if (blockHash) {
      method = "eth_getBlockByHash";
      params = [blockHash, includeTransactions];
    } else {
      method = "eth_getBlockByNumber";
      params = [blockNumber !== undefined ? viem.numberToHex(blockNumber) : blockTag, includeTransactions];
    }
    const notFound = () => new viem.BlockNotFoundError({ blockHash, blockNumber });
    const dedupe = Boolean(blockHash) || blockNumber !== undefined;
    return await sendIndexed(calls, method, params, (reply) => formatReply(reply, context, notFound), fallback, Indexing.values, dedupe);
  } catch (error) {
    if (method === undefined) return fallback();
    throw error;
  }
};

// viem's getBalance, getCode, getStorageAt and getTransactionCount
// (actions/public/*.ts): one request for an account's state at a block
// number or tag, its result converted as viem converts it; getBalance on a
// client that batches through multicall3 is a call, as viem's. A block hash
// is viem's.
const blockReads = [
  ["getBalance", "eth_getBalance", (balance) => BigInt(balance)],
  ["getCode", "eth_getCode", (hex) => (hex === "0x" ? undefined : hex)],
  ["getStorageAt", "eth_getStorageAt", (data) => data],
  ["getTransactionCount", "eth_getTransactionCount", (count) => viem.hexToNumber(count)],
];

const getEthBalancePlan = () => {
  const compiled = compiledAbiOf(viem.multicall3Abi);
  return compiled.nameFunctions[nameIndexOf(compiled, "getEthBalance")].outputsPlan;
};

const blockReadOf = (client, calls, name, method, convert, callsNatively) => async (parameters) => {
  const fallback = (signal = viemOnly) => viemActions[name](viemOnlyClient(client, signal), parameters);
  if (typeof parameters !== "object" || parameters === null) return fallback();
  const { address, blockHash, blockNumber, requireCanonical, slot } = parameters;
  if (blockHash !== undefined || requireCanonical !== undefined) return fallback();
  let { blockTag } = parameters;
  if (blockTag === undefined) blockTag = name === "getBalance" ? (client.experimental_blockTag ?? "latest") : "latest";
  let block;
  try {
    block = typeof blockNumber === "bigint" ? viem.numberToHex(blockNumber) : (blockTag ?? "latest");
  } catch {
    return fallback();
  }
  // As viem's: on a client that batches through multicall3, getBalance is
  // multicall3's getEthBalance, a call batched with the others.
  if (name === "getBalance" && client.batch?.multicall && client.chain?.contracts?.multicall3) {
    if (!callsNatively) return fallback();
    let data;
    try {
      data = encodeFunctionData({ abi: viem.multicall3Abi, functionName: "getEthBalance", args: [address] });
    } catch {
      return fallback();
    }
    let multicall;
    try {
      multicall = viem.getChainContractAddress({ blockNumber, chain: client.chain, contract: "multicall3" });
    } catch {}
    const to = client.chain.contracts.multicall3.address;
    // viem's getBalance with `requestOptions` on its call, as a readContract's
    // has, so the calls viem makes again batch together as they did here.
    const viaViem = async (requestOptions) => {
      const call = { to, data, blockNumber, blockTag, requestOptions };
      // viem's getAction: the client's call, else viem's on the client.
      const result = await (client.call ?? ((parameters) => viemActions.call(callClientOf(client, requestOptions), parameters)))(call);
      return decodeFunctionResult({ abi: viem.multicall3Abi, functionName: "getEthBalance", args: [address], data: result.data || "0x" });
    };
    return sendCall(client, calls, to, data, block, getEthBalancePlan(), viaViem, multicall, client.batch.multicall);
  }
  const params = name === "getStorageAt" ? [address, slot, block] : [address, block];
  // viem dedupes getCode's and getTransactionCount's request at a block number.
  const dedupe = (name === "getCode" || name === "getTransactionCount") && typeof blockNumber === "bigint";
  return sendIndexed(calls, method, params, (reply) => convert(reply instanceof IndexedReply ? reply.parse() : reply), fallback, Indexing.values, dedupe);
};

// viem's getTransaction (actions/public/getTransaction.ts).
const getTransactionNatively = async (client, calls, context, parameters) => {
  const fallback = (signal = viemOnly) => viemActions.getTransaction(viemOnlyClient(client, signal), parameters);
  let method, params;
  try {
    const { blockHash, blockNumber, blockTag: blockTag_, hash, index, sender, nonce } = parameters;
    const blockTag = blockTag_ || "latest";
    const blockNumberHex = blockNumber !== undefined ? viem.numberToHex(blockNumber) : undefined;
    if (hash) {
      method = "eth_getTransactionByHash";
      params = [hash];
    } else if (blockHash) {
      method = "eth_getTransactionByBlockHashAndIndex";
      params = [blockHash, viem.numberToHex(index)];
    } else if ((blockNumberHex || blockTag) && typeof index === "number") {
      method = "eth_getTransactionByBlockNumberAndIndex";
      params = [blockNumberHex || blockTag, viem.numberToHex(index)];
    } else if (sender && typeof nonce === "number") {
      method = "eth_getTransactionBySenderAndNonce";
      params = [sender, viem.numberToHex(nonce)];
    } else return fallback();
    const notFound = () => new viem.TransactionNotFoundError({ blockHash, blockNumber, blockTag, hash, index });
    const dedupe = method !== "eth_getTransactionByBlockNumberAndIndex" || blockNumberHex !== undefined;
    return await sendIndexed(calls, method, params, (reply) => formatReply(reply, context, notFound), fallback, Indexing.values, dedupe);
  } catch (error) {
    if (method === undefined) return fallback();
    throw error;
  }
};

// viem's getTransactionReceipt (actions/public/getTransactionReceipt.ts).
const getTransactionReceiptNatively = async (client, calls, context, parameters) => {
  const fallback = (signal = viemOnly) => viemActions.getTransactionReceipt(viemOnlyClient(client, signal), parameters);
  if (typeof parameters !== "object" || parameters === null) return fallback();
  const { hash } = parameters;
  const notFound = () => new viem.TransactionReceiptNotFoundError({ hash });
  return sendIndexed(
    calls,
    "eth_getTransactionReceipt",
    [hash],
    (reply) => formatReply(reply, context, notFound),
    fallback,
    Indexing.values,
    true,
  );
};

// viem's getLogs (actions/public/getLogs.ts), decoding with parseEventLogs
// above; paged by `blockRange`, viem's own.
const getLogsOf =
  (client, calls, viemGetLogs) =>
  async ({ address, blockHash, fromBlock, toBlock, event, events: events_, args, blockRange, strict: strict_ } = {}) => {
    if (blockRange !== undefined)
      return viemGetLogs({ address, blockHash, fromBlock, toBlock, event, events: events_, args, blockRange, strict: strict_ });
    const strict = strict_ ?? false;
    const events = events_ ?? (event ? eventListOf(event) : undefined);
    const topics = encodeEventFilterTopics({ args: events_ ? undefined : args, event, events: events_ });
    const params = blockHash
      ? [{ address, topics, blockHash }]
      : [
          {
            address,
            topics,
            fromBlock: typeof fromBlock === "bigint" ? viem.numberToHex(fromBlock) : fromBlock,
            toBlock: typeof toBlock === "bigint" ? viem.numberToHex(toBlock) : toBlock,
          },
        ];
    const formatLogs = (logs) => logs.map((log) => viem.formatLog(log));
    let merge;
    let topicAddresses;
    const formattedLogs =
      calls === undefined
        ? formatLogs(await client.request({ method: "eth_getLogs", params }))
        : await sendIndexed(
            calls,
            "eth_getLogs",
            params,
            (reply) => {
              if (!(reply instanceof IndexedReply)) return formatLogs(reply);
              if (!events) return formatList(reply, "log") ?? formatLogs(reply.parse());
              const built = replyLogsOf(reply, events, strict);
              if (built.logs === undefined) return formatLogs(reply.parse());
              merge = built.merge;
              topicAddresses = topicAddressesOf(reply);
              return built.logs;
            },
            async (signal) => formatLogs(await client.request({ method: "eth_getLogs", params }, { signal })),
            events ? Indexing.valuesAndTopicAddresses : Indexing.values,
          );
    if (!events) return formattedLogs;
    return parseLogs({ abi: events, args, logs: formattedLogs, strict }, merge, topicAddresses);
  };

// viem's getFilterChanges and getFilterLogs (actions/public/getFilterChanges.ts,
// getFilterLogs.ts): over `http` from envio/viem, the logs are built from the
// indexed reply, when the filter sends its requests through this client; an
// event filter's logs are decoded by parseEventLogs above.
const filterLogsOf = (client, calls, method) => async ({ filter }) => {
  const strict = method === "eth_getFilterChanges" ? "strict" in filter && filter.strict : (filter.strict ?? false);
  const params = [filter.id];
  const hasAbi = method === "eth_getFilterChanges" ? "abi" in filter && filter.abi : filter.abi;
  const onLogs = (logs, formattedLogs, merge, topicAddresses) => {
    if (method === "eth_getFilterChanges" && typeof logs[0] === "string") return logs;
    formattedLogs ??= logs.map((log) => viem.formatLog(log));
    if (!hasAbi) return formattedLogs;
    return parseLogs({ abi: filter.abi, eventName: filter.eventName, logs: formattedLogs, strict }, merge, topicAddresses);
  };
  if (calls === undefined || filter.request !== client.request)
    return onLogs(await filter.request({ method, params }));
  return sendIndexed(
    calls,
    method,
    params,
    (reply) => {
      if (!(reply instanceof IndexedReply)) return onLogs(reply);
      const { logs, merge } = hasAbi ? replyLogsOf(reply, filter.abi, strict) : { logs: formatList(reply, "log"), merge: undefined };
      return logs !== undefined ? onLogs(logs, logs, merge, topicAddressesOf(reply)) : onLogs(reply.parse());
    },
    async (signal) => onLogs(await client.request({ method, params }, { signal })),
    hasAbi ? Indexing.valuesAndTopicAddresses : Indexing.values,
  );
};

// viem's (actions/public/internal/encodeEventFilterTopics.ts).
const encodeEventFilterTopics = ({ args, event, events: events_ }) => {
  const events = events_ ?? (event ? [event] : undefined);
  if (!events) return [];
  const encoded = events.flatMap((event) => encodeEventTopics({ abi: [event], eventName: event.name, args }));
  if (event) return encoded;
  return [encoded];
};

// getLogs parses logs against an ABI it builds each call: `[event]`, or a
// contract's events. One array per event, and per ABI and event name, lets
// the compiled ABI cache hit, under its assumption that an ABI is not
// mutated after its first use.
const eventLists = new WeakMap();
const eventListOf = (event) => {
  if (typeof event !== "object" || event === null) return [event];
  let list = eventLists.get(event);
  if (list === undefined) {
    list = [event];
    eventLists.set(event, list);
  }
  return list;
};
const contractEvents = new WeakMap();

// viem's getContractEvents (actions/public/getContractEvents.ts), through
// the getLogs above.
const getContractEvents = async (getLogs, { abi, address, args, blockHash, eventName, fromBlock, toBlock, strict }) => {
  let byName = Array.isArray(abi) ? contractEvents.get(abi) : undefined;
  if (byName === undefined && Array.isArray(abi)) contractEvents.set(abi, (byName = new Map()));
  let selected = byName?.get(eventName);
  if (selected === undefined) {
    const event = eventName ? viem.getAbiItem({ abi, name: eventName }) : undefined;
    selected = { event, events: !event ? abi.filter((x) => x.type === "event") : undefined };
    byName?.set(eventName, selected);
  }
  const { event, events } = selected;
  return getLogs({ address, args, blockHash, event, events, fromBlock, toBlock, strict });
};

// A plan id the addon has no plan for: the call's result, or its part of an
// aggregate3 result, comes back for viem to read.
const UNDECODED = 0xffffffff;

// viem's call (actions/public/call.ts) of just `to` and `data` at a block,
// on a client that batches through multicall3: queued with the native calls,
// so it shares their aggregate3 call as viem's would; viem's call then reads
// its result, or its part, and makes its result or error.
const callNatively = (client, calls, parameters) => {
  const viemCall = (requestOptions) =>
    viemActions.call(callClientOf(client, requestOptions), requestOptions === undefined ? parameters : { ...parameters, requestOptions });
  if (typeof parameters !== "object" || parameters === null) return viemCall();
  const { to, data, blockNumber, blockTag, ...rest } = parameters;
  for (const key in rest) if (rest[key] !== undefined) return viemCall();
  if (typeof data !== "string" || typeof to !== "string" || !isAddress(to) || data.startsWith("0x82ad56cb")) return viemCall();
  let block;
  try {
    block = blockNumber !== undefined ? viem.numberToHex(blockNumber) : (blockTag ?? client.experimental_blockTag ?? "latest");
  } catch {
    return viemCall();
  }
  let multicall;
  try {
    multicall = viem.getChainContractAddress({ blockNumber, chain: client.chain, contract: "multicall3" });
  } catch {}
  return sendCall(client, calls, to, data, block, UNDECODED, viemCall, multicall, client.batch.multicall);
};

const readContractNatively = (client, calls, viemReadContract, parameters) => {
  // A call this path doesn't take is viem's; one it failed, viem's alone.
  const fallback = () => viemReadContract(parameters);
  if (typeof parameters !== "object" || parameters === null) return fallback();
  const { abi, address, args, functionName, blockNumber, blockTag, ...rest } = parameters;
  // viem's call destructures its parameters, so an undefined one is absent:
  // multicall passes each of its own.
  for (const key in rest) if (rest[key] !== undefined) return fallback();
  if (!Array.isArray(abi) || typeof functionName !== "string" || typeof address !== "string" || !isAddress(address))
    return fallback();
  const compiled = compiledAbiOf(abi);
  const name = nameIndexOf(compiled, functionName);
  const entry = name >= 0 ? compiled.nameFunctions[name] : null;
  if (entry === null || entry.outputsPlan < 0) return fallback();
  let data;
  try {
    data = encodeFunctionData({ abi, args, functionName });
  } catch {
    return fallback();
  }
  const block =
    blockNumber !== undefined ? viem.numberToHex(blockNumber) : (blockTag ?? client.experimental_blockTag ?? "latest");
  // As viem's call: without a multicall3 contract at that block (or a
  // chain), the call goes alone.
  let multicall;
  // viem never batches a call that is itself an aggregate3 call.
  if (client.batch?.multicall && client.chain && !data.startsWith("0x82ad56cb")) {
    try {
      multicall = viem.getChainContractAddress({ blockNumber, chain: client.chain, contract: "multicall3" });
    } catch {}
  }
  const retry = (requestOptions) => viemActions.readContract(callClientOf(client, requestOptions), { ...parameters, requestOptions });
  return sendCall(client, calls, address, data, block, entry.outputsPlan, retry, multicall, client.batch?.multicall);
};
