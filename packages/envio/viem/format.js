// viem's formatBlock, formatTransaction, formatTransactionReceipt and
// formatLog (utils/formatters/*.ts), building their objects from a reply
// that the addon indexed (packages/viem/src/json_index.rs, which documents
// the index) instead of from `JSON.parse`'s: the parse ran off the JS
// thread.
//
// The reply comes as a Node Buffer: each value is copied out of it with
// `latin1Slice` (the reply is ASCII), so a value an app keeps does not keep
// the whole reply alive, as a slice of one string would.
//
// One function is generated per object shape (its keys and the kind of
// each value) and context. It reproduces viem's formatter for that shape:
// the same keys in the same order and the same values, since each value is
// computed by the same expression, on the same input, as viem's. A shape it
// does not mirror (a number where viem tests truthiness, an unknown type)
// is built by `JSON.parse` and viem's own formatter. Anything that throws
// is the caller's to make again through viem, which throws its own error.

import * as viem from "./vendor/js/index.js";
// viem's OP Stack formatters (op-stack/formatters.ts), which 62 of viem's
// chains share, Celo's (celo/formatters.ts) and ZKsync's (zksync/formatters.ts),
// which 20 share.
import { celo, opStack, zksync } from "./vendor/js/internal/chain-formatters.js";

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

export const viemFormat = {
  block: (raw) => viem.formatBlock(raw),
  transaction: (raw) => viem.formatTransaction(raw),
  receipt: (raw) => viem.formatTransactionReceipt(raw),
  log: (raw) => viem.formatLog(raw),
  // A log parseEventLogs fills in (eventLogsOf): `{ ...event, ...log }`'s
  // keys, the event's set later.
  eventLog: (raw) => ({ eventName: undefined, args: undefined, ...viem.formatLog(raw) }),
  opBlock: (raw) => opStack.block.format(raw, "getBlock"),
  // A block's transactions too: the block formatter's own changes to each
  // are this formatter's, in the same order.
  opTransaction: (raw) => opStack.transaction.format(raw, "getTransaction"),
  opReceipt: (raw) => opStack.transactionReceipt.format(raw, "getTransactionReceipt"),
  zkBlock: (raw) => zksync.block.format(raw, "getBlock"),
  // A block's transactions too: the block formatter's changes to each are
  // this formatter's.
  zkTransaction: (raw) => zksync.transaction.format(raw, "getTransaction"),
  zkReceipt: (raw) => zksync.transactionReceipt.format(raw, "getTransactionReceipt"),
  // ZKsync's receipt formatter's, for each of its logs.
  zkLog: (log) => ({
    ...viem.formatLog(log),
    l1BatchNumber: log.l1BatchNumber ? viem.hexToBigInt(log.l1BatchNumber) : null,
    transactionLogIndex: viem.hexToNumber(log.transactionLogIndex),
    logType: log.logType,
  }),
  celoBlock: (raw) => celo.block.format(raw, "getBlock"),
  celoTransaction: (raw) => celo.transaction.format(raw, "getTransaction"),
  // Celo's block formatter changes each transaction its own way.
  celoBlockTransaction: (raw) => {
    const transaction = viem.formatTransaction(raw);
    if (raw.type === "0x7e")
      return {
        ...transaction,
        isSystemTx: raw.isSystemTx,
        mint: raw.mint ? viem.hexToBigInt(raw.mint) : undefined,
        sourceHash: raw.sourceHash,
        type: "deposit",
      };
    return {
      ...transaction,
      ...(raw.type === "0x7b" ? { type: "cip64" } : {}),
      ...(raw.type === "0x7c" ? { type: "cip42" } : {}),
      ...(raw.gatewayFee ? { gatewayFee: viem.hexToBigInt(raw.gatewayFee), gatewayFeeRecipient: raw.gatewayFeeRecipient } : {}),
      feeCurrency: raw.feeCurrency,
    };
  },
};

