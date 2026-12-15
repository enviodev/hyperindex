// envio/viem: viem, with its hot functions run natively (packages/viem).
//
// Every export not defined below is viem's own. Each function defined below
// takes the common inputs on a native fast path and hands any other input to
// viem's function of the same name, so results and errors are viem's. The
// native side signals "not mine" by returning `undefined`.
import * as viem from "viem";
import { native } from "./native.js";
import { Cache } from "./cache.js";
import { formatAbiItem } from "viem/utils";

export * from "viem";

const addressRegex = /^0x[a-fA-F0-9]{40}$/;

// Digests asked for as bytes are written here and copied out with `slice`.
// Off-heap (an explicit ArrayBuffer), so the native side can hold its address.
const scratch = new Uint8Array(new ArrayBuffer(64));
const SCRATCH_OUT = 2;

// --- hashes ---------------------------------------------------------------

export function keccak256(value, to_) {
  const hash = native.keccak256(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 32);
  return hash === undefined ? viem.keccak256(value, to_) : hash;
}

export function sha256(value, to_) {
  const hash = native.sha256(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 32);
  return hash === undefined ? viem.sha256(value, to_) : hash;
}

export function ripemd160(value, to_) {
  const hash = native.ripemd160(value, to_ === "bytes" && SCRATCH_OUT);
  if (hash === true) return scratch.slice(0, 20);
  return hash === undefined ? viem.ripemd160(value, to_) : hash;
}

// --- addresses ------------------------------------------------------------

// Keyed by the input as given, so a hit skips lowercasing too.
const checksumCache = new Cache(8192);

// The EIP-55 form of a 42-character string, or undefined when it isn't `0x`
// and 40 hex digits.
const checksumOf = (address) => {
  if (!checksumCache.worthLooking()) return native.checksumAddress(address);
  let checksummed = checksumCache.get(address);
  if (checksummed === undefined) {
    checksummed = native.checksumAddress(address);
    if (checksummed !== undefined) checksumCache.set(address, checksummed);
  }
  return checksummed;
};

export function checksumAddress(address_, chainId) {
  if (!chainId && typeof address_ === "string" && address_.length === 42) {
    const checksummed = checksumOf(address_);
    if (checksummed !== undefined) return checksummed;
  }
  return viem.checksumAddress(address_, chainId);
}

export function getAddress(address, chainId) {
  if (!chainId && typeof address === "string" && address.length === 42) {
    const checksummed = checksumOf(address);
    if (checksummed !== undefined) return checksummed;
  }
  return viem.getAddress(address, chainId);
}

export function isAddress(address, options) {
  if (typeof address !== "string") return viem.isAddress(address, options);
  const { strict = true } = options ?? {};
  // A regex test of the 42 characters costs more than this whole native call.
  const kind = native.addressKind(address);
  return kind === 1 || kind === 2 || (kind === 3 && !strict);
}

export function getContractAddress(opts) {
  if (opts.opcode === "CREATE2") return getCreate2Address(opts);
  return getCreateAddress(opts);
}

export function getCreateAddress(opts) {
  const { from, nonce } = opts;
  if (typeof from === "string" && typeof nonce === "bigint" && nonce >= 0n) {
    const address = native.createAddress(from, nonce);
    if (address !== undefined) return address;
  }
  return viem.getCreateAddress(opts);
}

export function getCreate2Address(opts) {
  const { from, salt } = opts;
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
  return viem.getCreate2Address(opts);
}

// --- ENS ------------------------------------------------------------------

export function labelhash(label) {
  // An encoded label `[<hash>]` comes back with the digits as given, which
  // viem does without hashing.
  if (typeof label === "string" && label.charCodeAt(0) !== 91 /* [ */) {
    return native.labelhash(label, false);
  }
  return viem.labelhash(label);
}

export function namehash(name) {
  if (typeof name === "string") return native.namehash(name, false);
  return viem.namehash(name);
}

// --- messages -------------------------------------------------------------

export function hashMessage(message, to_) {
  const toBytes = to_ === "bytes";
  let hash;
  if (typeof message === "string") hash = native.hashMessage(message, toBytes);
  else if (message != null) hash = native.hashRawMessage(message.raw, toBytes);
  return hash === undefined ? viem.hashMessage(message, to_) : hash;
}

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

