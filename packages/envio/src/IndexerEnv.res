// The environment as Rust read and validated it (`config_parsing/indexer_env.rs`). The
// runtime takes it as config and never reads the environment itself.

// Puts the working directory's .env into the process environment, where Rust
// reads it and where user handlers expect it in `process.env`.
%%raw(`import 'dotenv/config'`)

type logger = {
  strategy: string,
  file: string,
  // Unset means the entry point's own default: info for a run, silent for a
  // test indexer.
  level?: Logger.level,
  fileLevel: Logger.level,
}

// What JavaScript reads of the database settings: Rust connects with the rest.
type db = {
  port: int,
  // The budget for the whole run, not for one process: a run that splits
  // across workers divides it among them.
  maxConnections: int,
}

type throttle = {
  chainMetadataIntervalMillis: int,
  pruneStaleDataIntervalMillis: int,
}

type t = {
  // The whole-indexer fetch buffer pool, independent of chain count. A buffered
  // item takes about 360 bytes of process memory.
  indexingMaxBufferSize: int,
  maxPartitionSize: int,
  clientFilterAddressThreshold: int,
  // Uncommitted entity/effect changes plus unwritten batch items the store
  // holds before processing waits for the write cycle to catch up.
  inMemoryObjectsTarget: int,
  // Whether this process draws the progress display: `ENVIO_TUI` first, then
  // whether anything is watching.
  tui: bool,
  envioApiToken?: string,
  logger: logger,
  db: db,
  throttle: throttle,
}

// What the config was loaded with.
let ofConfig = (native: Core.projectConfig): t =>
  native->Core.configEnvJson->(Utils.magic: JSON.t => t)

// What only tests call.
module Testing = {
  // The environment as it is now, with no config loaded.
  let read = (): t =>
    Core.getAddon().testing.indexerEnv()->JSON.parseOrThrow->(Utils.magic: JSON.t => t)
}