// The formatter contexts of a chain's `formatters`: viem's own where it has
// none, OP Stack's, Celo's or ZKsync's where it has those; `undefined` for
// one this module does not mirror.
export const formatContextsOf = (formatters) => {
  if (formatters === undefined) return { block: "block", transaction: "transaction", receipt: "receipt" };
  const contextOf = (name, plain, suffix) => {
    const formatter = formatters[name];
    if (!formatter) return plain;
    if (formatter === opStack[name]) return `op${suffix}`;
    if (formatter === celo[name]) return `celo${suffix}`;
    if (formatter === zksync[name]) return `zk${suffix}`;
    return undefined;
  };
  return {
    block: contextOf("block", "block", "Block"),
    transaction: contextOf("transaction", "transaction", "Transaction"),
    receipt: contextOf("transactionReceipt", "receipt", "Receipt"),
  };
};

// What a list's builders share: the last string made for each field
// (`textAt`), the last `BigInt` (`bigAt`), and the last string made for
// each topic (`strings`).
const memo = () => {
  const made = [];
  made.bigs = [];
  made.topics = [];
  return made;
};

// The nodes of an indexed list, each built in `context`.
const list = (bytes, index, numbers, context, count, positions) => {
  const out = new Array(count);
  const made = memo();
  for (let i = 0; i < count; i++) {
    const node = index[positions + i];
    out[i] = builderOf(context, index[node])(bytes, index, node, numbers, made);
  }
  return out;
};

// The string field whose pair starts at `k`, the field at `at` of its node:
// the string made for the node before when the addon gave this field that
// node's pair, the same text. `made[at]` is the start of the last string
// made for the field, `made[at + 1]` the string.
const textAt = (s, o, k, m, at) => {
  const start = o[k];
  if (m[at] === start) return m[at + 1];
  m[at] = start;
  return (m[at + 1] = s.latin1Slice(start, o[k + 1]));
};

// The value of the string field whose pair starts at `k`, as `BigInt`,
// `Number` and viem's `hexToNumber` give it: the addon's number when the
// string is a short quantity (`NaN` is not equal to itself otherwise). A
// `BigInt` is the node before's, as `textAt`'s strings are.
const bigAt = (s, o, f, k, m, at) => {
  const start = o[k];
  const bigs = m.bigs;
  if (bigs[at] === start) return bigs[at + 1];
  const number = f[k >> 1];
  const value = number === number ? BigInt(number) : BigInt(s.latin1Slice(start, o[k + 1]));
  bigs[at] = start;
  return (bigs[at + 1] = value);
};
const numberAt = (s, o, f, k) => {
  const number = f[k >> 1];
  return number === number ? number : Number(s.latin1Slice(o[k], o[k + 1]));
};
const hexNumberAt = (s, o, f, k) => {
  const number = f[k >> 1];
  return number === number ? number : viem.hexToNumber(s.latin1Slice(o[k], o[k + 1]));
};

// The expressions for `BigInt`, `Number` and viem's `hexToNumber` of
// `field`, whose value is the expression `v`.
const big = (v, field) => (field?.kind === "s" ? `bigAt(s, o, f, p + ${field.at}, m, ${field.at})` : `BigInt(${v})`);
const number = (v, field) => (field?.kind === "s" ? `numberAt(s, o, f, p + ${field.at})` : `Number(${v})`);
const hexNumber = (v, field) =>
  field?.kind === "s" ? `hexNumberAt(s, o, f, p + ${field.at})` : `viem.hexToNumber(${v})`;

// The strings of an indexed list of strings. A log's topics share `made`
// with the logs before it, as `textAt`'s fields do.
const strings = (bytes, index, count, positions, made) => {
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const start = index[positions + 2 * i];
    if (made !== undefined && made[2 * i] === start) out[i] = made[2 * i + 1];
    else {
      out[i] = bytes.latin1Slice(start, index[positions + 2 * i + 1]);
      if (made !== undefined) {
        made[2 * i] = start;
        made[2 * i + 1] = out[i];
      }
    }
  }
  return out;
};

