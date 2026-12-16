// Resolution order:
//   1. Production: require("envio-{os}-{arch}") - platform-specific npm package
//   2. Dev build:  find repo -> cargo build --lib -> load from target/debug/

// NAPI encodes Rust `Option<T>` as `null | T` (never `undefined`), so the
// tighter `Null.t` captures the exact boundary shape.
type jsSourceCtor
type chainSourceCtor
type indexerCtor
// JavaScript's one handle on Rust: the storage, the start and the running
// loops. `Indexer` binds how it is made, `StorageClient` its storage calls and
// `Runtime` the running loops.
type indexer
type clockCtor
type chainBufferCtor
type pageCtor
type addressStoreCtor
type loggerCtor
// Test-only: a local HyperSync server, bound by MockHyperSyncServer in envio-tests.
type mockHyperSyncServerCtor
// Test-only: the ledger behind envio-tests' MockSource.
type mockSourceCtor
// Test-only: the virtual clock a scenario's source layer runs on.
type virtualClockCtor
// The project's config as Rust decoded it: `Config` reads it, and it makes the
// indexer.
type runConfig
type runConfigCtor
// The handler registration calls, recorded as data (`cli/src/indexer/registration.rs`).
type registry
type registryCtor
// The registrations of a set of chains, numbered as indexing runs them.
type compiledRegistrations

// What the command decided rather than the project's files.
type commandFields = {
  // The chains an `envio start --chain` process drives.
  isolatedChains?: array<ChainId.t>,
  isDev?: bool,
  // The operator's `-d` / `--config` flags, repeated in every command the
  // runtime prints for them to run next.
  projectFlags?: string,
}

type fromUserApiOptions = {
  schema?: string,
  env?: dict<string>,
  files?: dict<string>,
  command?: commandFields,
}

// Where a test's ClickHouse is: `TestClickHouse` in Rust.
type testClickHouse = {
  host: string,
  username: string,
  password: string,
  database: string,
}

// What a test sets that a user has no say over: `TestOverrides` in Rust.
type testOverrides = {
  indexingMaxBufferSize?: int,
  inMemoryObjectsTarget?: int,
  maxPartitionSize?: int,
  clientFilterAddressThreshold?: int,
  reorgThresholdReadyTolerance?: int,
  holdRealtime?: bool,
}

// Where a test's Hasura is: `TestHasura` in Rust.
type testHasura = {
  enabled: bool,
  graphqlEndpoint: string,
  role: string,
  secret: string,
  responseLimit?: int,
  aggregateEntities: array<string>,
}

// What only tests call: `#[napi(namespace = "testing")]` in Rust.
type testingAddon = {
  // What tests read of the settings the environment gives a run.
  environment: unit => JSON.t,
  runConfigFromUserApi: (string, fromUserApiOptions) => runConfig,
  runConfigWithCommand: (runConfig, commandFields) => runConfig,
  runConfigWithClickHouse: (runConfig, option<testClickHouse>) => runConfig,
  runConfigWithHasura: (runConfig, testHasura) => runConfig,
  runConfigWithOverrides: (runConfig, testOverrides) => runConfig,
  indexerTypes: runConfig => string,
  addMockEvent: (compiledRegistrations, ChainId.t, string, bool, bool) => int,
}

// What JavaScript does for a run the CLI starts: `CliHost.t`.
type cliHost

