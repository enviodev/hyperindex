// Runs a chain's queries in Rust. A source written in JavaScript is asked
// through the messages `takeMessages` hands a pump, which answers each by id.
type t

@tag("kind")
type outcome =
  | @as("Fetched")
  Fetched({
      page: BufferPage.t,
      latestFetchedBlockNumber: int,
      knownHeight: int,
      reportedHeight?: int,
      seconds: float,
      source: int,
    })
  | @as("Hashes") Hashes({page: BufferPage.t})
  | @as("Stale") Stale
  | @as("NoSources") NoSources({message: string})
  | @as("Threw") Threw({message: string})

@tag("kind")
type message =
  | @as("ItemsWork")
  ItemsWork({
      id: int,
      query: int,
      source: int,
      toBlock?: int,
      retry: int,
      reorgableFrom?: int,
      knownHeight: int,
    })
  | @as("HashesWork") HashesWork({id: int, query: int, source: int, blockNumbers: array<int>})
  | @as("Stats") Stats({source: int, requestStats: array<Source.requestStat>})
  | @as("Held") Held({source: int})
  | @as("Disabled") Disabled({source: int})
  | @as("Reorg") Reorg({source: int})
  | @as("RateLimitOver") RateLimitOver({rateLimitedMs: float})
  | @as("Done") Done({query: int, outcome: outcome})

@send
external makeRaw: (
  Core.queryDriverCtor,
  SourcePool.t,
  Logger.native,
  array<string>,
  int,
  Nullable.t<Clock.virtualHandle>,
) => t = "make"
let make = (~pool, ~logger: Logger.t, ~sourceCount, ~clock: Clock.t) =>
  Core.getAddon().queryDriver->makeRaw(
    pool,
    logger.output.native,
    logger.boundFieldsJson,
    sourceCount,
    clock.virtualHandle->Nullable.fromOption,
  )

@send external useNativeSource: (t, int, Source.native) => unit = "useNativeSource"
@send external javascriptSourceReadsHashes: (t, int) => unit = "javascriptSourceReadsHashes"
@send external abandonQueriesBefore: (t, int) => unit = "abandonQueriesBefore"
@send
external startQuery: (
  t,
  IndexingPlan.fetchRequest,
  BufferPage.buffer,
  int,
  Nullable.t<int>,
  int,
  bool,
  Nullable.t<int>,
  int,
) => unit = "startQuery"
@send external startBlockHashes: (t, array<int>, bool, int) => unit = "startBlockHashes"
@send external waitForWork: t => promise<unit> = "waitForWork"
@send external drive: t => unit = "drive"
@send external isIdle: t => bool = "isIdle"
@send external drainMessages: t => array<message> = "drainMessages"
@send external close: t => unit = "close"
@send
external answerItems: (
  t,
  int,
  BufferPage.t,
  int,
  Nullable.t<int>,
  Nullable.t<int>,
  array<Source.requestStat>,
) => unit = "answerItems"
@send
external answerHashes: (t, int, BufferPage.t, array<Source.requestStat>) => unit = "answerHashes"
@send
external answerFailure: (t, int, bool, Source.failure, array<Source.requestStat>) => unit =
  "answerFailure"
@send external answerThrew: (t, int, string) => unit = "answerThrew"
@get external rateLimitedMs: t => float = "rateLimitedMs"
@get external rateLimitResetsInMs: t => Nullable.t<float> = "rateLimitResetsInMs"