// ZKsync's receipt formatter's `l2ToL1Logs` (zksync/formatters.ts).
const zkL2ToL1Logs = (logs) =>
  logs.map((log) => ({
    blockNumber: viem.hexToBigInt(log.blockNumber),
    blockHash: log.blockHash,
    l1BatchNumber: log.l1BatchNumber ? viem.hexToBigInt(log.l1BatchNumber) : null,
    transactionIndex: viem.hexToBigInt(log.transactionIndex),
    shardId: viem.hexToBigInt(log.shardId),
    isService: log.isService,
    sender: log.sender,
    key: log.key,
    value: log.value,
    transactionHash: log.transactionHash,
    logIndex: viem.hexToBigInt(log.logIndex),
  }));

const helpers = { list, memo, strings, textAt, bigAt, numberAt, hexNumberAt, viem, viemFormat, zkL2ToL1Logs, transactionType, receiptStatuses, formatAuthorizationList, yParityOfV };
const helperNames = Object.keys(helpers);
const helperValues = Object.values(helpers);

// Every shape the addon has numbered, by number (http.js adds them as the
// addon sends them; it numbers at most 4096).
export const shapes = [];

// Builders by context, then by shape number: one generated function per
// shape seen.
const builders = Object.fromEntries(Object.keys(viemFormat).map((context) => [context, []]));

const builderOf = (context, shapeId) =>
  builders[context][shapeId] ?? (builders[context][shapeId] = generate(context, shapes[shapeId]));

// What the reply's value is not mirrored for: the node is built by viem.
class NotMirrored extends Error {}

const generate = (context, shape) => {
  let body;
  try {
    body = mirror[context](fieldsOf(shape)).toString();
  } catch (error) {
    if (!(error instanceof NotMirrored)) throw error;
    return viemBuilder(context);
  }
  return new Function(...helperNames, `return (s, o, p, f, m = memo()) => (${body});`)(...helperValues);
};

const viemBuilder = (context) => {
  const format = viemFormat[context];
  return (bytes, index, node) => format(JSON.parse(bytes.latin1Slice(index[node + 1], index[node + 2])));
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
  const slice = `s.latin1Slice(o[p + ${field.at}], o[p + ${field.at + 1}])`;
  switch (field.kind) {
    case "s":
      // A value the shape carries (a short `type`) needs no copy.
      return field.value === "" ? `textAt(s, o, p + ${field.at}, m, ${field.at})` : JSON.stringify(field.value);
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
    case "H":
      return `strings(s, o, o[p + ${field.at}], o[p + ${field.at + 1}], m.topics)`;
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

// formatBlock's object (utils/formatters/block.ts), its transactions each
// built in `transactionContext`.
const blockLiteral = (fields, transactionContext) => {
  const value = (key) => valueOf(fields.get(key));
  const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key), fields.get(key)) : otherwise);
  const same = (v) => v;
  const transactions = fields.get("transactions");
  let transactionsExpression;
  if (transactions === undefined || transactions.kind === "n") transactionsExpression = "[]";
  else if (transactions.kind === "L")
    transactionsExpression = `list(s, o, f, "${transactionContext}", o[p + ${transactions.at}], o[p + ${transactions.at + 1}])`;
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
  if (truthy(fields, "slotNumber")) out.set("slotNumber", big(value("slotNumber"), fields.get("slotNumber")));
  return out
    .set("timestamp", or("timestamp", big, "undefined"))
    .set("transactions", transactionsExpression)
    .set("totalDifficulty", or("totalDifficulty", big, "null"));
};

// What OP Stack's, Celo's and ZKsync's block formatters make of formatBlock's
// object: each transaction built in `transactionContext`, and none when the
// reply has no list. They map only an array, and pass anything else on to
// formatBlock, whose `.map` throws for an object as `.map` does here: the
// read then falls back to viem's, which throws its own error.
const chainBlockLiteral = (fields, transactionContext) => {
  const transactions = fields.get("transactions");
  const out = blockLiteral(fields, transactionContext);
  if (transactions === undefined || transactions.kind === "n") return out.set("transactions", "undefined");
  if (transactions.kind === "j")
    out.set("transactions", `${valueOf(transactions)}.map((t) => typeof t === "string" ? t : viemFormat.${transactionContext}(t))`);
  return out;
};

