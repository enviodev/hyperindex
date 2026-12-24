// A test's source: the indexer asks it what it would ask HyperSync or an RPC
// node, and the test answers with the items it scripts. The Rust source behind
// it (`cli/src/sources/testing/scripted_source.rs`) routes those items to the
// chain's registrations as a real source would, and the Rust ledger
// (`scripted_source_ledger.rs`) records every call and decides what a test's
// expectations match.

// A promise the code under test awaits, held closed until the test opens it.
// Wrap a storage method in `gate.wait()` to stall it and observe the indexer
// while it is blocked, instead of guessing with `Utils.delay`.
module Gate = {
  type t = {
    // How many times the gate was entered, whether or not it was open.
    entered: ref<int>,
    wait: unit => promise<unit>,
    release: unit => unit,
  }

  let make = () => {
    let waiting = []
    let isOpen = ref(false)
    let entered = ref(0)
    {
      entered,
      wait: () => {
        entered := entered.contents + 1
        if isOpen.contents {
          Promise.resolve()
        } else {
          Promise.make((resolve, _reject) => waiting->Array.push(() => resolve())->ignore)
        }
      },
      release: () => {
        isOpen := true
        waiting->Array.forEach(resolve => resolve())
        waiting->Utils.Array.clearInPlace
      },
    }
  }
}

// EVM block hashes are the fixed 32-byte reorg comparison key, and the store
// rejects anything narrower. Widen the short markers fixtures use, both on the
// way into a mocked response and in assertions that compare against
// `ChainBuffer.getBlockHash` output (e.g. persisted reorg checkpoints).
// A simulated value as a JSON-RPC node spells it: quantities in hex, the one
// decimal field as a number, and nothing for a value the test left empty. A
// block's nonce is 8 bytes of data rather than a quantity, so it keeps its
// leading zeros.
let toRpcValue = (value: unknown, ~key, ~isBlock): option<JSON.t> =>
  switch typeof(value) {
  | #bigint if isBlock && key === "nonce" =>
    Some(
      JSON.String(
        "0x" ++
        value
        ->(Utils.magic: unknown => bigint)
        ->BigInt.toString(~radix=16)
        ->String.padStart(16, "0"),
      ),
    )
  | #bigint =>
    Some(JSON.String("0x" ++ value->(Utils.magic: unknown => bigint)->BigInt.toString(~radix=16)))
  | #number if key === "l1FeeScalar" => Some(value->(Utils.magic: unknown => JSON.t))
  | #number =>
    Some(JSON.String("0x" ++ value->(Utils.magic: unknown => int)->Int.toString(~radix=16)))
  | #string if value === %raw(`""`) => None
  | #string | #object if value !== %raw(`null`) => Some(value->(Utils.magic: unknown => JSON.t))
  | _ => None
  }

// The hash a simulated transaction given none takes: its block number, then
// its index, each in 16 bytes.
let defaultTransactionHash = (~blockNumber, ~transactionIndex) =>
  `0x${blockNumber->Int.toString(~radix=16)->String.padStart(32, "0")}${transactionIndex
    ->Int.toString(~radix=16)
    ->String.padStart(32, "0")}`

let toRpcObject = (fields: dict<unknown>, ~isBlock) => {
  let object = Dict.make()
  fields->Dict.forEachWithKey((value, key) =>
    switch value->toRpcValue(~key, ~isBlock) {
    | Some(value) => object->Dict.set(key, value)
    | None => ()
    }
  )
  object
}

// A simulated transaction as a JSON-RPC node spells it, at its place in the
// block. A row is keyed and decoded with its hash, so one left out is made from
// that place, and a mined transaction succeeded unless the test says it reverted.
let transactionRow = (fields: dict<unknown>, ~blockNumber, ~transactionIndex) => {
  let row = fields->toRpcObject(~isBlock=false)
  row->Dict.set("blockNumber", JSON.String("0x" ++ blockNumber->Int.toString(~radix=16)))
  row->Dict.set("transactionIndex", JSON.String("0x" ++ transactionIndex->Int.toString(~radix=16)))
  if !(row->Dict.has("hash")) {
    row->Dict.set("hash", JSON.String(defaultTransactionHash(~blockNumber, ~transactionIndex)))
  }
  if !(row->Dict.has("status")) {
    row->Dict.set("status", JSON.String("0x1"))
  }
  row
}

let evmBlockHash = hex =>
  "0x" ++ hex->String.slice(~start=2, ~end=hex->String.length)->String.padStart(64, "0")

type scriptedHandler = Internal.handlerArgs => promise<unit>
type scriptedContractRegister = Internal.contractRegisterArgs => promise<unit>
type scriptedCallbacks = {
  handler?: scriptedHandler,
  preloadHandler?: scriptedHandler,
  contractRegister?: scriptedContractRegister,
}
// Fetched items wait in the Rust event store as plain data, which can't hold a
// function, so an item carries its callbacks' id and the callbacks stay here.
let callbacksById: dict<scriptedCallbacks> = Dict.make()
let nextCallbacksId = ref(0)
let registerCallbacks = (callbacks: scriptedCallbacks) => {
  let id = nextCallbacksId.contents
  nextCallbacksId := id + 1
  callbacksById->Utils.Dict.setByInt(id, callbacks)
  id
}
type scriptedEventPayload = {__scriptedCallbacksId?: int}
let callbacksOf = (event: scriptedEventPayload) =>
  switch event.__scriptedCallbacksId {
  | Some(id) => callbacksById->Utils.Dict.dangerouslyGetByIntNonOption(id)
  | None => None
  }

// Scripted items choose their callback at response time, after the chain has
// already been made. Install one stable registration up front, whose callbacks
// dispatch through callback metadata carried only by the test payload.
let scriptedHandler: Internal.handler = args => {
  let callbacks = args.event->(Utils.magic: Internal.event => scriptedEventPayload)->callbacksOf
  if args.context.isPreload {
    switch callbacks {
    | Some({preloadHandler: handler}) => handler(args)
    | _ => Promise.resolve()
    }
  } else {
    switch callbacks {
    | Some({handler}) => handler(args)
    | _ => Promise.resolve()
    }
  }
}
let scriptedContractRegister: Internal.contractRegister = args => {
  switch args.event->(Utils.magic: Internal.event => scriptedEventPayload)->callbacksOf {
  | Some({contractRegister}) => contractRegister(args)
  | _ => Promise.resolve()
  }
}

// The event an item that names none is delivered as. config.yaml declares no
// such event: the install appends it to its contract's events in the chain's
// config, where items find it by position.
let scriptedEventName = "ScriptedEvent"
let scriptedEventConfig = (~contractName) => {
  let eventConfig: Internal.evmEventConfig = {
    contractName,
    name: scriptedEventName,
    paramsRawEventSchema: EventConfigBuilder.buildParamsSchema([]),
    sighash: Some("0x" ++ "0"->String.repeat(64)),
    topicCount: 1,
    paramsMetadata: [],
  }
  (eventConfig :> Internal.eventConfig)
}

// `isWildcard` decides whether the chain's scripted registration depends on
// addresses, and so whether its partition is an address partition or a wildcard
// one: the two take different paths through a rollback.
type registrationState = {
  // The contract the chain's items that name no event are delivered through,
  // once installed.
  scriptedContract: ref<option<string>>,
  isWildcard: bool,
  scriptedEventContract: option<string>,
}

type method = [
  | #getBlockHashes
  | #getHeightOrThrow
  | #getItemsOrThrow
  | #createHeightSubscription
]

type itemMock = {
  blockNumber: int,
  logIndex: int,
  handler?: scriptedHandler,
  // Run in the handler's place while its batch preloads; the handler itself
  // only runs once preloading is done.
  preloadHandler?: scriptedHandler,
  contractRegister?: scriptedContractRegister,
  // "Contract.Event": the item runs the handler and contract register the
  // scenario's own handlers registered for it, with `params` as its params,
  // instead of `handler` and `contractRegister`.
  event?: string,
  params?: dict<unknown>,
  // The emitting contract's address handlers see. Defaults to the zero address.
  srcAddress?: string,
  // Laid over the number, timestamp and hash every item's block carries.
  blockFields?: dict<unknown>,
  transactionFields?: dict<unknown>,
}

// Unboxed so a failed `toEqual` prints `100` or `"unbounded"`, not a tagged object.
@unboxed type toBlock = Bounded(int) | @as("unbounded") Unbounded

