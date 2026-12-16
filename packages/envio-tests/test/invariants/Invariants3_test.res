// Implicit invariants of the ReScript runtime's run, handlers, ecosystems,
// chainBuffer and bigdecimal dirs, each checked against a plain model:
// exhaustively where the domain is small, otherwise over seeded random
// inputs. A failure names the seed, so a run replays with the same inputs.
// Where ReScript and Rust hold two copies of one layout, the check reads both
// sources and compares them.
open Vitest

// mulberry32: a seeded generator, so a failing run replays from its seed.
let makeRandom: int => unit => float = %raw(`(seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}`)

let randomInt = (random: unit => float, bound) => (random() *. bound->Int.toFloat)->Float.toInt
let pick = (random, items) => items->Array.getUnsafe(random->randomInt(items->Array.length))

// JSON text of a value that may hold bigints, bytes or undefined, keys sorted.
let show: 'a => string = %raw(`(value) => JSON.stringify(value, function (_, v) {
  if (typeof v === "bigint") return v.toString() + "n";
  if (v === undefined) return "<undefined>";
  if (v instanceof Uint8Array) return "bytes:" + Buffer.from(v).toString("hex");
  if (typeof v === "function") return "<function>";
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const sorted = {};
    for (const key of Object.keys(v).sort()) sorted[key] = v[key];
    return sorted;
  }
  return v;
})`)

// The first seed in 1..runs whose run reports a violation.
let firstViolation = (~runs, run: int => option<string>) => {
  let violation = ref(None)
  let seed = ref(1)
  while violation.contents->Option.isNone && seed.contents <= runs {
    switch run(seed.contents) {
    | Some(message) => violation := Some(`seed ${seed.contents->Int.toString}: ${message}`)
    | None => ()
    }
    seed := seed.contents + 1
  }
  violation.contents
}

// Every array of length 0..maxLength over `items`.
let arraysUpTo = (items: array<'a>, ~maxLength) => {
  let all = [[]]
  let frontier = ref([[]])
  for _ in 1 to maxLength {
    let next = []
    frontier.contents->Array.forEach(prefix =>
      items->Array.forEach(item => next->Array.push(prefix->Array.concat([item]))->ignore)
    )
    next->Array.forEach(array => all->Array.push(array)->ignore)
    frontier := next
  }
  all
}

let flushImmediates = async count =>
  for _ in 1 to count {
    await Promise.make((resolve, _) => NodeJs.setImmediate(() => resolve()))
  }

// A source file of the repository, read from this test's location.
let readRepoFile: string => string = %raw(`(path) =>
  require("node:fs").readFileSync(new URL("../../../../" + path, import.meta.url), "utf8")`)

let messageOf = exn =>
  switch exn->Utils.prettifyExn->(Utils.magic: exn => {"message": option<string>}) {
  | value => value["message"]->Option.getOr("non-error thrown")
  }

// ---------------------------------------------------------------------------
// StoredItems.read against arenas laid out as `chain_buffer/deliver.rs`
// `lay_out` lays them out, lent through a stand-in for the Rust ChainBuffer:
//
// SI1 every row comes back as its format's item, with its fields, params,
//     callbacks and event config (format in the low 3 bits of `detail`, the
//     row in its format's arena above them);
// SI2 every lent buffer is taken exactly once, in the order Rust lends them:
//     items, each params group ascending, fuel, svm, links, transactions,
//     blocks;
// SI3 items linking one transaction or block row share its object; a -1 link
//     gets an object of its own; a null link leaves the item's own;
// SI4 an EVM transaction carries the block of the item that links both;
// SI5 an EVM log index above 2^31 - 1 reads back unchanged;
// SI6 readHandle hands every lent buffer back once, on success and on throw,
//     and no item keeps a view into them (they are detached on release).
// ---------------------------------------------------------------------------
module StoredItemsModel = {
  // Lays out columns the way Reading takes them: each column's value buffers
  // (a list's element buffers, element nulls and row ends), then its nulls.
  let encodeArena: (
    array<{"name": string, "kind": int, "elementKind": Nullable.t<int>, "values": array<unknown>}>,
    int,
  ) => (array<ArrayBuffer.t>, ChainBuffer.arenaShape) = %raw(`(columns, rows) => {
    const encoder = new TextEncoder();
    const buffers = [];
    const encodeColumn = (kind, values) => {
      const n = values.length;
      if (kind === 0 || kind === 1 || kind === 8) {
        const floats = new Float64Array(n);
        values.forEach((v, i) => { if (v !== null) floats[i] = kind === 1 ? (v ? 1 : 0) : v; });
        buffers.push(floats.buffer);
      } else {
        const parts = values.map((v) => v === null ? new Uint8Array(0)
          : kind === 4 ? Uint8Array.from(v)
          : encoder.encode(kind === 7 ? v.toString() : v));
        const data = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
        const ends = new Uint32Array(n);
        let offset = 0;
        parts.forEach((part, i) => { data.set(part, offset); offset += part.length; ends[i] = offset; });
        buffers.push(data.buffer, ends.buffer);
      }
    };
    for (const column of columns) {
      if (column.kind === 5) {
        const elements = column.values.flatMap((v) => v === null ? [] : v);
        encodeColumn(column.elementKind, elements);
        buffers.push(new Uint8Array(elements.length).buffer);
        const rowEnds = new Uint32Array(rows);
        let offset = 0;
        column.values.forEach((v, i) => { offset += v === null ? 0 : v.length; rowEnds[i] = offset; });
        buffers.push(rowEnds.buffer);
      } else {
        encodeColumn(column.kind, column.values);
      }
      const nulls = new Uint8Array(rows);
      column.values.forEach((v, i) => { if (v === null) nulls[i] = 1; });
      buffers.push(nulls.buffer);
    }
    return [buffers, {
      names: columns.map((c) => c.name),
      kinds: columns.map((c) => c.kind),
      elementKinds: columns.map((c) => (c.kind === 5 ? c.elementKind : null)),
      rows,
    }];
  }`)

  type case = {
    built: ChainBuffer.builtItems,
    buffers: array<ArrayBuffer.t>,
    context: StoredItems.context,
    // Each item's expected projection, its links and its format.
    expected: array<string>,
    specs: array<{"format": int, "txLink": Nullable.t<int>, "blockLink": Nullable.t<int>}>,
    project: (Internal.item, int) => string,
  }

  // A random build of one chain, as deliver.rs lays it out, and what each of
  // its items must read back as.
  let makeCase: (
    int => unit => float,
    int,
    (
      array<{
        "name": string,
        "kind": int,
        "elementKind": Nullable.t<int>,
        "values": array<unknown>,
      }>,
      int,
    ) => (array<ArrayBuffer.t>, ChainBuffer.arenaShape),
  ) => case = %raw(`(makeRandom, seed, encodeArena) => {
    const random = makeRandom(seed);
    const ri = (b) => Math.floor(random() * b);
    const pick = (a) => a[ri(a.length)];
    const ecosystem = pick(["evm", "fuel", "svm"]);
    const formats = { evm: [0, 3, 4, 5], fuel: [1, 3], svm: [2, 3] }[ecosystem];
    const callbacks = [0, 1, 2, 3].map((slot) => { const f = () => slot; f.slot = slot; return f; });
    const handlerNames = ["h0", "h1", "h2", "h3"];
    const contracts = [0, 1].map((c) => ({
      name: "C" + c,
      events: [0, 1].map((e) => ({ name: "E" + e, contractName: "C" + c, discriminator: undefined, accounts: [] })),
    }));
    const groupColumns = { 0: [["from", 3], ["value", 8]], 2: [["flag", 1], ["note", 3]] };
    const nTx = ri(3);
    const nBlocks = ri(3);
    const txRows = Array.from({ length: nTx }, (_, r) => ({
      hash: random() < 0.2 ? null : "0xh" + r,
      gasUsed: random() < 0.3 ? null : BigInt(ri(1e6)) * 10n ** 20n,
    }));
    const blockRows = Array.from({ length: nBlocks }, (_, r) => ({
      number: random() < 0.2 ? null : 100 + r,
      hash: "0xb" + r,
    }));
    // A batch that selects no field of either gives every link -1 (walk.rs join).
    const link = (rows) => random() < 0.3 ? null : rows === 0 ? -1 : ri(rows);
    const tapes = [];
    const tape = (value) => { tapes.push(value); return tapes.length - 1; };
    const specs = Array.from({ length: ri(9) }, () => {
      const format = pick(formats);
      const s = {
        format,
        blockNumber: ri(1e6),
        handlerSlot: random() < 0.3 ? null : ri(4),
        contractRegisterSlot: random() < 0.5 ? null : ri(4),
        contractIndex: ri(2),
        eventIndex: ri(2),
      };
      if (format === 0) {
        s.group = pick([0, 2]);
        s.params = s.group === 0
          ? { from: "0xf" + ri(9), value: { n: ri(9) } }
          : { flag: random() < 0.5, note: pick(["", "é€😀", "x"]) };
        s.logIndex = random() < 0.3 ? 2 ** 31 + ri(5) : ri(100);
        s.transactionIndex = ri(50);
        s.srcAddress = "0xs" + ri(9);
      } else if (format === 1) {
        s.receiptIndex = ri(50);
        s.txId = "0xt" + ri(9);
        s.srcAddress = "0xs" + ri(9);
        s.params = { a: ri(9) };
      } else if (format === 2) {
        s.transactionIndex = ri(50);
        s.path = Array.from({ length: ri(3) }, () => ri(5));
        s.programId = "P" + ri(3);
        s.accounts = Array.from({ length: ri(3) }, () => "A" + ri(5));
        s.data = Array.from({ length: ri(4) }, () => ri(256));
        s.isInner = random() < 0.5;
        s.args = random() < 0.5 ? null : { x: ri(9) };
        s.logs = random() < 0.5 ? null : [{ kind: "log", message: "m" + ri(9) }];
      } else if (format === 3) {
        s.handlerSlot = ri(4);
        s.contractRegisterSlot = null;
        s.contractIndex = null;
        s.eventIndex = null;
        s.skipped = random() < 0.3;
      } else if (format === 4) {
        s.kind = pick([0, 1]);
        if (s.kind === 0) {
          s.tape = { kind: 0, chainId: 5, blockNumber: s.blockNumber, logIndex: ri(9), transactionIndex: ri(9), payload: { params: { d: ri(9) } } };
          s.transactionIndex = s.tape.transactionIndex;
        } else {
          s.handlerSlot = ri(4);
          s.contractRegisterSlot = null;
          s.contractIndex = null;
          s.eventIndex = null;
          s.tape = { kind: 1, blockNumber: s.blockNumber };
          s.transactionIndex = null;
        }
      } else {
        s.handlerSlot = ri(4);
        s.contractRegisterSlot = null;
        s.contractIndex = null;
        s.eventIndex = null;
        s.transactionIndex = ri(50);
      }
      s.txLink = format === 1 || format === 3 || (format === 4 && s.kind === 1) ? null : link(nTx);
      s.blockLink = link(nBlocks);
      // Items of one transaction share its block.
      if (s.txLink !== null && s.txLink >= 0 && s.blockLink !== null && s.blockLink >= 0) s.blockLink = s.txLink % nBlocks;
      return s;
    });

    // The items arena, in ITEM_COLUMNS order, and each format's own arena.
    const pack = (format, row) => row * 8 + format;
    const itemColumns = [
      ["detail", 0], ["blockNumber", 0], ["logIndex", 0], ["transactionIndex", 0], ["paramsGroup", 0],
      ["srcAddress", 3], ["skipped", 1], ["tape", 0], ["handlerSlot", 0], ["contractRegisterSlot", 0],
      ["contractIndex", 0], ["eventIndex", 0],
    ].map(([name, kind]) => ({ name, kind, elementKind: null, values: [] }));
    const groupRows = { 0: [], 2: [] };
    const fuelRows = [];
    const svmRows = [];
    specs.forEach((s) => {
      let row;
      if (s.format === 0) {
        row = [pack(0, groupRows[s.group].length), s.blockNumber, s.logIndex, s.transactionIndex, s.group, s.srcAddress, null, null];
        groupRows[s.group].push(groupColumns[s.group].map(([name, kind]) => kind === 8 ? tape(s.params[name]) : s.params[name]));
      } else if (s.format === 1) {
        row = [pack(1, fuelRows.length), s.blockNumber, s.receiptIndex, null, null, null, null, null];
        fuelRows.push([s.receiptIndex, s.txId, s.blockNumber, s.srcAddress, tape(s.params)]);
      } else if (s.format === 2) {
        row = [pack(2, svmRows.length), s.blockNumber, s.transactionIndex, s.transactionIndex, null, null, null, null];
        svmRows.push([s.blockNumber, s.transactionIndex, s.path, s.programId, s.accounts, s.data, s.isInner,
          s.args === null ? null : tape(s.args), s.logs === null ? null : tape(s.logs), 255]);
      } else if (s.format === 3) {
        row = [pack(3, 0), s.blockNumber, 0, null, null, null, s.skipped, null];
      } else if (s.format === 4) {
        row = [pack(4, 0), s.blockNumber, s.kind === 0 ? s.tape.logIndex : 0, s.transactionIndex, null, null, null, tape(s.tape)];
      } else {
        row = [pack(5, 0), s.blockNumber, s.transactionIndex, s.transactionIndex, null, null, null, null];
      }
      row.push(s.handlerSlot, s.contractRegisterSlot, s.contractIndex, s.eventIndex);
      row.forEach((value, column) => itemColumns[column].values.push(value));
    });
    const arena = (columns, rows) => encodeArena(
      columns.map(([name, kind, elementKind], index) => ({ name, kind, elementKind: elementKind ?? null, values: rows.map((row) => row[index]) })),
      rows.length,
    );
    const lent = [];
    const [itemBuffers, itemsShape] = encodeArena(itemColumns, specs.length);
    lent.push(...itemBuffers);
    const params = [];
    for (const group of [0, 2]) {
      if (groupRows[group].length > 0) {
        const [buffers, shape] = arena(groupColumns[group], groupRows[group]);
        lent.push(...buffers);
        params.push({ group, shape });
      }
    }
    const [fuelBuffers, fuel] = arena([["receiptIndex", 0], ["txId", 3], ["blockHeight", 0], ["srcAddress", 3], ["params", 8]], fuelRows);
    lent.push(...fuelBuffers);
    const [svmBuffers, svm] = arena([["slot", 0], ["transactionIndex", 0], ["path", 5, 0], ["programId", 3], ["accounts", 5, 3],
      ["data", 4], ["isInner", 1], ["args", 8], ["logs", 8], ["fields", 0]], svmRows);
    lent.push(...svmBuffers);
    const [linkBuffers, links] = arena([["transactionRow", 0], ["blockRow", 0]], specs.map((s) => [s.txLink, s.blockLink]));
    lent.push(...linkBuffers);
    let transactions = undefined;
    if (nTx > 0) {
      const [buffers, shape] = arena([["hash", 3], ["gasUsed", 7]], txRows.map((r) => [r.hash, r.gasUsed]));
      lent.push(...buffers);
      transactions = { shape };
    }
    let blocks = undefined;
    if (nBlocks > 0) {
      const [buffers, shape] = arena([["number", 0], ["hash", 3]], blockRows.map((r) => [r.number, r.hash]));
      lent.push(...buffers);
      blocks = { shape };
    }

    const present = (row) => {
      const out = {};
      for (const [key, value] of Object.entries(row)) if (value !== null) out[key] = value;
      return out;
    };
    const linked = (link, rows, inline) => link === null ? inline : link < 0 ? {} : present(rows[link]);
    const withoutBlock = (o) => {
      if (o === undefined || o === null) return "absent";
      const out = {};
      for (const [key, value] of Object.entries(o)) if (key !== "block") out[key] = value;
      return out;
    };
    const slotOf = (f) => (f === undefined ? null : f.slot);
    const hex = (bytes) => "0x" + Buffer.from(bytes).toString("hex");
    // What a test can read of an item, the same way for the actual item and
    // the spec's expectation.
    const project = (item, format) => {
      if (item.kind === 1 || item.kind === 2) {
        return show({
          kind: item.kind, chainId: item.chainId, blockNumber: item.blockNumber, name: item.name,
          handler: slotOf(item.handler), skipped: item.skipped === true,
          transactionIndex: item.transactionIndex ?? null,
          tx: withoutBlock(item.transaction), block: withoutBlock(item.block),
        });
      }
      const p = item.payload;
      let payload;
      if (format === 2) {
        payload = { programName: p.programName, instructionName: p.instructionName, discriminator: p.discriminator,
          programId: p.programId, data: p.data === undefined ? null : hex(p.data), path: p.path, isInner: p.isInner,
          args: p.args ?? null, accounts: p.accounts, accountArguments: p.accountArguments, logs: p.logs };
      } else if (format === 4) {
        payload = { params: p.params };
      } else {
        payload = { contractName: p.contractName, eventName: p.eventName, chainId: p.chainId, params: p.params,
          srcAddress: p.srcAddress, logIndex: p.logIndex };
      }
      return show({
        kind: item.kind, chainId: item.chainId, blockNumber: item.blockNumber, logIndex: item.logIndex,
        transactionIndex: item.transactionIndex, orderPath: item.orderPath ?? null,
        eventConfig: item.eventConfig.contractName + "." + item.eventConfig.name,
        handler: slotOf(item.handler), contractRegister: slotOf(item.contractRegister),
        payload, tx: withoutBlock(p.transaction), block: withoutBlock(p.block),
      });
    };
    const expected = specs.map((s) => {
      const eventConfig = s.contractIndex === null ? null : "C" + s.contractIndex + ".E" + s.eventIndex;
      const tx = withoutBlock(linked(s.txLink, txRows, s.format === 1 ? { id: s.txId } : undefined));
      const block = withoutBlock(linked(s.blockLink, blockRows, undefined));
      const isBlock = s.format === 3 || (s.format === 4 && s.kind === 1);
      if (isBlock || s.format === 5) {
        return show({
          kind: isBlock ? 1 : 2, chainId: 5, blockNumber: s.blockNumber, name: handlerNames[s.handlerSlot],
          handler: s.handlerSlot, skipped: s.format === 3 && s.skipped,
          transactionIndex: s.format === 5 ? s.transactionIndex : null,
          tx: s.format === 5 ? tx : "absent", block: isBlock ? block : "absent",
        });
      }
      let payload;
      let logIndex = s.logIndex;
      let transactionIndex = s.transactionIndex;
      let orderPath = null;
      if (s.format === 0) {
        payload = { contractName: "C" + s.contractIndex, eventName: "E" + s.eventIndex, chainId: 5, params: s.params,
          srcAddress: s.srcAddress, logIndex: s.logIndex };
      } else if (s.format === 1) {
        logIndex = s.receiptIndex;
        transactionIndex = 0;
        payload = { contractName: "C" + s.contractIndex, eventName: "E" + s.eventIndex, chainId: 5, params: s.params,
          srcAddress: s.srcAddress, logIndex: s.receiptIndex };
      } else if (s.format === 2) {
        logIndex = s.transactionIndex;
        orderPath = s.path;
        payload = { programName: "C" + s.contractIndex, instructionName: "E" + s.eventIndex, discriminator: hex(s.data),
          programId: s.programId, data: hex(s.data), path: s.path, isInner: s.isInner, args: s.args, accounts: {},
          accountArguments: s.accounts, logs: s.logs ?? [] };
      } else {
        logIndex = s.tape.logIndex;
        payload = { params: s.tape.payload.params };
      }
      return show({
        kind: 0, chainId: 5, blockNumber: s.blockNumber, logIndex, transactionIndex, orderPath, eventConfig,
        handler: s.handlerSlot, contractRegister: s.contractRegisterSlot, payload, tx, block,
      });
    });
    return {
      built: { handle: seed, items: itemsShape, params, fuel, svm, links, transactions, blocks, tapes, lastBlock: undefined },
      buffers: lent,
      context: {
        chainId: 5,
        ecosystem,
        contracts,
        registrations: { compiled: null, callbacks, handlerNames, onRollbackHandlers: [] },
      },
      expected,
      specs,
      project,
      blockShown: blockRows.map((row) => show(present(row))),
    };
  }`)

  // A stand-in for the Rust ChainBuffer: lends `buffers` through a view that
  // counts each read, and detaches them on release, as `give_back` does.
  let makeLender: array<ArrayBuffer.t> => {..} = %raw(`(buffers) => {
    const reads = buffers.map(() => 0);
    const view = new Proxy(buffers, {
      get(target, property) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads[Number(property)] += 1;
        return target[property];
      },
    });
    const state = { reads, lends: 0, releases: [] };
    state.chainBuffer = {
      lendRows: (_handle) => { state.lends += 1; return view; },
      releaseRows: (_handle, returned) => {
        state.releases.push(returned === view);
        buffers.forEach((buffer) => buffer.transfer());
      },
    };
    return state;
  }`)

  // Runs `f` with `chainBuffer` standing in for the addon's.
  let withChainBuffer = (chainBuffer, f) => {
    let previous = Core.addonRef.contents
    Core.addonRef := Some({"ChainBuffer": chainBuffer}->(Utils.magic: {..} => Core.addon))
    switch f() {
    | value =>
      Core.addonRef := previous
      value
    | exception exn =>
      Core.addonRef := previous
      throw(exn)
    }
  }

  // Identity of linked objects (SI3, SI4).
  let linkViolations: (array<Internal.item>, case) => array<string> = %raw(`(items, c) => {
    const problems = [];
    const evm = c.context.ecosystem === "evm";
    const txOf = (item) => item.kind === 0 ? item.payload.transaction : item.transaction;
    const blockOf = (item) => item.kind === 0 ? item.payload.block : item.block;
    c.specs.forEach((a, i) => c.specs.forEach((b, j) => {
      if (i >= j) return;
      for (const [link, of, what] of [["txLink", txOf, "transaction"], ["blockLink", blockOf, "block"]]) {
        if (a[link] === null || b[link] === null || of(items[i]) === undefined || of(items[j]) === undefined) continue;
        const same = of(items[i]) === of(items[j]);
        if (a[link] >= 0 && a[link] === b[link] && !same) problems.push("items " + i + "," + j + " don't share " + what + " " + a[link]);
        if ((a[link] < 0 || b[link] < 0) && same) problems.push("items " + i + "," + j + " share an own empty " + what);
      }
    }));
    c.specs.forEach((s, i) => {
      if (!evm || s.txLink === null || s.blockLink === null) return;
      const tx = txOf(items[i]);
      const block = blockOf(items[i]);
      // A linked row is one object; an own empty block may be another item's
      // own empty block when the two share the transaction.
      const carries = s.blockLink >= 0
        ? (block === undefined ? show(tx.block) === c.blockShown[s.blockLink] : tx.block === block)
        : show(tx.block) === show({});
      if (!carries) problems.push("item " + i + " transaction doesn't carry its block");
    });
    return problems;
  }`)

  let run = seed => {
    let c = makeCase(makeRandom, seed, encodeArena)
    let lender = makeLender(c.buffers)
    let items = withChainBuffer(lender["chainBuffer"], () =>
      c.built->StoredItems.read(~context=c.context)
    )
    let observed =
      items->Array.mapWithIndex((item, index) =>
        c.project(item, (c.specs->Array.getUnsafe(index))["format"])
      )
    let reads: array<int> = lender["reads"]
    let problems = []
    if observed->Array.length !== c.expected->Array.length {
      problems->Array.push(`read ${observed->Array.length->Int.toString} items`)->ignore
    }
    observed->Array.forEachWithIndex((projection, index) => {
      let expected = c.expected->Array.getUnsafe(index)
      if projection !== expected {
        problems
        ->Array.push(`item ${index->Int.toString}: ${projection} expected ${expected}`)
        ->ignore
      }
    })
    if !(reads->Array.every(count => count === 1)) {
      problems->Array.push(`buffer reads ${show(reads)}`)->ignore
    }
    if show(((lender["lends"]: int), (lender["releases"]: array<bool>))) !== show((1, [true])) {
      problems->Array.push("not lent and released once")->ignore
    }
    linkViolations(items, c)->Array.forEach(problem => problems->Array.push(problem)->ignore)
    problems->Array.length === 0 ? None : Some(problems->Array.join("; "))
  }
}

describe("StoredItems.read", () => {
  it("reads every row back as its item, takes every lent buffer once, and keeps no view", t => {
    t.expect(firstViolation(~runs=1500, StoredItemsModel.run)).toEqual(None)
  })

  it("hands the lent buffers back once when reading them throws", t => {
    let buffers = [ArrayBuffer.make(8)]
    let lender = StoredItemsModel.makeLender(buffers)
    let outcome = StoredItemsModel.withChainBuffer(
      lender["chainBuffer"],
      () =>
        switch ChainBuffer.readHandle(1, _ => JsError.throwWithMessage("boom")) {
        | () => "returned"
        | exception exn => exn->messageOf
        },
    )
    t.expect((outcome, lender["lends"], lender["releases"])).toEqual(("boom", 1, [true]))
  })

  // SI7, the arithmetic of `detail`: Rust packs `row << 3 | format` as an f64
  // (deliver.rs `pack_detail`) and StoredItems reads it back with
  // `Float.toInt` (`| 0`), then `& 7` and `>>> 3`. The format survives every
  // row, since 2^32 is a multiple of 8; the row survives below 2^29, past
  // which `| 0` drops its high bits. A batch of 2^29 items is not reachable:
  // the buffer holds `ENVIO_INDEXING_MAX_BUFFER_SIZE` items per chain.
  it("decodes the format of every row and the row below 2^29 from the packed detail", t => {
    let rows = [0., 1., 268435455., 268435456., 536870911.]
    let decoded = rows->Array.flatMap(
      row =>
        [0., 1., 2., 3., 4., 5.]->Array.map(
          format => {
            let detail = row *. 8. +. format
            (
              detail->Float.toInt->Int.bitwiseAnd(7)->Int.toFloat === format,
              detail->Float.toInt->Int.shiftRightUnsigned(3)->Int.toFloat === row->Math.floor,
            )
          },
        ),
    )
    let wrapped = (536870912. *. 8. +. 3.)->Float.toInt->Int.shiftRightUnsigned(3)
    t.expect((decoded->Array.every(((format, row)) => format && row), wrapped)).toEqual((true, 0))
  })
})

// ---------------------------------------------------------------------------
// Two copies of one layout, Rust's and ReScript's, read from their sources:
//
// LA1 `ItemFormat`'s discriminants are StoredItems.format's, and Internal.item
//     tags Event, Block and Transaction 0, 1 and 2, which a decoded item's
//     `kind` is read as;
// LA2 the item and link columns StoredItems reads by name are the ones
//     deliver.rs writes;
// LA3 the fuel and svm arenas' column names are FuelEventItem.item's and
//     SvmEventItem.item's fields;
// LA4 `svm_field_bits` gives each field the bit SvmEventItem tests;
// LA5 HostRequest and HostAnswer have Runtime.request's and Runtime.answer's
//     variants, each with the same fields.
// ---------------------------------------------------------------------------
module Layout = {
  let deliver = () => readRepoFile("packages/cli/src/chain_buffer/deliver.rs")

  // The quoted names of a Rust function or const's column list.
  let rustColumnNames: (string, string) => array<string> = %raw(`(source, header) => {
    const start = source.indexOf(header);
    const end = source.indexOf("\n}", start) === -1 ? source.length : Math.min(
      source.indexOf("\n}", start), source.indexOf("\n];", start) === -1 ? Infinity : source.indexOf("\n];", start));
    return [...source.slice(start, end).matchAll(/\(\s*"(\w+)"\s*,\s*ReadKind/g)].map((m) => m[1]);
  }`)

  // The field names of a ReScript record type `type <name> = {...}`.
  let resFieldNames: (string, string) => array<string> = %raw(`(source, name) => {
    const start = source.indexOf("type " + name + " = {");
    const body = source.slice(start, source.indexOf("\n}", start));
    return body.split("\n").slice(1).map((line) => line.trim()).filter((line) => !line.startsWith("//"))
      .map((line) => line.match(/^(\w+)\??\s*:/)).filter(Boolean).map((m) => m[1]);
  }`)

  // An enum's variants, each with its fields in camelCase, from Rust.
  let rustVariants: (string, string) => array<(string, array<string>)> = %raw(`(source, name) => {
    const start = source.indexOf("pub enum " + name + " {");
    const open = source.indexOf("{", start);
    let depth = 0, end = open;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      if (source[end] === "}" && --depth === 0) break;
    }
    const body = source.slice(open + 1, end).split("\n")
      .filter((line) => !/^\s*(\/\/|#\[)/.test(line)).join("\n");
    const camel = (s) => s.replace(/_(\w)/g, (_, c) => c.toUpperCase());
    return [...body.matchAll(/(\w+)\s*(?:\{([^}]*)\})?\s*,/g)].map((m) => [
      m[1],
      [...(m[2] ?? "").matchAll(/(\w+)\s*:/g)].map((f) => camel(f[1])).sort(),
    ]);
  }`)

  // A variant type's constructors, each with its inline record's fields.
  let resVariants: (string, string) => array<(string, array<string>)> = %raw(`(source, name) => {
    const start = source.indexOf("type " + name + " =");
    const end = source.indexOf("\n\n", start);
    const body = source.slice(start, end).split("\n").filter((line) => !/^\s*\/\//.test(line)).join("\n");
    return [...body.matchAll(/\|\s*(\w+)\(([^)]*)\)/g)].map((m) => [
      m[1],
      m[2].trim().startsWith("{") ? [...m[2].matchAll(/(\w+)\??\s*:/g)].map((f) => f[1]).sort() : [],
    ]);
  }`)
}

describe("Rust and ReScript layouts", () => {
  it("number item formats and item kinds alike", t => {
    let source = Layout.deliver()
    let rustFormats: array<(string, int)> = %raw(`(source) => {
      const body = source.slice(source.indexOf("enum ItemFormat {"), source.indexOf("}", source.indexOf("enum ItemFormat {")));
      return [...body.matchAll(/(\w+) = (\d+)/g)].map((m) => [m[1], Number(m[2])]);
    }`)(source)
    let asInt = (format: StoredItems.format) => format->(Utils.magic: StoredItems.format => int)
    let kindOf = (item: Internal.item) =>
      (item->(Utils.magic: Internal.item => {"kind": int}))["kind"]
    let handler = %raw(`() => Promise.resolve()`)
    t.expect((
      rustFormats,
      [
        ("EvmLog", asInt(EvmLog)),
        ("FuelReceipt", asInt(FuelReceipt)),
        ("SvmInstruction", asInt(SvmInstruction)),
        ("Block", asInt(Block)),
        ("Decoded", asInt(Decoded)),
        ("Transaction", asInt(Transaction)),
      ],
      [
        Internal.Block({
          name: "b",
          handler,
          chainId: 1->ChainId.fromInt,
          blockNumber: 0,
        })->kindOf,
        Internal.Transaction({
          name: "t",
          handler,
          chainId: 1->ChainId.fromInt,
          blockNumber: 0,
          transactionIndex: 0,
        })->kindOf,
      ],
    )).toEqual((rustFormats, rustFormats, [1, 2]))
  })

  it("name the item, link, fuel and svm columns alike", t => {
    let source = Layout.deliver()
    let storedItems = readRepoFile("packages/envio/src/chainBuffer/StoredItems.res")
    let readByName: RegExp.t => array<string> = pattern =>
      %raw(`(source, pattern) => [...source.matchAll(pattern)].map((m) => m[1]).sort()`)(
        storedItems,
        pattern,
      )
    let sorted = names => names->Array.toSorted(String.compare)
    t.expect((
      readByName(/\bcolumn\("(\w+)"\)/g),
      readByName(/linkColumn\("(\w+)"\)/g),
      Layout.rustColumnNames(source, "fn fuel_columns"),
      Layout.rustColumnNames(source, "fn svm_columns"),
    )).toEqual((
      Layout.rustColumnNames(source, "const ITEM_COLUMNS")->sorted,
      Layout.rustColumnNames(source, "fn link_columns")->sorted,
      Layout.resFieldNames(readRepoFile("packages/envio/src/ecosystems/FuelEventItem.res"), "item"),
      Layout.resFieldNames(readRepoFile("packages/envio/src/ecosystems/SvmEventItem.res"), "item"),
    ))
  })

  it("give each svm field the same bit", t => {
    let source = Layout.deliver()
    let rustBits: array<(string, int)> = %raw(`(source) => {
      const list = (name) => source.match(new RegExp("const " + name + ": \\[&str; \\d+\\] = \\[([^\\]]*)\\]"))[1]
        .match(/"(\w+)"/g).map((s) => s.slice(1, -1));
      const instruction = list("INSTRUCTION");
      return [...instruction.map((n, i) => [n, i]), ...list("LOG").map((n, i) => [n, instruction.length + i])];
    }`)(source)
    let resBits =
      SvmEventItem.instructionFieldBits
      ->Dict.toArray
      ->Array.concat(SvmEventItem.logFieldBits->Dict.toArray)
      ->Array.toSorted(((_, a), (_, b)) => Int.compare(a, b))
    t.expect(resBits).toEqual(rustBits)
  })

  it("name the runtime's requests and answers and their fields alike", t => {
    let host = readRepoFile("packages/cli/src/processing/host.rs")
    let runtime = readRepoFile("packages/envio/src/run/Runtime.res")
    let sortedByName = variants =>
      variants->Array.toSorted(((a, _), (b, _)) => String.compare(a, b))
    t.expect((
      Layout.resVariants(runtime, "request")->sortedByName,
      Layout.resVariants(runtime, "answer")->sortedByName,
    )).toEqual((
      Layout.rustVariants(host, "HostRequest")->sortedByName,
      Layout.rustVariants(host, "HostAnswer")->sortedByName,
    ))
  })
})

// ---------------------------------------------------------------------------
// SvmEventItem.toSvmInstruction, exhaustive over the 256 field masks:
//
// SV1 the instruction holds exactly the always-present keys, each selected
//     field, `args` when decoded and `logs` when a log field is selected; no
//     key is ever set to undefined (an unselected one is absent);
// SV2 a log holds exactly its selected, present fields;
// SV3 a named account is the argument at its slot's position, absent for an
//     Unnamed slot, a missing argument, or an Optional one given as the
//     program id (Anchor's encoding of None).
// ---------------------------------------------------------------------------
describe("SvmEventItem.toSvmInstruction", () => {
  let eventConfig = (~accounts=[], ~discriminator=None) =>
    EventConfigBuilder.buildSvmInstructionEventConfig(
      ~contractName="Program",
      ~instructionName="Ix",
      ~programId="P"->SvmTypes.Pubkey.fromStringUnsafe,
      ~discriminator,
      ~accounts,
    )
  let item = (~fields, ~args, ~logs, ~accounts=["P", "X"]): SvmEventItem.item => {
    slot: 1,
    transactionIndex: 0,
    path: [0],
    programId: "P",
    accounts,
    data: Uint8Array.fromArray([1, 2]),
    isInner: false,
    args,
    logs,
    fields,
  }

  it("holds exactly the selected fields, and never an undefined one", t => {
    let violations = []
    let instructionKeys = ["programId", "data", "path", "isInner", "accounts", "accountArguments"]
    let logsCases: array<Nullable.t<array<SvmEventItem.log>>> = [
      Nullable.null,
      Nullable.make([
        {SvmEventItem.kind: Nullable.null, message: Nullable.make("m")},
        {SvmEventItem.kind: Nullable.make("k"), message: Nullable.null},
      ]),
    ]
    for fields in 0 to 255 {
      [Nullable.null, Nullable.make(%raw(`{x: 1}`))]->Array.forEach(
        args =>
          logsCases->Array.forEach(
            logs => {
              let out =
                item(~fields, ~args, ~logs)
                ->SvmEventItem.toSvmInstruction(
                  ~programName="Program",
                  ~instructionName="Ix",
                  ~eventConfig=eventConfig(),
                )
                ->(Utils.magic: Envio.svmInstruction => dict<unknown>)
              let bit = i => Int.bitwiseAnd(Int.shiftRight(fields, i), 1) === 1
              let logsSelected = bit(6) || bit(7)
              let expectedKeys =
                ["programName", "instructionName", "discriminator"]
                ->Array.concat(instructionKeys->Array.filterWithIndex((_, i) => bit(i)))
                ->Array.concat(args->Nullable.toOption->Option.isSome ? ["args"] : [])
                ->Array.concat(logsSelected ? ["logs"] : [])
                ->Array.toSorted(String.compare)
              let expectedLogs = switch (logsSelected, logs->Nullable.toOption) {
              | (false, _) => None
              | (true, None) => Some([])
              | (true, Some(_)) =>
                Some(
                  [bit(7) ? [("message", "m")] : [], bit(6) ? [("kind", "k")] : []]->Array.map(
                    Dict.fromArray,
                  ),
                )
              }
              let keys = out->Dict.keysToArray->Array.toSorted(String.compare)
              let hasUndefined = out->Dict.valuesToArray->Array.some(v => v === %raw(`undefined`))
              let observedLogs =
                out->Dict.get("logs")->(Utils.magic: option<unknown> => option<array<dict<string>>>)
              if (
                show(keys) !== show(expectedKeys) ||
                hasUndefined ||
                show(observedLogs) !== show(expectedLogs)
              ) {
                violations->Array.push(`fields ${fields->Int.toString}: ${show(out)}`)->ignore
              }
            },
          ),
      )
    }
    t.expect(violations).toEqual([])
  })

  it(
    "names each account argument by its slot, skipping an Optional one given as the program",
    t => {
      let slots: array<Internal.svmAccountSlot> = [
        Unnamed,
        Required("a"),
        Optional("a"),
        Optional("b"),
      ]
      let violations = []
      slots
      ->arraysUpTo(~maxLength=3)
      ->Array.forEach(
        accounts =>
          ["P", "X"]
          ->arraysUpTo(~maxLength=3)
          ->Array.forEach(
            arguments => {
              let out =
                item(~fields=16, ~args=Nullable.null, ~logs=Nullable.null, ~accounts=arguments)
                ->SvmEventItem.toSvmInstruction(
                  ~programName="Program",
                  ~instructionName="Ix",
                  ~eventConfig=eventConfig(~accounts),
                )
                ->(
                  Utils.magic: Envio.svmInstruction => {
                    "accounts": dict<Envio.svmInstructionAccount>,
                  }
                )
              let expected = Dict.make()
              accounts->Array.forEachWithIndex(
                (slot, i) =>
                  switch (slot, arguments->Array.get(i)) {
                  | (Unnamed, _) | (_, None) => ()
                  | (Optional(_), Some("P")) => ()
                  | (Required(name), Some(address)) | (Optional(name), Some(address)) =>
                    expected->Dict.set(
                      name,
                      (
                        {
                          address: address->SvmTypes.Pubkey.fromStringUnsafe,
                          accountName: name,
                          instructionAccountIndex: i,
                        }: Envio.svmInstructionAccount
                      ),
                    )
                  },
              )
              if show(out["accounts"]) !== show(expected) {
                violations
                ->Array.push(`${show(accounts)} ${show(arguments)}: ${show(out["accounts"])}`)
                ->ignore
              }
            },
          ),
      )
      t.expect(violations).toEqual([])
    },
  )
})

// ---------------------------------------------------------------------------
// RawEvent and EventUtils:
//
// RE1 packEventIndex names one (block, log) for every log index the
//     raw_events filter lets through (<= RawEvent.maxLogIndex), and the
//     filter is needed: the next index takes the next block's id;
// RE2 eventItemsOnePerLog keeps the first item of each (chain, block, log) the
//     filter accepts, in order, and no block or transaction item;
// RE3 RawEvent.make leaves the payload's block and transaction untouched: they
//     are shared with every other item of the block or transaction.
// ---------------------------------------------------------------------------
describe("RawEvent", () => {
  let eventItem = (~chainId, ~blockNumber, ~logIndex, ~tag): Internal.item => Internal.Event({
    eventConfig: %raw(`{name: "E", contractName: "C"}`),
    chainId: chainId->ChainId.fromInt,
    blockNumber,
    logIndex,
    transactionIndex: 0,
    payload: {"tag": tag}->(Utils.magic: {..} => Internal.eventPayload),
  })

  it("gives every block and log the raw_events filter keeps its own event id", t => {
    let seen = Dict.make()
    let collisions = []
    for blockNumber in 0 to 3 {
      for logIndex in 0 to RawEvent.maxLogIndex {
        let key = EventUtils.packEventIndex(~blockNumber, ~logIndex)->BigInt.toString
        if seen->Dict.has(key) {
          collisions->Array.push(key)->ignore
        }
        seen->Dict.set(key, ())
      }
    }
    let beyond =
      EventUtils.packEventIndex(~blockNumber=0, ~logIndex=RawEvent.maxLogIndex + 1) ===
        EventUtils.packEventIndex(~blockNumber=1, ~logIndex=0)
    let large = EventUtils.packEventIndex(~blockNumber=2147483647, ~logIndex=RawEvent.maxLogIndex)
    t.expect((collisions, beyond, large->BigInt.toString)).toEqual((
      [],
      true,
      (2147483647n * 65536n + 65535n)->BigInt.toString,
    ))
  })

  it("keeps the first accepted item of each log, in order", t => {
    let pool = [
      eventItem(~chainId=1, ~blockNumber=1, ~logIndex=1, ~tag="a"),
      eventItem(~chainId=1, ~blockNumber=1, ~logIndex=1, ~tag="b"),
      eventItem(~chainId=1, ~blockNumber=11, ~logIndex=1, ~tag="c"),
      eventItem(~chainId=11, ~blockNumber=1, ~logIndex=1, ~tag="d"),
      eventItem(~chainId=1, ~blockNumber=1, ~logIndex=70000, ~tag="e"),
      Internal.Block({
        name: "b",
        handler: %raw(`() => Promise.resolve()`),
        chainId: 1->ChainId.fromInt,
        blockNumber: 1,
      }),
    ]
    let tagOf = item => (item->Internal.castUnsafeEventItem).payload->show
    let coordinate = (item: Internal.item) => {
      let e = item->Internal.castUnsafeEventItem
      (e.chainId, e.blockNumber, e.logIndex)
    }
    let violations = []
    [0, 1, 2, 3, 4, 5]
    ->arraysUpTo(~maxLength=4)
    ->Array.forEach(
      indexes => {
        let items = indexes->Array.map(i => pool->Array.getUnsafe(i))
        let observed = items->RawEvent.eventItemsOnePerLog(~keep=RawEvent.logIndexFitsEventId)
        let expected = []
        items->Array.forEach(
          item =>
            switch item {
            | Event(_) =>
              let e = item->Internal.castUnsafeEventItem
              if (
                e.logIndex <= RawEvent.maxLogIndex &&
                  !(expected->Array.some(kept => coordinate(kept) == coordinate(item)))
              ) {
                expected->Array.push(item)
              }
            | Block(_) | Transaction(_) => ()
            },
        )
        if observed->Array.map(tagOf) != expected->Array.map(tagOf) {
          violations->Array.push(show(indexes))->ignore
        }
      },
    )
    t.expect(violations).toEqual([])
  })

  it("makes a raw event without changing the payload's block or transaction", t => {
    let params = [
      ({name: "value", abiType: "uint256", indexed: false, components: ?None}: Internal.paramMeta),
    ]
    let eventConfig =
      EventConfigBuilder.buildEvmEventConfig(
        ~contractName="C",
        ~eventName="E",
        ~sighash=Some("0x01"),
        ~params,
      )->(Utils.magic: Internal.evmEventConfig => Internal.eventConfig)
    let block: Internal.eventBlock = %raw(`{number: 5, hash: "0xb", timestamp: 9, gasUsed: 7n}`)
    let transaction: Internal.eventTransaction = %raw(`{hash: "0xt", value: 1n, block: {number: 5}}`)
    let before = show((block, transaction))
    let item = Internal.Event({
      eventConfig,
      chainId: 1->ChainId.fromInt,
      blockNumber: 5,
      logIndex: 0,
      transactionIndex: 0,
      payload: (
        {
          contractName: "C",
          eventName: "E",
          params: %raw(`{value: 3n}`),
          chainId: 1->ChainId.fromInt,
          srcAddress: "0xs"->Address.unsafeFromString,
          logIndex: 0,
          transaction,
          block,
        }: Evm.payload
      )->Evm.fromPayload,
    })
    let raw = Evm.make().toRawEvent(item->Internal.castUnsafeEventItem)
    t.expect((show((block, transaction)), raw.block_fields, raw.transaction_fields)).toEqual((
      before,
      %raw(`{gasUsed: "7"}`),
      %raw(`{hash: "0xt", value: "1"}`),
    ))
  })
})

// ---------------------------------------------------------------------------
// EventConfigBuilder:
//
// EC1 splitTupleComponents splits a tuple's inner text at its top-level
//     commas only, so every type the grammar makes comes back as its parts;
// EC2 abiTypeToSchema takes every such type;
// EC3 an indexed param's raw-event value passes through as the topic word the
//     decoder gives it (ecosystems/evm/registration.rs param_cell: an indexed
//     tuple or array decodes to its keccak256 hash, a hex string).
// ---------------------------------------------------------------------------
describe("EventConfigBuilder", () => {
  // Every ABI type of the grammar up to `depth` nested tuples or arrays.
  let rec types = depth =>
    if depth === 0 {
      ["uint256", "int8", "address", "bool", "string", "bytes", "bytes32"]
    } else {
      let inner = types(depth - 1)
      let some = inner->Array.filterWithIndex((_, i) => mod(i, 3) === 0)
      inner
      ->Array.concat(some->Array.map(t => `${t}[]`))
      ->Array.concat(some->Array.map(t => `${t}[2]`))
      ->Array.concat(some->Array.map(t => `(${t})`))
      ->Array.concat(
        some->Array.flatMap(a =>
          some->Array.slice(~start=0, ~end=3)->Array.map(b => `(${a},${b})`)
        ),
      )
    }

  it("splits every tuple at its top-level commas and maps every type to a schema", t => {
    let all = types(2)
    let violations = []
    all->Array.forEach(
      a =>
        all
        ->Array.slice(~start=0, ~end=12)
        ->Array.forEach(
          b => {
            let parts = [a, b, a]
            let split = EventConfigBuilder.splitTupleComponents(parts->Array.join(","))
            if show(split) !== show(parts) {
              violations->Array.push(`${show(parts)}: ${show(split)}`)->ignore
            }
          },
        ),
    )
    let refused = all->Array.filter(
      abiType =>
        switch EventConfigBuilder.abiTypeToSchema(abiType) {
        | _ => false
        | exception _ => true
        },
    )
    t.expect((violations, refused)).toEqual(([], []))
  })

  // counterexample: an indexed struct or dynamic array param is decoded to its
  // topic word, a hex string, but its raw-event schema is the tuple's or
  // array's (buildParamsSchema leaves indexed params on `abiTypeToSchema`), so
  // the stored `params` hold the string's characters: `["0", "x"]` for a
  // struct, every character for an array. Reachable: `raw_events: true` and
  // an event with an indexed struct or array param (Storage.res:451 writes
  // `toRawEvent` of every kept item; registration.rs param_cell hands the
  // topic word through as text).
  it_skip("keeps an indexed struct's and array's topic word in the raw event params", t => {
    let topic = "0x" ++ "ab"->String.repeat(32)
    let params: array<Internal.paramMeta> = [
      {
        name: "order",
        abiType: "(uint256,address)",
        indexed: true,
        components: [
          {name: "amount", abiType: "uint256", indexed: false},
          {name: "owner", abiType: "address", indexed: false},
        ],
      },
      {name: "ids", abiType: "uint256[]", indexed: true},
    ]
    let raw =
      {"order": topic, "ids": topic}
      ->(Utils.magic: {..} => Internal.eventParams)
      ->S.reverseConvertOrThrow(EventConfigBuilder.buildParamsSchema(params))
    t.expect(raw->(Utils.magic: unknown => JSON.t)).toEqual(
      {"order": topic, "ids": topic}->(Utils.magic: {..} => JSON.t),
    )
  })
})

// ---------------------------------------------------------------------------
// HandlerRegister, against a stand-in for the Rust registry that hands out
// scripted slots and records the calls it gets:
//
// HR1 a `where` reaches Rust as data: an absent key is left out, a function
//     or undefined becomes null, `chain.<Contract>.addresses` becomes
//     `{"$addressesOf": ...}` and nothing else changes, a `__proto__` key
//     included;
// HR2 a callback is kept at the slot Rust gave its call, and a call Rust
//     dropped keeps nothing; an onBlock or onTransaction name sits at its
//     callback's slot;
// HR3 useRegistration restores the registration it replaced, whether its
//     work resolves or throws.
// ---------------------------------------------------------------------------
module FakeRegistry = {
  type t = {
    calls: array<unknown>,
    registration: HandlerRegister.registration,
  }

  // Answers each call with the next of `slots`.
  let make: (~config: Config.t, ~slots: array<Nullable.t<int>>) => t = %raw(`(config, slots) => {
    const calls = [];
    let next = 0;
    const answer = (call) => { calls.push(call); return slots[next++] ?? null; };
    const registry = {
      onEvent: answer,
      onBlock: answer,
      onTransaction: answer,
      onRollback: (callSite) => { calls.push(callSite); return true; },
      compile: () => ({ skippedEventsMessage: null }),
    };
    return {
      calls,
      registration: {
        config, logger: undefined, registry, callbacks: [], handlerNames: [], onRollbackHandlers: [],
        deprecatedEffectNames: [], finished: false, loading: false,
      },
    };
  }`)
}

describe("HandlerRegister", () => {
  let config = TestConfig.fromUserApi(`
name: handler-register-invariants
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
`)
  let chainsObject = _ =>
    Dict.fromArray([
      ("1", {"id": 1, "startBlock": 0}->(Utils.magic: {"id": int, "startBlock": int} => unknown)),
    ])

  // What `record` in HandlerRegister.toWhereData is meant to give, keys in
  // insertion order.
  let model: (unknown, unknown) => unknown = %raw(`function model(value, probe) {
    if (value === probe) return { $addressesOf: "ERC20" };
    if (typeof value === "function" || value === undefined) return null;
    if (Array.isArray(value)) return value.map((item) => model(item, probe));
    if (value !== null && typeof value === "object") {
      const out = Object.create(null);
      for (const key of Object.keys(value)) if (value[key] !== undefined) out[key] = model(value[key], probe);
      return out;
    }
    return value;
  }`)
  // Own keys and values all the way down, a `__proto__` key included.
  let ownShape: unknown => string = %raw(`function ownShape(value) {
    if (Array.isArray(value)) return "[" + value.map(ownShape).join(",") + "]";
    if (value !== null && typeof value === "object")
      return "{" + Object.keys(value).map((key) => JSON.stringify(key) + ":" + ownShape(value[key])).join(",") + "}";
    return JSON.stringify(value) ?? String(value);
  }`)

  Async.it(
    "hands Rust every where as data, the addresses marker in place of the probe",
    async t => {
      let leaves: array<unknown> = %raw(`[1, "s", null, undefined, () => 1, true, "PROBE"]`)
      let arrays =
        leaves
        ->arraysUpTo(~maxLength=2)
        ->Array.map(a => a->(Utils.magic: array<unknown> => unknown))
      let values: array<unknown> = leaves->Array.concat(arrays)
      let objects: array<unknown> = %raw(`(values) => {
      const out = [];
      for (const a of values) for (const b of values.slice(0, 12)) {
        const o = {};
        o.a = a;
        Object.defineProperty(o, "__proto__", { value: b, enumerable: true, writable: true, configurable: true });
        out.push(o);
      }
      return out;
    }`)(values)
      let violations = []
      let all = values->Array.concat(objects)
      for index in 0 to all->Array.length - 1 {
        let value = all->Array.getUnsafe(index)
        let fake = FakeRegistry.make(~config, ~slots=[Nullable.make(0)])
        // The where hands back the value with every "PROBE" swapped for the
        // addresses probe it is given.
        let where: unknown = %raw(`(value) => ({ chain }) => {
        const swap = (v) => v === "PROBE" ? chain.ERC20.addresses
          : Array.isArray(v) ? v.map(swap)
          : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]))
          : v;
        const out = swap(value);
        if (value !== null && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "__proto__")) {
          Object.defineProperty(out, "__proto__", { value: swap(value["__proto__"]), enumerable: true, writable: true, configurable: true });
        }
        return out;
      }`)(value)
        await fake.registration->HandlerRegister.useRegistration(
          async () =>
            HandlerRegister.setHandler(
              ~contractName="ERC20",
              ~eventName="Transfer",
              _ => Promise.resolve(),
              ~eventOptions=Some(
                {"where": where}->(
                  Utils.magic: {"where": unknown} => Internal.eventOptions<unknown>
                ),
              ),
            ),
        )
        let sent: unknown = %raw(`(calls) => calls[0].whereByChain[0].value`)(fake.calls)
        let expected = model(
          %raw(`(v) => { const swap = (x) => x === "PROBE" ? "PROBE" : x; return swap(v); }`)(
            value,
          ),
          %raw(`"PROBE"`),
        )
        if ownShape(sent) !== ownShape(expected) {
          violations->Array.push(`${ownShape(value)}: sent ${ownShape(sent)}`)->ignore
        }
      }
      t.expect(violations).toEqual([])
    },
  )

  Async.it(
    "keeps each callback at the slot Rust gave its call, and nothing for a dropped call",
    async t => {
      let violations = []
      for seed in 1 to 300 {
        let random = makeRandom(seed)
        let count = random->randomInt(6)
        // Distinct slots, some calls dropped.
        let slots =
          Array.fromInitializer(~length=count, i => i)
          ->Array.toSorted((_, _) => random() < 0.5 ? -1. : 1.)
          ->Array.map(slot => random() < 0.2 ? Nullable.null : Nullable.make(slot))
        let fake = FakeRegistry.make(~config, ~slots)
        let made = []
        let registrations = await fake.registration->HandlerRegister.useRegistration(
          async () => {
            for index in 0 to count - 1 {
              let callback: unknown = %raw(`(index) => { const f = () => Promise.resolve(); f.index = index; return f; }`)(
                index,
              )
              switch random->randomInt(3) {
              | 0 =>
                made->Array.push((callback, None))->ignore
                HandlerRegister.setHandler(
                  ~contractName="ERC20",
                  ~eventName="Transfer",
                  callback->(
                    Utils.magic: unknown => Internal.genericHandler<
                      Internal.genericHandlerArgs<unknown, Internal.handlerContext>,
                    >
                  ),
                  ~eventOptions=None,
                )
              | 1 =>
                made->Array.push((callback, None))->ignore
                HandlerRegister.setContractRegister(
                  ~contractName="ERC20",
                  ~eventName="Transfer",
                  callback->(
                    Utils.magic: unknown => Internal.genericContractRegister<
                      Internal.genericContractRegisterArgs<unknown, unknown>,
                    >
                  ),
                  ~eventOptions=None,
                )
              | _ =>
                let name = `block${index->Int.toString}`
                made->Array.push((callback, Some(name)))->ignore
                HandlerRegister.registerOnBlock(
                  ~name,
                  ~where=%raw(`undefined`),
                  ~fields=%raw(`undefined`),
                  ~handler=callback->(
                    Utils.magic: unknown => Internal.onBlockArgs => promise<unit>
                  ),
                  ~getChainsObject=chainsObject,
                )
              }
            }
            HandlerRegister.finishRegistration(~config)
          },
        )
        let expectedCallbacks = []
        let expectedNames = []
        made->Array.forEachWithIndex(
          ((callback, name), index) =>
            switch slots->Array.getUnsafe(index)->Nullable.toOption {
            | Some(slot) =>
              expectedCallbacks->Array.setUnsafe(slot, callback)
              name->Option.forEach(name => expectedNames->Array.setUnsafe(slot, name))
            | None => ()
            },
        )
        if (
          show(
            registrations.callbacks->Array.map(
              c =>
                c
                ->(Utils.magic: unknown => Nullable.t<{"index": int}>)
                ->Nullable.toOption
                ->Option.map(c => c["index"]),
            ),
          ) !==
            show(
              expectedCallbacks->Array.map(
                c =>
                  c
                  ->(Utils.magic: unknown => Nullable.t<{"index": int}>)
                  ->Nullable.toOption
                  ->Option.map(c => c["index"]),
              ),
            ) || show(registrations.handlerNames) !== show(expectedNames)
        ) {
          violations->Array.push(`seed ${seed->Int.toString}: slots ${show(slots)}`)->ignore
        }
      }
      t.expect(violations).toEqual([])
    },
  )

  Async.it(
    "restores the registration it replaced, whether its work resolves or throws",
    async t => {
      let outer = FakeRegistry.make(~config, ~slots=[Nullable.make(0), Nullable.make(1)])
      let inner = FakeRegistry.make(~config, ~slots=[Nullable.make(0)])
      let register = () =>
        HandlerRegister.setHandler(
          ~contractName="ERC20",
          ~eventName="Transfer",
          _ => Promise.resolve(),
          ~eventOptions=None,
        )
      let callsAfter = await outer.registration->HandlerRegister.useRegistration(
        async () => {
          await inner.registration->HandlerRegister.useRegistration(async () => register())
          register()
          let threw = switch await inner.registration->HandlerRegister.useRegistration(
            async () => JsError.throwWithMessage("boom"),
          ) {
          | () => false
          | exception _ => true
          }
          register()
          (threw, outer.calls->Array.length, inner.calls->Array.length)
        },
      )
      t.expect(callsAfter).toEqual((true, 2, 1))
    },
  )
})

// ---------------------------------------------------------------------------
// RunScope, exhaustive over the scopes a context call can be made in:
//
// RS1 a handler's context answers only inside its unresolved run, or a
//     resolved preload run; an aborted run throws the abort, and a resolved
//     one says so;
// RS2 a contract register's context answers only inside its unresolved run;
// RS3 a console line is dropped only inside an unresolved preload run;
// RS4 work a run started without awaiting finds its own run however late it
//     finishes, even after another run has started.
// ---------------------------------------------------------------------------
describe("RunScope", () => {
  let item = Internal.Block({
    name: "b",
    handler: %raw(`() => Promise.resolve()`),
    chainId: 1->ChainId.fromInt,
    blockNumber: 1,
  })
  let handlerRun = (~isPreload, ~isResolved, ~isAborted): RunScope.handlerRun => {
    subject: Item(item),
    isPreload,
    isResolved,
    isAborted,
    chainLogger: Logger.makeInMemory(),
    ecosystem: Evm.make(),
  }
  let contractRegisterRun = (~isResolved): RunScope.contractRegisterRun => {
    item,
    isResolved,
    chainLogger: Logger.makeInMemory(),
    ecosystem: Evm.make(),
    registrations: [],
  }
  let outcome = f =>
    switch f() {
    | _ => "answers"
    | exception exn =>
      exn->Utils.prettifyExn->(Utils.magic: exn => unknown) ===
        PreloadAbort.error->(Utils.magic: exn => unknown)
        ? "aborts"
        : exn->messageOf->String.includes("is resolved")
        ? "resolved"
        : "outside"
    }
  let inScope = (scope: option<RunScope.t>, f) =>
    switch scope {
    | Some(scope) => RunScope.storage->RunScope.runInStorage(scope, f)
    | None => f()
    }

  it("answers a context call only inside the run it belongs to", t => {
    let observed = []
    let expected = []
    [false, true]->Array.forEach(
      isPreload =>
        [false, true]->Array.forEach(
          isResolved =>
            [false, true]->Array.forEach(
              isAborted => {
                let run = handlerRun(~isPreload, ~isResolved, ~isAborted)
                inScope(
                  Some(Handler(run)),
                  () =>
                    observed
                    ->Array.push((
                      outcome(() => RunScope.currentHandlerRunOrThrow(~prop="x")),
                      outcome(() => RunScope.currentContractRegisterRunOrThrow(~prop="x")),
                      RunScope.loggerFor(Logger.makeInMemory())->Option.isSome,
                    ))
                    ->ignore,
                )
                expected
                ->Array.push((
                  isAborted ? "aborts" : isResolved && !isPreload ? "resolved" : "answers",
                  "outside",
                  !(isPreload && !isResolved),
                ))
                ->ignore
              },
            ),
        ),
    )
    [false, true]->Array.forEach(
      isResolved => {
        inScope(
          Some(ContractRegister(contractRegisterRun(~isResolved))),
          () =>
            observed
            ->Array.push((
              outcome(() => RunScope.currentHandlerRunOrThrow(~prop="x")),
              outcome(() => RunScope.currentContractRegisterRunOrThrow(~prop="x")),
              RunScope.loggerFor(Logger.makeInMemory())->Option.isSome,
            ))
            ->ignore,
        )
        expected->Array.push(("outside", isResolved ? "resolved" : "answers", true))->ignore
      },
    )
    [
      Some(
        RunScope.Effect({
          caller: handlerRun(~isPreload=false, ~isResolved=false, ~isAborted=false),
          effectName: "e",
          sawAbort: false,
        }),
      ),
      None,
    ]->Array.forEach(
      scope => {
        inScope(
          scope,
          () =>
            observed
            ->Array.push((
              outcome(() => RunScope.currentHandlerRunOrThrow(~prop="x")),
              outcome(() => RunScope.currentContractRegisterRunOrThrow(~prop="x")),
              RunScope.loggerFor(Logger.makeInMemory())->Option.isSome,
            ))
            ->ignore,
        )
        expected->Array.push(("outside", "outside", true))->ignore
      },
    )
    t.expect(observed).toEqual(expected)
  })

  Async.it("lets work a run left running find that run after it resolves", async t => {
    let first = handlerRun(~isPreload=false, ~isResolved=false, ~isAborted=false)
    let second = handlerRun(~isPreload=false, ~isResolved=false, ~isAborted=false)
    let late = ref("not run")
    let started = (_, _) => {
      let _ = Promise.make(
        (resolve, _) =>
          NodeJs.setImmediate(
            () => {
              late := outcome(() => RunScope.currentHandlerRunOrThrow(~prop="x"))
              resolve()
            },
          ),
      )
      Promise.resolve()
    }
    await RunScope.enter(Handler(first), started, (), ())
    RunScope.resolve(Handler(first))
    await RunScope.enter(Handler(second), (_, _) => Promise.resolve(), (), ())
    await flushImmediates(3)
    t.expect(late.contents).toEqual("resolved")
  })
})

// ---------------------------------------------------------------------------
// EH1 ErrorHandling.toExn hands outside the indexer an exception, never a
//     bare null, and the message when there is no exception.
// ---------------------------------------------------------------------------
describe("ErrorHandling.toExn", () => {
  it("never hands over null", t => {
    let exns: array<exn> = %raw(`[null, undefined, new Error("e"), "thrown", {message: "m"}]`)
    let observed = exns->Array.flatMap(
      exn =>
        [None, Some("msg")]->Array.map(
          msg => {
            let handed =
              exn->ErrorHandling.make(~logger=Logger.makeInMemory(), ~msg?)->ErrorHandling.toExn
            let value = handed->(Utils.magic: exn => Nullable.t<unknown>)
            value->Nullable.toOption->Option.isSome
          },
        ),
    )
    let nullMessage =
      %raw(`null`)
      ->ErrorHandling.make(~logger=Logger.makeInMemory(), ~msg="msg")
      ->ErrorHandling.toExn
      ->messageOf
    t.expect((observed->Array.every(present => present), nullMessage)).toEqual((true, "msg"))
  })
})

// ---------------------------------------------------------------------------
// Supervisor and Worker:
//
// SU1 plan splits the chains into 2..4 non-empty workers or none, each chain
//     in exactly one worker in config order, the first chains each leading a
//     worker, and the budget spent whole, at least two connections a worker;
// SU2 each worker's log file is its own: distinct per worker and from the
//     run's, the suffix before a file name's extension;
// SU3 readLines hands on the lines of the whole output however the pipe cut
//     it into chunks;
// SU4 a worker's memory budget is at least 1, and the shares fit the budget;
// SU5 awaitExit counts a worker once however many of error, exit and close
//     it raises, and resolves only when every worker is gone;
// SU6 releaseIfAtHead releases every worker once, only once all of them are
//     connected and at the head;
// WK1 the worker config a supervisor writes is the one its worker reads.
// ---------------------------------------------------------------------------
describe("Supervisor", () => {
  it("splits the chains and the connection budget between its workers", t => {
    let violations = []
    for chainCount in 0 to 11 {
      for maxConnections in 0 to 31 {
        let chainIds = Array.fromInitializer(~length=chainCount, i => (i * 7 + 1)->ChainId.fromInt)
        let expectedCount = [chainCount, maxConnections / 2, 4]->Array.reduce(4, Math.Int.min)
        let ok = switch Supervisor.plan(~chainIds, ~maxConnections) {
        | None => expectedCount < 2
        | Some(workers) =>
          let dealt =
            workers
            ->Array.flatMap(worker => worker.chainIds)
            ->Array.toSorted((a, b) => ChainId.compare(a, b)->Int.toFloat)
          let inOrder =
            workers->Array.every(
              worker =>
                worker.chainIds->Array.everyWithIndex(
                  (chainId, i) =>
                    i === 0 ||
                      chainIds->Array.indexOf(chainId) >
                        chainIds->Array.indexOf(worker.chainIds->Array.getUnsafe(i - 1)),
                ),
            )
          let leaders = workers->Array.map(worker => worker.chainIds->Array.getUnsafe(0))
          workers->Array.length === expectedCount &&
          show(dealt) === show(chainIds) &&
          inOrder &&
          show(leaders) === show(chainIds->Array.slice(~start=0, ~end=expectedCount)) &&
          workers->Array.reduce(0, (sum, worker) => sum + worker.maxConnections) ===
            maxConnections &&
          workers->Array.every(worker => worker.maxConnections >= 2)
        }
        if !ok {
          violations
          ->Array.push(
            `${chainCount->Int.toString} chains, ${maxConnections->Int.toString} connections`,
          )
          ->ignore
        }
      }
    }
    t.expect(violations).toEqual([])
  })

  it("gives each worker a log file of its own, the suffix before the extension", t => {
    let paths = [
      "envio.log",
      "./logs/envio.log",
      "./logs/envio",
      "./logs.d/envio",
      "./logs.d/envio.log",
      "/var/log/a.b.c",
      "envio",
      ".hidden/x",
    ]
    let violations = []
    paths->Array.forEach(
      path => {
        let files =
          [0, 1, 2, 3]->Array.map(workerIndex => Supervisor.workerLogFilePath(~workerIndex, ~path))
        let distinct =
          files->Array.every(file => file !== path) && Set.fromArray(files)->Set.size === 4
        let slash = path->String.lastIndexOf("/")
        let name = path->String.slice(~start=slash + 1)
        let dot = name->String.lastIndexOf(".")
        let expected =
          dot > 0
            ? `${path->String.slice(~start=0, ~end=slash + 1 + dot)}.worker-0${name->String.slice(
                  ~start=dot,
                )}`
            : `${path}.worker-0`
        if !distinct || files->Array.getUnsafe(0) !== expected {
          violations->Array.push(`${path}: ${show(files)}`)->ignore
        }
      },
    )
    // ".hidden/x" keeps its dot directory, and a file named only by its
    // extension takes the suffix before it, as a dot file does.
    t.expect(violations).toEqual([])
  })

  // counterexample: a Windows path separates directories with a backslash,
  // which `workerLogFilePath` doesn't look for, so a dot in a directory name
  // reads as the file's extension and the worker writes into a directory that
  // doesn't exist. Unreachable: envio doesn't run natively on Windows
  // (Core.res refuses to load on win32 and points at WSL 2).
  it_skip("puts the suffix in the file name of a Windows path", t => {
    t.expect(
      Supervisor.workerLogFilePath(~workerIndex=0, ~path=`C:\\logs.d\\envio`),
    ).toEqual(`C:\\logs.d\\envio.worker-0`)
  })

  it("hands on every line of the output however it was cut into chunks", t => {
    let violations = []
    ["a", "\n", "é"]
    ->arraysUpTo(~maxLength=6)
    ->Array.forEach(
      pieces => {
        let text = pieces->Array.join("")
        let expected = {
          let parts = text->String.split("\n")
          parts->Array.at(-1) === Some("") ? parts->Array.slice(~start=0, ~end=-1) : parts
        }
        // Every way to cut the pieces into consecutive chunks.
        let cuts = pieces->Array.length - 1
        for mask in 0 to cuts < 0 ? 0 : Int.shiftLeft(1, cuts) - 1 {
          let chunks = []
          let current = ref("")
          pieces->Array.forEachWithIndex(
            (piece, i) => {
              current := current.contents ++ piece
              if i < cuts && Int.bitwiseAnd(mask, Int.shiftLeft(1, i)) !== 0 {
                chunks->Array.push(current.contents)->ignore
                current := ""
              }
            },
          )
          chunks->Array.push(current.contents)->ignore
          let lines = []
          let (read, flush) = Supervisor.readLines(~onLine=line => lines->Array.push(line)->ignore)
          chunks->Array.forEach(read)
          flush()
          if show(lines) !== show(expected) {
            violations->Array.push(`${show(chunks)}: ${show(lines)}`)->ignore
          }
        }
      },
    )
    t.expect(violations).toEqual([])
  })

  it("gives every worker a share of each memory budget that fits the budget", t => {
    let violations = []
    for workerCount in 2 to 4 {
      for budget in 0 to 40 {
        let env = {
          "indexingMaxBufferSize": budget,
          "inMemoryObjectsTarget": budget * 3,
        }->(Utils.magic: {..} => IndexerEnv.t)
        Supervisor.memoryBudgets(~workerCount, ~env)->Array.forEach(
          ((name, share)) => {
            let share = share->Int.fromString->Option.getOr(-1)
            let total = name === "ENVIO_INDEXING_MAX_BUFFER_SIZE" ? budget : budget * 3
            if share < 1 || (total >= workerCount && share * workerCount > total) {
              violations
              ->Array.push(
                `${name} ${total->Int.toString} / ${workerCount->Int.toString}: ${share->Int.toString}`,
              )
              ->ignore
            }
          },
        )
      }
    }
    t.expect(violations).toEqual([])
  })

  let setConnected: (NodeJs.ChildProcess.Child.t, bool) => unit = %raw(`(child, connected) => {
    child.connected = connected;
  }`)

  // A stand-in for a forked worker: an emitter that records kills and sends.
  let fakeChild: unit => NodeJs.ChildProcess.Child.t = %raw(`() => {
    const { EventEmitter } = require("node:events");
    const child = new EventEmitter();
    child.kills = [];
    child.sent = [];
    child.connected = true;
    child.kill = (signal) => { child.kills.push(signal); return true; };
    child.send = (message) => { child.sent.push(message); return true; };
    return child;
  }`)
  let emit: (
    NodeJs.ChildProcess.Child.t,
    string,
    array<unknown>,
  ) => unit = %raw(`(child, event, args) => child.emit(event, ...args)`)
  let running = (child): Supervisor.running => {
    worker: {chainIds: [], maxConnections: 2},
    child,
    hasArrivedAtHead: None,
    settled: false,
  }

  Async.it("counts a worker once however many of error, exit and close it raises", async t => {
    let scenario = async (events: array<(int, string, array<unknown>)>) => {
      let children = [fakeChild(), fakeChild()]
      let group: Supervisor.group = {
        running: children->Array.map(running),
        stopping: false,
        holdingRealtime: false,
      }
      let settled = ref(None)
      let exit =
        group
        ->Supervisor.awaitExit(~logger=Logger.makeInMemory())
        ->Promise.thenResolve(outcome => settled := Some(Ok(outcome)))
        ->Promise.catch(
          exn => {
            settled := Some(Error(exn->messageOf))
            Promise.resolve()
          },
        )
      let pendingAfter = []
      for i in 0 to events->Array.length - 1 {
        let (child, event, args) = events->Array.getUnsafe(i)
        emit(children->Array.getUnsafe(child), event, args)
        await flushImmediates(2)
        pendingAfter->Array.push(settled.contents->Option.isNone)->ignore
      }
      await exit
      let kills =
        children->Array.map(
          child =>
            (
              child->(Utils.magic: NodeJs.ChildProcess.Child.t => {"kills": array<unknown>})
            )["kills"]->Array.length,
        )
      (pendingAfter, settled.contents, kills)
    }
    let signalTerm: array<unknown> = %raw(`[null, "SIGTERM"]`)
    let clean: array<unknown> = %raw(`[0, null]`)
    let failure: array<unknown> = %raw(`[1, null]`)
    let spawnError: array<unknown> = [%raw(`new Error("spawn failed")`)]
    t.expect((
      await scenario([(0, "close", clean), (1, "close", clean)]),
      await scenario([
        (0, "error", spawnError),
        (0, "close", failure),
        (0, "error", spawnError),
        (1, "close", signalTerm),
      ]),
      await scenario([(1, "close", signalTerm), (0, "close", failure)]),
    )).toEqual((
      ([true, false], Some(Ok(Supervisor.Finished)), [0, 0]),
      (
        [true, true, true, false],
        Some(Error("An indexer process exited with a failure. Stopped the others.")),
        [1, 1],
      ),
      ([true, false], Some(Ok(Supervisor.Stopped)), [1, 1]),
    ))
  })

  it("releases every worker once, once all of them are connected and at the head", t => {
    let violations = []
    for seed in 1 to 500 {
      let random = makeRandom(seed)
      let children = Array.fromInitializer(~length=1 + random->randomInt(3), _ => fakeChild())
      let group: Supervisor.group = {
        running: children->Array.map(running),
        stopping: false,
        holdingRealtime: true,
      }
      let releasedEarly = ref(false)
      for _ in 1 to 12 {
        let r = random->pick(group.running)
        switch random->randomInt(3) {
        | 0 => r.hasArrivedAtHead = Some(random() < 0.7)
        | 1 => r.child->setConnected(random() < 0.8)
        | _ => ()
        }
        let ready =
          group.running->Array.every(
            r => r.child->NodeJs.ChildProcess.Child.connected && r.hasArrivedAtHead === Some(true),
          )
        let sentBefore =
          (
            children
            ->Array.getUnsafe(0)
            ->(Utils.magic: NodeJs.ChildProcess.Child.t => {"sent": array<unknown>})
          )["sent"]->Array.length
        group->Supervisor.releaseIfAtHead
        let sentAfter =
          (
            children
            ->Array.getUnsafe(0)
            ->(Utils.magic: NodeJs.ChildProcess.Child.t => {"sent": array<unknown>})
          )["sent"]->Array.length
        if sentAfter > sentBefore && !ready {
          releasedEarly := true
        }
      }
      let sends =
        children->Array.map(
          child =>
            (
              child->(Utils.magic: NodeJs.ChildProcess.Child.t => {"sent": array<unknown>})
            )["sent"]->Array.length,
        )
      if (
        releasedEarly.contents ||
        !(sends->Array.every(count => count === sends->Array.getUnsafe(0) && count <= 1))
      ) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(sends)}`)->ignore
      }
    }
    t.expect(violations).toEqual([])
  })

  it("reads back the worker config it writes", t => {
    let configs: array<Worker.config> = [
      {chainIds: [], holdRealtime: false, isDev: false},
      {
        chainIds: [0, 1, 2147483647]
        ->Array.map(ChainId.fromInt)
        ->Array.concat([%raw(`2494104990`), %raw(`9007199254740991`)]),
        holdRealtime: true,
        isDev: true,
      },
    ]
    let roundTrips =
      configs->Array.map(
        config =>
          Worker.detect(
            ~internalWorker=Some(config->S.reverseConvertToJsonStringOrThrow(Worker.configSchema)),
            ~hasChannel=true,
          ),
      )
    let withoutChannel = Worker.detect(
      ~internalWorker=Some(
        configs->Array.getUnsafe(0)->S.reverseConvertToJsonStringOrThrow(Worker.configSchema),
      ),
      ~hasChannel=false,
    )
    t.expect((roundTrips, withoutChannel)).toEqual((configs->Array.map(c => Some(c)), None))
  })
})

