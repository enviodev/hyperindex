// The indexer as Rust makes it: `make` connects the storage, makes it fit the
// config and resumes where each chain starts; `Runtime.start` runs it from
// there. JavaScript hosts the rest.

type t = Core.indexer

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
}

type options = {
  purpose: purpose,
  reset: bool,
  // Names `envio dev` rather than `envio start` in what a refusal prints.
  isDevelopmentMode: bool,
  headRetry?: headRetry,
  cacheDir: string,
  sourceTiming?: Runtime.nativeTiming,
  serve?: serve,
}

@send
external makeNative: (
  Core.indexerCtor,
  StorageClient.options,
  Core.projectConfig,
  options,
  array<Core.scriptedSource>,
  Logger.native,
  array<string>,
  Clock.native,
) => promise<t> = "make"

@send
external inMemoryNative: (
  Core.indexerCtor,
  Core.projectConfig,
  array<Runtime.chainProgress>,
  StorageClient.addresses,
) => t = "inMemory"

// Where each chain starts, or where it stood for a supervisor. Empty for an
// indexer that runs no chain.
@send external chains: t => array<Runtime.chainProgress> = "chains"

// The port the indexer serves on: None for one that doesn't serve.
@get external httpPort: t => Nullable.t<int> = "httpPort"

// What JavaScript reports alongside Rust's own readings.
type hostReport = {counters: HostCounters.t, runtime: NodeRuntime.sample}

// What a split run's worker reports to its supervisor, as an opaque string.
@send external metricsSnapshot: (t, hostReport) => string = "metricsSnapshot"

// Keeps a worker's latest `metricsSnapshot`, which the supervisor's server and
// display then read. The worker id labels the worker's runtime samples.
@send external addWorkerSnapshot: (t, string, string) => unit = "addWorkerSnapshot"

// Whether every chain has reached its head or end block.
@send external hasArrivedAtHead: t => bool = "hasArrivedAtHead"

@send
external storedEffectCaches: t => array<StorageClient.storedEffectCache> = "storedEffectCaches"

// Every effect any run registered, the deliveries the chains still have to
// send per effect and chain, and the pending ones called from onRollback.
@send external resumedEffects: t => StorageClient.resumedEffects = "resumedEffects"

// Every address of the contract on the chain, as the chain shows addresses:
// from the stored rows before the start, from the address store after it.
@send
external contractAddresses: (t, ChainId.t, string) => array<Address.t> = "contractAddresses"

// The indexer of the config's chains, kept in the stores `storage` names.
let make = async (
  ~storage: StorageClient.options,
  ~config: Config.t,
  ~purpose,
  ~reset,
  ~isDevelopmentMode,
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

  await Core.getAddon().indexer->makeNative(
    storage,
    config.native,
    {
      purpose,
      reset,
      isDevelopmentMode,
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

// The test indexer's: its entities stay in JavaScript's memory, and its chains
// start where the run's block range puts them, from `addresses`.
let inMemory = (~config: Config.t, ~chains, ~addresses) =>
  Core.getAddon().indexer->inMemoryNative(config.native, chains, addresses)

// Where each chain's checkpoint sequence stands in the storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(indexer->chains->Array.map(chain => (chain.id, chain.checkpointId)))