type startupHeight = Height(int) | HeightFailure(string)

// What a test can tell one pending item query from another by.
type pendingItemsQuery = {
  partitionId: string,
  fromBlock: int,
  toBlock: toBlock,
  retryCount: int,
}

// An event registration a query fetches for.
type queryEvent = {contractName: string, eventName: string, dependsOnAddresses: bool}

// What a query fetches for, by name.
type selection = {
  events: array<queryEvent>,
  // Only the block handlers that select block fields: one reading just the
  // number is generated locally and never reaches a source.
  blockHandlers: array<string>,
  transactionHandlers: array<string>,
  // Contracts fetched address-free though their registrations depend on
  // addresses: their items pass the chain's address store instead of the
  // query's addresses.
  clientFilteredContracts?: array<string>,
}

// Non-enumerable on the query, so a whole-value `toEqual` snapshot of the
// pending queries doesn't have to spell them out.
@get external addresses: pendingItemsQuery => array<Address.t> = "addresses"
@get external reorgableFrom: pendingItemsQuery => option<int> = "reorgableFrom"
@get external selection: pendingItemsQuery => selection = "selection"

// A block the chain has, for the block handlers of the query's selection that
// run on it. Its number, timestamp and hash are those of `itemMock`'s block.
type blockMock = {
  blockNumber: int,
  blockFields?: dict<unknown>,
}

// A transaction the chain has, holding the fields given, for the transaction
// handlers of the query's selection whose filter matches it. Its hash and a
// succeeded status are filled in when not given.
type transactionMock = {
  blockNumber: int,
  transactionIndex: int,
  fields: dict<unknown>,
}

// A block as reorg detection compares it: its number and the hash a source
// reported for it. A short hash (`"0x200"`) is widened to 32 bytes.
type blockData = {
  blockHash: string,
  blockNumber: int,
  blockTimestamp?: int,
}

// Only what a real source could choose to return. The hashes come from the
// source's own chain, which `reorg` rewrites.
type itemsResponse = {
  items: array<itemMock>,
  blocks?: array<blockMock>,
  transactions?: array<transactionMock>,
  // Defaults to the query's toBlock, or its fromBlock when unbounded.
  latestFetchedBlockNumber?: int,
  knownHeight?: int,
  requestStats?: array<Source.requestStat>,
}

type uncheckedResponse = {
  ...itemsResponse,
  // In place of the hash the source's chain has at the block.
  latestFetchedBlockHash?: string,
}
let toUnchecked = (
  {
    items,
    ?blocks,
    ?transactions,
    ?latestFetchedBlockNumber,
    ?knownHeight,
    ?requestStats,
  }: itemsResponse,
): uncheckedResponse => {
  items,
  ?blocks,
  ?transactions,
  ?latestFetchedBlockNumber,
  ?knownHeight,
  ?requestStats,
}

type reply =
  | Respond(itemsResponse)
  // For a response that depends on the query it matched, e.g. items at its fromBlock.
  | RespondWith(pendingItemsQuery => itemsResponse)
  // A reply no source on one chain gives: past the query's toBlock, with items
  // outside the range it reports, or contradicting its own hashes. Only for
  // testing the indexer's defence against one; `Respond` refuses it.
  | RespondUnchecked(uncheckedResponse)
  // A failure the source reports, as a real source does.
  | Fail(Source.failure)
  // The same, after the requests the failed call made.
  | FailAfterRequests({failure: Source.failure, requestStats: array<Source.requestStat>})
  // An exception escaping the source, which only a bug in it would raise.
  | Throw(exn)
  | LeavePending

type expectedItemsQuery = {
  partitionId?: string,
  fromBlock?: int,
  toBlock?: toBlock,
  retryCount?: int,
  coversBlock?: int,
  // An address the query fetches for, in any letter case: queries carry the
  // lowercase spelling, so a checksummed one would otherwise never match.
  address?: string,
  where?: pendingItemsQuery => bool,
  reply: reply,
}

// A lookup of every block from `fromBlock` to `toBlock`, both included.
type expectedBlockHashLookup = {fromBlock: int, toBlock: int}

type pendingItemsQueryControl = {
  respond: itemsResponse => unit,
  respondUnchecked: uncheckedResponse => unit,
  fail: (Source.failure, ~requestStats: array<Source.requestStat>) => unit,
  throw: exn => unit,
}
@get external control: pendingItemsQuery => pendingItemsQueryControl = "__control"

// Calls as a run makes them, for a test of the source's own matching outside
// a run. A reply to one builds nothing and reaches no indexer.
type arrivals = {
  height: unit => unit,
  itemsQuery: (~partitionId: string) => unit,
  blockHashLookup: array<int> => unit,
}

type t = {
  // A fresh Rust source for one run, on `clock`.
  native: (~clock: Clock.t) => Core.scriptedSource,
  arrive: arrivals,
  // Helpers only: what the install reads to register the chain's scripted
  // event.
  registrationState: registrationState,
  // Use array of bool instead of array of unit,
  // for better logging during debugging
  getHeightOrThrowCalls: array<bool>,
  // Answers every height call in flight, or, with none in flight, the next one
  // to arrive. A chain has one head, so unlike an item query there is nothing to
  // choose between here.
  resolveGetHeightOrThrow: int => unit,
  // Answers a single height request instead of every one at once, for tests
  // where which of two in-flight calls answers is the point. The index counts
  // every call the source has taken, in the order it took them (including calls
  // a standing height answered on the spot), and answering one that has already
  // settled does nothing. An index for a call the source never took throws.
  resolveGetHeightOrThrowAt: (~index: int, int) => unit,
  rejectGetHeightOrThrow: 'exn. 'exn => unit,
  // Waits for exactly `count` height calls past the ones the last expectation
  // accounted for, so a test names the polls a step causes without counting
  // from the first. On virtual time, once a test accounts for this source's
  // height calls this way, one no expectation accounts for fails the scenario.
  // Answering them is still up to the resolvers above.
  expectNewHeightCalls: (int, ~within: float=?) => promise<unit>,
  // Waits for at least `count` new height calls and accounts for all of them.
  // For a step whose number of polls rides on the clock's jitter, or on how
  // many cadences a step spans, such as polling a stream found behind.
  expectNewHeightCallsAtLeast: int => promise<unit>,
  // Helpers only: waits for the next height call without accounting for the
  // test's height calls, for a step such as answering the first height. The
  // lint refuses it in test files, where `expectNewHeightCalls` names them.
  waitForHeightCall: unit => promise<unit>,
  // Answer every height call with `height` from now on, one answer covering any
  // number of polls. A restarted indexer learns the head on its own this way,
  // before the test body gets a chance to resolve anything.
  setAutoHeight: int => unit,
  // How many times the source was told to drop orphaned-chain state.
  reorgCallCount: unit => int,
  // The item queries the source has taken and not yet replied to, in arrival
  // order. A query leaves as soon as it is replied to. A rollback doesn't cancel
  // the ones already in flight: they stay next to the re-queries it issues, so
  // pin `fromBlock` to tell a re-query from the query it superseded.
  pendingItemsQueries: array<pendingItemsQuery>,
  // Waits until every entry matches a pending query, then replies to all of
  // them in list order. An entry that replies needs exactly one matching query;
  // `LeavePending` accounts for every remaining query it matches. A pending
  // query no entry accounts for, and no earlier list left pending, fails it.
  // `~within` is how long any expectation waits, 2s by default. A test about
  // the timeout itself shortens it, since a real wait proves nothing more.
  expectItemsQueries: (array<expectedItemsQuery>, ~within: float=?) => promise<unit>,
  // The queries the last `expectItemsQueries` replied to, in entry order, for an
  // assert on what the indexer asked.
  repliedItemsQueries: array<pendingItemsQuery>,
  // Lets the chain fetch up to `blockNumber`: waits for the indexer to settle,
  // answers every query starting at or below `blockNumber` up to its own
  // toBlock, never past `blockNumber`, with the `items` its range covers, and
  // repeats until a settled indexer has no such query left, then fails unless
  // the chain got to `blockNumber`. A query starting past `blockNumber` stays
  // pending. Only inside a scenario, which hands the mock its indexer.
  respondUpTo: (int, ~items: array<itemMock>=?) => promise<unit>,
  // Helpers only: how `respondUpTo` waits for the indexer to settle, and reads
  // the block the settled chain has fetched and processed up to.
  attachIndexer: (
    ~waitUntilIdle: unit => promise<unit>,
    ~progressBlock: unit => promise<option<int>>,
    ~isIndexerMoving: unit => bool,
  ) => unit,
  // Waits for the queries the indexer is sending to settle, those a running
  // contractRegister adds included, then empty-responds every pending query, up
  // to its own toBlock unless `~latestFetchedBlockNumber` says otherwise. Throws
  // with none.
  drainPendingItemsQueries: (~latestFetchedBlockNumber: int=?) => promise<unit>,
  // Replaces the source's chain from `fromBlock` up: every hash it reports
  // from now on, in a page, a lookup or a handler's block, is the new chain's.
  // The indexer hears of it from the next answer, as it would from a real
  // source. `blockHash` is the hash the chain has at a block now.
  reorg: (~fromBlock: int) => unit,
  blockHash: int => string,
  getBlockHashesCalls: array<array<int>>,
  hasPendingBlockHashLookups: unit => bool,
  // Answers every block-hash lookup in flight from the source's chain, and
  // throws when there is none.
  answerBlockHashLookups: unit => unit,
  // Answers every one with `blocks` in place of what the chain has, as a source
  // that lost blocks or contradicts itself does.
  resolveGetBlockHashes: array<blockData> => unit,
  // Answers every block-hash lookup in flight with a failure the source
  // reported, and throws when there is none. `requestStats` are the requests
  // the failed lookup made, reported on the response as a real source does.
  failGetBlockHashes: (Source.failure, ~requestStats: array<Source.requestStat>=?) => unit,
  // Rejects every block-hash lookup in flight with an error thrown, as a source
  // with a bug does, and throws when there is none.
  throwGetBlockHashes: string => unit,
  // Waits for the rollback's block-hash lookup of exactly the blocks given,
  // then answers it from the source's chain. A lookup of other blocks, or more
  // than one pending, fails at once naming what was asked. A rollback looks up
  // every block of the reorg window it read below the reorged one.
  // `beforeReply` runs while the rollback still waits for the answer: the only
  // time to drain the queries from before it, since those it sends after may
  // arrive at once.
  expectBlockHashLookup: (
    expectedBlockHashLookup,
    ~beforeReply: unit => promise<unit>=?,
    ~within: float=?,
  ) => promise<unit>,
  // What the source has been asked and not answered, for a failure report.
  describeState: unit => string,
  // Throws if a height answer given before its call arrived is still waiting
  // for one, naming the call sites, or (on virtual time and in a test that
  // accounts for height calls with `expectNewHeightCalls`) if the source
  // took one no expectation accounted for. Run at the end of a passing
  // scenario.
  validateAnswersClaimed: unit => unit,
  // Voids the queries the indexer has in flight. A restarted indexer re-issues
  // its own, and answering a stopped indexer's leftovers instead is a bug the
  // test can neither see nor mean.
  dropPendingCalls: unit => unit,
  // Height subscription mocking
  heightSubscriptionCalls: array<bool>,
  heightSubscriptionCloseCalls: array<bool>,
  triggerHeightSubscription: int => unit,
  setHeightSubscriptionStatus: Source.heightSubscriptionStatus => unit,
  // The next subscription throws this message instead of subscribing: a bug
  // in the source.
  throwOnNextHeightSubscription: string => unit,
}

