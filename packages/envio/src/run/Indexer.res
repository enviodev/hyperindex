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

// Lets the run use several threads, within the memory in bytes the process may
// use, and returns how many bytes of heap each may take. Called before the
// first one starts.
@send
external allowHandlerThreads: (t, float, ~nodeFlags: array<string>) => float = "allowHandlerThreads"
// How many threads to have before the run starts, which asks for more itself.
// Read once the first one has loaded the handlers.
@send external handlerThreadsAtStart: t => int = "handlerThreadsAtStart"
// Says that another thread can't run handlers.
@send
external refuseHandlerThread: (t, ~reason: string, ~logger: Logger.native) => unit =
  "refuseHandlerThread"
// Whether the run goes on on another thread when a handler throws on this one.
// Otherwise it stops.
@send external canReplaceHandlerThread: t => bool = "canReplaceHandlerThread"
// Why a thread is gone: the run goes on without it, it took all memory, or its
// own code ended it.
type threadEnd = GivenUp | OutOfMemory | Exited

// Says that a thread is gone, and returns why.
@send
external handlerThreadExited: (t, ~threadIndex: int, ~wasReady: bool) => threadEnd =
  "handlerThreadExited"
// How many changes this thread may keep in memory before it drops those
// written.
@send external inMemoryObjectsTarget: t => float = "inMemoryObjectsTarget"

// Lets a handler thread open the run, once, by the id this returns.
@send external share: (t, Core.runConfig, Logger.native, ~threadIndex: int) => int = "share"

type sharedRun
@send external openSharedRun: (Core.addon, int) => sharedRun = "openSharedRun"
@send external sharedIndexer: sharedRun => t = "indexer"
@send external sharedConfig: sharedRun => Core.runConfig = "config"
@send external sharedLogger: sharedRun => Logger.native = "logger"

// The port the indexer serves on: None for one that doesn't serve.
@get external httpPort: t => Nullable.t<int> = "httpPort"

@send
external storedEffectCaches: t => array<StorageClient.storedEffectCache> = "storedEffectCaches"

// Every effect any run registered, the deliveries this thread still has to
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

// Where the checkpoint sequence of each chain stands in the
// storage.
let committedFrontier = (indexer: t) =>
  Frontier.fromEntries(indexer->chains->Array.map(chain => (chain.id, chain.checkpointId)))
