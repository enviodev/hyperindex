// The indexer as Rust makes it: `prepare` reads the config, makes the storage
// fit it and reads back where each chain starts; `Runtime.start` runs it from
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

type chain = {
  progress: StorageClient.resumedChain,
  // Empty for a supervisor, which reads no addresses.
  addressRows: AddressRows.seedRows,
}

type state = {
  chains: array<chain>,
  effectCaches: array<StorageClient.storedEffectCache>,
}

// Null after a migration, which starts nothing.
@send
external prepareNative: (
  t,
  options,
  array<Runtime.sourcesConfig>,
  array<Runtime.chainSource>,
  array<ChainId.t>,
  Logger.native,
  array<string>,
  Clock.native,
) => promise<Null.t<state>> = "prepare"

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

let make = async (
  ~client: StorageClient.t,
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
  let (sourcesConfigs, hostSources, hostSourceChainIds) = config->latestStartBlockSources(~clock)

  await client->prepareNative(
    {
      purpose,
      reset,
      isDevelopmentMode,
      ?headRetry,
      cacheDir: cacheDir->NodeJs.Path.toString,
      sourceTiming: sourceTiming->Runtime.nativeTimingOf,
    },
    sourcesConfigs,
    hostSources,
    hostSourceChainIds,
    logger.output.native,
    logger.boundFieldsJson,
    clock.native(),
  )
}

// What a process indexing the config's chains starts from.
let initialStateOf = (state: state, ~config: Config.t): Persistence.initialState => {
  contractMapping: config.contractMapping,
  cache: state.effectCaches->Storage.effectCacheRecordsOf,
  chains: state.chains->Array.map(({progress, addressRows}) =>
    progress->Storage.chainProgressOf->Persistence.withAddressRows(addressRows)
  ),
  checkpointFrontier: Frontier.fromEntries(
    state.chains->Array.map(({progress}) => (
      progress.id->ChainId.normalizeOrThrow,
      progress.checkpointId,
    )),
  ),
}

let stateOrThrow = state =>
  switch state->Null.toOption {
  | Some(state) => state
  | None =>
    JsError.throwWithMessage(
      "The indexer started without a state to run from. This is a bug in envio.",
    )
  }

// What a process about to index the config's chains starts from.
let startingStateForIndexing = async (
  ~client,
  ~config,
  ~reset,
  ~isDevelopmentMode,
  ~logger,
  ~cacheDir=?,
  ~headRetry=?,
  ~sourceTiming=?,
) =>
  (
    await make(
      ~client,
      ~config,
      ~purpose=Index,
      ~reset,
      ~isDevelopmentMode,
      ~logger,
      ~cacheDir?,
      ~headRetry?,
      ~sourceTiming?,
    )
  )
  ->stateOrThrow
  ->initialStateOf(~config)

// Where every chain of a split run stands. Each worker resumes its own.
let chainProgressForSupervising = async (~client, ~config: Config.t, ~reset, ~logger) =>
  (
    (
      await make(
        ~client,
        ~config,
        ~purpose=Supervise,
        ~reset,
        ~isDevelopmentMode=config.isDev,
        ~logger,
      )
    )->stateOrThrow
  ).chains->Array.map(chain => chain.progress->Storage.chainProgressOf)