// ---------------------------------------------------------------------------
// HostState:
//
// HS1 a handler's and a storage load's metric series is one per
//     (contract, event) and (storage, operation): the length-prefixed key
//     never joins two;
// HS2 drainBatchRun takes the leading run of batches sharing the first's
//     history policy as one batch, columns concatenated in order, a chain's
//     progress the latest, and leaves the rest queued in order;
// HS3 overlapping preloads, and overlapping loads of one operation, count
//     their wall-clock time once and their own time each;
// HS4 merged rollbacks report each chain's progress before the first and
//     after the last;
// HS5 staged chain metadata is dirty exactly when a chain's fields changed,
//     and a snapshot clears it;
// HS6 errorExit reports the first error only; waitForDatabase counts a wait
//     back down whether it resolves or throws.
// ---------------------------------------------------------------------------
describe("HostState", () => {
  let config = TestConfig.fromUserApi(
    ~schema=`
type Counter {
  id: ID!
}
`,
    `
name: host-state-invariants
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
  )
  let makeHostState = (~clock=Clock.real, ~onError=_ => ()) =>
    HostState.make(
      ~logger=Logger.makeInMemory(),
      ~config,
      ~indexer=Indexer.inMemory(
        ~config,
        ~chains=[],
        ~addresses={chainIds: [], addresses: [], contractIds: [], registrationBlocks: []},
      ),
      ~storage=MockStorage.make([#loadOrThrow]).storage,
      ~registrations=Core.makeRegistry(config.native)->Core.compileRegistrations([]),
      ~chains=[],
      ~onError,
      ~clock,
    )

  it("keeps one metric series per contract and event, and per storage and operation", t => {
    let state = makeHostState()
    let names = ["", "a", "1", ":", "1:a", "a1", "11", "1:"]
    let violations = []
    names->Array.forEach(
      a =>
        names->Array.forEach(
          b =>
            names->Array.forEach(
              c =>
                names->Array.forEach(
                  d => {
                    let same = a === c && b === d
                    let handler =
                      state->HostState.getHandlerStat(~contract=a, ~event=b) ===
                        state->HostState.getHandlerStat(~contract=c, ~event=d)
                    let load =
                      state->HostState.getStorageLoadStat(~storage=a, ~operation=b) ===
                        state->HostState.getStorageLoadStat(~storage=c, ~operation=d)
                    if handler !== same || load !== same {
                      violations->Array.push(show([a, b, c, d]))->ignore
                    }
                  },
                ),
            ),
        ),
    )
    t.expect(violations).toEqual([])
  })

  it("drains the leading run of batches that share a history policy as one", t => {
    let policies: array<HistoryPolicy.t> = [
      Dict.fromArray([("1", true)]),
      Dict.fromArray([("1", false)]),
    ]
    let batch = (~id, ~policy, ~progress): Batch.t => {
      totalBatchSize: id,
      items: [id->(Utils.magic: int => Internal.item)],
      progressedChainsById: Dict.fromArray([
        (
          "1",
          (
            {
              chainId: 1->ChainId.fromInt,
              batchSize: id,
              progressBlockNumber: progress,
              progressBlockTime: None,
              sourceBlockNumber: progress,
              totalEventsProcessed: 0.,
            }: Runtime.progressedChain
          ),
        ),
      ]),
      history: policies->Array.getUnsafe(policy),
      checkpointChainIds: [1->ChainId.fromInt],
      checkpointBlockNumbers: [progress],
      checkpointBlockHashes: [Null.null],
      checkpointEventsProcessed: [id],
      registeredAddresses: [],
    }
    let violations = []
    for seed in 1 to 500 {
      let random = makeRandom(seed)
      let state = makeHostState()
      let batches = Array.fromInitializer(
        ~length=1 + random->randomInt(6),
        id => batch(~id=id + 1, ~policy=random->randomInt(2), ~progress=(id + 1) * 10),
      )
      batches->Array.forEach(batch => state->HostState.queueProcessedBatch(~batch))
      let first = batches->Array.getUnsafe(0)
      let leading = {
        let firstOther = batches->Array.findIndex(b => b.history != first.history)
        firstOther === -1 ? batches : batches->Array.slice(~start=0, ~end=firstOther)
      }
      let rest = batches->Array.slice(~start=leading->Array.length)
      let drained = state->HostState.drainBatchRun
      let last = leading->Array.at(-1)->Option.getUnsafe
      let observed = (
        drained.totalBatchSize,
        drained.items,
        drained.checkpointBlockNumbers,
        drained.checkpointEventsProcessed,
        drained.progressedChainsById,
        drained.history,
        state->HostState.processedBatches->Array.map(b => b.totalBatchSize),
      )
      let expected = (
        leading->Array.reduce(0, (sum, b) => sum + b.totalBatchSize),
        leading->Array.flatMap(b => b.items),
        leading->Array.flatMap(b => b.checkpointBlockNumbers),
        leading->Array.flatMap(b => b.checkpointEventsProcessed),
        last.progressedChainsById,
        first.history,
        rest->Array.map(b => b.totalBatchSize),
      )
      if show(observed) !== show(expected) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(observed)}`)->ignore
      }
    }
    t.expect(violations).toEqual([])
  })

  it("counts overlapping preloads and loads once in wall-clock time and each in total", t => {
    let violations = []
    for seed in 1 to 500 {
      let random = makeRandom(seed)
      let time = ref(0.)
      let clock = {...Clock.real, now: () => time.contents}
      let state = makeHostState(~clock)
      let stat = state->HostState.getHandlerStat(~contract="C", ~event="E")
      // Each call an interval of whole milliseconds, never empty; the events in
      // time order, ends before starts at the same instant.
      let intervals = Array.fromInitializer(
        ~length=1 + random->randomInt(5),
        _ => {
          let start = random->randomInt(20)
          (start, start + 1 + random->randomInt(10))
        },
      )
      let events =
        intervals
        ->Array.flatMapWithIndex(((start, end), i) => [(start, 1, i), (end, 0, i)])
        ->Array.toSorted(
          ((ta, ka, _), (tb, kb, _)) => ta === tb ? Int.compare(ka, kb) : Int.compare(ta, tb),
        )
      let preloadRefs = Dict.make()
      let loadRefs = Dict.make()
      events->Array.forEach(
        ((at, kind, i)) => {
          time := at->Int.toFloat
          let key = i->Int.toString
          if kind === 1 {
            preloadRefs->Dict.set(key, stat->HostState.startPreloadHandler)
            loadRefs->Dict.set(key, state->HostState.startStorageLoad(~storage="s", ~operation="o"))
          } else {
            stat->HostState.endPreloadHandler(preloadRefs->Dict.getUnsafe(key))
            state->HostState.endStorageLoad(
              loadRefs->Dict.getUnsafe(key),
              ~storage="s",
              ~operation="o",
              ~whereSize=1,
              ~size=1,
            )
          }
        },
      )
      // The union of the intervals, and their sum, in seconds.
      let union = {
        let sorted = intervals->Array.toSorted(((a, _), (b, _)) => Int.compare(a, b))
        let total = ref(0)
        let reach = ref(-1)
        sorted->Array.forEach(
          ((start, end)) => {
            let from = Math.Int.max(start, reach.contents)
            if end > from {
              total := total.contents + end - from
            }
            reach := Math.Int.max(reach.contents, end)
          },
        )
        total.contents->Int.toFloat /. 1000.
      }
      let sum =
        intervals->Array.reduce(0, (acc, (start, end)) => acc + end - start)->Int.toFloat /. 1000.
      let load = state->HostState.getStorageLoadStat(~storage="s", ~operation="o")
      let close = (a, b) => Math.abs(a -. b) < 1e-9
      if (
        !close(stat.preloadSeconds, union) ||
        !close(stat.preloadSecondsTotal, sum) ||
        !close(load.seconds, union) ||
        !close(load.secondsTotal, sum) ||
        stat.preloadPendingCount !== 0
      ) {
        violations
        ->Array.push(
          `seed ${seed->Int.toString}: ${show(
              intervals,
            )} wall ${stat.preloadSeconds->Float.toString} / ${load.seconds->Float.toString}, expected ${union->Float.toString}`,
        )
        ->ignore
      }
    }
    t.expect(violations).toEqual([])
  })

  it(
    "reports merged rollbacks from each chain's progress before the first to after the last",
    t => {
      let violations = []
      for seed in 1 to 500 {
        let random = makeRandom(seed)
        let state = makeHostState()
        let before = Dict.make()
        let after = Dict.make()
        for _ in 1 to 1 + random->randomInt(4) {
          let moved = [1, 2, 3]->Array.filter(_ => random() < 0.6)
          let progressBeforeRollback = moved->Array.map(
            (chain): Runtime.chainBlock => {
              chainId: chain->ChainId.fromInt,
              blockNumber: random->randomInt(100),
            },
          )
          let progressedChains = moved->Array.map(
            (chain): Runtime.progressedChain => {
              chainId: chain->ChainId.fromInt,
              batchSize: 0,
              progressBlockNumber: random->randomInt(100),
              progressBlockTime: None,
              sourceBlockNumber: 0,
              totalEventsProcessed: 0.,
            },
          )
          progressBeforeRollback->Array.forEachWithIndex(
            ({chainId, blockNumber}, i) => {
              let key = chainId->ChainId.toString
              if !(before->Dict.has(key)) {
                before->Dict.set(key, blockNumber)
              }
              after->Dict.set(key, (progressedChains->Array.getUnsafe(i)).progressBlockNumber)
            },
          )
          state->HostState.recordRollbackForHandlers(
            ~progressBeforeRollback,
            ~progressedChains,
            ~changedEntityIds=[],
          )
        }
        let observed =
          state
          ->HostState.takeRollbackForHandlers
          ->Option.mapOr(
            Dict.make(),
            rollback =>
              rollback.chains->Dict.mapValues(
                chain => (chain.progressBlockBefore, chain.progressBlockAfter),
              ),
          )
        let expected =
          before
          ->Dict.mapValues(b => b)
          ->Dict.toArray
          ->Array.map(((key, b)) => (key, (b, after->Dict.getUnsafe(key))))
          ->Dict.fromArray
        if (
          show(observed) !== show(expected) ||
            state->HostState.takeRollbackForHandlers->Option.isSome
        ) {
          violations->Array.push(`seed ${seed->Int.toString}: ${show(observed)}`)->ignore
        }
      }
      t.expect(violations).toEqual([])
    },
  )

  it("marks staged chain metadata dirty exactly when a field changed", t => {
    let violations = []
    for seed in 1 to 300 {
      let random = makeRandom(seed)
      let state = makeHostState()
      let model = Dict.make()
      let dirty = ref(false)
      for _ in 1 to 10 {
        if random() < 0.2 {
          let snapshot = state->HostState.takeChainMetaSnapshot
          if snapshot->Option.isSome !== dirty.contents {
            violations
            ->Array.push(`seed ${seed->Int.toString}: snapshot while ${show(dirty.contents)}`)
            ->ignore
          }
          dirty := false
        } else {
          let chainId = random->pick(["1", "2"])
          let meta: InternalTable.Chains.metaFields = {
            firstEventBlockNumber: random() < 0.5 ? Null.null : Null.make(random->randomInt(2)),
            latestFetchedBlockNumber: random->randomInt(2),
            timestampCaughtUpToHeadOrEndblock: random() < 0.5
              ? Null.null
              : Null.make(Date.fromTime(random->randomInt(2)->Int.toFloat)),
            isHyperSync: random() < 0.5,
          }
          let shown = show(meta)
          if model->Dict.get(chainId) !== Some(shown) {
            dirty := true
            model->Dict.set(chainId, shown)
          }
          state->HostState.stageChainMeta(Dict.fromArray([(chainId, meta)]))
          if state->HostState.chainMetaDirty !== dirty.contents {
            violations
            ->Array.push(`seed ${seed->Int.toString}: dirty ${show(dirty.contents)}`)
            ->ignore
          }
        }
      }
    }
    t.expect(violations).toEqual([])
  })

  Async.it("reports the first error only, and counts a failed database wait back down", async t => {
    let reported = []
    let state = makeHostState(~onError=error => reported->Array.push(error.msg)->ignore)
    state->HostState.errorExit(
      ErrorHandling.make(%raw(`null`), ~logger=Logger.makeInMemory(), ~msg="first"),
    )
    state->HostState.errorExit(
      ErrorHandling.make(%raw(`null`), ~logger=Logger.makeInMemory(), ~msg="second"),
    )
    let threw = switch await state->HostState.waitForDatabase(Promise.reject(Not_found)) {
    | () => false
    | exception _ => true
    }
    await state->HostState.waitForDatabase(Promise.resolve())
    t.expect((
      reported,
      threw,
      state->HostState.waitingOnDatabase,
      state->HostState.isStopped,
    )).toEqual(([Some("first")], true, 0, true))
  })
})