type addon = {
  // Calls the function once as the process ends: on exit, or on a signal
  // nothing else listens for, which the process then ends with.
  finishOnProcessEnd: (unit => unit) => unit,
  @as("RunConfig")
  runConfig: runConfigCtor,
  @as("Registry")
  registry: registryCtor,
  // Settles with null once a command that finishes in Rust is done, and with
  // the exit code once a run has ended.
  runCli: (
    ~args: array<string>,
    ~envioPackageDir: Null.t<string>,
    ~host: cliHost,
  ) => promise<Null.t<int>>,
  loadTs: string => string,
  testing: testingAddon,
  tsCheckHandlerFormat: string => unit,
  tsResolveCandidates: (string, Null.t<string>) => array<string>,
  tsNotFoundCandidates: (string, Null.t<string>, string) => array<string>,
  @as("JsSource")
  jsSource: jsSourceCtor,
  @as("ChainSource")
  chainSource: chainSourceCtor,
  @as("Indexer")
  indexer: indexerCtor,
  @as("Clock")
  clock: clockCtor,
  @as("ChainBuffer")
  chainBuffer: chainBufferCtor,
  @as("Page")
  page: pageCtor,
  @as("AddressStore")
  addressStore: addressStoreCtor,
  @as("Logger")
  logger: loggerCtor,
  @as("MockHyperSyncServer")
  mockHyperSyncServer: mockHyperSyncServerCtor,
  @as("MockSource")
  mockSource: mockSourceCtor,
  @as("VirtualClock")
  virtualClock: virtualClockCtor,
  encodeAddresses: (~ecosystem: string, ~addresses: array<Address.t>) => array<NodeJs.Buffer.t>,
  normalizeEvmAddress: (~address: string, ~shouldChecksum: bool) => Null.t<Address.t>,
  renderAddresses: (
    ~ecosystem: string,
    ~shouldChecksum: bool,
    ~bytes: NodeJs.Buffer.t,
    ~lengths: array<int>,
  ) => array<Address.t>,
  canonicalContractNames: array<string> => array<string>,
  // Ordered transaction-field names exposed for the field-code contract test
  // (the ReScript `transactionFields` arrays must match the Rust ordinals).
  evmTransactionFieldNames: unit => array<string>,
  svmTransactionFieldNames: unit => array<string>,
  // Ordered block-field names for the same contract test (`blockFields` arrays
  // must match the Rust ordinals).
  evmBlockFieldNames: unit => array<string>,
  svmBlockFieldNames: unit => array<string>,
  fuelBlockFieldNames: unit => array<string>,
}

@module("node:module") external createRequire: string => {..} = "createRequire"
@module("node:url") external fileURLToPath: string => string = "fileURLToPath"
@val external importMetaUrl: string = "import.meta.url"
@module("node:path") external pathDirname: string => string = "dirname"
@module("node:fs") external existsSync: string => bool = "existsSync"
@module("node:child_process")
external execSyncRaw: (string, {..}) => string = "execSync"
@val external processPlatform: string = "process.platform"
@val external processArch: string = "process.arch"

// Keeps `node:fs` / `node:child_process` imports alive for the %raw
// loadDevAddon block, which references them as Nodefs / Nodechild_process.
let _keepFs = existsSync
let _keepCp = execSyncRaw

let callRequire: ({..}, string) => addon = %raw(`(req, id) => req(id)`)

let envioPackageDir = pathDirname(pathDirname(fileURLToPath(importMetaUrl)))

