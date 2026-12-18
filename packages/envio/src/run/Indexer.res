// The indexer as Rust makes it: Rust connects the storage, makes it fit the
// config and resumes where each chain starts; `Runtime.start` runs it from
// there. JavaScript hosts the rest.

type t = Core.indexer

@send
external inMemoryNative: (
  Core.indexerCtor,
  Core.runConfig,
  array<Runtime.chainProgress>,
  StorageClient.addresses,
) => t = "inMemory"

// Where each chain starts, or where it stood for a supervisor. Empty for an
// indexer that runs no chain.
@send external chains: t => array<Runtime.chainProgress> = "chains"

// The port the indexer serves on: None for one that doesn't serve.
@get external httpPort: t => Nullable.t<int> = "httpPort"

@send
external storedEffectCaches: t => array<StorageClient.storedEffectCache> = "storedEffectCaches"

// Every effect any run registered, the deliveries the chains still have to
// send per effect and chain, and the pending ones called from onRollback.
@send external resumedEffects: t => StorageClient.resumedEffects = "resumedEffects"

// Every address of the contract on the chain, as the chain shows addresses:
// from the stored rows before the start, from the address store after it.
@send
external contractAddresses: (t, ChainId.t, string) => array<Address.t> = "contractAddresses"

// The test indexer's: its entities stay in JavaScript's memory, and its chains
// start where the run's block range puts them, from `addresses`.
let inMemory = (~config: Config.t, ~chains, ~addresses) =>
  Core.getAddon().indexer->inMemoryNative(config.native, chains, addresses)

// The test indexer's: the addresses its committed batches registered since
// the last call.
@send external takeCommittedAddresses: t => array<AddressRows.row> = "takeCommittedAddresses"

// Where each chain's checkpoint sequence stands in the storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(indexer->chains->Array.map(chain => (chain.id, chain.checkpointId)))