export function decodeAbiParameters(params, data) {
  if (Array.isArray(params)) {
    const values = decodeNative(params, data, 0);
    if (values !== undefined) return values;
  }
  return viem.decodeAbiParameters(params, data);
}

const abiTables = new WeakMap();

// Per ABI: its events by selector and functions by selector and by name, the
// first in ABI order winning as viem's `find` does.
const tablesOf = (abi) => {
  let tables = abiTables.get(abi);
  if (tables === undefined) {
    tables = { events: undefined, functions: undefined, byName: undefined, eventEncoders: undefined };
    abiTables.set(abi, tables);
  }
  return tables;
};

const eventsBySelector = (abi) => {
  const tables = tablesOf(abi);
  if (tables.events === undefined) {
    tables.events = new Map();
    for (const item of abi) {
      if (item?.type !== "event" || !("name" in item) || item.anonymous) continue;
      let selector;
      try {
        selector = viem.toEventSelector(formatAbiItem(item));
      } catch {
        continue;
      }
      if (!tables.events.has(selector)) tables.events.set(selector, { item, plan: undefined });
    }
  }
  return tables.events;
};

const topicRegex = /^0x[0-9a-fA-F]{64}$/;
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
      indexed.push({ param: x, argIndex: i, kind, single: kind === "decode" ? [x] : undefined });
    } else nonIndexed.push(x);
  });
  return { name: item.name, inputs, isUnnamed, indexed, nonIndexed, names: nonIndexed.map((x) => x.name) };
};

const decodeTopic = (index, topic) => {
  const { param, kind, single } = index;
  if (kind === "hashed") return topic;
  if (kind === "address") return native.topicAddress(topic);
  if (kind !== "decode" && topicRegex.test(topic)) {
    if (kind === "uint") return BigInt(topic);
    return topic.slice(0, 2 + Number(param.type.slice(5)) * 2).toLowerCase();
  }
  if (kind === "decode") return decodeNative(single, topic, 0)?.[0];
  return undefined;
};

export function decodeEventLog(parameters) {
  const { abi, data, strict, topics } = parameters;
  if ((strict ?? true) === true && Array.isArray(abi) && Array.isArray(topics) && topics[0]) {
    const entry = eventsBySelector(abi).get(topics[0]);
    if (entry !== undefined) {
      const plan = (entry.plan ??= eventPlan(entry.item));
      const args = plan?.isUnnamed ? [] : {};
      let ok = plan !== null;
      for (let i = 0; ok && i < plan.indexed.length; i++) {
        const topic = topics[i + 1];
        const index = plan.indexed[i];
        const value = topic ? decodeTopic(index, topic) : undefined;
        if (value === undefined) ok = false;
        else args[plan.isUnnamed ? index.argIndex : index.param.name] = value;
      }
      if (ok && plan.nonIndexed.length > 0) {
        const decoded = data && data !== "0x" ? decodeNative(plan.nonIndexed, data, 0) : undefined;
        if (decoded === undefined) ok = false;
        else if (plan.isUnnamed) {
          let dataIndex = 0;
          for (let i = 0; i < plan.inputs.length; i++)
            if (args[i] === undefined && dataIndex < decoded.length) args[i] = decoded[dataIndex++];
        } else for (let i = 0; i < plan.names.length; i++) args[plan.names[i]] = decoded[i];
      }
      if (ok) {
        let hasArgs = false;
        for (const _ in args) {
          hasArgs = true;
          break;
        }
        return { eventName: plan.name, args: hasArgs ? args : undefined };
      }
    }
  }
  return viem.decodeEventLog(parameters);
}

const functionsBySelector = (abi) => {
  const tables = tablesOf(abi);
  if (tables.functions === undefined) {
    tables.functions = new Map();
    for (const item of abi) {
      if (item?.type !== "function") continue;
      let selector;
      try {
        selector = viem.toFunctionSelector(formatAbiItem(item));
      } catch {
        continue;
      }
      if (!tables.functions.has(selector)) tables.functions.set(selector, item);
    }
  }
  return tables.functions;
};