// Runs `cargo build` on every invocation (like `cargo run`), unless
// ENVIO_DEV_ADDON already names a built addon.
let loadDevAddon: ({..}, string) => Null.t<addon> = %raw(`function(req, envioDir) {
  var cp = Nodechild_process;
  var path = Nodepath;
  var fs = Nodefs;

  // Vitest test.env points workers at the addon globalSetup already built.
  var preBuilt = process.env.ENVIO_DEV_ADDON;
  if (preBuilt && fs.existsSync(preBuilt)) return req(preBuilt);

  var repoRoot = null;
  var dir = path.resolve(envioDir);
  for (var i = 0; i < 10; i++) {
    dir = path.dirname(dir);
    if (dir === path.dirname(dir)) break;
    if (fs.existsSync(path.join(dir, "packages", "cli", "Cargo.toml"))) {
      repoRoot = dir;
      break;
    }
  }

  if (!repoRoot) {
    var result;
    try {
      result = cp.execSync("pnpm list envio --json", {
        encoding: "utf8", timeout: 10000,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (e) { return null; }

    var parsed;
    try {
      var s = result.trim();
      if (s.startsWith(",")) s = s.slice(1);
      if (s.endsWith(",")) s = s.slice(0, -1);
      parsed = JSON.parse(s);
    } catch (e) { return null; }

    var ver;
    try {
      var pkg = Array.isArray(parsed) ? parsed[0] : parsed;
      ver = (pkg.dependencies || pkg.devDependencies || {}).envio.version;
    } catch (e) { return null; }

    if (!ver || !ver.startsWith("file:")) return null;
    repoRoot = path.resolve(path.resolve(ver.replace("file:", "")), "..", "..");
    if (!fs.existsSync(path.join(repoRoot, "packages", "cli", "Cargo.toml"))) return null;
  }

  var cliDir = path.join(repoRoot, "packages", "cli");
  try {
    cp.execSync("cargo build --lib", { cwd: cliDir, stdio: "inherit" });
  } catch (e) {
    throw new Error("Failed to build envio NAPI addon. Run 'cargo build --lib' in " + cliDir + " manually.");
  }

  var libName = process.platform === "darwin" ? "libenvio.dylib"
    : process.platform === "win32" ? "envio.dll" : "libenvio.so";
  var srcPath = path.join(repoRoot, "target", "debug", libName);
  var nodePath = path.join(repoRoot, "target", "debug", "envio.node");
  if (!fs.existsSync(srcPath)) {
    throw new Error("cargo build succeeded but " + srcPath + " not found.");
  }

  if (!fs.existsSync(nodePath) || fs.statSync(nodePath).mtimeMs < fs.statSync(srcPath).mtimeMs) {
    fs.copyFileSync(srcPath, nodePath);
  }

  // Forked workers inherit this, so only the first process in a run pays for
  // the cargo build (and they don't contend over the cargo lock).
  process.env.ENVIO_DEV_ADDON = nodePath;

  return req(nodePath);
}`)

// Native `throw` so we can re-raise a caught JS error preserving its stack,
// `code`, and any other fields a diagnostic might rely on.
let rethrow: JsExn.t => 'a = %raw(`function(e) { throw e }`)

type packageJson = {version: string}
let requirePackageJson: ({..}, string) => packageJson = %raw(`(req, p) => req(p)`)
let devVersion = "0.0.1-dev"

let isGlibc: unit => bool = %raw(`() => Boolean(process.report?.getReport().header.glibcVersionRuntime)`)

@val external npmUserAgent: option<string> = "process.env.npm_config_user_agent"

let addCommand = () =>
  switch npmUserAgent {
  | Some(ua) if ua->String.startsWith("pnpm/") => "pnpm add"
  | Some(ua) if ua->String.startsWith("yarn/") => "yarn add"
  | Some(ua) if ua->String.startsWith("bun/") => "bun add"
  | _ => "npm install"
  }

// Puts the working directory's .env into the process environment before the
// addon reads it, where user handlers expect it in `process.env` too.
%%raw(`import 'dotenv/config'`)