// formatTransaction's object (utils/formatters/transaction.ts).
const transactionLiteral = (fields) => {
  const value = (key) => valueOf(fields.get(key));
  const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key), fields.get(key)) : otherwise);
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
  if (blockTimestamp !== undefined && blockTimestamp.kind !== "n") out.set("blockTimestamp", big(value("blockTimestamp"), blockTimestamp));
  out
    .set("chainId", or("chainId", hexNumber, "undefined"))
    .set("gas", or("gas", big, "undefined"))
    .set("gasPrice", or("gasPrice", big, "undefined"));
  // viem parses all three for every type, since parsing can throw.
  for (const key of ["maxFeePerBlobGas", "maxFeePerGas", "maxPriorityFeePerGas"])
    if (truthy(fields, key)) out.check(big(value(key), fields.get(key)));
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
    .set("nonce", or("nonce", hexNumber, "undefined"))
    .set("to", or("to", same, "null"))
    .set("transactionIndex", or("transactionIndex", number, "null"))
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
        ? number(value("yParity"), fields.get("yParity"))
        : truthy(fields, "v")
          ? `yParityOfV(${big(value("v"), fields.get("v"))})`
          : "undefined",
    );
  return out;
};

// The reply's `type` as sent, where it is one transactionLiteral read.
const rawType = (fields) => {
  const type = fields.get("type");
  return type?.kind === "s" ? type.value : undefined;
};

// An OP Stack deposit's fields, as OP Stack's and Celo's formatters set them.
const deposit = (out, fields) => {
  const valueOr = (key, otherwise) => (fields.has(key) ? valueOf(fields.get(key)) : otherwise);
  return out
    .set("isSystemTx", valueOr("isSystemTx", "undefined"))
    .set("mint", truthy(fields, "mint") ? `viem.hexToBigInt(${valueOf(fields.get("mint"))})` : "undefined")
    .set("sourceHash", valueOr("sourceHash", "undefined"))
    .set("type", `"deposit"`);
};

// formatTransactionReceipt's object (utils/formatters/transactionReceipt.ts).
const receiptLiteral = (fields) => {
  const value = (key) => valueOf(fields.get(key));
  const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key), fields.get(key)) : otherwise);
  const same = (v) => v;
  const logs = fields.get("logs");
  let logsExpression = "null";
  if (logs?.kind === "L") logsExpression = `list(s, o, f, "log", o[p + ${logs.at}], o[p + ${logs.at + 1}])`;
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
    .set("transactionIndex", or("transactionIndex", hexNumber, "null"))
    .set("status", or("status", (v) => `receiptStatuses[${v}]`, "null"))
    .set("type", or("type", (v) => `(transactionType[${v}] || ${v})`, "null"));
  if (truthy(fields, "blobGasPrice")) out.set("blobGasPrice", big(value("blobGasPrice"), fields.get("blobGasPrice")));
  if (truthy(fields, "blobGasUsed")) out.set("blobGasUsed", big(value("blobGasUsed"), fields.get("blobGasUsed")));
  return out;
};