export function decodeFunctionData(parameters) {
  const { abi, data } = parameters;
  // An odd digit count slices differently from how the whole decodes.
  if (Array.isArray(abi) && typeof data === "string" && data.length >= 10 && (data.length & 1) === 0 && data.startsWith("0x")) {
    const item = functionsBySelector(abi).get(data.slice(0, 10));
    if (item !== undefined) {
      const { inputs } = item;
      if (!("inputs" in item && inputs && inputs.length > 0)) return { functionName: item.name, args: undefined };
      const args = Array.isArray(inputs) ? decodeNative(inputs, data, 4) : undefined;
      if (args !== undefined) return { functionName: item.name, args };
    }
  }
  return viem.decodeFunctionData(parameters);
}

// Items named `name`, as getAbiItem filters them for a name that isn't hex.
const itemsByName = (abi, name) => {
  const tables = tablesOf(abi);
  tables.byName ??= new Map();
  let items = tables.byName.get(name);
  if (items === undefined) {
    items = abi.filter((item) => "name" in item && item.name === name);
    tables.byName.set(name, items);
  }
  return items;
};

export function decodeFunctionResult(parameters) {
  const { abi, functionName, data } = parameters;
  if (Array.isArray(abi)) {
    let item;
    if (!functionName) item = abi[0];
    else if (typeof functionName === "string" && !functionName.startsWith("0x")) {
      const items = itemsByName(abi, functionName);
      if (items.length === 1) item = items[0];
    }
    if (item?.type === "function" && Array.isArray(item.outputs)) {
      const values = decodeNative(item.outputs, data, 0);
      if (values !== undefined) return values.length > 1 ? values : values[0];
    }
  }
  return viem.decodeFunctionResult(parameters);
}

// --- signatures -----------------------------------------------------------

// The signer's public key (or, `asAddress`, its address) for a 32-byte hash
// and a signature, or undefined for viem to handle.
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

export async function recoverPublicKey({ hash, signature }) {
  return recoverWith(hash, signature, false) ?? viem.recoverPublicKey({ hash, signature });
}