// The pending item queries that aren't in `seen`, in arrival order, added to
// `seen` so the next call returns only later ones. Only the test answers a
// query, so none comes and goes between two calls without the test knowing.
let takeNewPendingItemsQueries = (mock: t, ~seen: array<pendingItemsQuery>) => {
  let fresh = mock.pendingItemsQueries->Array.filter(query => !(seen->Array.includes(query)))
  fresh->Array.forEach(query => seen->Array.push(query)->ignore)
  fresh
}

// The Rust ledger (`scripted_source_ledger.rs`) that records every call the source takes
// and decides what a test's expectations match. It answers nothing: each call
// comes back with an id, each answer with the ids to settle, and the promises
// they settle stay here.
module Ledger = {
  type t

  type startupHeight = {height?: int, failure?: string}
  type heightCall = {index: int, height: Nullable.t<int>, failure: Nullable.t<string>}
  type expected = {
    partitionId?: string,
    fromBlock?: int,
    toBlock?: int,
    toBlockUnbounded?: bool,
    retryCount?: int,
    coversBlock?: int,
    address?: string,
    whereIds?: array<int>,
    reply: string,
  }
  type itemsMatch = {
    status: string,
    assignment: array<int>,
    leftPending: array<int>,
    message: Nullable.t<string>,
  }
  type reply = {
    id: int,
    checked: bool,
    isFailure: bool,
    latestFetchedBlockNumber?: int,
    itemBlockNumbers: array<int>,
  }
  type drainReply = {id: int, latestFetchedBlockNumber: Nullable.t<int>}
  type heightCallsCheck = {done: bool, error: Nullable.t<string>}
  type lookupMatch = {status: string, id: Nullable.t<int>, message: Nullable.t<string>}

  @send
  external make: (
    Core.scriptedSourceLedgerCtor,
    int,
    Null.t<string>,
    Null.t<int>,
    array<startupHeight>,
  ) => t = "new"
  @send external takeHeightCall: t => heightCall = "takeHeightCall"
  @send external resolveHeight: (t, int, string) => array<int> = "resolveHeight"
  @send external resolveHeightAt: (t, int) => bool = "resolveHeightAt"
  @send external setAutoHeight: (t, int) => array<int> = "setAutoHeight"
  @send external rejectHeights: t => array<int> = "rejectHeights"
  @send external checkNewHeightCalls: (t, int) => heightCallsCheck = "checkNewHeightCalls"
  @send
  external newHeightCallsTimeoutMessage: (t, int, bool) => string = "newHeightCallsTimeoutMessage"
  @send external checkNewHeightCallsAtLeast: (t, int) => bool = "checkNewHeightCallsAtLeast"
  @send
  external unclaimedHeightCallsMessage: t => Nullable.t<string> = "unclaimedHeightCallsMessage"
  @send external unclaimedAnswersMessage: t => Nullable.t<string> = "unclaimedAnswersMessage"
  @send
  external takeItemsQuery: (t, string, int, Null.t<int>, int, array<string>, int) => int =
    "takeItemsQuery"
  @send external settleItemsQuery: (t, int) => unit = "settleItemsQuery"
  @send external entryCandidates: (t, array<expected>) => array<array<int>> = "entryCandidates"
  @send external matchItemsQueries: (t, array<expected>) => itemsMatch = "matchItemsQueries"
  @send external keepPending: (t, array<int>) => unit = "keepPending"
  @send external checkReplies: (t, array<reply>) => Nullable.t<string> = "checkReplies"
  @send
  external drainItemsQueries: (t, Null.t<int>) => array<drainReply> = "drainItemsQueries"
  @send external takeBlockHashLookup: (t, array<int>) => int = "takeBlockHashLookup"
  @send
  external settleAllBlockHashLookups: (t, string) => array<int> = "settleAllBlockHashLookups"
  @send external matchBlockHashLookup: (t, array<int>) => lookupMatch = "matchBlockHashLookup"
  @send external reorg: (t, int) => unit = "reorg"
  @send external reorgedFrom: t => array<int> = "reorgedFrom"
  @send external blockHash: (t, int) => string = "blockHash"
  @send external recordReorg: t => unit = "recordReorg"
  @send external reorgCallCount: t => int = "reorgCallCount"
  @send external describeState: t => string = "describeState"
  @send external dropPendingCalls: t => array<int> = "dropPendingCalls"
}

// The Rust source a run fetches from (`scripted_source.rs`): every call it
// takes arrives through the dispatch it was made with, and its answer goes back
// with the call's id.
module Native = {
  // An items query as the test reads it.
  type query = {
    partitionId: string,
    fromBlock: int,
    toBlock: Nullable.t<int>,
    retry: int,
    reorgableFrom: Nullable.t<int>,
    knownHeight: int,
    addresses: array<string>,
    events: array<queryEvent>,
    blockHandlers: array<string>,
    transactionHandlers: array<string>,
    clientFilteredContracts: Nullable.t<array<string>>,
  }

  // Every kind arrives as an object, so `OnReorg` carries a payload ReScript
  // would otherwise spell as a bare string.
  @tag("kind")
  type call =
    | GetHeight({call: int})
    | GetItems({call: int, query: query})
    | GetBlockHashes({call: int, blockNumbers: array<int>})
    | SetStream({enabled: bool})
    | OnReorg({})