const mirror = {
  // utils/formatters/block.ts
  block: (fields) => blockLiteral(fields, "transaction"),

  // op-stack/formatters.ts: formatBlock's, but for each transaction OP
  // Stack's own and none when the reply has no list, and `stateRoot` set.
  opBlock: (fields) =>
    chainBlockLiteral(fields, "opTransaction").set(
      "stateRoot",
      fields.has("stateRoot") ? valueOf(fields.get("stateRoot")) : "undefined",
    ),

  // zksync/formatters.ts: formatBlock's, but for each transaction ZKsync's
  // own and none when the reply has no list, and its L1 batch.
  zkBlock: (fields) => {
    const out = chainBlockLiteral(fields, "zkTransaction");
    const big = (key) => (truthy(fields, key) ? `viem.hexToBigInt(${valueOf(fields.get(key))})` : "null");
    return out.set("l1BatchNumber", big("l1BatchNumber")).set("l1BatchTimestamp", big("l1BatchTimestamp"));
  },

  // zksync/formatters.ts: the transaction formatter's, which the block's
  // transactions get too.
  zkTransaction: (fields) => {
    const out = transactionLiteral(fields);
    const raw = rawType(fields);
    if (raw === "0x71") out.set("type", `"eip712"`);
    else if (raw === "0xff") out.set("type", `"priority"`);
    const big = (key) => (truthy(fields, key) ? `viem.hexToBigInt(${valueOf(fields.get(key))})` : "null");
    return out.set("l1BatchNumber", big("l1BatchNumber")).set("l1BatchTxIndex", big("l1BatchTxIndex"));
  },

  // zksync/formatters.ts
  zkReceipt: (fields) => {
    const out = receiptLiteral(fields);
    const logs = fields.get("logs");
    const l2ToL1Logs = fields.get("l2ToL1Logs");
    // Anything but lists, the formatter throws on.
    if (logs === undefined || (logs.kind !== "L" && logs.kind !== "j")) throw new NotMirrored();
    if (l2ToL1Logs === undefined || l2ToL1Logs.kind !== "j") throw new NotMirrored();
    const big = (key) => (truthy(fields, key) ? `viem.hexToBigInt(${valueOf(fields.get(key))})` : "null");
    return out
      .set("l1BatchNumber", big("l1BatchNumber"))
      .set("l1BatchTxIndex", big("l1BatchTxIndex"))
      .set(
        "logs",
        logs.kind === "L"
          ? `list(s, o, f, "zkLog", o[p + ${logs.at}], o[p + ${logs.at + 1}])`
          : `${valueOf(logs)}.map((log) => viemFormat.zkLog(log))`,
      )
      .set("l2ToL1Logs", `zkL2ToL1Logs(${valueOf(l2ToL1Logs)})`);
  },

  // celo/formatters.ts: formatBlock's, but for each transaction Celo's own
  // and none when the reply has no list.
  celoBlock: (fields) => chainBlockLiteral(fields, "celoBlockTransaction"),

  // utils/formatters/transaction.ts
  transaction: (fields) => transactionLiteral(fields),

  // op-stack/formatters.ts: deposits and post-exec transactions.
  opTransaction: (fields) => {
    const out = transactionLiteral(fields);
    const raw = rawType(fields);
    if (raw === "0x7e") return deposit(out, fields);
    if (raw === "0x7d") out.set("type", `"postExec"`);
    return out;
  },

  // celo/formatters.ts: the transaction formatter's.
  celoTransaction: (fields) => {
    const out = transactionLiteral(fields);
    const raw = rawType(fields);
    const valueOr = (key, otherwise) => (fields.has(key) ? valueOf(fields.get(key)) : otherwise);
    if (raw === "0x7e") return deposit(out, fields);
    out.set("feeCurrency", valueOr("feeCurrency", "undefined"));
    if (raw === "0x7b") return out.set("type", `"cip64"`);
    if (raw === "0x7c") out.set("type", `"cip42"`);
    return out
      .set("gatewayFee", truthy(fields, "gatewayFee") ? `viem.hexToBigInt(${valueOf(fields.get("gatewayFee"))})` : "null")
      .set("gatewayFeeRecipient", valueOr("gatewayFeeRecipient", "undefined"));
  },

  // celo/formatters.ts: the block formatter's, for each of its transactions.
  celoBlockTransaction: (fields) => {
    const out = transactionLiteral(fields);
    const raw = rawType(fields);
    if (raw === "0x7e") return deposit(out, fields);
    if (raw === "0x7b") out.set("type", `"cip64"`);
    if (raw === "0x7c") out.set("type", `"cip42"`);
    if (truthy(fields, "gatewayFee"))
      out
        .set("gatewayFee", `viem.hexToBigInt(${valueOf(fields.get("gatewayFee"))})`)
        .set("gatewayFeeRecipient", fields.has("gatewayFeeRecipient") ? valueOf(fields.get("gatewayFeeRecipient")) : "undefined");
    return out.set("feeCurrency", fields.has("feeCurrency") ? valueOf(fields.get("feeCurrency")) : "undefined");
  },

  // utils/formatters/transactionReceipt.ts
  receipt: (fields) => receiptLiteral(fields),

  // op-stack/formatters.ts
  opReceipt: (fields) => {
    const out = receiptLiteral(fields);
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key), fields.get(key)) : otherwise);
    // viem.hexToBigInt of a string is its BigInt.
    if (truthy(fields, "depositNonce")) out.set("depositNonce", big(value("depositNonce"), fields.get("depositNonce")));
    if (truthy(fields, "depositReceiptVersion"))
      out.set("depositReceiptVersion", hexNumber(value("depositReceiptVersion"), fields.get("depositReceiptVersion")));
    const opGasRefund = fields.get("opGasRefund");
    if (opGasRefund !== undefined) out.set("opGasRefund", opGasRefund.kind === "n" ? "null" : big(value("opGasRefund"), opGasRefund));
    return out
      .set("l1GasPrice", or("l1GasPrice", big, "null"))
      .set("l1GasUsed", or("l1GasUsed", big, "null"))
      .set("l1Fee", or("l1Fee", big, "null"))
      .set("l1FeeScalar", or("l1FeeScalar", number, "null"));
  },

  // zksync/formatters.ts: the receipt formatter's, for each of its logs.
  zkLog: (fields) => {
    const valueOr = (key, otherwise) => (fields.has(key) ? valueOf(fields.get(key)) : otherwise);
    return mirror
      .log(fields)
      .set("l1BatchNumber", truthy(fields, "l1BatchNumber") ? `viem.hexToBigInt(${valueOf(fields.get("l1BatchNumber"))})` : "null")
      .set("transactionLogIndex", `viem.hexToNumber(${valueOr("transactionLogIndex", "undefined")})`)
      .set("logType", valueOr("logType", "undefined"));
  },

  // utils/formatters/log.ts
  log: (fields) => {
    const value = (key) => valueOf(fields.get(key));
    const or = (key, then, otherwise) => (truthy(fields, key) ? then(value(key), fields.get(key)) : otherwise);
      const same = (v) => v;
    const blockTimestamp = fields.get("blockTimestamp");
    return new Literal()
      .spread(fields)
      .set("blockHash", or("blockHash", same, "null"))
      .set("blockNumber", or("blockNumber", big, "null"))
      .set("blockTimestamp", or("blockTimestamp", big, blockTimestamp?.kind === "n" ? "null" : "undefined"))
      .set("logIndex", or("logIndex", number, "null"))
      .set("transactionHash", or("transactionHash", same, "null"))
      .set("transactionIndex", or("transactionIndex", number, "null"));
  },
  eventLog: (fields) => {
    const log = mirror.log(fields);
    const out = new Literal().set("eventName", "undefined").set("args", "undefined");
    for (const [key, expression] of log.entries) out.set(key, expression);
    for (const expression of log.checks) out.check(expression);
    return out;
  },
};

