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

// Where each chain starts. Empty for an indexer that runs no chain.
@send external chains: t => array<Runtime.chainProgress> = "chains"

// --- The JavaScript threads its handlers run on (`cli/src/indexer/handler_threads.rs`). ---

// How many threads run the handlers, and what each one's heap may take.
type handlerThreadPlan = {threadCount: int, heapBytes: float}

// Decides it from the memory in bytes the process may use, and deals the
// threads the chains.
@send external planHandlerThreads: (t, float) => handlerThreadPlan = "planHandlerThreads"
// Gives every chain back to the main thread.
@send external useMainThreadOnly: t => unit = "useMainThreadOnly"
// How many changes this thread may keep in memory before it drops those
// written.
@send external inMemoryObjectsTarget: t => float = "inMemoryObjectsTarget"
// The chains whose handlers run on this thread at the start.
@send external handlerThreadChains: t => array<Runtime.chainProgress> = "handlerThreadChains"

// Lets another thread of the process open the run by the id this returns,
// until `stopSharing`.
@send external share: (t, Core.runConfig, Logger.native) => int = "share"
@send external stopSharing: t => unit = "stopSharing"

type sharedRun
@send external openSharedRun: (Core.addon, int, ~threadIndex: int) => sharedRun = "openSharedRun"
@send external sharedIndexer: sharedRun => t = "indexer"
@send external sharedConfig: sharedRun => Core.runConfig = "config"
@send external sharedLogger: sharedRun => Logger.native = "logger"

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

// Where the checkpoint sequence of each chain of this thread stands in the
// storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(
    indexer->handlerThreadChains->Array.map(chain => (chain.id, chain.checkpointId)),
  )