  type info = {
    chainId: ChainId.t,
    name: string,
    sourceFor: Source.sourceFor,
    pollingInterval: int,
    poweredByHyperSync: bool,
    canReadBlockHashes: bool,
    canStream: bool,
  }

  // An item as its handler reads it, `payload`, and what the source routes it
  // by.
  type item = {
    blockNumber: int,
    logIndex: int,
    event?: string,
    srcAddress?: string,
    registers: bool,
    transactionIndex?: int,
    payload: dict<unknown>,
  }
  type block = {blockNumber: int, payload: dict<unknown>}
  type reply = {
    items: array<item>,
    blocks: array<block>,
    transactions: array<dict<JSON.t>>,
    latestFetchedBlockNumber: int,
    latestFetchedBlockHash?: string,
    reorgedFrom: array<int>,
  }

  @send
  external make: (
    Core.scriptedSourceCtor,
    info,
    Clock.native,
    call => unit,
  ) => Core.scriptedSource = "make"
  @send
  external answerHeight: (Core.scriptedSource, int, int, array<Source.requestStat>) => unit =
    "answerHeight"
  // Returns the items it routed to no registration of the query.
  @send
  external buildItemsPage: (Core.scriptedSource, int, reply) => array<string> = "buildItemsPage"
  @send
  external answerItems: (
    Core.scriptedSource,
    int,
    int,
    Null.t<int>,
    array<Source.requestStat>,
  ) => unit = "answerItems"
  @send
  external answerBlockHashes: (
    Core.scriptedSource,
    int,
    array<blockData>,
    array<Source.requestStat>,
  ) => unit = "answerBlockHashes"
  @send
  external fail: (Core.scriptedSource, int, Source.failure, array<Source.requestStat>) => unit =
    "fail"
  @send external threw: (Core.scriptedSource, int, string) => unit = "threw"
  @send external pushHeight: (Core.scriptedSource, int) => unit = "pushHeight"
  @send external pushLive: Core.scriptedSource => unit = "pushLive"
  @send external pushDown: (Core.scriptedSource, string, option<string>) => unit = "pushDown"

  // `then` with both handlers: a throw from `onFulfilled` rejects the promise it
  // returns instead of reaching `onRejected`.
  @send
  external thenOrCatch: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"

  let message = exn =>
    switch exn->Utils.exnMessage {
    | Some(message) => message
    | None => "The source threw instead of answering"
    }
}

// What an answered items query reports beside its page, which Rust keeps.
type itemsAnswered = {latestFetchedBlockNumber: int, knownHeight: option<int>}

@val external queueMicrotask: (unit => unit) => unit = "queueMicrotask"

// The ledger's id for a query, kept off the enumerable fields a test compares.
@get external queryId: pendingItemsQuery => int = "__id"

let replyName = (reply: reply) =>
  switch reply {
  | Respond(_) => "Respond"
  | RespondWith(_) => "RespondWith"
  | RespondUnchecked(_) => "RespondUnchecked"
  | Fail(_) => "Fail"
  | FailAfterRequests(_) => "FailAfterRequests"
  | Throw(_) => "Throw"
  | LeavePending => "LeavePending"
  }

