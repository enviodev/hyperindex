// What only tests do to an indexer, through the addon's `testing` exports: a
// run makes its own indexer, releases realtime and reports to its supervisor
// in Rust.

// Where a test points a storage instead of where the environment says.
type storageOverrides = {
  pgSchema?: string,
  maxConnections?: int,
  port?: int,
  postgresAlone?: bool,
}

type purpose =
  | @as("Index") Index
  // A split run's supervisor, which indexes none of the chains.
  | @as("Supervise") Supervise
  // `envio local db-migrate up/setup`.
  | @as("Migrate") Migrate

// How long a `latest` start block waits on a chain that won't answer.
type headRetry =
  // The indexer. A chain it can't reach is the operator's to fix, and the
  // process staying up is what gives them the chance to.
  | @as("UntilItAnswers") UntilItAnswers
  // One attempt per source, then it reports what each of them said. The
  // default for a migration, which nobody watches recover.
  | @as("Once") Once

// Serves metrics, health and the dev console over HTTP once the indexer is
// set up.
type serve = {
  // Overrides the port the environment names. 0 binds any free port, which
  // `httpPort` then reads.
  port?: int,
  // Holds the process open while it serves, as a listening Node server does:
  // off for a test's indexer.
  keepProcessAlive: bool,
  // Draws the run's progress display from when it starts, if the environment
  // asks for one: off for a test's indexer.
  drawsProgress: bool,
}

type options = {
  purpose: purpose,
  // Where a test points the storage instead of where the environment says.
  storage?: storageOverrides,
  reset: bool,
  headRetry?: headRetry,
  cacheDir: string,
  sourceTiming?: Runtime.nativeTiming,
  serve?: serve,
}

@send
external makeNative: (
  Core.testingAddon,
  Core.runConfig,
  options,
  array<Core.scriptedSource>,
  Logger.native,
  array<string>,
  Clock.native,
) => promise<Indexer.t> = "makeIndexer"

// The indexer of the config's chains, kept in the stores the environment names.
let make = async (
  ~storage: option<storageOverrides>=?,
  ~config: Config.t,
  ~purpose,
  ~reset,
  ~logger: Logger.t,
  ~cacheDir=Storage.defaultCacheDir(),
  ~headRetry=?,
  ~sourceTiming: Runtime.timing={},
  ~serve=?,
  // A test's sources: they read the head of the `latest` chain they serve
  // instead of config.yaml's.
  ~scriptedSources: array<Core.scriptedSource>=[],
) => {
  let clock = sourceTiming.clock->Option.getOr(Clock.real)

  await Core.getAddon().testing->makeNative(
    config.native,
    {
      purpose,
      ?storage,
      reset,
      ?headRetry,
      cacheDir: cacheDir->NodeJs.Path.toString,
      sourceTiming: sourceTiming->Runtime.nativeTimingOf,
      ?serve,
    },
    scriptedSources,
    logger.output.native,
    logger.boundFieldsJson,
    clock.native(),
  )
}

@send
external openNative: (
  Core.testingAddon,
  Null.t<Core.runConfig>,
  storageOverrides,
  Logger.native,
  array<string>,
) => StorageClient.t = "openIndexer"

// The indexer of the entities `config` declares, kept in the stores the
// environment names, made only for its storage. Without a config it keeps no
// entities, in Postgres alone. The addon logs through `logger` itself, with the
// fields bound to it.
let makeClient = (
  ~logger: Logger.t,
  ~config: option<Config.t>=?,
  ~overrides: storageOverrides={},
) =>
  Core.getAddon().testing->openNative(
    config->Option.map(config => config.native)->Null.fromOption,
    overrides,
    logger.output.native,
    logger.boundFieldsJson,
  )

// The supervisor's go-ahead: every chain of the run reached the head.
@send external releaseRealtimeNative: (Core.testingAddon, Indexer.t) => unit = "releaseRealtime"
let releaseRealtime = indexer => Core.getAddon().testing->releaseRealtimeNative(indexer)

@send external flushChainMetaNative: (Core.testingAddon, Indexer.t) => unit = "flushChainMeta"
// Writes the chain metadata the throttle holds back, as a drained stop would.
let flushChainMeta = indexer => Core.getAddon().testing->flushChainMetaNative(indexer)

// A storage call the engine makes: its writes, the rollback's reads and the
// index build. Told once before the call runs (`#start`) and once after it
// (`#end`, with the call's `error` if it failed), with what the call carries
// beside: `checkpointIds`, `changes` and the rest of a write's, `chainIds` of
// the index build's, as fields of the same object.
type storageCall = {operation: string, phase: [#start | #end], error: Null.t<string>}

// The field a call carries beside the three above.
let storageCallDetail: (storageCall, string) => option<JSON.t> = (call, name) =>
  call->(Utils.magic: storageCall => dict<JSON.t>)->Dict.get(name)

@send
external interceptStorageNative: (
  Core.testingAddon,
  Indexer.t,
  storageCall => promise<unit>,
) => unit = "interceptStorage"

// A call waits for the promise `hook` returns, and one whose `#start` the
// promise rejects fails with its message. Set before the run starts.
let interceptStorage = (indexer, hook) =>
  Core.getAddon().testing->interceptStorageNative(indexer, hook)

// What JavaScript reports alongside Rust's own readings.
type hostReport = {counters: HostCounters.t, runtime: NodeRuntime.sample}

@send
external metricsSnapshotNative: (Core.testingAddon, Indexer.t, hostReport) => string =
  "metricsSnapshot"

// What a split run's worker would hand its supervisor, opaque to both.
let metricsSnapshot = (state: HostState.t) =>
  Core.getAddon().testing->metricsSnapshotNative(
    state->HostState.runtime,
    {counters: state->HostState.hostCounters, runtime: NodeRuntime.sample()},
  )