let loadAddon = () => {
  let req = createRequire(importMetaUrl)

  // npm's `libc` field installs only the matching package on Linux, so the
  // wrong name throws MODULE_NOT_FOUND immediately and the next candidate
  // wins. An empty list means the host isn't a publish target.
  let candidates = switch (processPlatform, processArch) {
  | ("linux", "x64") => [`envio-linux-x64`, `envio-linux-x64-musl`]
  | ("linux", "arm64") => [`envio-linux-arm64`]
  | ("darwin", "x64") => [`envio-darwin-x64`]
  | ("darwin", "arm64") => [`envio-darwin-arm64`]
  | _ => []
  }

  // Only swallow MODULE_NOT_FOUND (the optional package isn't installed on
  // this host). Any other failure - corrupt .node, ABI mismatch, dlopen
  // error - is a real load failure and must surface.
  let rec tryRequire = i =>
    switch candidates[i] {
    | None => None
    | Some(pkg) =>
      try Some(callRequire(req, pkg)) catch {
      | exn =>
        switch exn->JsExn.anyToExnInternal {
        | JsExn(e) if (e->(Utils.magic: JsExn.t => {..}))["code"] === "MODULE_NOT_FOUND" =>
          tryRequire(i + 1)
        | JsExn(e) => rethrow(e)
        | _ => throw(exn)
        }
      }
    }

  switch tryRequire(0) {
  | Some(addon) => addon
  | None =>
    let version = requirePackageJson(req, "../package.json").version
    // Publishing stamps the real version, so only a monorepo checkout (or a
    // `file:` link to one) can have a dev build to fall back to. Skipping it
    // spares published installs a `pnpm list` spawn before the error below.
    let devAddon = if version === devVersion {
      loadDevAddon(req, envioPackageDir)->Null.toOption
    } else {
      None
    }
    switch devAddon {
    | Some(addon) => addon
    | None =>
      let host = `${processPlatform}-${processArch}`
      let msg = switch candidates {
      | []
        if processPlatform === "win32" => `envio doesn't run natively on Windows. Use WSL 2 instead: https://learn.microsoft.com/windows/wsl/install`
      | [] =>
        `envio doesn't support ${host}. Supported: linux-x64 (glibc/musl), linux-arm64, darwin-x64, darwin-arm64.`
      | _ =>
        let pkg = if processPlatform === "linux" && processArch === "x64" && !isGlibc() {
          `envio-linux-x64-musl`
        } else {
          candidates->Array.getUnsafe(0)
        }
        `envio's native binary for ${host} isn't installed (package "${pkg}"). This happens when optional dependencies are skipped (--omit=optional, --no-optional) or the lockfile was generated on another platform.
Reinstall dependencies, or add the package explicitly: ${addCommand()} ${pkg}@${version}`
      }
      JsError.throwWithMessage(msg)
    }
  }
}

let addonRef: ref<option<addon>> = ref(None)

let getAddon = () =>
  switch addonRef.contents {
  | Some(a) => a
  | None => {
      let a = loadAddon()
      addonRef := Some(a)
      a
    }
  }

@send
external loadRunConfigRaw: runConfigCtor => runConfig = "load"

// One chain's `where` of an `onEvent`, `onInstruction` or `contractRegister`
// call, as JavaScript ran it.
type chainWhere = {
  chainId: ChainId.t,
  // `chain.<Contract>.addresses` replaced by `{"$addressesOf": "<Contract>"}`.
  value: unknown,
  // The `_gte` of its `block` filter.
  startBlock?: int,
  readsAddresses: bool,
}

// Where user code made a registration call. Rust compares the files of a call
// envio's loader made with those of one a module something else imported made,
// to tell a file a test imported and envio evaluated again.
type callSite = {
  // The user files on the call's stack, innermost first, relative to the
  // working directory.
  files: array<string>,
  loadedByEnvio: bool,
}

type onEventCall = {
  contractName: string,
  eventName: string,
  isContractRegister: bool,
  isWildcard: bool,
  fields?: unknown,
  whereByChain?: array<chainWhere>,
  callSite: callSite,
}

type chainBlockRange = {
  chainId: ChainId.t,
  chainStartBlock: int,
  startBlock?: int,
  endBlock?: int,
  interval: int,
}

type onBlockCall = {
  name: string,
  fields?: unknown,
  ranges: array<chainBlockRange>,
  callSite: callSite,
}

type chainTransactionWhere = {chainId: ChainId.t, value: unknown}

type onTransactionCall = {
  name: string,
  fields?: unknown,
  whereByChain: array<chainTransactionWhere>,
  callSite: callSite,
}

// The fields a registration reads when it names its own.
type compiledFields = {
  blockFields: array<string>,
  transactionFields: array<string>,
  instructionFields: array<string>,
  accountActivityFields: array<string>,
  logFields: array<string>,
  blockMask: float,
  transactionMask: float,
}

