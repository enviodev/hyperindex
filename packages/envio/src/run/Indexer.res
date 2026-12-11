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

type options = {
  purpose: purpose,
  reset: bool,
  // Names `envio dev` rather than `envio start` in what a refusal prints.
  isDevelopmentMode: bool,
  headRetry?: headRetry,
  cacheDir: string,
  sourceTiming?: Runtime.nativeTiming,
}

@send
external makeNative: (
  Core.indexerCtor,
  StorageClient.options,
  Core.projectConfig,
  options,
  array<ChainId.t>,
  array<Runtime.chainSource>,
  array<ChainId.t>,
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

@send
external storedEffectCaches: t => array<StorageClient.storedEffectCache> = "storedEffectCaches"

// Every address of the contract on the chain, as the chain shows addresses:
// from the stored rows before the start, from the address store after it.
@send
external contractAddresses: (t, ChainId.t, string) => array<Address.t> = "contractAddresses"

// The sources JavaScript makes that read the head of a `latest` chain. Rust
// reads the others from config.yaml's. No registrations exist yet, and none
// are needed to ask a backend how far it has got.
let latestStartBlockHostSources = (config: Config.t, ~clock) => {
  let hostSources = []
  let hostSourceChainIds = []
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig =>
    switch chainConfig.startBlock {
    | Block(_) => ()
    | Latest =>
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
  (hostSources, hostSourceChainIds)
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
) => {
  let clock = sourceTiming.clock->Option.getOr(Clock.real)
  let (hostSources, hostSourceChainIds) = config->latestStartBlockHostSources(~clock)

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
    },
    config->Runtime.hostSourcedChainIds,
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
  Core.getAddon().indexer->inMemoryNative(config.native, chains, addresses)

// Where each chain's checkpoint sequence stands in the storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(indexer->chains->Array.map(chain => (chain.id, chain.checkpointId)))