// A reply the addon indexed (http.js resolves with it): `bytes`, a Buffer,
// hold the result, maybe within the whole JSON-RPC reply, then the
// addresses of its logs' address topics, which the addon checksummed.
export class IndexedReply {
  constructor(bytes, index) {
    this.bytes = bytes;
    this.index = index;
    // The quantities' numbers after the offsets, in the same buffer.
    this.numbers = new Float64Array(index.buffer, index.byteOffset + index.length * 2, index.length / 4);
  }
  // The result as `JSON.parse` gives it.
  parse() {
    return JSON.parse(this.bytes.latin1Slice(this.index[3], this.index[4]));
  }
}

// The reply's object, formatted as viem's `context` formatter would, or
// `undefined` when it is not an object.
export const formatObject = (reply, context) => {
  const { bytes, index, numbers } = reply;
  if (index[0] !== 0) return undefined;
  return builderOf(context, index[index[1]])(bytes, index, index[1], numbers);
};

// For a reply whose list holds logs of one shape: a function that makes
// viem's parseEventLogs result for one of them and its decoded event,
// `{ ...event, ...log }`, as one object literal. `undefined` otherwise, or
// where viem builds the logs.
export const eventLogMergerOf = (reply) => {
  const { index } = reply;
  if (index[0] !== 1 || index[2] === 0) return undefined;
  const positions = index[1];
  const shapeId = index[index[positions]];
  for (let i = 1; i < index[2]; i++) if (index[index[positions + i]] !== shapeId) return undefined;
  if (!(shapeId in mergers)) mergers[shapeId] = mergerOf(shapes[shapeId]);
  return mergers[shapeId] ?? undefined;
};