let make = (
  methods: array<method>,
  ~chainId=1,
  ~sourceFor=Source.Sync,
  ~pollingInterval=1000,
  ~isWildcard=false,
  // The contract items that name no event are delivered through. Defaults to
  // the chain's first.
  ~scriptedEventContract=?,
  // Pre-configures the standing height answer at construction time, before
  // the mock is handed to the indexer - needed for a call that happens during
  // startup itself (e.g. resolving a `latest` start block), which completes
  // before a test body would ever get a chance to call `setAutoHeight`.
  ~autoHeight=?,
  // Answers for the first height calls, one per call and in order, ahead of
  // `autoHeight`. For calls startup makes before a test body can answer them,
  // where a source has to fail first.
  ~startupHeights: array<startupHeight>=[],
  // What failures call this mock, for a chain with several: the way the test
  // reaches it.
  ~label=?,
  // Hears what the source is asked and told, for the virtual clock's timeline.
  ~note: string => unit=_ => (),
  // Called with every answer, so the ones given together arrive together.
  ~holdIndexerThisTurn: unit => unit=() => (),
  ~virtualTime=false,
) => {
  let implement = (method: method, fn) => {
    if methods->Array.includes(method) {
      fn
    } else {
      (() => JsError.throwWithMessage(`source.${(method :> string)} not implemented`))->Obj.magic
    }
  }

  let ledger = Core.getAddon().testing.scriptedSourceLedger->Ledger.make(
    chainId,
    label->Null.fromOption,
    autoHeight->Null.fromOption,
    startupHeights->Array.map((answer): Ledger.startupHeight =>
      switch answer {
      | Height(height) => {height: height}
      | HeightFailure(failure) => {failure: failure}
      }
    ),
  )
  let chainId = chainId->ChainId.fromInt
  let getHeightOrThrowCalls = []
  let heightCallers: Map.t<
    int,
    {"resolve": Source.outcome<int> => unit, "reject": exn => unit},
  > = Map.make()
  let settleHeightCalls = (indices, answer) =>
    indices->Array.forEach(index =>
      switch heightCallers->Map.get(index) {
      | Some(caller) =>
        heightCallers->Map.delete(index)->ignore
        answer(caller)
      | None => ()
      }
    )
  let answerHeight = height =>
    caller => caller["resolve"]({Source.result: Ok(height), requestStats: []})
  let getBlockHashesCalls = []
  let blockHashCallers: Map.t<
    int,
    {
      "blockNumbers": array<int>,
      "resolve": Source.outcome<array<blockData>> => unit,
      "reject": JsError.t => unit,
    },
  > = Map.make()
  let settleBlockHashLookups = (ids, settle) =>
    ids->Array.forEach(id =>
      switch blockHashCallers->Map.get(id) {
      | Some(caller) =>
        blockHashCallers->Map.delete(id)->ignore
        settle(caller)
      | None => ()
      }
    )
  let answerFromChain = caller =>
    caller["resolve"]({
      Source.result: Ok(
        caller["blockNumbers"]->Array.map(blockNumber => {
          blockNumber,
          blockHash: ledger->Ledger.blockHash(blockNumber),
          blockTimestamp: blockNumber,
        }),
      ),
      requestStats: [],
    })
  // Height subscription state
  let heightSubscriptionCalls = []
  let heightSubscriptionCloseCalls = []
  let heightSubscriptionCallbacks: array<int => unit> = []
  let heightSubscriptionStatusCallbacks: array<Source.heightSubscriptionStatus => unit> = []
  let heightSubscriptionUnsubscribed = ref(false)
  let heightSubscriptionThrows = ref(None)
  let registrationState = {
    scriptedContract: ref(None),
    isWildcard,
    scriptedEventContract,
  }

  // The ledger's pending queries as the objects a test holds, in the same
  // arrival order, so the same query stays the same object while it's pending.
  let pendingItemsQueries: array<pendingItemsQuery> = []
  // Items a reply carried that the query doesn't fetch, for the failure report.
  let droppedItems: array<string> = []
  let queriesById: Map.t<int, pendingItemsQuery> = Map.make()
  let repliedItemsQueries: array<pendingItemsQuery> = []

  let arrivalListeners: array<unit => unit> = []
  // A chain fans out one query per partition, and each await on the way to the
  // source spreads the fan-out over one more microtask. Listeners are told once
  // `quietMicrotasks` turns pass with nothing new arriving, so they see the
  // fan-out as one wave. Waiting on microtasks rather than a timer keeps I/O
  // from completing in between, which would make what the indexer does next
  // depend on how fast the database answered.
  let quietMicrotasks = 20
  let arrivalGeneration = ref(0)
  let settling = ref(false)
  let isIndexerMoving = ref(() => false)
  let notifyArrival = () => {
    arrivalGeneration := arrivalGeneration.contents + 1
    if !settling.contents {
      settling := true
      let rec settle = (~generation, ~quiet) =>
        queueMicrotask(() =>
          if arrivalGeneration.contents !== generation {
            settle(~generation=arrivalGeneration.contents, ~quiet=0)
          } else if quiet < quietMicrotasks {
            settle(~generation, ~quiet=quiet + 1)
          } else if isIndexerMoving.contents() {
            // The indexer moves on threads of its own, and what it asks for
            // next belongs to this burst.
            let _ = setTimeout(() => settle(~generation=arrivalGeneration.contents, ~quiet=0), 1)
          } else {
            settling := false
            let listeners = arrivalListeners->Array.copy
            arrivalListeners->Utils.Array.clearInPlace
            listeners->Array.forEach(listener => listener())
          }
        )
      settle(~generation=arrivalGeneration.contents, ~quiet=0)
    }
  }
  // Resolves once the indexer's current burst of queries has arrived, without
  // needing one to start it: a query still on its way is waited for.
  let settleArrivals = () =>
    Promise.make((resolve, _reject) => {
      arrivalListeners->Array.push(() => resolve())->ignore
      notifyArrival()
    })
  let nextArrival = (~deadline) =>
    Promise.make((resolve, _reject) => {
      let timer = setTimeout(
        () => resolve(false),
        Math.max(0., deadline -. Date.now())->Float.toInt,
      )
      arrivalListeners
      ->Array.push(() => {
        clearTimeout(timer)
        resolve(true)
      })
      ->ignore
    })
  // A burst still landing would have its first call taken for all of it, and an
  // indexer still moving may have one on its way.
  let awaitSettled = async (~deadline) =>
    if settling.contents || isIndexerMoving.contents() {
      notifyArrival()
      let _ = await nextArrival(~deadline)
    }

  let toLedgerExpected = (entry: expectedItemsQuery): Ledger.expected => {
    partitionId: ?entry.partitionId,
    fromBlock: ?entry.fromBlock,
    toBlock: ?switch entry.toBlock {
    | Some(Bounded(toBlock)) => Some(toBlock)
    | Some(Unbounded) | None => None
    },
    toBlockUnbounded: ?switch entry.toBlock {
    | Some(Unbounded) => Some(true)
    | Some(Bounded(_)) | None => None
    },
    retryCount: ?entry.retryCount,
    coversBlock: ?entry.coversBlock,
    address: ?entry.address,
    reply: entry.reply->replyName,
  }

  // A `where` predicate only JS can run, so the ledger is told the queries it
  // accepted, out of those the entry's other fields already match.
  let toLedgerEntries = (expected: array<expectedItemsQuery>) => {
    let entries = expected->Array.map(toLedgerExpected)
    let candidates = ledger->Ledger.entryCandidates(entries)
    entries->Array.mapWithIndex((entry, index): Ledger.expected =>
      switch (expected->Array.getUnsafe(index)).where {
      | Some(where) => {
          ...entry,
          whereIds: candidates
          ->Array.getUnsafe(index)
          ->Array.filter(id =>
            queriesById->Map.get(id)->Option.mapOr(false, query => where(query))
          ),
        }
      | None => entry
      }
    )
  }

  // The reply as the Rust source takes it: each item as its handler reads it,
  // which the source routes to the chain's registrations.
  let toNativeReply = (response: uncheckedResponse, ~latestFetchedBlockNumber): Native.reply => {
    // The store takes 32-byte hashes, so widen the decimal marker.
    let blockObject = (blockNumber, fields, ~hash) =>
      Dict.fromArray([
        ("number", blockNumber->(Utils.magic: int => unknown)),
        ("timestamp", blockNumber->(Utils.magic: int => unknown)),
        ("hash", hash->(Utils.magic: string => unknown)),
      ])->Dict.assign(fields->Option.getOr(Dict.make()))
    {
      items: response.items->Array.map(item => {
        let (contractName, eventName) = switch item.event {
        | Some(event) =>
          switch event->String.indexOf(".") {
          | -1 => (event, "")
          | dot => (
              event->String.slice(~start=0, ~end=dot),
              event->String.slice(~start=dot + 1, ~end=event->String.length),
            )
          }
        | None => (registrationState.scriptedContract.contents->Option.getOr(""), scriptedEventName)
        }
        let payload = Dict.fromArray([
          ("contractName", contractName->(Utils.magic: string => unknown)),
          ("eventName", eventName->(Utils.magic: string => unknown)),
          (
            "params",
            item.params->Option.getOr(Dict.make())->(Utils.magic: dict<unknown> => unknown),
          ),
          ("chainId", chainId->(Utils.magic: ChainId.t => unknown)),
          (
            "srcAddress",
            item.srcAddress
            ->Option.getOr("0x0000000000000000000000000000000000000000")
            ->(Utils.magic: string => unknown),
          ),
          ("logIndex", item.logIndex->(Utils.magic: int => unknown)),
          (
            "block",
            blockObject(
              item.blockNumber,
              item.blockFields,
              ~hash=ledger->Ledger.blockHash(item.blockNumber),
            )->(Utils.magic: dict<unknown> => unknown),
          ),
        ])
        switch item.transactionFields {
        | Some(fields) =>
          payload->Dict.set("transaction", fields->(Utils.magic: dict<unknown> => unknown))
        | None => ()
        }
        switch (item.handler, item.preloadHandler, item.contractRegister) {
        | (None, None, None) => ()
        | (handler, preloadHandler, contractRegister) =>
          payload->Dict.set(
            "__scriptedCallbacksId",
            registerCallbacks({?handler, ?preloadHandler, ?contractRegister})->(
              Utils.magic: int => unknown
            ),
          )
        }

        (
          {
            blockNumber: item.blockNumber,
            logIndex: item.logIndex,
            event: ?item.event,
            srcAddress: ?item.srcAddress,
            registers: item.contractRegister->Option.isSome,
            transactionIndex: ?(item.transactionFields->Option.isSome ? None : Some(0)),
            payload: Dict.fromArray([
              ("kind", 0->(Utils.magic: int => unknown)),
              ("chainId", chainId->(Utils.magic: ChainId.t => unknown)),
              ("blockNumber", item.blockNumber->(Utils.magic: int => unknown)),
              ("logIndex", item.logIndex->(Utils.magic: int => unknown)),
              ("transactionIndex", 0->(Utils.magic: int => unknown)),
              ("payload", payload->(Utils.magic: dict<unknown> => unknown)),
            ]),
          }: Native.item
        )
      }),
      blocks: response.blocks
      ->Option.getOr([])
      ->Array.map(({blockNumber, ?blockFields}): Native.block => {
        blockNumber,
        payload: Dict.fromArray([
          ("kind", 1->(Utils.magic: int => unknown)),
          ("blockNumber", blockNumber->(Utils.magic: int => unknown)),
          (
            "block",
            blockObject(
              blockNumber,
              blockFields,
              ~hash=evmBlockHash(ledger->Ledger.blockHash(blockNumber)),
            )->(Utils.magic: dict<unknown> => unknown),
          ),
        ]),
      }),
      transactions: response.transactions
      ->Option.getOr([])
      ->Array.map(({blockNumber, transactionIndex, fields}) =>
        fields->transactionRow(~blockNumber, ~transactionIndex)
      ),
      latestFetchedBlockNumber,
      latestFetchedBlockHash: ?response.latestFetchedBlockHash,
      reorgedFrom: ledger->Ledger.reorgedFrom,
    }
  }

  let notAttached = () =>
    JsError.throwWithMessage(
      "respondUpTo needs the indexer to wait for, which only a scenario hands the mock",
    )
  let waitUntilIdle = ref(async () => notAttached())
  let progressBlock = ref(async () => notAttached())
  let respondUpTo = async (blockNumber, ~items: array<itemMock>=[]) => {
    switch items->Array.find(item => item.blockNumber > blockNumber) {
    | Some(item) =>
      JsError.throwWithMessage(
        `respondUpTo(${blockNumber->Int.toString}) has an item at block ${item.blockNumber->Int.toString}, past the block it fetches to, so no query would deliver it.`,
      )
    | None => ()
    }
    let covered = Utils.Set.make()
    let rec wave = async (~count) => {
      if count > 1000 {
        JsError.throwWithMessage(
          `respondUpTo(${blockNumber->Int.toString}) still had queries to answer after 1000 waves`,
        )
      }
      await waitUntilIdle.contents()
      let due = pendingItemsQueries->Array.filter(query => query.fromBlock <= blockNumber)
      if due->Utils.Array.notEmpty {
        due->Array.forEach(query => {
          let latest = switch query.toBlock {
          | Bounded(toBlock) => Math.Int.min(toBlock, blockNumber)
          | Unbounded => blockNumber
          }
          let inRange =
            items->Array.filter(item =>
              item.blockNumber >= query.fromBlock && item.blockNumber <= latest
            )
          inRange->Array.forEach(item => covered->Utils.Set.add(item)->ignore)
          (query->control).respond({items: inRange, latestFetchedBlockNumber: latest})
        })
        await wave(~count=count + 1)
      }
    }
    await wave(~count=0)
    switch items->Array.find(item => !(covered->Utils.Set.has(item))) {
    | Some(item) =>
      JsError.throwWithMessage(
        `respondUpTo(${blockNumber->Int.toString}) answered no query covering block ${item.blockNumber->Int.toString} log ${item.logIndex->Int.toString}, so no reply delivered it.`,
      )
    | None => ()
    }
    switch await progressBlock.contents() {
    | Some(reached) if reached >= blockNumber => ()
    | Some(reached) =>
      JsError.throwWithMessage(
        `respondUpTo(${blockNumber->Int.toString}) stopped with the chain at block ${reached->Int.toString}: no query asks for a block up to ${blockNumber->Int.toString}. A height the chain doesn't know yet, or a timer it waits on, holds it back.`,
      )
    | None =>
      JsError.throwWithMessage(
        `respondUpTo(${blockNumber->Int.toString}) found no progress block reported for the chain`,
      )
    }
  }

  let expectItemsQueries = async (expected, ~within=2000.) => {
    repliedItemsQueries->Utils.Array.clearInPlace
    let deadline = Date.now() +. within
    let rec awaitMatch = async () => {
      await awaitSettled(~deadline)
      let outcome = ledger->Ledger.matchItemsQueries(expected->toLedgerEntries)
      let message = () => outcome.message->Nullable.toOption->Option.getOr("")
      switch outcome.status {
      | "matched" => outcome
      | "wait" =>
        if await nextArrival(~deadline) {
          await awaitMatch()
        } else {
          JsError.throwWithMessage(message())
        }
      | _ => JsError.throwWithMessage(message())
      }
    }
    let {assignment, leftPending} = await awaitMatch()
    ledger->Ledger.keepPending(leftPending)
    let replying = expected->Array.filter(entry => entry.reply !== LeavePending)
    let replies = assignment->Array.mapWithIndex((id, position) => {
      let query = queriesById->Map.get(id)->Option.getOrThrow
      switch (replying->Array.getUnsafe(position)).reply {
      | Respond(response) => (query, Ok(response->toUnchecked), true)
      | RespondWith(respond) => (query, Ok(respond(query)->toUnchecked), true)
      | RespondUnchecked(response) => (query, Ok(response), false)
      | (Fail(_) | FailAfterRequests(_) | Throw(_)) as failure => (query, Error(failure), true)
      | LeavePending => JsError.throwWithMessage("A LeavePending entry never takes a reply")
      }
    })
    switch ledger
    ->Ledger.checkReplies(
      replies->Array.map(((query, reply, checked)): Ledger.reply =>
        switch reply {
        | Ok(response) => {
            id: query->queryId,
            checked,
            isFailure: false,
            latestFetchedBlockNumber: ?response.latestFetchedBlockNumber,
            itemBlockNumbers: response.items
            ->Array.map(item => item.blockNumber)
            ->Array.concat(
              response.transactions
              ->Option.getOr([])
              ->Array.map(transaction => transaction.blockNumber),
            ),
          }
        | Error(_) => {id: query->queryId, checked, isFailure: true, itemBlockNumbers: []}
        }
      ),
    )
    ->Nullable.toOption {
    | Some(message) => JsError.throwWithMessage(message)
    | None => ()
    }
    replies->Array.forEach(((query, reply, _)) => {
      switch reply {
      | Ok(response) => (query->control).respondUnchecked(response)
      | Error(Fail(failure)) => (query->control).fail(failure, ~requestStats=[])
      | Error(FailAfterRequests({failure, requestStats})) =>
        (query->control).fail(failure, ~requestStats)
      | Error(Throw(exn)) => (query->control).throw(exn)
      | Error(Respond(_) | RespondWith(_) | RespondUnchecked(_) | LeavePending) => ()
      }
      repliedItemsQueries->Array.push(query)->ignore
    })
  }

  // A test that accounts for height calls step by step is one about polling,
  // and owes an account of every call. One that only waits for a call to
  // arrive is about something else.
  let countsHeightCalls = ref(false)

  let awaitNewHeightCalls = async (count, ~within=2000.) => {
    let deadline = Date.now() +. within
    let rec awaitCount = async () => {
      await awaitSettled(~deadline)
      let {done, error} = ledger->Ledger.checkNewHeightCalls(count)
      switch error->Nullable.toOption {
      | Some(message) => JsError.throwWithMessage(message)
      | None =>
        if !done {
          if await nextArrival(~deadline) {
            await awaitCount()
          } else {
            JsError.throwWithMessage(ledger->Ledger.newHeightCallsTimeoutMessage(count, false))
          }
        }
      }
    }
    await awaitCount()
  }

  let expectNewHeightCallsAtLeast = async count => {
    countsHeightCalls := true
    let deadline = Date.now() +. 2000.
    let rec awaitCount = async () => {
      await awaitSettled(~deadline)
      if !(ledger->Ledger.checkNewHeightCallsAtLeast(count)) {
        if await nextArrival(~deadline) {
          await awaitCount()
        } else {
          JsError.throwWithMessage(ledger->Ledger.newHeightCallsTimeoutMessage(count, true))
        }
      }
    }
    await awaitCount()
  }

  let getBlockHashes = blockNumbers => {
    getBlockHashesCalls->Array.push(blockNumbers)->ignore
    let id = ledger->Ledger.takeBlockHashLookup(blockNumbers)
    let promise = Promise.make((resolve, reject) =>
      blockHashCallers->Map.set(
        id,
        {"blockNumbers": blockNumbers, "resolve": resolve, "reject": reject},
      )
    )
    notifyArrival()
    promise
  }
  let getHeight = implement(#getHeightOrThrow, () => {
    getHeightOrThrowCalls->Array.push(true)->ignore
    notifyArrival()
    let {index, height, failure} = ledger->Ledger.takeHeightCall
    note(
      `height call ${(index + 1)->Int.toString} (${switch (
          height->Nullable.toOption,
          failure->Nullable.toOption,
        ) {
        | (Some(height), _) => `answered ${height->Int.toString}`
        | (None, Some(_)) => "failed"
        | (None, None) => "pending"
        }})`,
    )
    switch (height->Nullable.toOption, failure->Nullable.toOption) {
    | (Some(height), _) => Promise.resolve({Source.result: Ok(height), requestStats: []})
    | (None, Some(message)) =>
      Promise.reject(JsError.make(message)->(Utils.magic: JsError.t => exn))
    | (None, None) =>
      Promise.make((resolve, reject) =>
        heightCallers->Map.set(index, {"resolve": resolve, "reject": reject})
      )
    }
  })
  let getItems = implement(#getItemsOrThrow, (~native, ~call, query: Native.query) => {
    let {partitionId, fromBlock, retry, knownHeight} = query
    let toBlock = query.toBlock->Nullable.toOption
    let addresses = query.addresses->(Utils.magic: array<string> => array<Address.t>)
    let id =
      ledger->Ledger.takeItemsQuery(
        partitionId,
        fromBlock,
        toBlock->Null.fromOption,
        retry,
        query.addresses->Array.map(String.toLowerCase),
        knownHeight,
      )
    note(
      `items query ${fromBlock->Int.toString}..${toBlock->Option.mapOr("", toBlock =>
          toBlock->Int.toString
        )} (partition ${partitionId})`,
    )
    let selection: selection = {
      events: query.events,
      blockHandlers: query.blockHandlers,
      transactionHandlers: query.transactionHandlers,
      clientFilteredContracts: ?(query.clientFilteredContracts->Nullable.toOption),
    }
    let promise = Promise.make((resolve, reject) => {
      let pending: pendingItemsQuery = {
        partitionId,
        fromBlock,
        toBlock: switch toBlock {
        | Some(toBlock) => Bounded(toBlock)
        | None => Unbounded
        },
        retryCount: retry,
      }
      let settle = () => {
        ledger->Ledger.settleItemsQuery(id)
        queriesById->Map.delete(id)->ignore
        switch pendingItemsQueries->Array.indexOf(pending) {
        | -1 => ()
        | index => pendingItemsQueries->Array.splice(~start=index, ~remove=1, ~insert=[])->ignore
        }
      }
      let respondUnchecked = (response: uncheckedResponse) => {
        let latestFetchedBlockNumber =
          response.latestFetchedBlockNumber->Option.getOr(toBlock->Option.getOr(fromBlock))
        // Built first, so a reply that can't be built leaves the query
        // pending. A query that only arrived, outside a run, builds nothing.
        native->Option.forEach(
          native =>
            native
            ->Native.buildItemsPage(call, response->toNativeReply(~latestFetchedBlockNumber))
            ->Array.forEach(item => droppedItems->Array.push(item)->ignore),
        )
        settle()
        resolve({
          Source.result: Ok(
            (
              {
                latestFetchedBlockNumber,
                knownHeight: Some(response.knownHeight->Option.getOr(knownHeight)),
              }: itemsAnswered
            ),
          ),
          requestStats: response.requestStats->Option.getOr([]),
        })
      }
      let queryControl = {
        respond: response => respondUnchecked(response->toUnchecked),
        respondUnchecked,
        fail: (failure, ~requestStats) => {
          settle()
          resolve({Source.result: Error(failure), requestStats})
        },
        throw: exn => {
          settle()
          reject(exn)
        },
      }
      pending
      ->Utils.Object.definePropertyWithValue("__id", {enumerable: false, value: id})
      ->Utils.Object.definePropertyWithValue("addresses", {enumerable: false, value: addresses})
      ->Utils.Object.definePropertyWithValue(
        "reorgableFrom",
        {enumerable: false, value: query.reorgableFrom->Nullable.toOption},
      )
      ->Utils.Object.definePropertyWithValue("selection", {enumerable: false, value: selection})
      ->Utils.Object.definePropertyWithValue("__control", {enumerable: false, value: queryControl})
      ->ignore
      queriesById->Map.set(id, pending)
      pendingItemsQueries->Array.push(pending)
    })
    notifyArrival()
    promise
  })
  let subscribeHeights = (~onHeight, ~onStatus) => {
    heightSubscriptionCalls->Array.push(true)->ignore
    switch heightSubscriptionThrows.contents {
    | Some(message) =>
      heightSubscriptionThrows := None
      JsError.throwWithMessage(message)
    | None => ()
    }
    heightSubscriptionCallbacks->Array.push(onHeight)->ignore
    heightSubscriptionStatusCallbacks->Array.push(onStatus)->ignore
    heightSubscriptionUnsubscribed := false
    () => {
      heightSubscriptionCloseCalls->Array.push(true)->ignore
      heightSubscriptionUnsubscribed := true
      heightSubscriptionCallbacks->Utils.Array.clearInPlace
      heightSubscriptionStatusCallbacks->Utils.Array.clearInPlace
    }
  }
  let canReadBlockHashes = methods->Array.includes(#getBlockHashes)
  let canStream = methods->Array.includes(#createHeightSubscription)
  // A fresh Rust source for one run: every call it takes arrives through
  // `dispatch`, and its answer goes back with the call's id.
  let native = (~clock: Clock.t) => {
    let nativeRef: ref<option<Core.scriptedSource>> = ref(None)
    let native = () => nativeRef.contents->Option.getUnsafe
    let answering = () => {
      holdIndexerThisTurn()
      native()
    }
    let unsubscribe = ref(None)
    // Only what a call's promise threw is the call's failure. An answer can
    // throw too, for a delivery it ran that threw, and that stays an unhandled
    // rejection rather than a failure of a call already answered.
    let answerWhenSettled = (promise, ~call, answer) =>
      promise
      ->Native.thenOrCatch(answer, exn => answering()->Native.threw(call, exn->Native.message))
      ->ignore
    let closeStream = () =>
      switch unsubscribe.contents {
      | Some(stop) =>
        unsubscribe := None
        stop()
      | None => ()
      }
    let dispatch = (call: Native.call) =>
      switch call {
      | GetHeight({call}) =>
        switch getHeight() {
        | promise =>
          promise->answerWhenSettled(~call, ({result, requestStats}) =>
            switch result {
            | Ok(height) => answering()->Native.answerHeight(call, height, requestStats)
            | Error(failure) => answering()->Native.fail(call, failure, requestStats)
            }
          )
        | exception exn => answering()->Native.threw(call, exn->Native.message)
        }
      | GetItems({call, query}) =>
        switch getItems(~native=Some(native()), ~call, query) {
        | promise =>
          promise->answerWhenSettled(~call, ({result, requestStats}) =>
            switch result {
            | Ok({latestFetchedBlockNumber, knownHeight}) =>
              answering()->Native.answerItems(
                call,
                latestFetchedBlockNumber,
                knownHeight->Null.fromOption,
                requestStats,
              )
            | Error(failure) => answering()->Native.fail(call, failure, requestStats)
            }
          )
        | exception exn => answering()->Native.threw(call, exn->Native.message)
        }
      | GetBlockHashes({call, blockNumbers}) =>
        if canReadBlockHashes {
          getBlockHashes(blockNumbers)->answerWhenSettled(~call, ({result, requestStats}) =>
            switch result {
            | Ok(blocks) => answering()->Native.answerBlockHashes(call, blocks, requestStats)
            | Error(failure) => answering()->Native.fail(call, failure, requestStats)
            }
          )
        } else {
          answering()->Native.threw(call, "The source can't read block hashes")
        }
      | SetStream({enabled: true}) =>
        closeStream()
        if canStream {
          switch subscribeHeights(
            ~onHeight=height => answering()->Native.pushHeight(height),
            ~onStatus=status =>
              switch status {
              | Live => answering()->Native.pushLive
              | Down({reason, ?detail}) =>
                answering()->Native.pushDown(reason->Source.downReasonLabel, detail)
              },
          ) {
          | stop => unsubscribe := Some(stop)
          | exception exn =>
            answering()->Native.pushDown(
              Source.TransportError->Source.downReasonLabel,
              Some(exn->Native.message),
            )
          }
        }
      | SetStream({enabled: false}) => closeStream()
      | OnReorg(_) => ledger->Ledger.recordReorg
      }
    let made = Core.getAddon().testing.scriptedSource->Native.make(
      {
        chainId,
        name: "ScriptedSource",
        sourceFor,
        pollingInterval,
        poweredByHyperSync: false,
        canReadBlockHashes,
        canStream,
      },
      clock.native(),
      dispatch,
    )
    nativeRef := Some(made)
    made
  }

  {
    getHeightOrThrowCalls,
    resolveGetHeightOrThrow: height => {
      note(`test answered heights with ${height->Int.toString}`)
      ledger
      ->Ledger.resolveHeight(height, UserModule.callSite())
      ->settleHeightCalls(answerHeight(height))
    },
    resolveGetHeightOrThrowAt: (~index, height) =>
      if ledger->Ledger.resolveHeightAt(index) {
        [index]->settleHeightCalls(answerHeight(height))
      },
    setAutoHeight: height => {
      note(`test answers every height with ${height->Int.toString}`)
      ledger->Ledger.setAutoHeight(height)->settleHeightCalls(answerHeight(height))
    },
    rejectGetHeightOrThrow: exn =>
      ledger->Ledger.rejectHeights->settleHeightCalls(caller => caller["reject"](exn->Obj.magic)),
    expectNewHeightCalls: (count, ~within=?) => {
      countsHeightCalls := true
      awaitNewHeightCalls(count, ~within?)
    },
    waitForHeightCall: () => awaitNewHeightCalls(1),
    expectNewHeightCallsAtLeast,
    reorgCallCount: () => ledger->Ledger.reorgCallCount,
    pendingItemsQueries,
    expectItemsQueries,
    repliedItemsQueries,
    respondUpTo,
    attachIndexer: (
      ~waitUntilIdle as wait,
      ~progressBlock as progress,
      ~isIndexerMoving as moving,
    ) => {
      waitUntilIdle := wait
      progressBlock := progress
      isIndexerMoving := moving
    },
    drainPendingItemsQueries: async (~latestFetchedBlockNumber=?) => {
      await settleArrivals()
      ledger
      ->Ledger.drainItemsQueries(latestFetchedBlockNumber->Null.fromOption)
      ->Array.forEach(({id, latestFetchedBlockNumber}) =>
        queriesById
        ->Map.get(id)
        ->Option.forEach(query =>
          (query->control).respond({
            items: [],
            latestFetchedBlockNumber: ?(latestFetchedBlockNumber->Nullable.toOption),
          })
        )
      )
    },
    reorg: (~fromBlock) => {
      note(`test reorged the chain from block ${fromBlock->Int.toString}`)
      ledger->Ledger.reorg(fromBlock)
    },
    blockHash: blockNumber => ledger->Ledger.blockHash(blockNumber),
    getBlockHashesCalls,
    hasPendingBlockHashLookups: () => blockHashCallers->Map.size > 0,
    answerBlockHashLookups: () =>
      ledger
      ->Ledger.settleAllBlockHashLookups("answerBlockHashLookups")
      ->settleBlockHashLookups(answerFromChain),
    resolveGetBlockHashes: blockHashes =>
      ledger
      ->Ledger.settleAllBlockHashLookups("resolveGetBlockHashes")
      ->settleBlockHashLookups(caller =>
        caller["resolve"]({Source.result: Ok(blockHashes), requestStats: []})
      ),
    failGetBlockHashes: (failure, ~requestStats=[]) =>
      ledger
      ->Ledger.settleAllBlockHashLookups("failGetBlockHashes")
      ->settleBlockHashLookups(caller =>
        caller["resolve"]({Source.result: Error(failure), requestStats})
      ),
    throwGetBlockHashes: message =>
      ledger
      ->Ledger.settleAllBlockHashLookups("throwGetBlockHashes")
      ->settleBlockHashLookups(caller => caller["reject"](JsError.make(message))),
    expectBlockHashLookup: async ({fromBlock, toBlock}, ~beforeReply=?, ~within=2000.) => {
      let blockNumbers = Array.fromInitializer(~length=toBlock - fromBlock + 1, i => fromBlock + i)
      let deadline = Date.now() +. within
      let rec awaitLookup = async () => {
        await awaitSettled(~deadline)
        let {status, id, message} = ledger->Ledger.matchBlockHashLookup(blockNumbers)
        let message = () => message->Nullable.toOption->Option.getOr("")
        switch (status, id->Nullable.toOption) {
        | ("matched", Some(id)) => id
        | ("wait", _) =>
          if await nextArrival(~deadline) {
            await awaitLookup()
          } else {
            JsError.throwWithMessage(message())
          }
        | _ => JsError.throwWithMessage(message())
        }
      }
      let id = await awaitLookup()
      switch beforeReply {
      | Some(beforeReply) => await beforeReply()
      | None => ()
      }
      [id]->settleBlockHashLookups(answerFromChain)
    },
    validateAnswersClaimed: () => {
      switch ledger->Ledger.unclaimedAnswersMessage->Nullable.toOption {
      | Some(message) => JsError.throwWithMessage(message)
      | None => ()
      }
      if virtualTime && countsHeightCalls.contents {
        switch ledger->Ledger.unclaimedHeightCallsMessage->Nullable.toOption {
        | Some(message) => JsError.throwWithMessage(message)
        | None => ()
        }
      }
    },
    describeState: () =>
      ledger->Ledger.describeState ++
        switch droppedItems {
        | [] => ""
        | dropped =>
          `\n  items dropped by a query that doesn't fetch their address: ${dropped->Array.join(
              "; ",
            )}`
        },
    dropPendingCalls: () => {
      ledger
      ->Ledger.dropPendingCalls
      ->Array.forEach(index => heightCallers->Map.delete(index)->ignore)
      queriesById->Map.clear
      blockHashCallers->Map.clear
      pendingItemsQueries->Utils.Array.clearInPlace
    },
    heightSubscriptionCalls,
    heightSubscriptionCloseCalls,
    triggerHeightSubscription: height => {
      if !heightSubscriptionUnsubscribed.contents {
        note(`stream pushed ${height->Int.toString}`)
        heightSubscriptionCallbacks->Array.forEach(callback => callback(height))
      }
    },
    throwOnNextHeightSubscription: message => heightSubscriptionThrows := Some(message),
    setHeightSubscriptionStatus: status => {
      if !heightSubscriptionUnsubscribed.contents {
        note(
          switch status {
          | Live => "stream live"
          | Down({reason}) => `stream down (${reason->Source.downReasonLabel})`
          },
        )
        heightSubscriptionStatusCallbacks->Array.forEach(callback => callback(status))
      }
    },
    native,
    arrive: {
      height: () => getHeight()->ignore,
      itemsQuery: (~partitionId) =>
        getItems(
          ~native=None,
          ~call=0,
          {
            partitionId,
            fromBlock: 0,
            toBlock: Nullable.null,
            retry: 0,
            reorgableFrom: Nullable.null,
            knownHeight: 100,
            addresses: [],
            events: [],
            blockHandlers: [],
            transactionHandlers: [],
            clientFilteredContracts: Nullable.null,
          },
        )->ignore,
      blockHashLookup: blockNumbers => getBlockHashes(blockNumbers)->ignore,
    },
    registrationState,
  }
}

// Registers the chain's scripted event, which `sources`' items that name no
// event are delivered through, and its contract-registering twin: an item with
// a contractRegister callback is delivered through the one that registers, so
// only its block waits on a contractRegister run, as a real chain's registering
// events do.
let installScriptedRegistrations = (
  ~config: Config.t,
  ~registrations: HandlerRegister.registrations,
  ~sources: array<(ChainId.t, t)>,
) => {
  let keep = (callback: unknown) => {
    let slot = registrations.callbacks->Array.length
    registrations.callbacks->Array.push(callback)
    slot
  }
  let handlerSlot = keep(scriptedHandler->(Utils.magic: Internal.handler => unknown))
  let contractRegisterSlot = keep(
    scriptedContractRegister->(Utils.magic: Internal.contractRegister => unknown),
  )
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig => {
    let states =
      sources->Array.filterMap(((chainId, source)) =>
        chainId == chainConfig.id ? Some(source.registrationState) : None
      )
    // It joins the contract a source names, or else the config's first one. A
    // chain without contracts has no address index for it to live in, and
    // nothing for an item to be delivered to.
    let contractName = switch states
    ->Array.filterMap(state => state.scriptedEventContract)
    ->Utils.Set.fromArray
    ->Utils.Set.toArray {
    | [] => chainConfig.contracts->Array.get(0)->Option.map(contract => contract.name)
    | [contractName] => Some(contractName)
    | contractNames =>
      JsError.throwWithMessage(
        `The scripted sources of chain ${chainConfig.id->ChainId.toString} name different contracts for their scripted event: ${contractNames->Array.join(
            ", ",
          )}. A chain has one.`,
      )
    }
    switch contractName {
    | Some(contractName) if !(states->Utils.Array.isEmpty) =>
      let isWildcard = states->Array.some(state => state.isWildcard)
      let contractIndex =
        chainConfig.contracts->Array.findIndex(contract => contract.name === contractName)
      let contractEvents = (chainConfig.contracts->Array.getUnsafe(contractIndex)).events
      // A restart installs into the same config again.
      let eventIndex = switch contractEvents->Array.findIndex(event =>
        event.name === scriptedEventName
      ) {
      | -1 =>
        contractEvents->Array.push(scriptedEventConfig(~contractName))->ignore
        contractEvents->Array.length - 1
      | eventIndex => eventIndex
      }
      let add = (~contractRegisterSlot) =>
        registrations.compiled
        ->Core.Testing.addScriptedEvent(
          ~chainId=chainConfig.id,
          {
            contractName,
            contractIndex,
            eventIndex,
            isWildcard,
            handlerSlot,
            ?contractRegisterSlot,
          },
        )
        ->ignore
      add(~contractRegisterSlot=None)
      add(~contractRegisterSlot=Some(contractRegisterSlot))
      states->Array.forEach(state => state.scriptedContract := Some(contractName))
    | _ => ()
    }
  })
}

// The scripted sources a test gave a config, kept beside its chains: the
// config itself is what config.yaml says, and the chains a source names fetch
// from it instead. Keyed by the chain map, which a config spread keeps.
let sourcesByChains: WeakMap.t<ChainMap.t<Config.chain>, array<(ChainId.t, t)>> = WeakMap.make()

// `config`, its chains fetching from `sources` in place of config.yaml's.
let withSources = (config: Config.t, ~sources) => {
  let chainMap = config.chainMap->ChainMap.mapWithKey((_, chain) => chain)
  sourcesByChains->WeakMap.set(chainMap, sources)->ignore
  {...config, chainMap}
}

// The sources `withSources` gave the config.
let sourcesOf = (config: Config.t) =>
  sourcesByChains
  ->WeakMap.get(config.chainMap)
  ->Option.getOr([])