type compiledEvent = {
  index: int,
  contractName: string,
  eventName: string,
  handlerSlot?: int,
  contractRegisterSlot?: int,
  isWildcard: bool,
  filterByAddresses: bool,
  dependsOnAddresses: bool,
  startBlock?: int,
  fields?: compiledFields,
  // EVM only.
  topicFilters?: array<Internal.topicFilter>,
}

type compiledBlock = {
  index: int,
  name: string,
  slot: int,
  startBlock?: int,
  endBlock?: int,
  interval: int,
  blockFieldMask?: float,
}

type compiledTransaction = {
  index: int,
  name: string,
  slot: int,
  filter: Internal.transactionFilter,
  transactionFieldMask: float,
  blockFieldMask: float,
}

type compiledChain = {
  events: array<compiledEvent>,
  blocks: array<compiledBlock>,
  transactions: array<compiledTransaction>,
}

@send external makeRegistryRaw: (registryCtor, runConfig) => registry = "of"
let makeRegistry = config => getAddon().registry->makeRegistryRaw(config)
// The slot a call's callback is kept by, or nothing for a call a test's copy of
// its file already made.
@send external registryOnEvent: (registry, onEventCall) => Nullable.t<int> = "onEvent"
@send external registryOnBlock: (registry, onBlockCall) => Nullable.t<int> = "onBlock"
@send
external registryOnTransaction: (registry, onTransactionCall) => Nullable.t<int> = "onTransaction"
@send external registryOnRollback: (registry, callSite) => bool = "onRollback"
@send
external compileRegistrations: (registry, array<ChainId.t>) => compiledRegistrations = "compile"
@send external compiledChain: (compiledRegistrations, ChainId.t) => compiledChain = "chain"
@get
external skippedEventsMessage: compiledRegistrations => Null.t<string> = "skippedEventsMessage"

let loadRunConfig = () => getAddon().runConfig->loadRunConfigRaw

// What only tests call.
module Testing = {
  // Config entry point without cwd, config file, schema file or .env lookup:
  // the options' `env` feeds the YAML's interpolation, and runtime settings
  // still come from the process environment. A supplied schema is
  // authoritative; omitted or blank schema text means an empty schema.
  let runConfigFromUserApi = (yaml, options) =>
    getAddon().testing.runConfigFromUserApi(yaml, options)

  // The same config, loaded again under `command`, as a worker started with
  // those flags loads it.
  let runConfigWithCommand = (config, command) =>
    getAddon().testing.runConfigWithCommand(config, command)

  type clickHouse = testClickHouse
  type hasura = testHasura

  // The same config reaching the ClickHouse a test made, or none.
  let runConfigWithClickHouse = (config, clickHouse) =>
    getAddon().testing.runConfigWithClickHouse(config, clickHouse)

  // The same config reaching the Hasura a test made.
  let runConfigWithHasura = (config, hasura) =>
    getAddon().testing.runConfigWithHasura(config, hasura)

  type overrides = testOverrides

  // The same config with what a test sets that a user has no say over.
  let runConfigWithOverrides = (config, overrides) =>
    getAddon().testing.runConfigWithOverrides(config, overrides)

  // What tests read of the settings the environment gives a run.
  let environment = () => getAddon().testing.environment()

  // The `.envio/types.d.ts` codegen writes for the config.
  let indexerTypes = config => getAddon().testing.indexerTypes(config)

  // Adds the registration envio-tests' MockSource delivers its items through
  // and returns its index.
  let addMockEvent = (registrations, ~chainId, ~contractName, ~isWildcard, ~registers) =>
    getAddon().testing.addMockEvent(registrations, chainId, contractName, isWildcard, registers)
}

let runCli = (args, ~host) => {
  let addon = getAddon()
  addon.runCli(~args, ~envioPackageDir=Null.make(envioPackageDir), ~host)
}
