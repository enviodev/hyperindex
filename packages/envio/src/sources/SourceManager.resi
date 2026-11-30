type t

type sourceRole = Primary | Secondary

let getSourceRole: (
  ~sourceFor: Source.sourceFor,
  ~isRealtime: bool,
  ~hasRealtime: bool,
) => option<sourceRole>

// Every field defaults to the production value. Only tests set them, to reach
// a stall, a recovery or a retry schedule without waiting out the real window.
type timing = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  getHeightRetryInterval?: (~retry: int) => int,
  heightPollTimeout?: int,
  // Every timer the manager and its height feeds arm, and every time they
  // read. A test passes one that only moves when the test advances it.
  clock?: Clock.t,
}

let make: (~sources: array<Source.t>, ~logger: Logger.t, ~isRealtime: bool, ~timing: timing=?) => t

let getActiveSource: t => Source.t
let capacity: (t, ~isRealtime: bool) => int

let setOnRateLimitOver: (t, unit => unit) => unit

type requestStatSample = {
  sourceName: string,
  chainId: ChainId.t,
  method: string,
  count: int,
  seconds: float,
  responseBlocks: option<int>,
  emptyResponseCount: int,
}

let getRequestStatSamples: t => array<requestStatSample>

type sourceHeightSample = {
  sourceName: string,
  chainId: ChainId.t,
  height: int,
}

let getSourceHeightSamples: t => array<sourceHeightSample>

type heightStreamSample = {
  sourceName: string,
  chainId: ChainId.t,
  stream: HeightFeed.streamSample,
}

let getHeightStreamSamples: t => array<heightStreamSample>

let idleSeconds: t => float
let waitingForNewBlockSeconds: t => float
let queryingSeconds: t => float

let onReorg: t => unit

let dispatch: (
  t,
  ~knownHeight: int,
  ~executeQuery: IndexingPlan.fetchRequest => promise<unit>,
  ~waitForNewBlock: (~knownHeight: int) => promise<int>,
  ~onNewBlock: (~knownHeight: int) => unit,
  ~work: IndexingPlan.chainFetchWork,
  ~stateId: int,
) => promise<unit>

let waitForNewBlock: (
  t,
  ~knownHeight: int,
  ~isRealtime: bool,
  ~reducedPolling: bool,
) => promise<int>

let executeQuery: (
  t,
  ~request: IndexingPlan.fetchRequest,
  ~chainBuffer: BufferPage.buffer,
  ~knownHeight: int,
  ~isRealtime: bool,
  ~reorgableFrom: option<int>,
  ~epoch: int,
  ~toBlock: option<int>,
) => promise<option<Source.blockRangeFetchResponse>>

let abandonQueriesBefore: (t, ~epoch: int) => unit

let stop: t => unit

let makeGetHeightRetryInterval: (
  ~initialRetryInterval: int,
  ~backoffMultiplicative: int,
  ~maxRetryInterval: int,
) => (~retry: int) => int

let getBlockHashes: (t, ~blockNumbers: array<int>, ~isRealtime: bool) => promise<BufferPage.t>

// Total time the indexer spent waiting on rate limits, including any
// currently-in-progress window measured against Date.now() at call time.
let getRateLimitTimeMs: t => float

// Milliseconds remaining until the longest active rate-limit window resets,
// or None if not currently waiting (or the window has already elapsed).
let getRateLimitResetInMs: t => option<float>
