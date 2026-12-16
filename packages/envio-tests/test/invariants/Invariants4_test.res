// Implicit invariants of the ReScript runtime's entry points, user API
// surface, bindings, handler loading, contract registration, effect options,
// storage staging and the run's small helpers, each checked against a plain
// model: exhaustively where the domain is small, otherwise over seeded random
// inputs. A failure names the seed, so a run replays with the same inputs.
// Where ReScript and Rust hold two copies of one shape, the check reads both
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

// What a call gives back, or the message it throws.
let outcomeOf = f =>
  switch f() {
  | value => Ok(value)
  | exception exn => Error(exn->messageOf)
  }

// Reading the two copies of one shape out of their sources.
module Shape = {
  // The field names of the ReScript record `type <name> = {...}`.
  let resFields: (string, string) => array<string> = %raw(`(source, name) => {
    const head = new RegExp("type " + name + " = \\{").exec(source);
    if (!head) throw new Error("no type " + name);
    let depth = 0, end = head.index + head[0].length - 1;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      if (source[end] === "}" && --depth === 0) break;
    }
    const body = source.slice(head.index + head[0].length, end).replace(/\/\/[^\n]*/g, "");
    return [...body.matchAll(/(?:^|[{,\s])(?:mutable\s+)?(\w+)\??\s*:/g)].map((m) => m[1]);
  }`)
  // The camelCased field names of the Rust struct `Name`, as napi and serde
  // `rename_all = "camelCase"` both spell them.
  let rustFields: (string, string) => array<string> = %raw(`(source, name) => {
    const start = source.search(new RegExp("struct " + name + " \\{"));
    if (start < 0) throw new Error("no struct " + name);
    const body = source.slice(start, source.indexOf("\n}", start));
    return [...body.matchAll(/^ {4}(?:pub(?:\([^)]*\))? )?(\w+):/gm)]
      .map((m) => m[1].replace(/_(\w)/g, (_, c) => c.toUpperCase()));
  }`)
  // The variants of the Rust enum `Name`.
  let rustVariants: (string, string) => array<string> = %raw(`(source, name) => {
    const start = source.search(new RegExp("enum " + name + " \\{"));
    if (start < 0) throw new Error("no enum " + name);
    const body = source.slice(start, source.indexOf("\n}", start));
    return [...body.matchAll(/^ {4}(\w+)\b/gm)].map((m) => m[1]);
  }`)
  // The camelCased fields of one struct-like variant of the Rust enum `Name`.
  let rustVariantFields: (
    string,
    string,
    string,
  ) => array<string> = %raw(`(source, name, variant) => {
    const start = source.search(new RegExp("enum " + name + " \\{"));
    const body = source.slice(start, source.indexOf("\n}", start));
    const at = body.search(new RegExp("^ {4}" + variant + " \\{", "m"));
    const fields = body.slice(at, body.indexOf("\n    }", at));
    return [...fields.matchAll(/^ {8}(\w+):/gm)].map((m) => m[1].replace(/_(\w)/g, (_, c) => c.toUpperCase()));
  }`)
  let kebab: string => string = %raw(`(name) => name.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase())`)
  // The `@as` names of the ReScript variant `type <name> = | @as("X") X ...`.
  let resAsNames: (string, string) => array<string> = %raw(`(source, name) => {
    const start = source.indexOf("type " + name + " =");
    const body = source.slice(start, source.indexOf("\n\n", start));
    return [...body.matchAll(/@as\("(\w+)"\) (\w+)/g)].map((m) => m[1] === m[2] ? m[1] : m[1] + "!=" + m[2]);
  }`)
}

// ---------------------------------------------------------------------------
// Bin, the process entry, decoding what the Rust executor hands over:
//
// B1 every `kind` Rust's `executor::Command` serializes decodes to its own
//    command, and anything else is refused, never read as another command;
// B2 each command's fields are named alike on both sides, the config options
//    included;
// B3 applyEnv sets exactly the string-valued entries.
// ---------------------------------------------------------------------------
describe("Bin", () => {
  let executor = readRepoFile("packages/cli/src/executor/mod.rs")
  let bin = readRepoFile("packages/envio/src/Bin.res")
  let decodedKind = (json: JSON.t) =>
    switch Bin.decodeCommand(json) {
    | Start(_) => "start"
    | Migrate(_) => "migrate"
    | DropSchema(_) => "drop-schema"
    | exception _ => "refused"
    }

  it("decodes every kind Rust sends to its own command and refuses any other", t => {
    let kinds = Shape.rustVariants(executor, "Command")->Array.map(Shape.kebab)
    let withKind: unknown => JSON.t = %raw(`(kind) => ({ kind })`)
    let others: array<
      JSON.t,
    > = %raw(`[null, 1, "start", [], ["start"], {}, { kind: 1 }, { kind: null },
      { kind: "Start" }, { kind: "drop_schema" }, { kind: "dropSchema" }, { kind: "" }, { kind: "start " }]`)
    t.expect((
      kinds->Array.map(kind => kind->(Utils.magic: string => unknown)->withKind->decodedKind),
      others->Array.map(decodedKind),
    )).toEqual((kinds, others->Array.map(_ => "refused")))
  })

  it("names every command's fields as Rust serializes them", t => {
    let core = readRepoFile("packages/envio/src/Core.res")
    let sorted = names => names->Array.toSorted(String.compare)
    t.expect((
      Shape.resFields(bin, "startCmd")->sorted,
      Shape.resFields(bin, "migrateCmd")->sorted,
      Shape.resFields(bin, "dropSchemaCmd")->sorted,
      Shape.resFields(core, "loadConfigOptions")->sorted,
      Shape.resFields(core, "commandFields")->sorted,
    )).toEqual((
      Shape.rustVariantFields(executor, "Command", "Start")->sorted,
      Shape.rustVariantFields(executor, "Command", "Migrate")->sorted,
      Shape.rustVariantFields(executor, "Command", "DropSchema")->sorted,
      Shape.rustFields(executor, "ConfigSource")->sorted,
      Shape.rustFields(executor, "CommandFields")->sorted,
    ))
  })

  it("sets exactly the variables whose value is a string", t => {
    let prefix = "ENVIO_INVARIANTS4_APPLY_ENV_"
    let values: array<unknown> = %raw(`["text", "", 1, true, null, ["a"], { a: "b" }]`)
    let env = Dict.fromArray(
      values->Array.mapWithIndex(
        (value, index) => (
          `${prefix}${index->Int.toString}`,
          value->(Utils.magic: unknown => JSON.t),
        ),
      ),
    )
    let readBack: string => array<(string, string)> = %raw(`(prefix) => {
      const out = Object.entries(process.env).filter(([k]) => k.startsWith(prefix)).sort();
      for (const [k] of out) delete process.env[k];
      return out;
    }`)
    Bin.applyEnv(env)
    t.expect(readBack(prefix)).toEqual([(`${prefix}0`, "text"), (`${prefix}1`, "")])
  })
})