// For a reply whose list holds logs of one shape without `eventName` or
// `args` keys: its logs, each with `eventName` and `args` first and
// `undefined`, for `fillEventLog` to set: the object `{ ...event, ...log }`
// makes, without a copy. `undefined` otherwise. Only for logs that
// parseEventLogs decodes itself: viem's would let their `undefined`s
// overwrite the event's.
export const eventLogsOf = (reply) => {
  const { bytes, index, numbers } = reply;
  if (eventLogMergerOf(reply) === undefined) return undefined;
  const shapeId = index[index[index[1]]];
  if (!(shapeId in plainLogShapes)) {
    const fields = fieldsOf(shapes[shapeId]);
    plainLogShapes[shapeId] = !fields.has("eventName") && !fields.has("args");
  }
  return plainLogShapes[shapeId] ? list(bytes, index, numbers, "eventLog", index[2], index[1]) : undefined;
};
const plainLogShapes = [];

// eventLogsOf's log with its event: parseEventLogs's result for it.
export const fillEventLog = (event, log) => {
  log.eventName = event.eventName;
  log.args = event.args;
  return log;
};

// Event log mergers by shape number: one generated function per shape seen,
// `null` where viem builds the shape's logs.
const mergers = [];

const mergerOf = (shape) => {
  let keys;
  try {
    keys = [...mirror.log(fieldsOf(shape)).entries.keys()];
  } catch (error) {
    if (!(error instanceof NotMirrored)) throw error;
    return null;
  }
  // The log's own `eventName` or `args`, if it has one, overwrites the
  // event's in place, as the spread does.
  const first = ["eventName", "args"].map((key) => `${key}: ${keys.includes(key) ? "l" : "e"}.${key}`);
  const rest = keys.filter((key) => key !== "eventName" && key !== "args").map((key) => `${key}: l.${key}`);
  return new Function("e", "l", `return { ${[...first, ...rest].join(", ")} };`);
};

// For a reply whose list holds logs: its bytes, and `placeOf(i, k)`, where
// in them the checksummed address the addon appended for topic `k` of
// log `i` is (42 characters), or -1 where it appended none.
export const topicAddressesOf = (reply) => {
  const { bytes, index } = reply;
  if (index[0] !== 1) return undefined;
  const positions = index[1];
  const placeOf = (i, k) => {
    const node = index[positions + i];
    const at = topicsAtOf(index[node]);
    if (at < 0) return -1;
    const count = index[node + at];
    return k < count ? index[index[node + at + 1] + 2 * count + k] : -1;
  };
  return { bytes, placeOf };
};

// Where a log shape's indexed `topics` are in its node, by shape number;
// -1 where they are not indexed.
const topicsAt = [];
const topicsAtOf = (shapeId) => {
  let at = topicsAt[shapeId];
  if (at === undefined) {
    const topics = fieldsOf(shapes[shapeId]).get("topics");
    at = topicsAt[shapeId] = topics?.kind === "H" ? topics.at : -1;
  }
  return at;
};

// The reply's list of objects, each formatted as `context`, or `undefined`
// when it is not a list.
export const formatList = (reply, context) => {
  const { bytes, index, numbers } = reply;
  if (index[0] !== 1) return undefined;
  return list(bytes, index, numbers, context, index[2], index[1]);
};
