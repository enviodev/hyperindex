// envio/viem's ABI codec and typed-data hash in JavaScript: the shapes, values and
// errors the native codec leaves to it. Ported from viem 2.58.13's
// `utils/abi`, `utils/cursor` and `utils/signature/hashTypedData` (MIT), step for step, so every input decodes
// or encodes to the value viem returns or throws the error viem throws. It
// calls envio/viem's own hashes, selectors and address checks, never viem's
// version of a function envio/viem defines.

import * as viem from "./vendor/js/index.js";
import { formatAbiItem } from "./vendor/js/utils.js";
import { checksumAddress, isAddress, keccak256, toEventSelector, toFunctionSelector } from "./index.js";

const bytesRegex = /^bytes([1-9]|1[0-9]|2[0-9]|3[0-2])?$/;
const integerRegex =
  /^(u?int)(8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?$/;
const arrayTypeRegex = /^(.*)\[(\d+)?\]$/;

// --- cursor ---------------------------------------------------------------
//
// viem does not export its cursor errors; these are the same classes.

export class NegativeOffsetError extends viem.BaseError {
  constructor({ offset }) {
    super(`Offset \`${offset}\` cannot be negative.`, { name: "NegativeOffsetError" });
  }
}

export class PositionOutOfBoundsError extends viem.BaseError {
  constructor({ length, position }) {
    super(`Position \`${position}\` is out of bounds (\`0 < position < ${length}\`).`, { name: "PositionOutOfBoundsError" });
  }
}

export class RecursiveReadLimitExceededError extends viem.BaseError {
  constructor({ count, limit }) {
    super(`Recursive read limit of \`${limit}\` exceeded (recursive read count: \`${count}\`).`, {
      name: "RecursiveReadLimitExceededError",
    });
  }
}

class Cursor {
  constructor(bytes) {
    this.bytes = bytes;
    this._dataView = undefined;
    this.position = 0;
    this.positionReads = undefined;
    this.recursiveReadCount = 0;
    this.recursiveReadLimit = 8_192;
  }
  get dataView() {
    this._dataView ??= new DataView(this.bytes.buffer ?? this.bytes, this.bytes.byteOffset, this.bytes.byteLength);
    return this._dataView;
  }
  assertReadLimit() {
    if (this.recursiveReadCount >= this.recursiveReadLimit)
      throw new RecursiveReadLimitExceededError({ count: this.recursiveReadCount + 1, limit: this.recursiveReadLimit });
  }
  assertPosition(position) {
    if (position < 0 || position > this.bytes.length - 1)
      throw new PositionOutOfBoundsError({ length: this.bytes.length, position });
  }
  readBytes(length, size) {
    this.assertReadLimit();
    this._touch();
    const position = this.position;
    this.assertPosition(position + length - 1);
    const value = this.bytes.subarray(position, position + length);
    this.position += size ?? length;
    return value;
  }
  setPosition(position) {
    this.assertPosition(position);
    this.position = position;
  }
  _touch() {
    const index = this.position >>> 3;
    let reads = this.positionReads;
    if (!reads || index >= reads.length) {
      const next = new Uint8Array(Math.max(index + 1, (reads?.length ?? 8) * 2));
      if (reads) next.set(reads);
      reads = this.positionReads = next;
    }
    const mask = 1 << (this.position & 7);
    if (reads[index] & mask) this.recursiveReadCount++;
    else reads[index] |= mask;
  }
}

// --- decodeAbiParameters ----------------------------------------------------

const getArrayComponents = (type) => {
  const matches = type.match(arrayTypeRegex);
  return matches ? [matches[2] ? Number(matches[2]) : null, matches[1]] : undefined;
};

export function decodeAbiParameters(params, data) {
  const bytes = typeof data === "string" ? viem.hexToBytes(data) : data;
  const cursor = new Cursor(bytes);
  if (viem.size(bytes) === 0 && params.length > 0) throw new viem.AbiDecodingZeroDataError();
  if (viem.size(data) && viem.size(data) < 32)
    throw new viem.AbiDecodingDataSizeTooSmallError({
      data: typeof data === "string" ? data : viem.bytesToHex(data),
      params,
      size: viem.size(data),
    });
  const budget = { limit: bytes.length * 32, used: 0 };
  let consumed = 0;
  const values = [];
  for (let i = 0; i < params.length; ++i) {
    const param = compileDecoding(params[i]);
    cursor.position = consumed;
    values.push(decodeParameter(cursor, param, budget, 0));
    consumed += lastSize;
  }
  return values;
}

function compileDecoding(param) {
  const compiled = {
    dynamic: false,
    kind: "invalid",
    param,
    child: undefined,
    length: null,
    components: undefined,
    unnamed: false,
    size: 0,
    signed: false,
  };
  if (typeof param !== "object" || param === null) return compiled;
  const { type } = param;
  if (typeof type !== "string") return compiled;
  const arrayComponents = getArrayComponents(type);
  if (arrayComponents) {
    const [length, innerType] = arrayComponents;
    compiled.kind = "array";
    compiled.length = length;
    compiled.child = compileDecoding({ ...param, type: innerType });
    compiled.dynamic = length === null || compiled.child.dynamic;
    return compiled;
  }
  if (type === "tuple") {
    compiled.kind = "tuple";
    const { components } = param;
    if (!Array.isArray(components) || !components.every((component) => typeof component === "object")) return compiled;
    compiled.components = components.map(compileDecoding);
    compiled.unnamed = components.length === 0 || components.some(({ name }) => !name);
    compiled.dynamic = compiled.components.some(({ dynamic }) => dynamic);
    return compiled;
  }
  if (type === "address") compiled.kind = "address";
  else if (type === "bool") compiled.kind = "bool";
  else if (type.startsWith("bytes")) {
    const [_, size] = type.split("bytes");
    if (size) {
      compiled.kind = "fixedBytes";
      compiled.size = Number.parseInt(size, 10);
    } else {
      compiled.kind = "bytes";
      compiled.dynamic = type === "bytes";
    }
  } else if (type.startsWith("uint") || type.startsWith("int")) {
    compiled.kind = "number";
    compiled.signed = type.startsWith("int");
    compiled.size = Number.parseInt(type.split("int")[1] || "256", 10);
  } else if (type === "string") {
    compiled.kind = "string";
    compiled.dynamic = true;
  }
  return compiled;
}

// The head bytes the last decoded parameter took.
let lastSize = 0;

function decodeParameter(cursor, param, budget, staticPosition) {
  lastSize = 32;
  switch (param.kind) {
    case "address":
      return checksumAddress(viem.bytesToHex(cursor.readBytes(32).subarray(12)));
    case "array":
      return decodeArray(cursor, param, budget, staticPosition);
    case "bool":
      return decodeBool(cursor);
    case "bytes":
      return decodeBytes(cursor, budget, staticPosition);
    case "fixedBytes":
      return viem.bytesToHex(cursor.readBytes(param.size, 32));
    case "number":
      return decodeNumber(cursor, param);
    case "string":
      return decodeString(cursor, budget, staticPosition);
    case "tuple":
      return decodeTuple(cursor, param, budget, staticPosition);
  }
  // Throws the same `TypeError` as reading a malformed parameter's type.
  const type = param.param.type;
  getArrayComponents(type);
  throw new viem.InvalidAbiDecodingTypeError(type, { docsPath: "/docs/contract/decodeAbiParameters" });
}

let decoder;

const readNumber = (cursor) => wordToNumber(cursor.readBytes(32));

function wordToNumber(word, signed) {
  let high = 0;
  for (let i = 0; i < 25; i++) high |= word[i];
  if (high === 0 && word[25] < 0x20)
    return ((word[25] << 16) | (word[26] << 8) | word[27]) * 0x1_0000_0000 + (((word[28] << 24) | (word[29] << 16) | (word[30] << 8) | word[31]) >>> 0);
  return viem.bytesToNumber(word, { signed });
}

function decodeArray(cursor, param, budget, staticPosition) {
  const child = param.child;
  if (param.length === null) {
    const offset = readNumber(cursor);
    const start = staticPosition + offset;
    const startOfData = start + 32;
    cursor.setPosition(start);
    const length = readNumber(cursor);
    let consumed = 0;
    const value = [];
    for (let i = 0; i < length; ++i) {
      cursor.setPosition(startOfData + (child.dynamic ? i * 32 : consumed));
      value.push(decodeParameter(cursor, child, budget, startOfData));
      consumed += lastSize;
      if (lastSize === 0) {
        cursor.assertReadLimit();
        cursor._touch();
      }
    }
    cursor.setPosition(staticPosition + 32);
    lastSize = 32;
    return value;
  }
  if (child.dynamic) {
    const offset = readNumber(cursor);
    const start = staticPosition + offset;
    const value = [];
    for (let i = 0; i < param.length; ++i) {
      cursor.setPosition(start + i * 32);
      value.push(decodeParameter(cursor, child, budget, start));
    }
    cursor.setPosition(staticPosition + 32);
    lastSize = 32;
    return value;
  }
  let consumed = 0;
  const value = [];
  for (let i = 0; i < param.length; ++i) {
    value.push(decodeParameter(cursor, child, budget, staticPosition + consumed));
    consumed += lastSize;
    if (lastSize === 0) {
      cursor.assertReadLimit();
      cursor._touch();
    }
  }
  lastSize = consumed;
  return value;
}

function decodeBool(cursor) {
  const value = cursor.readBytes(32);
  let high = 0;
  for (let i = 0; i < 31; i++) high |= value[i];
  if (high === 0 && value[31] <= 1) return value[31] === 1;
  return viem.bytesToBool(value, { size: 32 });
}

function decodeBytes(cursor, budget, staticPosition) {
  const offset = readNumber(cursor);
  cursor.setPosition(staticPosition + offset);
  const length = readNumber(cursor);
  if (length === 0) {
    cursor.setPosition(staticPosition + 32);
    return "0x";
  }
  const data = cursor.readBytes(length);
  budget.used += length;
  if (budget.used > budget.limit) throw new viem.AbiDecodingSizeLimitExceededError({ limit: budget.limit });
  cursor.setPosition(staticPosition + 32);
  return viem.bytesToHex(data);
}

function decodeNumber(cursor, param) {
  const { signed, size } = param;
  const position = cursor.position;
  const value = cursor.readBytes(32);
  if (!(size > 48)) return wordToNumber(value, signed);
  const view = cursor.dataView;
  const result =
    (view.getBigUint64(position) << 192n) |
    (view.getBigUint64(position + 8) << 128n) |
    (view.getBigUint64(position + 16) << 64n) |
    view.getBigUint64(position + 24);
  if (signed && value[0] >= 0x80) return result - (1n << 256n);
  return result;
}

function decodeTuple(cursor, param, budget, staticPosition) {
  const { components, unnamed } = param;
  if (!components) {
    // Throws the same `TypeError` as reading a malformed tuple's components.
    readComponents(param.param);
    throw new viem.InvalidAbiDecodingTypeError(param.param.type, { docsPath: "/docs/contract/decodeAbiParameters" });
  }
  const value = unnamed ? [] : {};
  let consumed = 0;
  if (param.dynamic) {
    const offset = readNumber(cursor);
    const start = staticPosition + offset;
    for (let i = 0; i < components.length; ++i) {
      const component = components[i];
      cursor.setPosition(start + consumed);
      const data = decodeParameter(cursor, component, budget, start);
      consumed += lastSize;
      value[unnamed ? i : component.param.name] = data;
    }
    cursor.setPosition(staticPosition + 32);
    lastSize = 32;
    return value;
  }
  for (let i = 0; i < components.length; ++i) {
    const component = components[i];
    const data = decodeParameter(cursor, component, budget, staticPosition);
    value[unnamed ? i : component.param.name] = data;
    consumed += lastSize;
  }
  lastSize = consumed;
  return value;
}

// viem's own helper, for the `TypeError` its reads throw.
function readComponents(param) {
  return param.components.length === 0 || param.components.some(({ name }) => !name);
}

function decodeString(cursor, budget, staticPosition) {
  const offset = readNumber(cursor);
  const start = staticPosition + offset;
  cursor.setPosition(start);
  const length = readNumber(cursor);
  if (length === 0) {
    cursor.setPosition(staticPosition + 32);
    return "";
  }
  const data = cursor.readBytes(length, 32);
  budget.used += length;
  if (budget.used > budget.limit) throw new viem.AbiDecodingSizeLimitExceededError({ limit: budget.limit });
  const value = (decoder ??= new TextDecoder("utf-8", { ignoreBOM: true })).decode(data);
  cursor.setPosition(staticPosition + 32);
  return value;
}

// --- encodeAbiParameters ----------------------------------------------------

export function encodeAbiParameters(params, values) {
  if (params.length !== values.length)
    throw new viem.AbiEncodingLengthMismatchError({ expectedLength: params.length, givenLength: values.length });
  const compiled = new Array(params.length);
  const parts = new Array(params.length);
  for (let i = 0; i < params.length; i++) {
    compiled[i] = compileEncoding(params[i]);
    parts[i] = encode(compiled[i], values[i]);
  }
  return ["0x", encodeParts(compiled, parts)].join("");
}

const zeros = "0".repeat(64);
const integerBounds = new Map();

function compileEncoding(param) {
  const compiled = {
    child: undefined,
    components: undefined,
    dynamic: false,
    kind: "other",
    length: null,
    max: 0n,
    min: 0n,
    param,
    signed: false,
    size: 0,
  };
  if (typeof param !== "object" || param === null) return compiled;
  const { type } = param;
  if (typeof type !== "string") return compiled;
  const arrayComponents = getArrayComponents(type);
  if (arrayComponents) {
    const [length, innerType] = arrayComponents;
    const child = compileEncoding({ ...param, type: innerType });
    compiled.kind = "array";
    compiled.length = length;
    compiled.child = child;
    compiled.dynamic = length === null || child.dynamic;
    return compiled;
  }
  if (type === "tuple") {
    const { components } = param;
    if (components === undefined || components === null) return compiled;
    compiled.kind = "tuple";
    compiled.components = Array.from({ length: components.length }, (_, i) => compileEncoding(components[i]));
    compiled.dynamic = compiled.components.some(({ dynamic }) => dynamic);
    return compiled;
  }
  if (type === "address") compiled.kind = "address";
  else if (type === "bool") compiled.kind = "bool";
  else if (type.startsWith("uint") || type.startsWith("int")) {
    const signed = type.startsWith("int");
    const [, , size = "256"] = integerRegex.exec(type) ?? [];
    const key = signed ? `i${size}` : size;
    let bounds = integerBounds.get(key);
    if (!bounds) {
      const max = 2n ** (BigInt(size) - (signed ? 1n : 0n)) - 1n;
      bounds = [signed ? -max - 1n : 0n, max];
      integerBounds.set(key, bounds);
    }
    compiled.kind = "number";
    compiled.signed = signed;
    compiled.size = Number(size);
    compiled.min = bounds[0];
    compiled.max = bounds[1];
  } else if (type.startsWith("bytes")) {
    compiled.kind = "bytes";
    compiled.size = bytesRegex.test(type) ? Number(type.slice(5)) : -1;
    compiled.dynamic = !type.split("bytes")[1];
  } else if (type === "string") {
    compiled.kind = "string";
    compiled.dynamic = true;
  }
  return compiled;
}

function encode(compiled, value) {
  const { kind, param } = compiled;
  if (kind === "array") return encodeArrayValue(compiled, value);
  if (kind === "tuple") return encodeTupleValue(compiled, value);
  if (kind === "address") {
    if (!isAddress(value)) throw new viem.InvalidAddressError({ address: value });
    return `000000000000000000000000${value.toLowerCase().slice(2)}`;
  }
  if (kind === "bool") {
    if (typeof value !== "boolean")
      throw new viem.BaseError(`Invalid boolean value: "${value}" (type: ${typeof value}). Expected: \`true\` or \`false\`.`);
    return value ? `${zeros.slice(1)}1` : zeros;
  }
  if (kind === "bytes") {
    const { size } = compiled;
    if (typeof value === "string" && value.length % 2 === 0 && value.startsWith("0x") && value.indexOf("0x", 2) === -1) {
      const data = value.slice(2);
      const length = data.length / 2;
      if (size === 0) return word(length) + data.padEnd(Math.ceil(length / 32) * 64, "0");
      if (length === size) return data.padEnd(64, "0");
    }
    return encodeBytes(value, { param }).encoded.slice(2);
  }
  if (kind === "number") {
    const { max, min, signed, size } = compiled;
    if (value > max || value < min)
      throw new viem.IntegerOutOfRangeError({
        max: max.toString(),
        min: min.toString(),
        signed,
        size: size / 8,
        value: value.toString(),
      });
    if (typeof value !== "bigint" && !(typeof value === "number" && Number.isSafeInteger(value)))
      return viem.numberToHex(value, { size: 32, signed }).slice(2);
    const hex = (value < 0 ? (1n << 256n) + BigInt(value) : value).toString(16);
    return zeros.slice(hex.length) + hex;
  }
  if (kind === "string") {
    const data = viem.stringToHex(value).slice(2);
    const remainder = data.length % 64;
    return word(data.length / 2) + data + (remainder ? zeros.slice(remainder) : "");
  }
  const type = param.type;
  getArrayComponents(type);
  if (type === "tuple") param.components.length;
  throw new viem.InvalidAbiEncodingTypeError(type, { docsPath: "/docs/contract/encodeAbiParameters" });
}

function encodeArrayValue(compiled, value) {
  const { length } = compiled;
  const child = compiled.child;
  if (!Array.isArray(value)) throw new viem.InvalidArrayError(value);
  if (length !== null && value.length !== length)
    throw new viem.AbiEncodingArrayLengthMismatchError({
      expectedLength: length,
      givenLength: value.length,
      type: `${child.param.type}[${length}]`,
    });
  const dynamicChild = value.length === 0 ? isDynamicType(child.param) : child.dynamic;
  let data = "";
  if (dynamicChild) {
    let head = "";
    let offset = value.length * 32;
    for (let i = 0; i < value.length; i++) {
      const part = encode(child, value[i]);
      head += word(offset);
      data += part;
      offset += Math.ceil(part.length / 2);
    }
    data = head + data;
  } else for (let i = 0; i < value.length; i++) data += encode(child, value[i]);
  if (length === null) return word(value.length) + data;
  return data;
}

function encodeTupleValue(compiled, value) {
  const components = compiled.components;
  const isArray = Array.isArray(value);
  const parts = new Array(components.length);
  for (let i = 0; i < components.length; i++) {
    const component = components[i];
    parts[i] = encode(component, value[isArray ? i : component.param.name]);
  }
  if (compiled.dynamic) return encodeParts(components, parts);
  let data = "";
  for (let i = 0; i < parts.length; i++) data += parts[i];
  return data;
}

function encodeParts(compiled, parts) {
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
}

function word(value) {
  const hex = value.toString(16);
  return zeros.slice(hex.length) + hex;
}

function encodeBytes(value, { param }) {
  const [, paramSize] = param.type.split("bytes");
  const hex = value.length % 2 ? `0x0${value.slice(2)}` : value;
  const bytesSize = viem.size(hex);
  if (!paramSize) {
    let value_ = hex;
    if (bytesSize % 32 !== 0) value_ = viem.padHex(value_, { dir: "right", size: Math.ceil(bytesSize / 32) * 32 });
    return { dynamic: true, encoded: viem.concatHex([viem.padHex(viem.numberToHex(bytesSize, { size: 32 })), value_]) };
  }
  if (bytesSize !== Number.parseInt(paramSize, 10))
    throw new viem.AbiEncodingBytesSizeMismatchError({ expectedSize: Number.parseInt(paramSize, 10), value });
  return { dynamic: false, encoded: viem.padHex(hex, { dir: "right" }) };
}

function isDynamicType(param) {
  const { type } = param;
  if (type === "string") return true;
  if (type === "bytes") return true;
  if (type.endsWith("[]")) return true;
  if (type === "tuple") return param.components.some(isDynamicType);
  const arrayComponents = getArrayComponents(type);
  if (arrayComponents) return isDynamicType({ ...param, type: arrayComponents[1] });
  return false;
}

// --- functions ------------------------------------------------------------

export function decodeFunctionData(parameters) {
  const { abi, data } = parameters;
  const signature = viem.slice(data, 0, 4);
  const description = abi.find((x) => x.type === "function" && signature === toFunctionSelector(formatAbiItem(x)));
  if (!description) throw new viem.AbiFunctionSignatureNotFoundError(signature, { docsPath: "/docs/contract/decodeFunctionData" });
  return {
    functionName: description.name,
    args:
      "inputs" in description && description.inputs && description.inputs.length > 0
        ? decodeAbiParameters(description.inputs, viem.slice(data, 4))
        : undefined,
  };
}

export function decodeFunctionResult(parameters) {
  const docsPath = "/docs/contract/decodeFunctionResult";
  const { abi, args, functionName, data } = parameters;
  let abiItem = abi[0];
  if (functionName) {
    const item = viem.getAbiItem({ abi, args, name: functionName });
    if (!item) throw new viem.AbiFunctionNotFoundError(functionName, { docsPath });
    abiItem = item;
  }
  if (abiItem.type !== "function") throw new viem.AbiFunctionNotFoundError(undefined, { docsPath });
  if (!abiItem.outputs) throw new viem.AbiFunctionOutputsNotFoundError(abiItem.name, { docsPath });
  const values = decodeAbiParameters(abiItem.outputs, data);
  if (values && values.length > 1) return values;
  if (values && values.length === 1) return values[0];
  return undefined;
}

// viem's prepareEncodeFunctionData.
const prepareEncodeFunctionData = (parameters) => {
  const docsPath = "/docs/contract/encodeFunctionData";
  const { abi, args, functionName } = parameters;
  let abiItem = abi[0];
  if (functionName) {
    const item = viem.getAbiItem({ abi, args, name: functionName });
    if (!item) throw new viem.AbiFunctionNotFoundError(functionName, { docsPath });
    abiItem = item;
  }
  if (abiItem.type !== "function") throw new viem.AbiFunctionNotFoundError(undefined, { docsPath });
  return { abi: [abiItem], functionName: toFunctionSelector(formatAbiItem(abiItem)) };
};

export function encodeFunctionData(parameters) {
  const { args } = parameters;
  const { abi, functionName } =
    parameters.abi.length === 1 && parameters.functionName?.startsWith("0x") ? parameters : prepareEncodeFunctionData(parameters);
  const abiItem = abi[0];
  const signature = functionName;
  if (!("inputs" in abiItem && abiItem.inputs)) return signature;
  const data = encodeAbiParameters(abiItem.inputs, args ?? []);
  return `${signature}${data.slice(2)}`;
}

// --- events ---------------------------------------------------------------

export function encodeEventTopics(parameters) {
  const docsPath = "/docs/contract/encodeEventTopics";
  const { abi, eventName, args } = parameters;
  let abiItem = abi[0];
  if (eventName) {
    const item = viem.getAbiItem({ abi, name: eventName });
    if (!item) throw new viem.AbiEventNotFoundError(eventName, { docsPath });
    abiItem = item;
  }
  if (abiItem.type !== "event") throw new viem.AbiEventNotFoundError(undefined, { docsPath });
  let topics = [];
  if (args && "inputs" in abiItem) {
    const indexedInputs = abiItem.inputs?.filter((param) => "indexed" in param && param.indexed);
    const args_ = Array.isArray(args) ? args : Object.values(args).length > 0 ? (indexedInputs?.map((x) => args[x.name]) ?? []) : [];
    if (args_.length > 0) {
      topics =
        indexedInputs?.map((param, i) => {
          if (Array.isArray(args_[i])) return args_[i].map((_, j) => encodeArg({ param, value: args_[i][j] }));
          return typeof args_[i] !== "undefined" && args_[i] !== null ? encodeArg({ param, value: args_[i] }) : null;
        }) ?? [];
    }
  }
  if (abiItem.anonymous) return topics;
  return [toEventSelector(formatAbiItem(abiItem)), ...topics];
}

function encodeArg({ param, value }) {
  if (param.type === "string") return keccak256(viem.stringToBytes(value));
  if (param.type === "bytes") return keccak256(viem.toBytes(value));
  if (param.type === "tuple" || param.type.match(arrayTypeRegex)) throw new viem.FilterTypeNotSupportedError(param.type);
  return encodeAbiParameters([param], [value]);
}

const eventDocsPath = "/docs/contract/decodeEventLog";

export function decodeEventLog(parameters) {
  const { abi, data, eventName, strict: strict_, topics } = parameters;
  const strict = strict_ ?? true;
  const events = abi.filter((item) => item.type === "event" && "name" in item);
  const signature = topics[0];
  const bySelector = signature ? events.find((item) => !item.anonymous && signature === toEventSelector(formatAbiItem(item))) : undefined;
  const candidates = bySelector ? [bySelector] : anonymousCandidates(events, topics.length, eventName);
  if (candidates.length > 1) throw new viem.AbiEventAmbiguityError(candidates.map((item) => item.name));
  const abiItem = candidates[0];
  if (!abiItem) {
    if (!signature) throw new viem.AbiEventSignatureEmptyTopicsError({ docsPath: eventDocsPath });
    throw new viem.AbiEventSignatureNotFoundError(signature, { docsPath: eventDocsPath });
  }
  return decodeMatchedEventLog({
    argTopics: abiItem.anonymous ? topics : topics.slice(1),
    data,
    plan: toEventPlan(abiItem),
    strict,
  });
}

function toEventPlan(abiItem) {
  const { inputs } = abiItem;
  const isUnnamed = inputs?.some((x) => !("name" in x && x.name));
  return {
    abiItem,
    indexedInputs: inputs
      .map((x, i) => [x, i])
      .filter(([x]) => "indexed" in x && x.indexed)
      .map(([x, i]) => [x, i, topicKind(x)]),
    isUnnamed,
    nonIndexedInputs: inputs.filter((x) => !("indexed" in x && x.indexed)),
    selector: undefined,
  };
}

function decodeEventLogWithPlan(plan, { data, eventName, strict, topics }) {
  const { abiItem } = plan;
  const signature = topics[0];
  const events = "name" in abiItem ? [abiItem] : [];
  if (events.length > 0 && signature && !abiItem.anonymous) {
    plan.selector ??= toEventSelector(formatAbiItem(abiItem));
    if (signature === plan.selector) return decodeMatchedEventLog({ argTopics: topics.slice(1), data, plan, strict });
  }
  if (anonymousCandidates(events, topics.length, eventName).length === 0) {
    if (!signature) throw new viem.AbiEventSignatureEmptyTopicsError({ docsPath: eventDocsPath });
    throw new viem.AbiEventSignatureNotFoundError(signature, { docsPath: eventDocsPath });
  }
  return decodeMatchedEventLog({ argTopics: topics, data, plan, strict });
}

function anonymousCandidates(events, topicCount, eventName) {
  const requested = eventName
    ? events.filter((item) => item.name === eventName)
    : events.every((item) => item.anonymous)
      ? events
      : [];
  return requested.filter((item) => item.anonymous && indexedCount(item) === topicCount);
}

const indexedCount = (item) => item.inputs?.filter((input) => input.indexed).length ?? 0;

function decodeMatchedEventLog({ argTopics, data, plan, strict }) {
  const { abiItem, indexedInputs, isUnnamed, nonIndexedInputs } = plan;
  const { name, inputs } = abiItem;
  const args = isUnnamed ? [] : {};
  const missingIndexedInputs = [];
  for (let i = 0; i < indexedInputs.length; i++) {
    const [param, argIndex, kind] = indexedInputs[i];
    const topic = argTopics[i];
    if (!topic) {
      if (strict) throw new viem.DecodeLogTopicsMismatch({ abiItem, param });
      missingIndexedInputs.push([param, argIndex]);
      continue;
    }
    args[isUnnamed ? argIndex : param.name || argIndex] = decodeTopic(param, kind, topic);
  }
  const inputsToDecode = strict ? nonIndexedInputs : [...missingIndexedInputs.map(([param]) => param), ...nonIndexedInputs];
  if (inputsToDecode.length > 0) {
    if (data && data !== "0x") {
      try {
        const decodedData = decodeAbiParameters(inputsToDecode, data);
        if (decodedData) {
          let dataIndex = 0;
          if (!strict) {
            for (const [param, argIndex] of missingIndexedInputs) {
              args[isUnnamed ? argIndex : param.name || argIndex] = decodedData[dataIndex++];
            }
          }
          if (isUnnamed) {
            for (let i = 0; i < inputs.length; i++) if (args[i] === undefined && dataIndex < decodedData.length) args[i] = decodedData[dataIndex++];
          } else for (let i = 0; i < nonIndexedInputs.length; i++) args[nonIndexedInputs[i].name] = decodedData[dataIndex++];
        }
      } catch (err) {
        if (strict) {
          if (err instanceof viem.AbiDecodingDataSizeTooSmallError || err instanceof PositionOutOfBoundsError)
            throw new viem.DecodeLogDataMismatch({ abiItem, data, params: inputsToDecode, size: viem.size(data) });
          throw err;
        }
      }
    } else if (strict) {
      throw new viem.DecodeLogDataMismatch({ abiItem, data: "0x", params: inputsToDecode, size: 0 });
    }
  }
  return { eventName: name, args: Object.values(args).length > 0 ? args : undefined };
}

function topicKind(param) {
  const { type } = param;
  if (typeof type !== "string") return "decode";
  if (type === "string" || type === "bytes" || type === "tuple" || type.match(arrayTypeRegex)) return "hashed";
  if (type === "address") return "address";
  if (bytesRegex.test(type)) return "bytes";
  const integer = integerRegex.exec(type);
  if (integer?.[1] === "uint" && Number(integer[2] ?? 256) > 48) return "uint";
  return "decode";
}

const topicRegex = /^0x[0-9a-fA-F]{64}$/;

function decodeTopic(param, kind, value) {
  if (kind !== "decode" && kind !== "hashed" && topicRegex.test(value)) {
    if (kind === "address") return checksumAddress(`0x${value.slice(26).toLowerCase()}`);
    if (kind === "uint") return BigInt(value);
    return value.slice(0, 2 + Number(param.type.slice(5)) * 2).toLowerCase();
  }
  if (param.type === "string" || param.type === "bytes" || param.type === "tuple" || param.type.match(arrayTypeRegex)) return value;
  const decodedArg = decodeAbiParameters([param], value) || [];
  return decodedArg[0];
}

export function parseEventLogs(parameters) {
  const { abi, args, logs, strict = true } = parameters;
  const eventName = !parameters.eventName ? undefined : Array.isArray(parameters.eventName) ? parameters.eventName : [parameters.eventName];
  const plans = [];
  const bySelector = new Map();
  for (const abiItem of abi) {
    if (abiItem.type !== "event") continue;
    const topic = toEventSelector(abiItem);
    const plan = { ...toEventPlan(abiItem), topic };
    plans.push(plan);
    if (abiItem.anonymous) continue;
    const list = bySelector.get(plan.topic);
    if (list) list.push(plan);
    else bySelector.set(plan.topic, [plan]);
  }
  const anonymousPlans = eventName
    ? plans.filter((item) => item.abiItem.anonymous && eventName.includes(item.abiItem.name))
    : plans.every((item) => item.abiItem.anonymous)
      ? plans
      : [];
  const result = [];
  for (const log of logs) {
    const formattedLog = typeof log.blockNumber === "string" ? viem.formatLog(log) : log;
    const { topics } = formattedLog;
    const plansBySelector = bySelector.get(topics[0]);
    let candidates;
    if (plansBySelector) candidates = !eventName ? plansBySelector : plansBySelector.filter((item) => eventName.includes(item.abiItem.name));
    else {
      const anonymous = anonymousPlans.filter((item) => item.indexedInputs.length === topics.length);
      candidates = anonymous.length === 1 ? anonymous : [];
    }
    if (candidates.length === 0) continue;
    let event;
    let plan;
    for (const item of candidates) {
      if (
        topics.length - (item.abiItem.anonymous ? 0 : 1) < item.indexedInputs.length ||
        (item.nonIndexedInputs.length > 0 && (!formattedLog.data || formattedLog.data === "0x"))
      )
        continue;
      try {
        event = decodeEventLogWithPlan(item, { data: formattedLog.data, eventName: formattedLog.eventName, strict: true, topics });
        plan = item;
        break;
      } catch {}
    }
    if (!event && !strict) {
      const first = candidates[0];
      if (!first || first.abiItem.anonymous) continue;
      plan = first;
      try {
        event = decodeEventLogWithPlan(plan, { data: formattedLog.data, eventName: undefined, strict: false, topics });
      } catch {
        event = { eventName: plan.abiItem.name, args: plan.isUnnamed ? [] : {} };
      }
    }
    if (!event || !plan) continue;
    if (eventName && !eventName.includes(event.eventName)) continue;
    if (!includesArgs({ anonymous: plan.abiItem.anonymous, args: event.args, inputs: plan.abiItem.inputs, matchArgs: args, topics })) continue;
    result.push({ ...event, ...formattedLog });
  }
  return result;
}

function includesArgs(parameters) {
  const { anonymous, args, inputs, matchArgs, topics } = parameters;
  if (!matchArgs) return true;
  if (!args) return false;
  const topicInputs = inputs.filter((input) => input.indexed).slice(0, anonymous ? topics.length : topics.length - 1);
  function isEqual(input, value, arg) {
    try {
      if (input.type === "address") return viem.isAddressEqual(value, arg);
      if (topicInputs.includes(input) && (input.type === "string" || input.type === "bytes")) {
        const bytes = input.type === "string" ? viem.stringToBytes(value) : viem.toBytes(value);
        return keccak256(bytes) === arg;
      }
      if (typeof value === "string" && typeof arg === "string" && bytesRegex.test(input.type)) return value.toLowerCase() === arg.toLowerCase();
      if (
        integerRegex.test(input.type) &&
        (typeof value === "number" || typeof value === "bigint") &&
        (typeof arg === "number" || typeof arg === "bigint")
      )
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

// --- hashTypedData --------------------------------------------------------

export function hashTypedData(parameters) {
  const { domain = {}, message, primaryType } = parameters;
  const types = { EIP712Domain: viem.getTypesForEIP712Domain({ domain }), ...parameters.types };
  viem.validateTypedData({ domain, message, primaryType, types });
  const parts = ["0x1901"];
  if (domain) parts.push(hashStruct({ data: domain, primaryType: "EIP712Domain", types }));
  if (primaryType !== "EIP712Domain") parts.push(hashStruct({ data: message, primaryType, types }));
  return keccak256(viem.concat(parts));
}

const hashStruct = ({ data, primaryType, types }) => keccak256(encodeData({ data, primaryType, typeHashes: new Map(), types }));

function encodeData({ data, primaryType, typeHashes, types }) {
  const encodedTypes = [{ type: "bytes32" }];
  let typeHash = typeHashes.get(primaryType);
  if (typeHash === undefined) {
    typeHash = keccak256(viem.toHex(encodeType({ primaryType, types })));
    typeHashes.set(primaryType, typeHash);
  }
  const encodedValues = [typeHash];
  for (const field of types[primaryType]) {
    const [type, value] = encodeField({ typeHashes, types, name: field.name, type: field.type, value: data[field.name] });
    encodedTypes.push(type);
    encodedValues.push(value);
  }
  return encodeAbiParameters(encodedTypes, encodedValues);
}

function encodeType({ primaryType, types }) {
  let result = "";
  const unsortedDeps = findTypeDependencies({ primaryType, types });
  unsortedDeps.delete(primaryType);
  const deps = [primaryType, ...Array.from(unsortedDeps).sort()];
  for (const type of deps) result += `${type}(${types[type].map(({ name, type: t }) => `${t} ${name}`).join(",")})`;
  return result;
}

function stripArraySuffix(type) {
  let end = type.length;
  while (type[end - 1] === "]") {
    const start = type.lastIndexOf("[", end - 2);
    if (start === -1 || !/^[0-9]*$/.test(type.slice(start + 1, end - 1))) break;
    end = start;
  }
  return type.slice(0, end);
}

function findTypeDependencies({ primaryType: primaryType_, types }, results = new Set()) {
  const primaryType = stripArraySuffix(primaryType_);
  if (results.has(primaryType) || types[primaryType] === undefined) return results;
  results.add(primaryType);
  for (const field of types[primaryType]) findTypeDependencies({ primaryType: field.type, types }, results);
  return results;
}

function encodeField({ typeHashes, types, name, type, value }) {
  if (types[type] !== undefined) return [{ type: "bytes32" }, keccak256(encodeData({ data: value, primaryType: type, typeHashes, types }))];
  if (type === "bytes") return [{ type: "bytes32" }, keccak256(value)];
  if (type === "string") return [{ type: "bytes32" }, keccak256(viem.toHex(value))];
  if (type.lastIndexOf("]") === type.length - 1) {
    const parsedType = type.slice(0, type.lastIndexOf("["));
    const typeValuePairs = value.map((item) => encodeField({ name, type: parsedType, typeHashes, types, value: item }));
    return [
      { type: "bytes32" },
      keccak256(encodeAbiParameters(typeValuePairs.map(([t]) => t), typeValuePairs.map(([, v]) => v))),
    ];
  }
  return [{ type }, value];
}