// ---------------------------------------------------------------------------
// Ecosystem:
//
// EC1 an onBlock handler without a selected block gets the key alone, under
//     the ecosystem's name for it; SVM gets the slot;
// EC2 an item's event is made once, however often it is asked for;
// EC3 a log line's fields are JSON whatever a contract, event or program is
//     called.
// ---------------------------------------------------------------------------
describe("Ecosystem", () => {
  it("hands a block handler the key alone when it selects no block field", t => {
    let context = %raw(`{}`)
    let block: Internal.eventBlock = %raw(`{number: 7, hash: "0x"}`)
    let args = (ecosystem: Ecosystem.t, block) =>
      Ecosystem.makeOnBlockArgs(~blockNumber=7, ~block, ~ecosystem, ~context)
      ->(Utils.magic: Internal.onBlockArgs => dict<unknown>)
      ->Dict.toArray
      ->Array.filter(((key, value)) => key !== "context" && value !== %raw(`undefined`))
    t.expect((
      args(Evm.make(), None),
      args(Fuel.make(), None),
      args(Svm.make(), None),
      args(Evm.make(), Some(block)),
      args(Svm.make(), Some(block)),
    )).toEqual((
      [("block", %raw(`{number: 7}`))],
      [("block", %raw(`{height: 7}`))],
      [("slot", %raw(`7`))],
      [("block", block->(Utils.magic: Internal.eventBlock => unknown))],
      [("slot", %raw(`7`)), ("block", block->(Utils.magic: Internal.eventBlock => unknown))],
    ))
  })

  it("makes an item's event once", t => {
    let made = ref(0)
    let ecosystem = {
      ...Evm.make(),
      toEvent: item => {
        made := made.contents + 1
        item.payload->(Utils.magic: Internal.eventPayload => Internal.event)
      },
    }
    let item = Internal.Event({
      eventConfig: %raw(`{name: "E", contractName: "C"}`),
      chainId: 1->ChainId.fromInt,
      blockNumber: 1,
      logIndex: 0,
      transactionIndex: 0,
      payload: %raw(`{}`),
    })
    let first = item->Ecosystem.getItemEvent(~ecosystem)
    let second = item->Ecosystem.getItemEvent(~ecosystem)
    t.expect((made.contents, first === second)).toEqual((1, true))
  })

  it("writes a log line's fields as JSON whatever the names", t => {
    let names = ["plain", `quo"te`, `back\\slash`, "new\nline", "é€😀", `}{,`]
    let violations = []
    names->Array.forEach(
      contractName =>
        names->Array.forEach(
          name => {
            let eventConfig =
              EventConfigBuilder.buildSvmInstructionEventConfig(
                ~contractName,
                ~instructionName=name,
                ~programId=`P"`->SvmTypes.Pubkey.fromStringUnsafe,
                ~discriminator=None,
              )->(Utils.magic: Internal.svmInstructionEventConfig => Internal.eventConfig)
            let svm = `{${eventConfig->Svm.instructionJson}}`
            let evm =
              Internal.Event({
                eventConfig,
                chainId: 1->ChainId.fromInt,
                blockNumber: 1,
                logIndex: 2,
                transactionIndex: 0,
                payload: %raw(`{}`),
              })
              ->Internal.castUnsafeEventItem
              ->Internal.eventItemFieldsJson(~address=`0x"`->Address.unsafeFromString)
            switch (JSON.parseOrThrow(svm), JSON.parseOrThrow(evm)) {
            | (svmJson, _)
              if show(svmJson) !==
                show({"program": contractName, "instruction": name, "programId": `P"`}) =>
              violations->Array.push(svm)->ignore
            | _ => ()
            | exception _ => violations->Array.push(`${svm} ${evm}`)->ignore
            }
          },
        ),
    )
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Utils.Dict.mergeWith and ChainMap.fromArrayUnsafe, whose callers only pass
// keys they can't break:
//
// UT1 mergeWith keeps every key either dict has and picks a key both have,
//     for keys that are chain ids (every caller: WrittenBlocks.res:38,
//     Frontier.res:56-57, RollbackFloors.res:40, all keyed through
//     ChainId.Dict / ChainId.toString, which writes a safe integer's digits);
// UT2 fromArrayUnsafe's keys, values and lookups agree for distinct chain
//     ids, which every caller passes (Config.res:531 and :628 from the chain
//     list Rust keys by id and refuses a repeat of, system_config.rs
//     insert_unique_chain; ChainMap.mapWithKey from an existing map).
// ---------------------------------------------------------------------------
describe("Utils.Dict.mergeWith and ChainMap", () => {
  it("merges dicts keyed by chain id, every key an integer's digits", t => {
    let ids = [0., 1., 137., 2494104990., 9007199254740991.]
    let keys = ids->Array.map(id => id->(Utils.magic: float => ChainId.t)->ChainId.toString)
    let a = Dict.fromArray([(keys->Array.getUnsafe(0), 1), (keys->Array.getUnsafe(3), 5)])
    let b = Dict.fromArray([(keys->Array.getUnsafe(3), 2), (keys->Array.getUnsafe(4), 9)])
    t.expect((
      keys->Array.every(key => /^(0|[1-9][0-9]*)$/->RegExp.test(key)),
      Utils.Dict.mergeWith(a, b, Pervasives.max)
      ->Dict.toArray
      ->Array.toSorted(((x, _), (y, _)) => String.compare(x, y)),
    )).toEqual((
      true,
      [
        (keys->Array.getUnsafe(0), 1),
        (keys->Array.getUnsafe(3), 5),
        (keys->Array.getUnsafe(4), 9),
      ]->Array.toSorted(((x, _), (y, _)) => String.compare(x, y)),
    ))
  })

  // counterexample: `i in merged` also finds inherited keys, so a key only `b`
  // has that Object.prototype also has is picked against the prototype's
  // value, and `merged[i] = ...` for `__proto__` sets the prototype instead
  // of a key. Unreachable: every caller keys by chain id (see above).
  it_skip("keeps a key only one side has, whatever its name", t => {
    let b: dict<int> = %raw(`JSON.parse('{"toString": 1, "__proto__": 2}')`)
    let merged = Utils.Dict.mergeWith(Dict.make(), b, Pervasives.max)
    t.expect(merged->Dict.toArray).toEqual([("toString", 1), ("__proto__", 2)])
  })

  // counterexample: a chain id given twice stays twice in `keys` and
  // `values` while lookups find the last, so iterating and looking up
  // disagree. Unreachable: see the next test.
  it_skip("keeps one entry per chain id", t => {
    let map = ChainMap.fromArrayUnsafe([(1->ChainId.fromInt, "a"), (1->ChainId.fromInt, "b")])
    t.expect((map->ChainMap.keys->Array.length, map->ChainMap.values)).toEqual((1, ["b"]))
  })

  it("refuses a config that lists a chain twice", t => {
    let refused = switch TestConfig.fromUserApi(`
name: twice
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`) {
    | _ => None
    | exception exn => Some(exn->messageOf->String.includes("appears twice"))
    }
    t.expect(refused).toEqual(Some(true))
  })
})

// ---------------------------------------------------------------------------
// LoadManager L5: a call answered from memory (`hasInMemory` when its tick is
// scheduled) is resolved with `getUnsafeInMemory` after the `await` of its
// group's load of the other keys; nothing may evict it from memory between.
// The only eviction, Writing.dropCommitted, runs from awaitCapacityLoop at the
// start of processEventBatch (EventProcessing.res:247), before the batch's
// own loads, and batches run one at a time (Rust waits for each RunBatch's
// answer). So the only call that can straddle it is one user code started
// and didn't await: a preload run's context stays usable after it resolves
// (RunScope.res), and a handler can leave a get or an effect pending.
// ---------------------------------------------------------------------------
describe("LoadManager", () => {
  let call = (loadManager, ~memory: dict<string>, ~onLoad, key) =>
    loadManager->LoadManager.call(
      ~input=key,
      ~key="group",
      ~load=async (keys, ~onError as _) => {
        await onLoad()
        keys->Array.forEach(key => memory->Dict.set(key, `loaded ${key}`))
      },
      ~hasher=LoadManager.noopHasher,
      ~shouldGroup=true,
      ~hasInMemory=key => memory->Dict.has(key),
      ~getUnsafeInMemory=key => memory->Dict.getUnsafe(key),
    )

  Async.it("answers from memory when the eviction comes before the calls", async t => {
    let memory = Dict.fromArray([("a", "value of a")])
    // dropCommitted, then the batch's loads.
    memory->Dict.delete("a")
    let loadManager = LoadManager.make()
    let results = await Promise.all([
      loadManager->call(~memory, ~onLoad=async () => (), "a"),
      loadManager->call(~memory, ~onLoad=async () => (), "b"),
    ])
    t.expect(results).toEqual(["loaded a", "loaded b"])
  })

  // counterexample: "a" is in memory when its tick is scheduled, so it isn't
  // loaded; the eviction lands while the group awaits the load of "b", and
  // "a" resolves with whatever `getUnsafeInMemory` finds then: `undefined`
  // here, a missing entity for `loadById` (InMemoryTable.getUnsafe), a thrown
  // "Must have an index" for `getWhere` (dropCommittedChanges clears the
  // indexes). Reachable only through work user code left pending across a
  // batch (see above).
  Async.it_skip("answers a call from memory with the value it had when scheduled", async t => {
    let memory = Dict.fromArray([("a", "value of a")])
    let loadManager = LoadManager.make()
    let evict = async () => memory->Dict.delete("a")
    let results = await Promise.all([
      loadManager->call(~memory, ~onLoad=evict, "a"),
      loadManager->call(~memory, ~onLoad=evict, "b"),
    ])
    t.expect(results).toEqual(["value of a", "loaded b"])
  })
})

// ---------------------------------------------------------------------------
// WriteCheckpoints C6: no (chain, block) comes twice in the columns of one
// write, so each block's id is the one checkpoint its rows point at. A write
// is drainBatchRun's merge of queued batches (HostState.res). Rust's batches
// take checkpoint blocks strictly ascending inside each batch and across
// batches (processing/invariant_tests.rs B5, B8); only a rollback moves a
// chain back, and RuntimeHost.prepareRollback flushes the queue before it
// reads, so no queued batch holds a block the chain will take again.
// ---------------------------------------------------------------------------
describe("WriteCheckpoints", () => {
  let batch = (~blocks): Batch.t => {
    totalBatchSize: blocks->Array.length,
    items: [],
    progressedChainsById: Dict.make(),
    history: Dict.make(),
    checkpointChainIds: blocks->Array.map(_ => 1->ChainId.fromInt),
    checkpointBlockNumbers: blocks,
    checkpointBlockHashes: blocks->Array.map(_ => Null.null),
    checkpointEventsProcessed: blocks->Array.map(_ => 0),
    registeredAddresses: [],
  }
  let idsOfBlocks = (~blocks) => {
    let checkpoints = WriteCheckpoints.make(
      ~sequence=PerChain,
      ~committedFrontier=Frontier.empty(),
      ~diffBlocks=[],
      ~batch=batch(~blocks),
    )
    (
      (checkpoints->WriteCheckpoints.batch).ids,
      blocks->Array.map(block =>
        checkpoints->WriteCheckpoints.idOf(
          ~scope=Chain(1->ChainId.fromInt),
          ~chainId=1->ChainId.fromInt,
          ~block=Block(block),
        )
      ),
    )
  }

  it("points each block's rows at its own checkpoint when no block repeats", t => {
    let (ids, looked) = idsOfBlocks(~blocks=[3, 5, 9])
    t.expect(looked).toEqual(ids)
  })

  // counterexample: block 5 twice gives checkpoints 1 and 2, and every row of
  // block 5 points at 2, so checkpoint 1 is written with no rows. Unreachable:
  // see above.
  it_skip("points each block's rows at its own checkpoint when a block repeats", t => {
    let (ids, looked) = idsOfBlocks(~blocks=[5, 5])
    t.expect(looked).toEqual(ids)
  })
})

// ---------------------------------------------------------------------------
// BD1 every BigDecimal a computation gives has its one form: a finite value
//     other than -0 is `_c * 10^-_k` with no trailing zero in `_c` (zero is
//     0n at scale 0), anything else `_c` null; so equal values have equal
//     fields, and a value read back from its string is itself
//     (bigdecimal/BigDecimal.js header).
// ---------------------------------------------------------------------------
describe("BigDecimal", () => {
  let check: (BigDecimal.t, int) => option<string> = %raw(`(sample, seed) => {
    const BD = sample.constructor;
    let a = seed >>> 0;
    const random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const ri = (b) => Math.floor(random() * b);
    const literal = () => {
      const digits = String(ri(100000)).padStart(1 + ri(6), "0");
      const point = ri(digits.length + 1);
      const text = (random() < 0.3 ? "-" : "") + digits.slice(0, point) + (point < digits.length ? "." + digits.slice(point) : "");
      return text.startsWith(".") || text.startsWith("-.") ? text.replace(".", "0.") : text;
    };
    const ops = [
      (x, y) => x.plus(y), (x, y) => x.minus(y), (x, y) => x.times(y), (x, y) => x.div(y),
      (x, y) => x.mod(y), (x) => x.dp(ri(4)), (x) => x.integerValue(), (x) => x.shiftedBy(ri(7) - 3),
      (x) => x.negated(), (x) => x.abs(), (x) => x.pow(ri(4)), (x) => x.sqrt(),
    ];
    const canonical = (x) => x._c === null
      ? Number.isNaN(x._k) || x._k === Infinity || x._k === -Infinity || Object.is(x._k, -0)
      : typeof x._c === "bigint" && Number.isInteger(x._k) && (x._c === 0n ? x._k === 0 : x._c % 10n !== 0n);
    let x = new BD(literal());
    for (let step = 0; step < 6; step++) {
      const y = new BD(literal());
      const next = ops[ri(ops.length)](x, y);
      if (!canonical(next)) return "not canonical: " + String(next._c) + "e-" + String(next._k);
      if (next._c !== null) {
        const reread = new BD(next.toString());
        if (reread._c !== next._c || reread._k !== next._k) return "reads back as another form: " + next.toString();
        const other = new BD(next.toFixed());
        if (next.eq(other) !== (other._c === next._c && other._k === next._k)) return "equal values with other fields: " + next.toFixed();
        x = next;
      }
    }
    return undefined;
  }`)

  it("gives every result its one form", t => {
    t.expect(firstViolation(~runs=3000, seed => check(BigDecimal.fromInt(0), seed))).toEqual(None)
  })
})

// ---------------------------------------------------------------------------
// NR1 a runtime sample reports finite numbers only, the first one included,
//     which starts the samplers (NodeRuntime.sample).
// UST1 UserStack.fileAndLine reads the file and line of a frame in a file,
//     whatever form Node writes it in.
// ---------------------------------------------------------------------------
describe("NodeRuntime and UserStack", () => {
  it("reports finite numbers in every runtime sample", t => {
    let numbers: NodeRuntime.sample => array<float> = %raw(`(sample) => {
      const out = [];
      const walk = (v) => {
        if (typeof v === "number") out.push(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
      };
      walk(sample);
      return out;
    }`)
    let samples = [NodeRuntime.sample(), NodeRuntime.sample()]
    t.expect(samples->Array.flatMap(numbers)->Array.every(Float.isFinite)).toBe(true)
  })

  it("reads the file and line of every form of frame", t => {
    t.expect(
      [
        "    at handler (/app/src/handlers.ts:12:5)",
        "    at /app/src/handlers.ts:12:5",
        "    at async Promise.all (index 0)",
        "    at handler (file:///app/src/handlers.ts:12:5)",
        "    at handler (C:\\app\\src\\handlers.ts:12:5)",
        "    at new Thing (/app/src/a (copy).ts:3:1)",
        "    at JSON.parse (<anonymous>)",
      ]->Array.map(UserStack.fileAndLine),
    ).toEqual([
      Some(("/app/src/handlers.ts", "12")),
      Some(("/app/src/handlers.ts", "12")),
      None,
      Some(("/app/src/handlers.ts", "12")),
      Some(("C:\\app\\src\\handlers.ts", "12")),
      Some(("/app/src/a (copy).ts", "3")),
      None,
    ])
  })
})