// ---------------------------------------------------------------------------
// ClickHouse.optionsOrThrow, exhaustive over which of the four settings are
// set:
//
// CH1 it answers exactly when all four are set, each in its own option;
// CH2 a refusal names exactly the unset ones, in a fixed order.
// ---------------------------------------------------------------------------
describe("ClickHouse.optionsOrThrow", () => {
  it("answers only with every setting, and names exactly the missing ones", t => {
    let names = [
      "ENVIO_CLICKHOUSE_HOST",
      "ENVIO_CLICKHOUSE_USERNAME",
      "ENVIO_CLICKHOUSE_PASSWORD",
      "ENVIO_CLICKHOUSE_DATABASE",
    ]
    let observed = []
    let expected = []
    for mask in 0 to 31 {
      let has = bit => mask->Int.bitwiseAnd(1->Int.shiftLeft(bit)) !== 0
      let host = has(0) ? Some("h") : None
      let username = has(1) ? Some("u") : None
      let password = has(2) ? Some("p") : None
      let database = has(3) ? Some("d") : None
      let databaseEngine = has(4) ? Some("Atomic") : None
      let env: IndexerEnv.clickHouse = {
        ?host,
        ?username,
        ?password,
        ?database,
        replicated: mask < 16,
        ?databaseEngine,
      }
      observed
      ->Array.push(
        switch ClickHouse.optionsOrThrow(env) {
        | options => show(options)
        | exception exn =>
          let message = exn->messageOf
          let listed: string => string = %raw(`(m) => (m.match(/are not set: (.*?)\. Please/) ?? [, "?"])[1]`)
          `missing ${listed(message)}`
        },
      )
      ->ignore
      let missing = names->Array.filterWithIndex((_, bit) => !has(bit))
      expected
      ->Array.push(
        missing->Array.length > 0
          ? `missing ${missing->Array.join(", ")}`
          : show(
              (
                {
                  url: "h",
                  username: "u",
                  password: "p",
                  database: "d",
                  replicated: mask < 16,
                  ?databaseEngine,
                }: StorageClient.clickHouseOptions
              ),
            ),
      )
      ->ignore
    }
    t.expect(observed).toEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// Performance.secondsSince
//
// P1 it is the time since `from` in seconds: never negative, and an earlier
//    `from` reads longer by the gap.
// ---------------------------------------------------------------------------
describe("Performance.secondsSince", () => {
  it("reads the seconds since a time, never negative", t => {
    let from = Performance.now()
    let since = Performance.secondsSince(from)
    let sinceEarlier = Performance.secondsSince(from -. 5000.)
    let gap = sinceEarlier -. since
    t.expect((since >= 0., gap >= 5. && gap < 5.5)).toEqual((true, true))
  })
})

// ---------------------------------------------------------------------------
// StorageClient, the addon's storage binding:
//
// SC1 read hands a lent result back exactly once, the same buffers it was
//     lent, whether reading them answers or throws;
// SC2 arena forwards every stage call to the client with its arguments
//     unchanged.
// ---------------------------------------------------------------------------
type fakeStorageClient = {client: StorageClient.t, log: array<string>}
describe("StorageClient", () => {
  let makeFake: unknown => fakeStorageClient = %raw(`(buffers) => {
    const log = [];
    const client = {
      lendResult: (handle) => { log.push("lend " + handle); return buffers; },
      releaseResult: (handle, given) => { log.push("release " + handle + (given === buffers ? " same" : " other")); },
      growStage: (...args) => { log.push("grow " + JSON.stringify(args.slice(0, 3)) + (args[3] === buffers ? " same" : "")); return buffers; },
      commitStage: (handle, given) => { log.push("commit " + handle + (given === buffers ? " same" : "")); },
      abortStage: (handle, given) => { log.push("abort " + handle + (given === buffers ? " same" : "")); },
    };
    return { client, log };
  }`)

  it("hands a lent result back once, whether reading it answers or throws", t => {
    let answers = makeFake([]->(Utils.magic: array<unknown> => unknown))
    let rows = answers.client->StorageClient.read({
      handle: 7,
      names: [],
      kinds: [],
      elementKinds: [],
      rows: 0,
    })
    // Buffers that throw as soon as a column reads them.
    let throwing: unknown = %raw(`new Proxy([], { get: (target, key) => {
      if (typeof key === "string" && /^\d+$/.test(key)) throw new Error("unreadable buffer");
      return target[key];
    } })`)
    let throws = makeFake(throwing)
    let thrown = outcomeOf(
      () =>
        throws.client->StorageClient.read({
          handle: 9,
          names: ["a"],
          kinds: [Float],
          elementKinds: [Null.null],
          rows: 1,
        }),
    )
    t.expect((rows, answers.log, thrown, throws.log)).toEqual((
      [],
      ["lend 7", "release 7 same"],
      Error("unreadable buffer"),
      ["lend 9", "release 9 same"],
    ))
  })

  it("forwards every stage call with its arguments", t => {
    let buffer = ArrayBuffer.make(8)
    let fake = makeFake(buffer->(Utils.magic: ArrayBuffer.t => unknown))
    let begun = []
    let arena = fake.client->StorageClient.arena(
      (~rows) => {
        begun->Array.push(rows)->ignore
        {Staging.handle: rows + 100, buffers: []}
      },
    )
    let stage = arena.beginStage(~rows=3)
    let grown = arena.growStage(~handle=1, ~column=2, ~needed=3, ~stale=buffer)
    arena.commitStage(
      ~handle=4,
      ~buffers=buffer->(Utils.magic: ArrayBuffer.t => array<ArrayBuffer.t>),
    )
    arena.abortStage(
      ~handle=5,
      ~buffers=buffer->(Utils.magic: ArrayBuffer.t => array<ArrayBuffer.t>),
    )
    t.expect((begun, stage.handle, grown === buffer, fake.log)).toEqual((
      [3],
      103,
      true,
      ["grow [1,2,3] same", "commit 4 same", "abort 5 same"],
    ))
  })
})

// ---------------------------------------------------------------------------
// EvmEventItem and EvmTypes:
//
// EV1 toInternalItem's payload agrees with the item it sits on: the same
//     chain and log index, the event config's contract and event name, and
//     no block or transaction (the build joins those);
// EV2 the item carries the callbacks it was given;
// EV3 Hex.schema keeps any string as it is both ways, and refuses a
//     non-string.
// ---------------------------------------------------------------------------
describe("EvmEventItem.toInternalItem", () => {
  it("builds a payload that agrees with its item", t => {
    let violations = []
    let names = ["ERC20", "Pool", "A"]
    for seed in 1 to 300 {
      let random = makeRandom(seed)
      let eventConfig = TestEventConfig.evm(~contractName=random->pick(names))
      let chainId = (1 + random->randomInt(100000))->ChainId.fromInt
      let blockNumber = random->randomInt(1_000_000_000)
      let logIndex = random->randomInt(5000)
      let transactionIndex = random->randomInt(5000)
      let srcAddress = `0x${random
        ->randomInt(1_000_000)
        ->Int.toString
        ->String.padStart(40, "0")}`->Address.unsafeFromString
      let handler: option<Internal.handler> =
        random() < 0.5 ? Some(%raw(`() => Promise.resolve()`)) : None
      let contractRegister: option<Internal.contractRegister> =
        random() < 0.5 ? Some(%raw(`() => Promise.resolve()`)) : None
      let params = {"seed": seed}->(Utils.magic: {"seed": int} => Internal.eventParams)
      let item = EvmEventItem.toInternalItem(
        ~logIndex,
        ~srcAddress,
        ~blockNumber,
        ~transactionIndex,
        ~params,
        ~eventConfig,
        ~handler,
        ~contractRegister,
        ~chainId,
      )
      let check: (
        Internal.item,
        Internal.eventConfig,
        unknown,
        option<Internal.handler>,
        option<Internal.contractRegister>,
      ) => string = %raw(`(item, eventConfig, params, handler, register) => {
        const p = item.payload;
        const wrong = [];
        if (item.eventConfig !== eventConfig) wrong.push("eventConfig");
        if (item.handler !== handler || item.contractRegister !== register) wrong.push("callbacks");
        if (p.chainId !== item.chainId || p.logIndex !== item.logIndex) wrong.push("chain or log index");
        if (p.contractName !== eventConfig.contractName || p.eventName !== eventConfig.name) wrong.push("names");
        if (p.params !== params) wrong.push("params");
        if ("block" in p || "transaction" in p) wrong.push("block or transaction");
        const keys = Object.keys(p).sort().join(",");
        if (keys !== "chainId,contractName,eventName,logIndex,params,srcAddress") wrong.push("keys " + keys);
        return wrong.join(", ");
      }`)
      let wrong = check(
        item,
        eventConfig,
        params->(Utils.magic: Internal.eventParams => unknown),
        handler,
        contractRegister,
      )
      if wrong !== "" {
        violations->Array.push(`seed ${seed->Int.toString}: ${wrong}`)->ignore
      }
      switch item {
      | Event({blockNumber: b, transactionIndex: ti})
        if b === blockNumber && ti === transactionIndex => ()
      | _ => violations->Array.push(`seed ${seed->Int.toString}: block or tx index`)->ignore
      }
    }
    t.expect(violations).toEqual([])
  })

  it("keeps any string as a hex both ways and refuses a non-string", t => {
    let strings = ["", "0x", "0xZZ", "abc", "0xAbC", "😀", " 0x1 "]
    let roundTrips = strings->Array.map(
      string => {
        let hex = string->S.parseOrThrow(EvmTypes.Hex.schema)
        let back = hex->S.reverseConvertOrThrow(EvmTypes.Hex.schema)
        (
          [hex]->EvmTypes.Hex.toStrings,
          back->(Utils.magic: unknown => string),
          EvmTypes.Hex.fromStringUnsafe(string)->(Utils.magic: EvmTypes.Hex.t => string),
        )
      },
    )
    let refused = [%raw(`1`), %raw(`null`), %raw(`undefined`), %raw(`["0x"]`)]->Array.map(
      value =>
        switch value->S.parseOrThrow(EvmTypes.Hex.schema) {
        | _ => false
        | exception _ => true
        },
    )
    t.expect((roundTrips, refused)).toEqual((
      strings->Array.map(string => ([string], string, string)),
      [true, true, true, true],
    ))
  })
})

// ---------------------------------------------------------------------------
// HandlerLoader:
//
// HL1 getAutoLoadFiles finds every .js, .mjs and .ts file under the handlers
//     directory, at any depth, and leaves out exactly the test and spec files
//     (a `.test.`, `.spec.` or `_test.` in the file's name);
// HL2 isTypeScript calls a file TypeScript exactly when the TS module hooks
//     load it as TypeScript, so every file the hooks transpile is format- and
//     type-checked.
// ---------------------------------------------------------------------------
describe("HandlerLoader", () => {
  // Makes the files under a fresh directory, and gives the directory relative
  // to the working directory, as `config.handlers` is.
  let makeHandlersDirectory: array<string> => string = %raw(`(files) => {
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "envioautoload"));
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), "");
    }
    return path.relative(process.cwd(), root);
  }`)
  let underDirectory: (array<string>, string) => array<string> = %raw(`(found, directory) => {
    const path = require("node:path");
    return found.map((file) => path.relative(directory, file)).sort();
  }`)
  let isTestFile = file => {
    let name = file->String.split("/")->Array.at(-1)->Option.getOr(file)
    name->String.includes(".test.") ||
    name->String.includes(".spec.") ||
    name->String.includes("_test.")
  }
  let expectedFiles = files =>
    files
    ->Array.filter(file => /\.(js|mjs|ts)$/->RegExp.test(file) && !isTestFile(file))
    ->Array.toSorted(String.compare)
  let autoLoaded = async files => {
    let handlers = makeHandlersDirectory(files)
    let found = await HandlerLoader.getAutoLoadFiles(~config={...TestConfig.default, handlers})
    found->underDirectory(handlers)
  }

  Async.it("auto-loads every handler file but the test and spec files", async t => {
    let files = [
      "a.ts",
      "b.js",
      "c.mjs",
      "d.mts",
      "e.cts",
      "f.tsx",
      "g.test.ts",
      "h.spec.js",
      "i_test.mjs",
      "j.json",
      "k.ts.bak",
      "nested/l.ts",
      "nested/m.spec.ts",
      "deep/er/n.js",
      "deep/er/o_test.ts",
      "latest.ts",
      "spec.ts",
      "test.js",
    ]
    t.expect(await autoLoaded(files)).toEqual(expectedFiles(files))
  })

  // counterexample: the test-file filter searches the whole path, so a
  // handler in a directory whose name holds `.test.`, `.spec.` or `_test.`
  // (`src/handlers/my_test.utils/Token.ts`) is never loaded and its handlers
  // never registered, with no message. Reachable: any directory name under
  // `src/handlers` (HandlerLoader.res:45).
  Async.it_skip("loads a handler file in a directory named like a test", async t => {
    let files = ["my_test.utils/Token.ts", "v1.spec.data/Pool.js"]
    t.expect(await autoLoaded(files)).toEqual(expectedFiles(files))
  })

  let hooksLoadAsTypeScript = {
    let hooks = readRepoFile("packages/envio/src/TsModuleHooks.mjs")
    let pattern: string => RegExp.t = %raw(`(source) => new RegExp(source.match(/const TS_URL = \/(.*)\/;/)[1])`)
    pattern(hooks)
  }
  let names = ["a.ts", "a.mts", "a.tsx", "a.mtsx", "a.d.ts", "a.js", "a.mjs", "a.json", "a.ts.js"]

  it("calls a file TypeScript exactly when the module hooks load it as TypeScript", t => {
    t.expect(names->Array.map(HandlerLoader.isTypeScript)).toEqual(
      names->Array.map(name => hooksLoadAsTypeScript->RegExp.test(name)),
    )
  })

  // counterexample: the hooks load a `.cts` (and `.ctsx`) file as TypeScript
  // (TsModuleHooks.mjs:5), but `isTypeScript` (HandlerLoader.res:24) says it
  // isn't, so such a handler skips the format check and the start-up type
  // check. Reachable through a contract's `handler:` path in config.yaml,
  // which `typeCheck` and `registerAllHandlers` read; the auto-load glob never
  // finds one.
  it_skip("calls a .cts file TypeScript as the module hooks do", t => {
    let names = ["a.cts", "a.ctsx"]
    t.expect(names->Array.map(HandlerLoader.isTypeScript)).toEqual(
      names->Array.map(name => hooksLoadAsTypeScript->RegExp.test(name)),
    )
  })
})

// ---------------------------------------------------------------------------
// HandlerTypeCheck.check, against a stand-in `tsc` that prints a scripted
// output, over seeded random outputs in tsc's pretty format (colours, code
// frames, related locations, the `--listFiles` list, the summary, CRLF):
//
// TC1 every diagnostic is read whole: its header, code frame and related
//     lines, and nothing of the file list or the summary;
// TC2 a diagnostic in a handler is a type error; otherwise one that stops tsc
//     (no file, a syntax error TS1xxx, an options error TS5xxx/TS6xxx) skips
//     the check; otherwise a handler missing from the program skips it,
//     naming exactly the missing handlers in order; otherwise it passes;
// TC3 tsc failing with no diagnostic skips, quoting the thrown error's line.
// ---------------------------------------------------------------------------
type typeCheckScenario = {
  output: string,
  exitCode: int,
  handlers: array<string>,
  expected: string,
}
describe("HandlerTypeCheck.check", () => {
  let makeProject: unit => string = %raw(`() => {
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "enviotsc"));
    const bin = path.join(root, "node_modules", "typescript", "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), '{"name":"p","private":true}');
    fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
    fs.writeFileSync(path.join(root, "node_modules", "typescript", "package.json"),
      '{"name":"typescript","version":"0.0.0","bin":{"tsc":"bin/tsc"}}');
    fs.writeFileSync(path.join(bin, "tsc"), [
      'const fs = require("node:fs"), path = require("node:path");',
      'process.stdout.write(fs.readFileSync(path.join(__dirname, "out.txt"), "utf8"));',
      'process.exitCode = Number(fs.readFileSync(path.join(__dirname, "code.txt"), "utf8"));',
    ].join("\n"));
    return root;
  }`)
  let script: (string, typeCheckScenario) => unit = %raw(`(root, scenario) => {
    const fs = require("node:fs"), path = require("node:path");
    const bin = path.join(root, "node_modules", "typescript", "bin");
    fs.writeFileSync(path.join(bin, "out.txt"), scenario.output);
    fs.writeFileSync(path.join(bin, "code.txt"), String(scenario.exitCode));
  }`)
  // A random tsc run, and what `check` should make of it.
  let makeScenario: (
    int => unit => float,
    string,
    int,
  ) => typeCheckScenario = %raw(`(makeRandom, root, seed) => {
    const path = require("node:path");
    const random = makeRandom(seed);
    const int = (n) => Math.floor(random() * n);
    const pickOne = (xs) => xs[int(xs.length)];
    const eol = random() < 0.3 ? "\r\n" : "\n";
    const colour = (text, code) => random() < 0.5 ? "\x1b[" + code + "m" + text + "\x1b[0m" : text;
    if (random() < 0.1) {
      const thrown = "Error: Cannot find module '@typescript/native-" + seed + "'";
      return {
        output: ["node:internal/modules/cjs/loader:1228", "  throw err;", "", thrown, "    at Module._resolveFilename (node:x:1:1)"].join(eol),
        exitCode: 1, handlers: [path.join(root, "src/a.ts")], expected: "skipped failure: " + thrown,
      };
    }
    const sources = ["src/a.ts", "src/b.ts", "src/handlers/c.ts", "lib/x.ts"];
    const handlerNames = sources.filter(() => random() < 0.5);
    if (handlerNames.length === 0) handlerNames.push("src/a.ts");
    const program = sources.filter(() => random() < 0.8);
    const codes = [1005, 1128, 2304, 2307, 2322, 2345, 5023, 5083, 6053, 6059, 7006, 18003, 18046];
    const diagnostics = [];
    for (let i = int(4); i > 0; i--) {
      const file = random() < 0.15 ? null : pickOne([...sources, "tsconfig.json"]);
      const code = pickOne(codes);
      const header = file === null
        ? colour("error", 91) + " " + colour("TS" + code, 90) + ": Global problem " + i + "."
        : colour(file, 96) + ":" + colour(String(1 + int(9)), 93) + ":" + colour(String(1 + int(9)), 93) + " - " + colour("error", 91) + " " + colour("TS" + code, 90) + ": Problem " + i + " in " + file + ".";
      const lines = [header];
      if (random() < 0.5) lines.push("  Type 'string' is not assignable to type 'number'.");
      if (file !== null) lines.push("", (1 + int(9)) + " const value" + i + ": number = \"x\";", colour("        ~~~~~", 91));
      if (random() < 0.3) lines.push("", "  " + colour("src/b.ts", 96) + ":" + colour("2", 93) + ":" + colour("3", 93), "    2 export const b = 1;", "      ~", "    The expected type comes from here.");
      lines.push("");
      diagnostics.push({ file, code, lines });
    }
    const strip = (line) => line.replace(/\x1b\[\d+m/g, "");
    const out = [];
    for (const d of diagnostics) out.push(...d.lines);
    for (const file of program) out.push(path.join(root, file));
    out.push(path.join(root, "node_modules/typescript/lib/lib.es5.d.ts"));
    if (diagnostics.length > 0) out.push("", "Found " + diagnostics.length + (diagnostics.length === 1 ? " error" : " errors") + " in 2 files.", "", "Errors  Files", "     1  src/a.ts:3");
    const report = (ds) => ds.map((d) => d.lines.map(strip).join("\n").trimEnd()).join("\n\n");
    const isHandler = (d) => d.file !== null && handlerNames.includes(d.file);
    const canStop = (d) => d.file === null || d.code < 2000 || (d.code >= 5000 && d.code < 7000);
    const errors = diagnostics.filter(isHandler);
    const stopping = diagnostics.filter((d) => !isHandler(d) && canStop(d));
    const unchecked = handlerNames.filter((name) => !program.includes(name));
    const expected = errors.length > 0 ? "errors: " + report(errors)
      : stopping.length > 0 ? "skipped stopping: " + report(stopping)
      : unchecked.length > 0 ? "skipped unchecked: " + unchecked.join(", ")
      : "passed";
    return {
      output: out.join(eol) + eol,
      exitCode: diagnostics.length > 0 ? 2 : 0,
      handlers: handlerNames.map((name) => path.join(root, name)),
      expected,
    };
  }`)
  // What `check` said, in the scenario's terms: the reports it quotes, the
  // handlers it names.
  let readResult = (result: HandlerTypeCheck.result) => {
    let after: (
      string,
      string,
    ) => string = %raw(`(text, marker) => text.slice(text.indexOf(marker) + marker.length)`)
    switch result {
    | Passed => "passed"
    | TypeErrors(errors) => `errors: ${errors}`
    | Skipped(message) if message->String.includes("can't check the handlers") =>
      `skipped stopping: ${message->after("fixed:\n\n")}`
    | Skipped(message) if message->String.includes("doesn't include ") =>
      let names: string => string = %raw(`(m) => m.match(/doesn't include (.*)\. Add (it|them) to/)[1]`)
      `skipped unchecked: ${names(message)}`
    | Skipped(message) if message->String.includes("tsc failed to run") =>
      `skipped failure: ${message->after("run:\n\n")}`
    | Skipped(message) => `skipped other: ${message}`
    }
  }

  Async.it("reads every diagnostic whole and decides as the diagnostics say", async t => {
    let root = makeProject()
    let violations = []
    for seed in 1 to 60 {
      let scenario = makeScenario(makeRandom, root, seed)
      script(root, scenario)
      let observed = readResult(await HandlerTypeCheck.check(~cwd=root, ~files=scenario.handlers))
      if observed !== scenario.expected {
        violations
        ->Array.push(`seed ${seed->Int.toString}: expected ${scenario.expected}, got ${observed}`)
        ->ignore
      }
    }
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// ContractRegisterContext and ContractRegistration, the context a
// contractRegister handler runs with and the pass that runs them:
//
// CR1 context.chain holds `id` and one property per contract name of any
//     chain, a name on several chains once;
// CR2 `add` normalizes the address: every spelling of one address registers
//     the same string, and an invalid one registers nothing and throws;
// CR3 the context answers only inside an unresolved run, and refuses an
//     unknown contract or context property, naming it;
// CR4 runOrThrow gives every registration of its items, each at the block of
//     the item whose run added it, however the runs interleave; an `add` a
//     handler kept and called after its run resolved throws and adds nothing;
// CR5 an item without a contractRegister fails the pass.
// ---------------------------------------------------------------------------
describe("ContractRegisterContext and ContractRegistration", () => {
  let config = TestConfig.fromUserApi(`
name: contract-register-invariants
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: Pool
    events:
      - event: Swap(uint256 amount)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
      - name: Pool
        address: "0x3333333333333333333333333333333333333333"
  - id: 137
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x2222222222222222222222222222222222222222"
`)
  let context = ContractRegisterContext.make(~config)
  let eventConfig = TestEventConfig.evm(~contractName="ERC20")
  let itemAt = (~blockNumber, ~contractRegister=?) =>
    EvmEventItem.toInternalItem(
      ~logIndex=0,
      ~srcAddress="0x1111111111111111111111111111111111111111"->Address.unsafeFromString,
      ~blockNumber,
      ~transactionIndex=0,
      ~params=%raw(`{}`),
      ~eventConfig,
      ~handler=None,
      ~contractRegister,
      ~chainId=1->ChainId.fromInt,
    )
  let makeRun = (~blockNumber): RunScope.contractRegisterRun => {
    item: itemAt(~blockNumber),
    isResolved: false,
    chainLogger: Logger.makeInMemory(),
    ecosystem: config.ecosystem,
    registrations: [],
  }
  let inRun = (run, f) => RunScope.storage->RunScope.runInStorage(ContractRegister(run), f)
  let contextChain: Internal.contractRegisterContext => dict<
    unknown,
  > = %raw(`(context) => context.chain`)
  let addTo: (
    Internal.contractRegisterContext,
    string,
    string,
  ) => unit = %raw(`(context, name, address) => context.chain[name].add(address)`)
  let readProp: (
    Internal.contractRegisterContext,
    string,
  ) => unknown = %raw(`(context, prop) => context[prop]`)
  let shown = (registrations: array<AddressStore.registration>) =>
    registrations->Array.map(({address, contractName, registrationBlock}) =>
      `${contractName}@${registrationBlock->Int.toString}:${address->Address.toString}`
    )

  it("holds one property per contract name and the chain id", t => {
    let run = makeRun(~blockNumber=5)
    let (keys, id) = inRun(
      run,
      () => {
        let chain = context->contextChain
        (chain->Dict.keysToArray, chain->Dict.getUnsafe("id"))
      },
    )
    t.expect((keys, id)).toEqual((["id", "ERC20", "Pool"], 1->(Utils.magic: int => unknown)))
  })

  it("registers every spelling of one address as the same string", t => {
    let violations = []
    let hexDigits = "0123456789abcdef"
    for seed in 1 to 200 {
      let random = makeRandom(seed)
      let digits =
        Array.fromInitializer(
          ~length=40,
          _ => hexDigits->String.charAt(random->randomInt(16)),
        )->Array.join("")
      let spellings = [
        `0x${digits}`,
        `0x${digits->String.toUpperCase}`,
        `0x${digits
          ->String.split("")
          ->Array.map(c => random() < 0.5 ? c->String.toUpperCase : c)
          ->Array.join("")}`,
      ]
      let run = makeRun(~blockNumber=seed)
      inRun(run, () => spellings->Array.forEach(spelling => context->addTo("Pool", spelling)))
      let addresses = run.registrations->Array.map(r => r.address->Address.toString)
      let first = addresses->Array.getUnsafe(0)
      if (
        addresses->Array.length !== 3 ||
        addresses->Array.some(a => a !== first) ||
        first->String.toLowerCase !== `0x${digits}` ||
        run.registrations->Array.some(
          r => r.registrationBlock !== seed || r.contractName !== "Pool",
        )
      ) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(addresses)}`)->ignore
      }
    }
    let run = makeRun(~blockNumber=1)
    let refused =
      [
        "0x12",
        "",
        "1111111111111111111111111111111111111111",
        `0x${"g"->String.repeat(40)}`,
      ]->Array.map(
        address =>
          inRun(run, () => outcomeOf(() => context->addTo("ERC20", address)))->Result.isError,
      )
    t.expect((violations, refused, run.registrations)).toEqual(([], [true, true, true, true], []))
  })

  it("answers only inside an unresolved run and names an unknown property", t => {
    let outside = (
      outcomeOf(() => context->readProp("chain")->ignore)->Result.isError,
      outcomeOf(() => context->readProp("log")->ignore)->Result.isError,
    )
    let resolved = makeRun(~blockNumber=1)
    resolved.isResolved = true
    let afterResolve =
      inRun(
        resolved,
        () =>
          outcomeOf(() => context->addTo("ERC20", "0x1111111111111111111111111111111111111111")),
      )->Result.isError
    let run = makeRun(~blockNumber=1)
    let unknown = inRun(
      run,
      () => (
        outcomeOf(() => context->addTo("Vault", "0x1111111111111111111111111111111111111111")),
        outcomeOf(() => context->readProp("effect")->ignore),
      ),
    )
    let mentions = (outcome, name) =>
      switch outcome {
      | Error(message) => message->String.includes(`'${name}'`)
      | Ok(_) => false
      }
    t.expect((
      outside,
      afterResolve,
      mentions(unknown->Pair.first, "Vault"),
      mentions(unknown->Pair.second, "effect"),
      resolved.registrations,
      run.registrations,
    )).toEqual(((true, true), true, true, true, [], []))
  })

  let runtime = {
    "params": {"config": config},
    "contractRegisterContext": context,
  }->(
    Utils.magic: {
      "params": {"config": Config.t},
      "contractRegisterContext": Internal.contractRegisterContext,
    } => HandlerRuntime.t
  )

  Async.it("attributes every registration to its own item however the runs interleave", async t => {
    let violations = []
    for seed in 1 to 100 {
      let random = makeRandom(seed)
      let count = 1 + random->randomInt(6)
      let kept = []
      let expected = []
      let items = Array.fromInitializer(
        ~length=count,
        index => {
          let blockNumber = index * 10 + random->randomInt(10)
          let adds = random->randomInt(4)
          let waits = Array.fromInitializer(~length=adds, _ => random->randomInt(3))
          let keepsContext = random() < 0.3
          for addIndex in 0 to adds - 1 {
            expected
            ->Array.push(
              `ERC20@${blockNumber->Int.toString}:0x${(index * 10 + addIndex)
                ->Int.toString
                ->String.padStart(40, "0")}`,
            )
            ->ignore
          }
          let contractRegister = async (args: Internal.contractRegisterArgs) => {
            for addIndex in 0 to adds - 1 {
              await flushImmediates(waits->Array.getUnsafe(addIndex))
              args.context->addTo(
                "ERC20",
                `0x${(index * 10 + addIndex)->Int.toString->String.padStart(40, "0")}`,
              )
            }
            if keepsContext {
              kept->Array.push(args.context)->ignore
            }
          }
          itemAt(~blockNumber, ~contractRegister)
        },
      )
      let registrations = await ContractRegistration.runOrThrow(
        items,
        ~runtime,
        ~chainLogger=Logger.makeInMemory(),
      )
      let late =
        kept->Array.map(
          context =>
            outcomeOf(
              () => context->addTo("ERC20", "0x9999999999999999999999999999999999999999"),
            )->Result.isError,
        )
      let sortedShown = registrations->shown->Array.toSorted(String.compare)
      if (
        show(sortedShown) !== show(expected->Array.toSorted(String.compare)) ||
        late->Array.some(isError => !isError) ||
        registrations->Array.length !== expected->Array.length
      ) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(sortedShown)}`)->ignore
      }
    }
    t.expect(violations).toEqual([])
  })

  Async.it("fails the pass for an item without a contractRegister", async t => {
    let failed = switch await ContractRegistration.runOrThrow(
      [itemAt(~blockNumber=1)],
      ~runtime,
      ~chainLogger=Logger.makeInMemory(),
    ) {
    | _ => false
    | exception _ => true
    }
    t.expect(failed).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// EffectOptions, the mode options of `createEffect`:
//
// EO1 durationMsOrThrow, exhaustive over every set of units with amounts 0, 1
//     and 2: the sum of the units in milliseconds, refused when no unit is
//     given, when it adds up to 0 or past a day; a Temporal-like duration,
//     whose units are getters, reads the same, and refuses a non-zero
//     unsupported unit;
// EO2 an amount that isn't a whole number of at least 0, or an unknown unit,
//     is refused;
// EO3 formatDuration reads back as the milliseconds it was given, largest unit
//     first, each count below the next unit up;
// EO4 parseOrThrow keeps the given timeout and backoff, refuses a max shorter
//     than the initial wait, and without a mode refuses `timeout` and `retry`.
// ---------------------------------------------------------------------------
describe("EffectOptions", () => {
  let unitMs = [86400000., 3600000., 60000., 1000., 1.]
  let unitNames = ["days", "hours", "minutes", "seconds", "milliseconds"]
  let duration = value =>
    switch EffectOptions.durationMsOrThrow(~name="e", ~path="timeout", value) {
    | ms => Ok(ms->Int.toFloat)
    | exception _ => Error()
    }

  it("adds up every set of units and refuses nothing, nothing or more than a day", t => {
    let observed = []
    let expected = []
    // Each unit absent (3) or 0, 1 or 2.
    let rec walk = (index, fields: array<(string, float)>) =>
      if index === unitNames->Array.length {
        let value = Dict.fromArray(fields)->(Utils.magic: dict<float> => unknown)
        observed->Array.push(duration(value))->ignore
        let total =
          fields->Array.reduce(
            0.,
            (sum, (name, amount)) =>
              sum +. amount *. unitMs->Array.getUnsafe(unitNames->Array.indexOf(name)),
          )
        expected
        ->Array.push(
          fields->Array.length === 0 || total <= 0. || total > 86400000. ? Error() : Ok(total),
        )
        ->ignore
      } else {
        walk(index + 1, fields)
        [0., 1., 2.]->Array.forEach(
          amount =>
            walk(index + 1, fields->Array.concat([(unitNames->Array.getUnsafe(index), amount)])),
        )
      }
    walk(0, [])
    let temporal: (float, float) => unknown = %raw(`(seconds, years) => {
      class Duration {
        get years() { return years; } get months() { return 0; } get weeks() { return 0; }
        get days() { return 0; } get hours() { return 0; } get minutes() { return 0; }
        get seconds() { return seconds; } get milliseconds() { return 0; }
        get microseconds() { return 0; } get nanoseconds() { return 0; }
      }
      return new Duration();
    }`)
    t.expect((
      observed->Array.length,
      observed,
      duration(temporal(10., 0.)),
      duration(temporal(10., 1.)),
    )).toEqual((1024, expected, Ok(10000.), Error()))
  })

  it("refuses an amount that isn't a whole number of at least 0, and an unknown unit", t => {
    let amounts: array<unknown> = %raw(`[-1, 1.5, "1", NaN, Infinity, null, true, 2 ** 53]`)
    let refused =
      amounts->Array.map(
        amount =>
          duration(Dict.fromArray([("seconds", amount)])->(Utils.magic: dict<unknown> => unknown)),
      )
    let others: array<
      unknown,
    > = %raw(`[{ second: 1 }, { seconds: 1, weeks: 0 }, {}, null, 10, "10s", [1]]`)
    t.expect((refused, others->Array.map(duration))).toEqual((
      amounts->Array.map(_ => Error()),
      others->Array.map(_ => Error()),
    ))
  })

  it("formats a duration that reads back as its milliseconds", t => {
    let parse: string => (float, bool) = %raw(`(text) => {
      const units = { day: 86400000, hour: 3600000, minute: 60000, second: 1000, millisecond: 1 };
      const order = Object.keys(units);
      const words = text.split(" ");
      let total = 0, last = -1, canonical = words.length % 2 === 0;
      for (let i = 0; i < words.length; i += 2) {
        const count = Number(words[i]);
        const unit = count === 1 ? words[i + 1] : words[i + 1]?.slice(0, -1);
        const at = order.indexOf(unit);
        if (at <= last || count < 1 || (count === 1) !== (words[i + 1] === unit)) canonical = false;
        if (at > 0 && count * units[unit] >= units[order[at - 1]]) canonical = false;
        last = at;
        total += count * units[unit];
      }
      return [total, canonical];
    }`)
    let violations = []
    let check = ms => {
      let (total, canonical) = parse(EffectOptions.formatDuration(ms))
      if total !== ms->Int.toFloat || !canonical {
        violations->Array.push(`${ms->Int.toString}: ${EffectOptions.formatDuration(ms)}`)->ignore
      }
    }
    for ms in 1 to 5000 {
      check(ms)
    }
    let random = makeRandom(1)
    for _ in 1 to 5000 {
      check(1 + random->randomInt(86400000))
    }
    [60000, 3600000, 86400000, 86399999, 90061001]->Array.forEach(check)
    t.expect(violations).toEqual([])
  })

  it("keeps the given timeout and backoff and refuses a max shorter than the initial wait", t => {
    let optionsOf: (
      option<string>,
      float,
      float,
      float,
      float,
    ) => dict<unknown> = %raw(`(mode, timeout, initial, factor, max) => ({
      ...(mode === undefined ? {} : { mode }),
      crossChain: false,
      output: undefined,
      timeout: { milliseconds: timeout },
      retry: {
        backoff: { initial: { milliseconds: initial }, factor, max: { milliseconds: max } },
        giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
      },
    })`)
    let violations = []
    for seed in 1 to 500 {
      let random = makeRandom(seed)
      let timeout = 1 + random->randomInt(100000)
      let initial = 1 + random->randomInt(100000)
      let max = 1 + random->randomInt(100000)
      let factor = 1. +. random() *. 3.
      let options = optionsOf(
        Some(EffectOptions.readMode),
        timeout->Int.toFloat,
        initial->Int.toFloat,
        factor,
        max->Int.toFloat,
      )
      let observed = switch EffectOptions.parseOrThrow(~name="e", options) {
      | mode => Some(mode)
      | exception _ => None
      }
      let expected =
        max < initial
          ? None
          : Some(
              Internal.ReadWithSpeculativeInput({
                timeoutMs: timeout,
                backoff: {initialMs: initial, factor, maxMs: max},
              }),
            )
      if show(observed) !== show(expected) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(observed)}`)->ignore
      }
    }
    let withoutMode = optionsOf(None, 1., 1., 1., 1.)
    let bare = Dict.fromArray([("crossChain", %raw(`true`))])
    t.expect((
      violations,
      outcomeOf(() => EffectOptions.parseOrThrow(~name="e", withoutMode))->Result.isError,
      outcomeOf(() => EffectOptions.parseOrThrow(~name="e", bare)),
    )).toEqual(([], true, Ok(Internal.DeprecatedReadWithSpeculativeInput)))
  })
})

// ---------------------------------------------------------------------------
// EntityTables, exhaustive over which of three entities are cross-chain:
//
// ET1 crossChain and perChain split the entities into two parts, each in the
//     config's order;
// ET2 make holds one table per entity, which get finds by name, keyed by the
//     entity's own id-to-key; get refuses any other name.
// ---------------------------------------------------------------------------
describe("EntityTables", () => {
  let config = TestConfig.fromUserApi(
    ~schema=`
type Account { id: ID! }
type Pool { id: ID! }
type Swap { id: ID! }
`,
    `
name: entity-tables-invariants
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`,
  )
  let entities = config.userEntities

  it("splits the entities in two, each part in order, and finds each table by name", t => {
    let violations = []
    for mask in 0 to 7 {
      let marked = entities->Array.mapWithIndex(
        (entity, index) => {
          ...entity,
          crossChain: mask->Int.bitwiseAnd(1->Int.shiftLeft(index)) !== 0,
        },
      )
      let names = parts => parts->Array.map((entity: Internal.entityConfig) => entity.name)
      let crossChain = marked->EntityTables.crossChain->names
      let perChain = marked->EntityTables.perChain->names
      let expectedCross = marked->Array.filter(e => e.crossChain)->names
      let expectedPer = marked->Array.filter(e => !e.crossChain)->names
      let tables = EntityTables.make(marked->EntityTables.crossChain)
      let found =
        crossChain->Array.every(
          name => outcomeOf(() => tables->EntityTables.get(~entityName=name))->Result.isOk,
        )
      let refused =
        perChain->Array.every(
          name => outcomeOf(() => tables->EntityTables.get(~entityName=name))->Result.isError,
        )
      if (
        show((crossChain, perChain)) !== show((expectedCross, expectedPer)) ||
        tables->Dict.keysToArray->show !== crossChain->show ||
        !found ||
        !refused
      ) {
        violations->Array.push(`mask ${mask->Int.toString}`)->ignore
      }
    }
    t.expect((entities->Array.length, violations)).toEqual((3, []))
  })

  // counterexample: `get` reads a plain object, so a name that isn't one of
  // its tables but is an Object.prototype member (`toString`, `constructor`,
  // `hasOwnProperty`) answers that member instead of throwing. Unreachable:
  // every caller asks the table set of the entity's own scope
  // (HostState.res:479, InMemoryStore.res:16 via `scopeOf`), so the name is
  // always one of its keys.
  it_skip("refuses a name that is no table's, whatever it is", t => {
    let tables = EntityTables.make([])
    t.expect(
      ["toString", "constructor", "hasOwnProperty"]->Array.map(
        name => outcomeOf(() => tables->EntityTables.get(~entityName=name))->Result.isError,
      ),
    ).toEqual([true, true, true])
  })
})

// ---------------------------------------------------------------------------
// HandlerRuntime, exhaustive over every sequence of up to five realtime flags:
//
// HR1 makeChains keys each chain by its id's digits, with that id and the
//     given flag;
// HR2 refreshChains rebuilds `context.chain` exactly when the flag flips, so a
//     chains object a handler kept stays a consistent snapshot.
// ---------------------------------------------------------------------------
describe("HandlerRuntime", () => {
  let hostChains =
    Dict.fromArray([
      ("a", {"itemContext": {"chainId": 1}}),
      ("b", {"itemContext": {"chainId": 137}}),
    ])->(Utils.magic: dict<{"itemContext": {"chainId": int}}> => dict<HostState.chain>)

  it("keys each chain by its id and rebuilds the chains only when the flag flips", t => {
    let violations = []
    [false, true]->Array.forEach(
      start =>
        [false, true]
        ->arraysUpTo(~maxLength=5)
        ->Array.forEach(
          flags => {
            let runtime = {
              "params": {
                "hostState": {"chains": hostChains},
                "chains": HandlerRuntime.makeChains(hostChains, ~isRealtime=start),
              },
              "isRealtime": start,
            }->(Utils.magic: {..} => HandlerRuntime.t)
            let current = ref(start)
            flags->Array.forEach(
              flag => {
                let before = runtime.params.chains
                runtime->HandlerRuntime.refreshChains(~isRealtime=flag)
                let after = runtime.params.chains
                let rebuilt = before !== after
                let expectedChains = Dict.fromArray([
                  ("1", {"id": 1, "isRealtime": flag}),
                  ("137", {"id": 137, "isRealtime": flag}),
                ])
                if (
                  rebuilt !== (flag !== current.contents) ||
                  show(after) !== show(expectedChains) ||
                  runtime.isRealtime !== flag
                ) {
                  violations->Array.push(`start ${show(start)} flags ${show(flags)}`)->ignore
                }
                current := flag
              },
            )
          },
        ),
    )
    t.expect(violations).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// RollbackCommit, the process-wide list of rollback commit callbacks, over
// seeded random sequences of registering, unregistering and firing:
//
// RC1 fire calls every registered callback once per progressed chain, with
//     that chain and its progress block, chain by chain in registration order;
// RC2 an unregister takes away its own registration and nothing else.
// ---------------------------------------------------------------------------
describe("RollbackCommit", () => {
  let progressed = (chainId, block): InternalTable.Chains.progressedChain => {
    chainId: chainId->ChainId.fromInt,
    progressBlockNumber: block,
    progressBlockTime: None,
    sourceBlockNumber: block,
    totalEventsProcessed: 0.,
  }
  let restore = baseline =>
    RollbackCommit.callbacks->Array.splice(
      ~start=baseline,
      ~remove=RollbackCommit.callbacks->Array.length - baseline,
      ~insert=[],
    )

  Async.it("fires each registered callback once per chain until it is unregistered", async t => {
    let baseline = RollbackCommit.callbacks->Array.length
    let violations = []
    for seed in 1 to 300 {
      let random = makeRandom(seed)
      let calls = []
      let callbacks = Array.fromInitializer(
        ~length=4,
        key =>
          (args: RollbackCommit.args) => {
            calls
            ->Array.push(
              `${key->Int.toString}:${args.chainId->ChainId.toString}@${args.rollbackToBlock->Int.toString}`,
            )
            ->ignore
            Promise.resolve()
          },
      )
      // The registered keys in order, each with its unregister.
      let registered: array<(int, unit => unit)> = []
      let expected = []
      for _ in 1 to 12 {
        switch random->randomInt(3) {
        | 0 =>
          let free =
            [0, 1, 2, 3]->Array.filter(
              key => !(registered->Array.some(((registeredKey, _)) => registeredKey === key)),
            )
          if free->Array.length > 0 {
            let key = random->pick(free)
            registered
            ->Array.push((key, RollbackCommit.register(callbacks->Array.getUnsafe(key))))
            ->ignore
          }
        | 1 =>
          if registered->Array.length > 0 {
            let index = random->randomInt(registered->Array.length)
            let (_, unregister) = registered->Array.getUnsafe(index)
            unregister()
            registered->Array.splice(~start=index, ~remove=1, ~insert=[])
          }
        | _ =>
          let chains = Array.fromInitializer(
            ~length=random->randomInt(3),
            index => (index + 1, random->randomInt(1000)),
          )
          chains->Array.forEach(
            ((chainId, block)) =>
              registered->Array.forEach(
                ((key, _)) =>
                  expected
                  ->Array.push(
                    `${key->Int.toString}:${chainId->Int.toString}@${block->Int.toString}`,
                  )
                  ->ignore,
              ),
          )
          await RollbackCommit.fire(
            ~progressedChains=chains->Array.map(((chainId, block)) => progressed(chainId, block)),
          )
        }
      }
      if show(calls) !== show(expected) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(calls)}`)->ignore
      }
      restore(baseline)
    }
    t.expect((baseline, violations)).toEqual((0, []))
  })

  // counterexample: an unregister removes the callback's first registration
  // each time it is called, so calling it twice, with the callback registered
  // twice, also takes the other registration away. Unreachable: the only
  // production caller, `indexer.~internalAndWillBeRemovedSoon_onRollbackCommit`
  // (Main.res:229), drops the unregister.
  Async.it_skip("takes away only its own registration when called twice", async t => {
    let baseline = RollbackCommit.callbacks->Array.length
    let calls = ref(0)
    let callback = _ => {
      calls := calls.contents + 1
      Promise.resolve()
    }
    let unregister = RollbackCommit.register(callback)
    let _ = RollbackCommit.register(callback)
    unregister()
    unregister()
    await RollbackCommit.fire(~progressedChains=[progressed(1, 1)])
    restore(baseline)
    t.expect(calls.contents).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// EnvioGlobal, the process-wide state record:
//
// EG1 the record is the one on `globalThis`, of this package's version, and a
//     second copy of the module, as a duplicate envio install loads, gets the
//     same record;
// EG2 a copy of another version refuses to load, naming both versions, and
//     leaves the record as it was.
// ---------------------------------------------------------------------------
describe("EnvioGlobal", () => {
  Async.it(
    "shares one record between copies of the module and refuses another version",
    async t => {
      let slot: unit => unknown = %raw(`() => globalThis.__envioGlobal`)
      let importCopy: unit => promise<unknown> = %raw(`async () =>
      (await import("envio/src/run/EnvioGlobal.res.mjs?copy=same")).value`)
      let importOtherVersion: unit => promise<string> = %raw(`async () => {
      const saved = globalThis.__envioGlobal;
      globalThis.__envioGlobal = { ...saved, version: "0.0.0-other" };
      try {
        await import("envio/src/run/EnvioGlobal.res.mjs?copy=other");
        return "loaded";
      } catch (error) {
        return error.message;
      } finally {
        globalThis.__envioGlobal = saved;
      }
    }`)
      let value = EnvioGlobal.value->(Utils.magic: EnvioGlobal.t => unknown)
      let copy = await importCopy()
      let refusal = await importOtherVersion()
      let version = Utils.EnvioPackage.value.version
      t.expect((
        slot() === value,
        EnvioGlobal.value.version === version,
        copy === value,
        refusal->String.includes("0.0.0-other") && refusal->String.includes(version),
        slot() === value,
      )).toEqual((true, true, true, true, true))
    },
  )
})

// ---------------------------------------------------------------------------
// ExitOnCaughtUp and FinalizeBackfill, the run's end:
//
// EX1 the exit hook runs exactly when the indexer is not stopped (the process
//     exit, with no hook, is argued: it would end this test process);
// FB1 finalizeBackfill is asked once, after every pending write settled, with
//     the chains and the `ready_at` that run answers, exactly when no write
//     failed, a write failing during the flush included; otherwise nothing is
//     committed and run answers None;
// FB2 repairSchemaIndexes asks for the indexes of the run's own chains.
// ---------------------------------------------------------------------------
type finalizeCase = BeforeRun | DuringFlush | FlushSucceeds | NoWrite
describe("ExitOnCaughtUp and FinalizeBackfill", () => {
  it("runs the exit hook exactly when the indexer is not stopped", t => {
    let calls = ref(0)
    let onExit = () => calls := calls.contents + 1
    let observed = [(false, Some(onExit)), (true, Some(onExit)), (true, None)]->Array.map(
      ((isStopped, onExit)) => {
        calls := 0
        ExitOnCaughtUp.run(
          {"isStopped": isStopped, "onExit": onExit}->(
            Utils.magic: {"isStopped": bool, "onExit": option<unit => unit>} => HostState.t
          ),
        )
        calls.contents
      },
    )
    t.expect(observed).toEqual([1, 0, 0])
  })

  Async.it("commits ready_at once, after the writes, exactly when no write failed", async t => {
    let observed = []
    for index in 0 to 3 {
      let case = [NoWrite, BeforeRun, DuringFlush, FlushSucceeds]->Array.getUnsafe(index)
      let log = []
      let storage = {
        ...MockStorage.make([]).storage,
        finalizeBackfill: (~chainIds, ~readyAt) => {
          log
          ->Array.push(`finalize ${show(chainIds)} ${readyAt->Date.getTime->Float.toString}`)
          ->ignore
          Promise.resolve()
        },
        ensureSchemaIndexes: (~chainIds) => {
          log->Array.push(`ensure ${show(chainIds)}`)->ignore
          Promise.resolve()
        },
      }
      let state = TestHostState.make(~storage)
      switch case {
      | BeforeRun => state.hasFailedWrite = true
      | DuringFlush | FlushSucceeds =>
        state->HostState.beginWriteFiber(
          (
            async () => {
              await flushImmediates(2)
              log->Array.push("write settled")->ignore
              if case === DuringFlush {
                state.hasFailedWrite = true
              }
              state->HostState.endWriteFiber
            }
          )(),
        )
      | NoWrite => ()
      }
      let readyAt = await FinalizeBackfill.run(state, ~chainIds=[7->ChainId.fromInt])
      let _ = await FinalizeBackfill.repairSchemaIndexes(state)
      let readyAtLine =
        readyAt->Option.map(date => `finalize [7] ${date->Date.getTime->Float.toString}`)
      observed
      ->Array.push((
        readyAt->Option.isSome,
        log->Array.map(line => Some(line) === readyAtLine ? "finalize [7] at ready_at" : line),
      ))
      ->ignore
    }
    let ensure = `ensure ${show(HostState.chainIds(TestHostState.make()))}`
    t.expect(observed).toEqual([
      (true, ["finalize [7] at ready_at", ensure]),
      (false, [ensure]),
      (false, ["write settled", ensure]),
      (true, ["write settled", "finalize [7] at ready_at", ensure]),
    ])
  })
})

// ---------------------------------------------------------------------------
// HostCounters, LoadCondition: shapes Rust reads field by field.
//
// HC1 every HostCounters record and the counters HostState reports name their
//     fields as Rust's `HostCounters` structs do (napi camelCases them);
// LC1 a LoadCondition holds exactly the fields of Rust's
//     `entity_filter::Condition`, and its operators and value kinds are
//     spelled as Rust's string enums are.
// ---------------------------------------------------------------------------
describe("Rust and ReScript shapes", () => {
  let sorted = names => names->Array.toSorted(String.compare)

  it("name every host counter as Rust's HostCounters reads it", t => {
    let res = readRepoFile("packages/envio/src/run/HostCounters.res")
    let rust = readRepoFile("packages/cli/src/indexer/metrics.rs")
    let pairs = [
      ("handlerMetrics", "HandlerMetrics"),
      ("effectMetrics", "EffectMetrics"),
      ("storageLoadMetrics", "StorageLoadMetrics"),
      ("storageWriteMetrics", "StorageWriteMetrics"),
      ("historyPruneMetrics", "HistoryPruneMetrics"),
      ("t", "HostCounters"),
    ]
    let counters: HostCounters.t = TestHostState.make()->HostState.hostCounters
    t.expect((
      pairs->Array.map(((resName, _)) => Shape.resFields(res, resName)->sorted),
      counters->(Utils.magic: HostCounters.t => dict<unknown>)->Dict.keysToArray->sorted,
    )).toEqual((
      pairs->Array.map(((_, rustName)) => Shape.rustFields(rust, rustName)->sorted),
      Shape.rustFields(rust, "HostCounters")->sorted,
    ))
  })

  it("send a load condition as Rust's Condition reads it", t => {
    let rust = readRepoFile("packages/cli/src/entity_filter.rs")
    let condition: LoadCondition.t = {
      column: "c",
      operator: Eq,
      values: [[Null.make("v")]],
      kind: Enum,
      isList: false,
      enumName: "E",
      isChainId: false,
    }
    let operators: array<LoadCondition.operator> = [Eq, Gt, Lt, Gte, Lte, In]
    let kinds: array<LoadCondition.valueKind> = [
      Text,
      Boolean,
      Number,
      Timestamp,
      Bytes,
      Json,
      Enum,
    ]
    t.expect((
      condition->(Utils.magic: LoadCondition.t => dict<unknown>)->Dict.keysToArray->sorted,
      operators->(Utils.magic: array<LoadCondition.operator> => array<string>),
      kinds->(Utils.magic: array<LoadCondition.valueKind> => array<string>),
    )).toEqual((
      Shape.rustFields(rust, "Condition")->sorted,
      Shape.rustVariants(rust, "Operator"),
      Shape.rustVariants(rust, "ValueKind"),
    ))
  })
})

// ---------------------------------------------------------------------------
// StagedRows, over seeded random rows of one field per encoding:
//
// SR1 columnsOf lays out one column per field, in order, of the field's name,
//     kind and nullability;
// SR2 writeField stores a present value as its encoding says: a bool as 1/0,
//     a date as its milliseconds, a list as JSON with absent elements null,
//     bytes as their values, any lone surrogate as U+FFFD, and a list of
//     documents one level deep, each element its canonical document;
// SR3 an absent value is NULL in a nullable column, the document `null` in a
//     non-nullable document column given JSON null, and refused otherwise.
// ---------------------------------------------------------------------------
describe("StagedRows", () => {
  let field = (name, encoding, ~element=encoding, ~isNullable=true): Staging.stagedField => {
    name,
    encoding,
    element,
    isNullable,
  }
  let fields = [
    field("flag", Bool),
    field("at", Date),
    field("nums", List, ~element=Number),
    field("docs", List, ~element=Document),
    field("doc", Document, ~isNullable=false),
    field("optDoc", Document),
    field("texts", List, ~element=Text),
    field("blobs", List, ~element=Bytes),
    field("flags", List, ~element=Bool),
  ]
  let writers = StagedRows.writersOf(fields)
  let columns = writers->StagedRows.columnsOf
  let canonical = (value: unknown) => Sql.canonicalDocument(value)

  // A random row, and the column values and null bits it should stage.
  let makeRow: (
    unit => float,
    unknown => string,
  ) => (array<unknown>, array<(unknown, int)>) = %raw(`(random, canonical) => {
    const int = (n) => Math.floor(random() * n);
    const absent = () => (random() < 0.5 ? null : undefined);
    const maybe = (make) => (random() < 0.25 ? absent() : make());
    const list = (make, depth) => Array.from({ length: int(4) }, () =>
      random() < 0.2 ? absent() : depth > 0 && random() < 0.3 ? list(make, depth - 1) : make());
    const nulled = (value, f) => Array.isArray(value) ? value.map((v) => nulled(v, f)) : value == null ? null : f(value);
    const texts = ["a", "\uD800", "x\uDC00y", "😀", "\\uD800", 'q"', ""];
    const doc = () => [{ b: 1, a: [2, null] }, [1, null], 3, "s", { k: { j: true } }][int(5)];
    const row = [
      maybe(() => random() < 0.5),
      maybe(() => new Date(int(2e12))),
      maybe(() => list(() => int(1000) - 500 + 0.5 * int(2), 2)),
      maybe(() => list(doc, 0)),
      random() < 0.3 ? null : doc(),
      maybe(doc),
      maybe(() => list(() => texts[int(texts.length)], 1)),
      maybe(() => list(() => Uint8Array.from({ length: int(3) }, () => int(256)), 0)),
      maybe(() => list(() => random() < 0.5, 2)),
    ];
    const json = (value) => JSON.stringify(value);
    const expected = row.map((value, column) => {
      if (value == null) {
        if (column === 4) return ["null", 0];
        return [column <= 1 ? 0 : "", 1];
      }
      switch (column) {
        case 0: return [value ? 1 : 0, 0];
        case 1: return [value.getTime(), 0];
        case 2: case 8: return [json(nulled(value, (v) => v)), 0];
        case 3: return [json(value.map((v) => (v == null ? null : canonical(v)))), 0];
        case 4: case 5: return [canonical(value), 0];
        case 6: return [json(nulled(value, (v) => v.toWellFormed())), 0];
        case 7: return [json(value.map((v) => (v == null ? null : Array.from(v)))), 0];
      }
    });
    return [row, expected];
  }`)
  let valuesOf = (staged: MockArena.staged): array<unknown> =>
    switch staged {
    | Numbers(values) => values->(Utils.magic: array<float> => array<unknown>)
    | Texts(values) => values->(Utils.magic: array<string> => array<unknown>)
    | Unsigned(values) | Signed(values) => values->(Utils.magic: array<bigint> => array<unknown>)
    | Blobs(values) => values->(Utils.magic: array<Uint8Array.t> => array<unknown>)
    }

  it("lays out one column per field and stages every value as its encoding says", t => {
    let violations = []
    for seed in 1 to 300 {
      let random = makeRandom(seed)
      let rows = Array.fromInitializer(
        ~length=1 + random->randomInt(4),
        _ => makeRow(random, canonical),
      )
      let (mock, arena) = MockArena.make(~columns)
      let stage = arena->Staging.begin(~rows=rows->Array.length, ~columns)
      rows->Array.forEachWithIndex(
        ((values, _), row) =>
          values->Array.forEachWithIndex(
            (value, column) => stage->StagedRows.writeField(~writers, ~column, ~row, value),
          ),
      )
      stage->Staging.commit->ignore
      let observed =
        mock
        ->MockArena.staged
        ->Array.map(
          ({values, nulls}) => {
            let values = values->valuesOf
            values->Array.mapWithIndex((value, row) => (value, nulls->Array.getUnsafe(row)))
          },
        )
      let expected =
        columns->Array.mapWithIndex(
          (_, column) => rows->Array.map(((_, expected)) => expected->Array.getUnsafe(column)),
        )
      if show(observed) !== show(expected) {
        violations->Array.push(`seed ${seed->Int.toString}: ${show(observed)}`)->ignore
      }
    }
    t.expect((
      columns->Array.map(({name, kind, isNullable}) => (name, kind, isNullable)),
      violations,
    )).toEqual((
      fields->Array.map(
        ({name, encoding, isNullable}) => (name, encoding->Staging.kindOf, isNullable),
      ),
      [],
    ))
  })

  it("refuses an absent value in a column that can't be NULL", t => {
    let (_, arena) = MockArena.make(~columns)
    let stage = arena->Staging.begin(~rows=1, ~columns)
    let docColumn = 4
    t.expect(
      outcomeOf(
        () => stage->StagedRows.writeField(~writers, ~column=docColumn, ~row=0, %raw(`undefined`)),
      )->Result.isError,
    ).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// EntityHistory:
//
// EH1 historyTableName is Rust's `history_table_name` (storage/schema.rs:384,
//     ported below byte for byte) for every GraphQL entity name: the same
//     table name on both sides;
// EH2 it fits Postgres' 63-byte limit, keeps a name that fits as it is, and
//     gives distinct entities distinct tables however long their names;
// EH3 the checkpoint id schema reads back every id it writes.
// ---------------------------------------------------------------------------
describe("EntityHistory", () => {
  // Rust's `fit_pg_table_name`, cut at a byte count.
  let rustFit: (string, string) => string = %raw(`(full, suffix) => {
    const bytes = Buffer.from(full, "utf8");
    if (bytes.length <= 63) return full;
    let cut = Math.min(Math.max(63 - Buffer.byteLength(suffix), 0), bytes.length);
    while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--;
    return bytes.subarray(0, cut).toString("utf8") + suffix;
  }`)
  let rustName = (~entityName, ~entityIndex) =>
    rustFit(`envio_history_${entityName}`, `$${entityIndex->Int.toString}`)

  it("names every entity's history table as Rust does, within the limit and apart", t => {
    let violations = []
    let indexes = [0, 1, 9, 10, 99, 100, 999, 1000, 12345]
    let alphabet = "_abcXYZ0189"
    for length in 1 to 90 {
      indexes->Array.forEach(
        entityIndex => {
          let entityName = `E${"a"->String.repeat(length - 1)}`
          let name = EntityHistory.historyTableName(~entityName, ~entityIndex)
          if (
            name !== rustName(~entityName, ~entityIndex) ||
            name->String.length > 63 ||
            (`envio_history_${entityName}`->String.length <= 63 &&
              name !== `envio_history_${entityName}`)
          ) {
            violations->Array.push(`${entityName} ${entityIndex->Int.toString}: ${name}`)->ignore
          }
        },
      )
    }
    // Entities sharing a long prefix, told apart past the cut.
    for seed in 1 to 200 {
      let random = makeRandom(seed)
      let prefix = `P${"x"->String.repeat(40 + random->randomInt(40))}`
      let count = 2 + random->randomInt(150)
      let names = Array.fromInitializer(
        ~length=count,
        entityIndex => {
          let tail =
            Array.fromInitializer(
              ~length=1 + random->randomInt(4),
              _ => alphabet->String.charAt(random->randomInt(alphabet->String.length)),
            )->Array.join("")
          EntityHistory.historyTableName(
            ~entityName=`${prefix}${tail}${entityIndex->Int.toString}`,
            ~entityIndex,
          )
        },
      )
      if Utils.Set.fromArray(names)->Utils.Set.size !== count {
        violations->Array.push(`seed ${seed->Int.toString}: a table name repeats`)->ignore
      }
    }
    t.expect((
      violations,
      EntityHistory.historyTableName(~entityName="A"->String.repeat(70), ~entityIndex=12),
    )).toEqual(([], `envio_history_${"A"->String.repeat(46)}$12`))
  })

  it("reads back every checkpoint id it writes", t => {
    let random = makeRandom(1)
    let ids =
      [0n, 1n, 9007199254740993n, 18446744073709551615n]->Array.concat(
        Array.fromInitializer(
          ~length=500,
          _ =>
            BigInt.fromFloatOrThrow((random() *. 9007199254740991.)->Math.floor)->BigInt.mul(
              BigInt.fromInt(1 + random->randomInt(1000)),
            ),
        ),
      )
    let readBack = ids->Array.map(
      id =>
        id
        ->S.reverseConvertOrThrow(EntityHistory.unsafeCheckpointIdSchema)
        ->S.parseOrThrow(EntityHistory.unsafeCheckpointIdSchema),
    )
    let refused =
      outcomeOf(() => "abc"->S.parseOrThrow(EntityHistory.unsafeCheckpointIdSchema))->Result.isError
    t.expect((readBack, refused)).toEqual((ids, true))
  })
})

// ---------------------------------------------------------------------------
// Tui.shouldUse, exhaustive: the display is drawn exactly when the config
// asks for it and nothing suppresses it.
// ---------------------------------------------------------------------------
describe("Tui.shouldUse", () => {
  it("draws exactly when the config asks and nothing suppresses it", t => {
    let config = TestConfig.default
    let observed = []
    let expected = []
    [None, Some(false), Some(true)]->Array.forEach(
      suppressed =>
        [false, true]->Array.forEach(
          tui => {
            let config = {...config, env: {...config.env, tui}}
            observed->Array.push(Tui.shouldUse(~suppressed?, ~config))->ignore
            expected->Array.push(tui && suppressed !== Some(true))->ignore
          },
        ),
    )
    t.expect(observed).toEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// Main, the `indexer` value user code registers through:
//
// M1  every key `Object.keys(indexer)` lists answers, and has a descriptor
//     exactly when it is listed; an unknown name throws, listing the keys;
//     inspecting the value doesn't throw;
// M2  `indexer.chains` holds one enumerable entry per chain, keyed by its id's
//     digits (JavaScript enumerates them in numeric order, `chainIds` in config
//     order), a
//     non-enumerable alias by name that is the same object, and each
//     contract's config addresses before an indexer runs;
// M3  onEvent and contractRegister hand the registry the contract, event and
//     options they were given, and no options when none were given;
// M4  onInstruction hands the user's handler the event as `instruction`, with
//     the same context;
// M5  once registration finished, every method refuses, naming the method the
//     user called.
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

describe("Main", () => {
  let config = TestConfig.fromUserApi(`
name: main-invariants
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: Pool
    events:
      - event: Swap(uint256 amount)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
      - name: Pool
        address:
          - "0x3333333333333333333333333333333333333333"
          - "0x4444444444444444444444444444444444444444"
  - id: 31337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 12
    end_block: 99
    contracts:
      - name: ERC20
        address: "0x2222222222222222222222222222222222222222"
  - id: 137
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 5
    contracts:
      - name: ERC20
`)
  Config.Testing.prime(config)
  Main.setGlobalIndexer(None)
  let indexer: unknown = Main.getGlobalIndexer()
  let evmKeys = [
    "name",
    "description",
    "chainIds",
    "chains",
    "onEvent",
    "contractRegister",
    "onBlock",
    "onTransaction",
    "onRollback",
    "~internalAndWillBeRemovedSoon_onRollbackCommit",
  ]
  // Each name: whether it is listed, has a descriptor, and answers.
  let probe: (
    unknown,
    array<string>,
  ) => array<(string, bool, bool, bool)> = %raw(`(indexer, names) => {
    const keys = Object.keys(indexer);
    return names.map((name) => {
      let answers = true;
      try { indexer[name]; } catch { answers = false; }
      return [name, keys.includes(name), Object.getOwnPropertyDescriptor(indexer, name) !== undefined, answers];
    });
  }`)
  let allNames =
    evmKeys->Array.concat(["onInstruction", "onSlot", "onEffect", "toJSON", "then", "constructor"])

  it("answers every listed key, and describes exactly the listed ones", t => {
    let keys: unknown => array<string> = %raw(`(indexer) => Object.keys(indexer)`)
    let inspected: unknown => bool = %raw(`(indexer) => {
      try { require("node:util").inspect(indexer); return true; } catch { return false; }
    }`)
    let unknownMessage = outcomeOf(
      () => indexer->(Utils.magic: unknown => dict<unknown>)->Dict.getUnsafe("onEffect"),
    )
    let rows = probe(indexer, allNames)
    t.expect((
      keys(indexer),
      rows->Array.every(
        ((_, listed, described, answers)) => listed === described && (!listed || answers),
      ),
      unknownMessage,
      inspected(indexer),
    )).toEqual((
      evmKeys,
      true,
      Error(
        `Field \`onEffect\` does not exist on \`indexer\`. Available fields: ${evmKeys->Array.join(
            ", ",
          )}.`,
      ),
      true,
    ))
  })

  // counterexample: `indexer.onInstruction` and `indexer.onSlot` answer on an
  // EVM indexer though `Object.keys` doesn't list them (Main.res:315-317), so
  // the "typos surface via the unknown-prop throw" claim (Main.res:262) fails
  // for them: `onSlot` registers a block handler and `onInstruction` an
  // EVM handler whose `event` arrives as `instruction`. Reachable from
  // untyped JavaScript handlers only; the TypeScript types reject both.
  it_skip("answers exactly the keys it lists", t => {
    let rows = probe(indexer, allNames)
    t.expect(rows->Array.filter(((_, listed, _, answers)) => listed !== answers)).toEqual([])
  })

  // counterexample: reading `toString` or `toJSON` throws, so `String(indexer)`,
  // a template string holding it and `JSON.stringify(indexer)` throw rather
  // than stay "well-behaved" (Main.res:376-379 only covers symbol keys).
  // Reachable: user code that logs or stringifies the indexer value; the
  // runtime's own logger catches the JSON failure (Logger.res:204-209).
  it_skip("turns into a string and into JSON without throwing", t => {
    let stringifies: unknown => (bool, bool) = %raw(`(indexer) => {
      const ok = (f) => { try { f(); return true; } catch { return false; } };
      return [ok(() => String(indexer)), ok(() => JSON.stringify(indexer))];
    }`)
    t.expect(stringifies(indexer)).toEqual((true, true))
  })

  it("lists each chain once by id, in order, with its alias, contracts and config values", t => {
    Main.setGlobalIndexer(None)
    let (chains, chainIds) = Main.buildChainsObject(~config)
    let observe: (unknown, array<ChainId.t>) => unknown = %raw(`(chains, chainIds) => ({
      keys: Object.keys(chains).sort(),
      chainIds,
      chains: chainIds.map((id) => {
        const chain = chains[String(id)];
        return {
          id: chain.id,
          name: chain.name,
          alias: chain.name === String(id) ? "none" : chains[chain.name] === chain && !Object.prototype.propertyIsEnumerable.call(chains, chain.name),
          startBlock: chain.startBlock,
          endBlock: chain.endBlock,
          isRealtime: chain.isRealtime,
          contracts: Object.keys(chain).filter((key) => !["id", "name", "startBlock", "endBlock", "isRealtime"].includes(key))
            .map((key) => [key, chain[key].name, chain[key].addresses]),
        };
      }),
    })`)
    let configChains = config.chainMap->ChainMap.values
    let expected = {
      "keys": configChains
      ->Array.map(chain => chain.id->ChainId.toString)
      ->Array.toSorted(String.compare),
      "chainIds": configChains->Array.map(chain => chain.id),
      "chains": configChains->Array.map(
        chain =>
          {
            "id": chain.id,
            "name": chain.name,
            "alias": chain.name === chain.id->ChainId.toString
              ? "none"->(Utils.magic: string => unknown)
              : true->(Utils.magic: bool => unknown),
            "startBlock": chain->Config.startBlockOrZero,
            "endBlock": chain.endBlock,
            "isRealtime": false,
            "contracts": chain.contracts->Array.map(
              contract => (contract.name, contract.name, contract.addresses),
            ),
          },
      ),
    }
    t.expect((
      observe(chains->(Utils.magic: {..} => unknown), chainIds)->show->JSON.parseOrThrow,
      configChains->Array.length,
    )).toEqual((expected->show->JSON.parseOrThrow, 3))
  })

  let methodOf: (
    unknown,
    string,
  ) => (unknown, unknown) => unit = %raw(`(indexer, name) => indexer[name]`)

  Async.it("hands the registry exactly the options it was given", async t => {
    let observed = []
    let expected = []
    let fields = {"block": ["hash"]}->(Utils.magic: {"block": array<string>} => unknown)
    let where = %raw(`() => true`)
    let cases = []
    [0, 1]->Array.forEach(
      methodIndex =>
        [None, Some(false), Some(true)]->Array.forEach(
          wildcard =>
            [false, true]->Array.forEach(
              hasWhere =>
                [false, true]->Array.forEach(
                  hasFields =>
                    cases->Array.push((methodIndex, wildcard, hasWhere, hasFields))->ignore,
                ),
            ),
        ),
    )
    let call: unknown => unknown = %raw(`(calls) => {
      const call = calls[0];
      return call === undefined ? "no call" : {
        contractName: call.contractName, eventName: call.eventName,
        isContractRegister: call.isContractRegister, isWildcard: call.isWildcard,
        fields: "fields" in call && call.fields !== undefined ? call.fields : "none",
        where: call.whereByChain === undefined ? "none" : call.whereByChain.length,
      };
    }`)
    for index in 0 to cases->Array.length - 1 {
      let (methodIndex, wildcard, hasWhere, hasFields) = cases->Array.getUnsafe(index)
      let methodName = ["onEvent", "contractRegister"]->Array.getUnsafe(methodIndex)
      let identity = Dict.fromArray([
        ("contract", "ERC20"->(Utils.magic: string => unknown)),
        ("event", "Transfer"->(Utils.magic: string => unknown)),
      ])
      wildcard->Option.forEach(
        w => identity->Dict.set("wildcard", w->(Utils.magic: bool => unknown)),
      )
      if hasWhere {
        identity->Dict.set("where", where)
      }
      if hasFields {
        identity->Dict.set("fields", fields)
      }
      let fake = FakeRegistry.make(~config, ~slots=[Nullable.make(0)])
      await fake.registration->HandlerRegister.useRegistration(
        async () =>
          (indexer->methodOf(methodName))(
            identity->(Utils.magic: dict<unknown> => unknown),
            %raw(`async () => {}`),
          ),
      )
      observed->Array.push(show(call(fake.calls->(Utils.magic: array<unknown> => unknown))))->ignore
      expected
      ->Array.push(
        show({
          "contractName": "ERC20",
          "eventName": "Transfer",
          "isContractRegister": methodIndex === 1,
          "isWildcard": wildcard === Some(true),
          "fields": hasFields ? fields : "none"->(Utils.magic: string => unknown),
          "where": hasWhere
            ? 3->(Utils.magic: int => unknown)
            : "none"->(Utils.magic: string => unknown),
        }),
      )
      ->ignore
    }
    t.expect(observed).toEqual(expected)
  })

  Async.it("hands an instruction handler the event as its instruction", async t => {
    let fake = FakeRegistry.make(~config, ~slots=[Nullable.make(0)])
    let received = ref(%raw(`undefined`))
    let userHandler = args => {
      received := args
      Promise.resolve()
    }
    await fake.registration->HandlerRegister.useRegistration(
      async () =>
        (indexer->methodOf("onInstruction"))(
          {"program": "ERC20", "instruction": "Transfer"}->(
            Utils.magic: {"program": string, "instruction": string} => unknown
          ),
          userHandler->(Utils.magic: (unknown => promise<unit>) => unknown),
        ),
    )
    let firstCallback: HandlerRegister.registration => {
      "event": string,
      "context": string,
    } => promise<unit> = %raw(`(registration) => registration.callbacks[0]`)
    let kept = fake.registration->firstCallback
    await kept({"event": "the event", "context": "the context"})
    t.expect(show(received.contents)).toEqual(
      show({"instruction": "the event", "context": "the context"}),
    )
  })

  let refusalsAfterFinish = async methods => {
    let fake = FakeRegistry.make(~config, ~slots=[])
    let finished: HandlerRegister.registration => HandlerRegister.registration = %raw(`(registration) => ({ ...registration, finished: true })`)
    await finished(fake.registration)->HandlerRegister.useRegistration(async () =>
      methods->Array.map(
        methodName =>
          switch (indexer->methodOf(methodName))(%raw(`{}`), %raw(`async () => {}`)) {
          | () => "answered"
          | exception exn =>
            exn->messageOf->String.includes(`\`indexer.${methodName}\``)
              ? "names it"
              : exn->messageOf
          },
      )
    )
  }

  Async.it("refuses every method once registration finished, naming it", async t => {
    let methods = [
      "onEvent",
      "contractRegister",
      "onInstruction",
      "onBlock",
      "onTransaction",
      "onRollback",
      "~internalAndWillBeRemovedSoon_onRollbackCommit",
    ]
    t.expect(await refusalsAfterFinish(methods)).toEqual(methods->Array.map(_ => "names it"))
  })

  // counterexample: `indexer.onSlot` is `onBlock` under another name
  // (Main.res:316), so after registration finished it refuses with "Cannot
  // call `indexer.onBlock`", a method an SVM indexer doesn't have. Reachable:
  // an SVM handler calling `indexer.onSlot` inside a handler, after start.
  Async.it_skip("names onSlot when refusing it", async t => {
    t.expect(await refusalsAfterFinish(["onSlot"])).toEqual(["names it"])
  })
})
