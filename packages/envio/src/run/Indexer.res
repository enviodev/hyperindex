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
  string,
  options,
  array<Runtime.sourcesConfig>,
  array<Runtime.chainSource>,
  array<ChainId.t>,
  Logger.native,
  array<string>,
  Clock.native,
) => promise<t> = "make"

@send
external inMemoryNative: (
  Core.indexerCtor,
  string,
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

// The deliveries the chains still have to send, per effect name.
@send
external pendingDeliveries: t => array<StorageClient.pendingDeliveriesOfEffect> =
  "pendingDeliveries"

// Every address of the contract on the chain, as the chain shows addresses:
// from the stored rows before the start, from the address store after it.
@send
external contractAddresses: (t, ChainId.t, string) => array<Address.t> = "contractAddresses"

// What reads the head of a `latest` chain: the config of the sources Rust
// makes, which it makes only when it resolves that head, and the sources
// JavaScript makes. No registrations exist yet, and none are needed to ask a
// backend how far it has got.
let latestStartBlockSources = (config: Config.t, ~clock) => {
  let sourcesConfigs = []
  let hostSources = []
  let hostSourceChainIds = []
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig =>
    switch chainConfig.startBlock {
    | Block(_) => ()
    | Latest =>
      // Only the height is read, never an address-filtered range.
      chainConfig
      ->Runtime.sourcesConfigOf(~maxAddressesPerRequest=1)
      ->Option.forEach(sourcesConfig => sourcesConfigs->Array.push(sourcesConfig)->ignore)
      let addressStore = AddressStore.make(~ecosystem=chainConfig.ecosystem, ~contracts=[])
      chainConfig
      // With no block handler, nothing counts from the chain's start block.
      ->Runtime.hostSourcesOf(~chainStartBlock=0, ~addressStore=() => addressStore)
      ->Runtime.chainSourcesOf(~clock)
      ->Array.forEach(source => {
        hostSources->Array.push(source)->ignore
        hostSourceChainIds->Array.push(chainConfig.id)->ignore
      })
    }
  )
  (sourcesConfigs, hostSources, hostSourceChainIds)
}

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
) => {
  let clock = sourceTiming.clock->Option.getOr(Clock.real)
  let (sourcesConfigs, hostSources, hostSourceChainIds) = config->latestStartBlockSources(~clock)

  await Core.getAddon().indexer->makeNative(
    storage,
    config.publicJson->JSON.stringify,
    {
      purpose,
      reset,
      isDevelopmentMode,
      ?headRetry,
      cacheDir: cacheDir->NodeJs.Path.toString,
      sourceTiming: sourceTiming->Runtime.nativeTimingOf,
      ?serve,
    },
    sourcesConfigs,
    hostSources,
    hostSourceChainIds,
    logger.output.native,
    logger.boundFieldsJson,
    clock.native(),
  )
}

// The test indexer's: its entities stay in JavaScript's memory, and its chains
// start where the run's block range puts them, from `addresses`.
let inMemory = (~config: Config.t, ~chains, ~addresses) =>
  Core.getAddon().indexer->inMemoryNative(config.publicJson->JSON.stringify, chains, addresses)

// Where each chain's checkpoint sequence stands in the storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(indexer->chains->Array.map(chain => (chain.id, chain.checkpointId)))
