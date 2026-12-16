// viem's formatBlock, formatTransaction, formatTransactionReceipt and
// formatLog (utils/formatters/*.ts), building their objects from a reply
// that the addon indexed (packages/viem/src/json_index.rs, which documents
// the index) instead of from `JSON.parse`'s: the parse ran off the JS
// thread, and `s.slice` shares the reply's characters instead of copying
// them.
//
// One function is generated per object shape (its keys and the kind of
// each value) and context. It reproduces viem's formatter for that shape:
// the same keys in the same order and the same values, since each value is
// computed by the same expression, on the same input, as viem's. A shape it
// does not mirror (a number where viem tests truthiness, an unknown type)
// is built by `JSON.parse` and viem's own formatter. Anything that throws
// is the caller's to make again through viem, which throws its own error.

import * as viem from "./vendor/js/index.js";

// viem's tables (utils/formatters/transaction.ts, transactionReceipt.ts).
const transactionType = { "0x0": "legacy", "0x1": "eip2930", "0x2": "eip1559", "0x3": "eip4844", "0x4": "eip7702" };
const receiptStatuses = { "0x0": "reverted", "0x1": "success" };

// viem's formatAuthorizationList (utils/formatters/transaction.ts).
const formatAuthorizationList = (authorizationList) =>
  authorizationList.map((authorization) => ({
    address: authorization.address,
    chainId: Number(authorization.chainId),
    nonce: Number(authorization.nonce),
    r: authorization.r,
    s: authorization.s,
    yParity: Number(authorization.yParity),
  }));

// formatTransaction's `yParity` from `v`, when the reply has none.
const yParityOfV = (v) => {
  if (v === 0n || v === 27n) return 0;
  if (v === 1n || v === 28n) return 1;
  if (v >= 35n) return v % 2n === 0n ? 1 : 0;
  return undefined;
};

const viemFormat = {
  block: (raw) => viem.formatBlock(raw),
  transaction: (raw) => viem.formatTransaction(raw),
  receipt: (raw) => viem.formatTransactionReceipt(raw),
  log: (raw) => viem.formatLog(raw),
};

// The nodes of an indexed list, each built in `context`.
const list = (text, index, context, count, positions) => {
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const node = index[positions + i];
    out[i] = builderOf(context, index[node])(text, index, node);
  }
  return out;
};

// The strings of an indexed list of strings.
const strings = (text, index, count, positions) => {
  const out = new Array(count);
  for (let i = 0; i < count; i++) out[i] = text.slice(index[positions + 2 * i], index[positions + 2 * i + 1]);
  return out;
};

const helpers = { list, strings, viem, transactionType, receiptStatuses, formatAuthorizationList, yParityOfV };
const helperNames = Object.keys(helpers);
const helperValues = Object.values(helpers);

// Every shape the addon has numbered, by number (http.js adds them as the
// addon sends them; it numbers at most 4096).
export const shapes = [];

// Builders by context, then by shape number: one generated function per
// shape seen.
const builders = { block: [], transaction: [], receipt: [], log: [] };

const builderOf = (context, shapeId) =>
  builders[context][shapeId] ?? (builders[context][shapeId] = generate(context, shapes[shapeId]));

// What the reply's value is not mirrored for: the node is built by viem.
class NotMirrored extends Error {}

const generate = (context, shape) => {
  let body;
  try {
    body = mirror[context](fieldsOf(shape));
  } catch (error) {
    if (!(error instanceof NotMirrored)) throw error;
    return viemBuilder(context);
  }
  return new Function(...helperNames, `return (s, o, p) => (${body});`)(...helperValues);
};

const viemBuilder = (context) => {
  const format = viemFormat[context];
  return (text, index, node) => format(JSON.parse(text.slice(index[node + 1], index[node + 2])));
};

const fieldsOf = (shape) => {
  const fields = new Map();
  if (shape === "") return fields;
  shape.split(",").forEach((field, i) => {
    const colon = field.indexOf(":");
    const key = field.slice(0, colon);
    fields.set(key, { key, kind: field[colon + 1], value: field.slice(colon + 2), at: 3 + 2 * i });
  });
  return fields;
};

// The JS expression for the value `JSON.parse` would give `field`.
const valueOf = (field) => {
  const slice = `s.slice(o[p + ${field.at}], o[p + ${field.at + 1}])`;
  switch (field.kind) {
    case "s":
      return slice;
    case "e":
      return `""`;
    case "n":
      return "null";
    case "t":
      return "true";
    case "f":
      return "false";
    case "x":
    case "r":
    case "j":
      return `JSON.parse(${slice})`;
    default:
      // A list indexed where this context doesn't expect one.
      throw new NotMirrored();
  }
};

// Whether `fields`' `key` is truthy, where the shape tells.
const truthy = (fields, key) => {
  const field = fields.get(key);
  if (field === undefined) return false;
  switch (field.kind) {
    case "e":
    case "n":
    case "f":
      return false;
    case "r":
      throw new NotMirrored();
    default:
      return true;
  }
};