export async function recoverAddress({ hash, signature }) {
  return recoverWith(hash, signature, true) ?? viem.recoverAddress({ hash, signature });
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
const stringHashes = new Cache(4096);
const keccakString = (s) => {
  if (s.length > 64 || !stringHashes.worthLooking()) return native.keccakUtf8(s, false);
  let hash = stringHashes.get(s);
  if (hash === undefined) {
    hash = native.keccakUtf8(s, false);
    stringHashes.set(s, hash);
  }
  return hash;
};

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
const schemaOf = (userTypes, domain) => {
  let byMask = typedDataSchemas.get(userTypes);
  if (byMask === undefined) {
    byMask = new Map();
    typedDataSchemas.set(userTypes, byMask);
  }
  const custom = Object.hasOwn(userTypes, "EIP712Domain");
  const mask = custom ? -1 : domainMaskOf(domain);
  let schema = byMask.get(mask);
  if (schema === undefined) {
    schema = buildSchema({ EIP712Domain: domainFieldsOf(domain), ...userTypes });
    if (schema) schema.defaultDomain = !custom;
    byMask.set(mask, schema);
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
  return { types, typeHashes: new Map(), defaultDomain: false, domainHashes: new Cache(256), structPlans: undefined };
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

// The domain separator, cached by value for the default domain types.
const domainHashOf = (schema, domain) => {
  if (!schema.defaultDomain || !schema.domainHashes.worthLooking()) return structHashOf(schema, "EIP712Domain", domain);
  const { name, version, chainId, verifyingContract, salt } = domain;
  const key = `${typeof name}${String(name).length}:${name}|${typeof version}${String(version).length}:${version}|${typeof chainId}${chainId}|${typeof verifyingContract}${verifyingContract}|${typeof salt}${salt}`;
  let hash = schema.domainHashes.get(key);
  if (hash === undefined) {
    hash = structHashOf(schema, "EIP712Domain", domain);
    if (hash !== NOT_FAST) schema.domainHashes.set(key, hash);
  }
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
      // viem throws: viem decides.
      try {
        const domainHash = domainHashOf(schema, domain);
        const structHash = domainHash === NOT_FAST ? NOT_FAST : structHashOf(schema, primaryType, message);
        if (structHash !== NOT_FAST) return keccak256(`0x1901${domainHash}${structHash}`);
      } catch {}
    }
  }
  return viem.hashTypedData(parameters);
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

const signatureHashes = new Cache(8192);

// keccak256 of a normalized signature string, or undefined where viem's
// normalizer throws.
const signatureHashOf = (signature) => {
  if (!signatureHashes.worthLooking()) return native.signatureHash(signature);
  let hash = signatureHashes.get(signature);
  if (hash === undefined) {
    hash = native.signatureHash(signature);
    if (hash !== undefined) signatureHashes.set(signature, hash);
  }
  return hash;
};

// viem exports this one function as each of the three names.
function toSignatureHash(fn) {
  return (typeof fn === "string" ? signatureHashOf(fn) : undefined) ?? viem.toEventSelector(fn);
}
export { toSignatureHash as toEventSelector, toSignatureHash as toEventHash, toSignatureHash as toFunctionHash };

export function toFunctionSelector(fn) {
  const hash = typeof fn === "string" ? signatureHashOf(fn) : undefined;
  return hash === undefined ? viem.toFunctionSelector(fn) : hash.slice(0, 10);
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
    return { kind: "array", length, child, dynamic: length === null || child.dynamic };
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
    return { kind: "number", min: signed ? -max - 1n : 0n, max, dynamic: false };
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

// The hex digits viem's `encode` writes for `value`, or NOT_FAST.
const encodeValue = (c, value) => {
  switch (c.kind) {
    case "address":
      return native.addressWord(value, false) ?? NOT_FAST;
    case "bool":
      if (typeof value !== "boolean") return NOT_FAST;
      return value ? `${zeros64.slice(1)}1` : zeros64;
    case "number": {
      if (!(typeof value === "bigint" || Number.isSafeInteger(value)) || value > c.max || value < c.min) return NOT_FAST;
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
      if (!Array.isArray(value) || (c.length !== null && value.length !== c.length)) return NOT_FAST;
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
  if (!Array.isArray(params) || !Array.isArray(values) || params.length !== values.length) return NOT_FAST;
  const plan = encodePlanOf(params);
  if (plan === null) return NOT_FAST;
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
  return data === NOT_FAST ? viem.encodeAbiParameters(params, values) : `0x${data}`;
}

// The one ABI item `name` names, or undefined when there is none or several
// (getAbiItem then picks among overloads by the arguments).
const onlyItemNamed = (abi, name) => {
  if (typeof name !== "string" || name.startsWith("0x")) return undefined;
  const items = itemsByName(abi, name);
  return items.length === 1 ? items[0] : undefined;
};

const itemSelectors = new WeakMap();
const selectorOf = (item, toSelector) => {
  let selector = itemSelectors.get(item);
  if (selector === undefined) {
    selector = toSelector(formatAbiItem(item));
    itemSelectors.set(item, selector);
  }
  return selector;
};

export function encodeFunctionData(parameters) {
  const { abi, args, functionName } = parameters;
  if (Array.isArray(abi) && !(abi.length === 1 && functionName?.startsWith?.("0x"))) {
    const item = functionName ? onlyItemNamed(abi, functionName) : abi[0];
    if (item?.type === "function") {
      const selector = selectorOf(item, toFunctionSelector);
      if (!("inputs" in item && item.inputs)) return selector;
      const data = encodeFast(item.inputs, args ?? []);
      if (data !== NOT_FAST) return `${selector}${data}`;
    }
  }
  return viem.encodeFunctionData(parameters);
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
    compiled = { item, indexedInputs, encoders: indexedInputs.map(topicEncoderOf), selector: undefined };
    eventEncoders.set(item, compiled);
  }
  return compiled;
};
const eventEncoderOf = (abi, name) => {
  const tables = tablesOf(abi);
  tables.eventEncoders ??= new Map();
  let compiled = tables.eventEncoders.get(name);
  if (compiled === undefined) {
    compiled = eventEncoderFor(onlyItemNamed(abi, name));
    tables.eventEncoders.set(name, compiled);
  }
  return compiled;
};

export function encodeEventTopics(parameters) {
  const { abi, eventName, args } = parameters;
  if (Array.isArray(abi)) {
    const compiled = eventName ? eventEncoderOf(abi, eventName) : eventEncoderFor(abi[0]);
    if (compiled !== null) {
      const { item, indexedInputs, encoders } = compiled;
      // The selector goes first but is computed last, as in viem: an item
      // that formatAbiItem rejects fails after its args are encoded.
      const topics = [undefined];
      let ok = true;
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
      if (ok) {
        topics[0] = compiled.selector ??= selectorOf(item, toSignatureHash);
        return topics;
      }
    }
  }
  return viem.encodeEventTopics(parameters);
}