// An object literal, built as JS builds `{ ...rest, key: value }`: a key
// set again keeps its place.
class Literal {
  constructor() {
    this.entries = new Map();
    // Expressions evaluated first, for what they throw.
    this.checks = [];
  }
  check(expression) {
    this.checks.push(expression);
    return this;
  }
  // `listKey`: the one field that may be an indexed list, which the
  // formatter sets again.
  spread(fields, without = [], listKey = undefined) {
    for (const field of fields.values())
      if (!without.includes(field.key))
        this.entries.set(
          field.key,
          (field.kind === "L" || field.kind === "H") && field.key === listKey ? "undefined" : valueOf(field),
        );
    return this;
  }
  set(key, expression) {
    this.entries.set(key, expression);
    return this;
  }
  toString() {
    const literal = `{ ${[...this.entries].map(([key, expression]) => `${key}: ${expression}`).join(", ")} }`;
    return this.checks.length === 0 ? literal : `(${this.checks.join(", ")}, ${literal})`;
  }
}

const mirror = {
  // utils/formatters/block.ts
  block: (fields) => {
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key)) : otherwise);
    const big = (v) => `BigInt(${v})`;
    const same = (v) => v;
    const transactions = fields.get("transactions");
    let transactionsExpression;
    if (transactions === undefined || transactions.kind === "n") transactionsExpression = "[]";
    else if (transactions.kind === "L")
      transactionsExpression = `list(s, o, "transaction", o[p + ${transactions.at}], o[p + ${transactions.at + 1}])`;
    else if (transactions.kind === "H")
      transactionsExpression = `strings(s, o, o[p + ${transactions.at}], o[p + ${transactions.at + 1}])`;
    else if (transactions.kind === "j")
      transactionsExpression = `${value("transactions")}.map((t) => typeof t === "string" ? t : viem.formatTransaction(t))`;
    else throw new NotMirrored();
    const out = new Literal().spread(fields, [], "transactions");
    out
      .set("baseFeePerGas", or("baseFeePerGas", big, "null"))
      .set("blobGasUsed", or("blobGasUsed", big, "undefined"))
      .set("difficulty", or("difficulty", big, "undefined"))
      .set("excessBlobGas", or("excessBlobGas", big, "undefined"))
      .set("gasLimit", or("gasLimit", big, "undefined"))
      .set("gasUsed", or("gasUsed", big, "undefined"))
      .set("hash", or("hash", same, "null"))
      .set("logsBloom", or("logsBloom", same, "null"))
      .set("nonce", or("nonce", same, "null"))
      .set("number", or("number", big, "null"))
      .set("size", or("size", big, "undefined"));
    if (truthy(fields, "slotNumber")) out.set("slotNumber", big(value("slotNumber")));
    return out
      .set("timestamp", or("timestamp", big, "undefined"))
      .set("transactions", transactionsExpression)
      .set("totalDifficulty", or("totalDifficulty", big, "null"))
      .toString();
  },

  // utils/formatters/transaction.ts
  transaction: (fields) => {
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key)) : otherwise);
    const big = (v) => `BigInt(${v})`;
    const same = (v) => v;
    const typeField = fields.get("type");
    let type;
    if (truthy(fields, "type")) {
      if (typeField.kind !== "s" || typeField.value === "") throw new NotMirrored();
      // A name on Object.prototype ("constructor") is no type viem knows,
      // but it looks one up.
      if (!Object.hasOwn(transactionType, typeField.value) && typeField.value in transactionType) throw new NotMirrored();
      type = transactionType[typeField.value];
    }
    const dropped =
      type === "legacy"
        ? ["accessList", "maxFeePerBlobGas", "maxFeePerGas", "maxPriorityFeePerGas", "yParity"]
        : type === "eip2930"
          ? ["maxFeePerBlobGas", "maxFeePerGas", "maxPriorityFeePerGas"]
          : type === "eip1559"
            ? ["maxFeePerBlobGas"]
            : [];
    const out = new Literal().spread(fields, dropped);
    out.set("blockHash", or("blockHash", same, "null")).set("blockNumber", or("blockNumber", big, "null"));
    // `transaction.blockTimestamp != null`
    const blockTimestamp = fields.get("blockTimestamp");
    if (blockTimestamp !== undefined && blockTimestamp.kind !== "n") out.set("blockTimestamp", big(value("blockTimestamp")));
    out
      .set("chainId", or("chainId", (v) => `viem.hexToNumber(${v})`, "undefined"))
      .set("gas", or("gas", big, "undefined"))
      .set("gasPrice", or("gasPrice", big, "undefined"));
    // viem parses all three for every type, since parsing can throw.
    for (const key of ["maxFeePerBlobGas", "maxFeePerGas", "maxPriorityFeePerGas"])
      if (truthy(fields, key)) out.check(big(value(key)));
    if (type === "eip1559")
      out
        .set("maxFeePerGas", or("maxFeePerGas", big, "undefined"))
        .set("maxPriorityFeePerGas", or("maxPriorityFeePerGas", big, "undefined"));
    else if (type !== "legacy" && type !== "eip2930")
      out
        .set("maxFeePerBlobGas", or("maxFeePerBlobGas", big, "undefined"))
        .set("maxFeePerGas", or("maxFeePerGas", big, "undefined"))
        .set("maxPriorityFeePerGas", or("maxPriorityFeePerGas", big, "undefined"));
    out
      .set("nonce", or("nonce", (v) => `viem.hexToNumber(${v})`, "undefined"))
      .set("to", or("to", same, "null"))
      .set("transactionIndex", or("transactionIndex", (v) => `Number(${v})`, "null"))
      .set("type", type === undefined ? "undefined" : JSON.stringify(type))
      .set("typeHex", or("type", same, "undefined"))
      .set("value", or("value", big, "undefined"))
      .set("v", or("v", big, "undefined"));
    if (truthy(fields, "authorizationList"))
      out.set("authorizationList", `formatAuthorizationList(${value("authorizationList")})`);
    if (type !== "legacy")
      out.set(
        "yParity",
        truthy(fields, "yParity")
          ? `Number(${value("yParity")})`
          : truthy(fields, "v")
            ? `yParityOfV(BigInt(${value("v")}))`
            : "undefined",
      );
    return out.toString();
  },

  // utils/formatters/transactionReceipt.ts
  receipt: (fields) => {
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key)) : otherwise);
    const big = (v) => `BigInt(${v})`;
    const same = (v) => v;
    const logs = fields.get("logs");
    let logsExpression = "null";
    if (logs?.kind === "L") logsExpression = `list(s, o, "log", o[p + ${logs.at}], o[p + ${logs.at + 1}])`;
    else if (truthy(fields, "logs")) logsExpression = `${value("logs")}.map((log) => viem.formatLog(log))`;
    const out = new Literal().spread(fields, [], "logs");
    out
      .set("blockNumber", or("blockNumber", big, "null"))
      .set("contractAddress", or("contractAddress", same, "null"))
      .set("cumulativeGasUsed", or("cumulativeGasUsed", big, "null"))
      .set("effectiveGasPrice", or("effectiveGasPrice", big, "null"))
      .set("gasUsed", or("gasUsed", big, "null"))
      .set("logs", logsExpression)
      .set("to", or("to", same, "null"))
      .set("transactionIndex", or("transactionIndex", (v) => `viem.hexToNumber(${v})`, "null"))
      .set("status", or("status", (v) => `receiptStatuses[${v}]`, "null"))
      .set("type", or("type", (v) => `(transactionType[${v}] || ${v})`, "null"));
    if (truthy(fields, "blobGasPrice")) out.set("blobGasPrice", big(value("blobGasPrice")));
    if (truthy(fields, "blobGasUsed")) out.set("blobGasUsed", big(value("blobGasUsed")));
    return out.toString();
  },

  // utils/formatters/log.ts
  log: (fields) => {
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key)) : otherwise);
    const big = (v) => `BigInt(${v})`;
    const same = (v) => v;
    const blockTimestamp = fields.get("blockTimestamp");
    return new Literal()
      .spread(fields)
      .set("blockHash", or("blockHash", same, "null"))
      .set("blockNumber", or("blockNumber", big, "null"))
      .set("blockTimestamp", or("blockTimestamp", big, blockTimestamp?.kind === "n" ? "null" : "undefined"))
      .set("logIndex", or("logIndex", (v) => `Number(${v})`, "null"))
      .set("transactionHash", or("transactionHash", same, "null"))
      .set("transactionIndex", or("transactionIndex", (v) => `Number(${v})`, "null"))
      .toString();
  },
};

// A reply the addon indexed (http.js resolves with it): `text` holds the
// result, maybe within the whole JSON-RPC reply.
export class IndexedReply {
  constructor(text, index) {
    this.text = text;
    this.index = index;
  }
  // The result as `JSON.parse` gives it.
  parse() {
    return JSON.parse(this.text.slice(this.index[3], this.index[4]));
  }
}

// The reply's object, formatted as viem's `context` formatter would, or
// `undefined` when it is not an object.
export const formatObject = (reply, context) => {
  const { text, index } = reply;
  if (index[0] !== 0) return undefined;
  return builderOf(context, index[index[1]])(text, index, index[1]);
};

// The reply's list of objects, each formatted as `context`, or `undefined`
// when it is not a list.
export const formatList = (reply, context) => {
  const { text, index } = reply;
  if (index[0] !== 1) return undefined;
  return list(text, index, context, index[2], index[1]);
};
