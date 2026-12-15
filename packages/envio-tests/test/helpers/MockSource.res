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

type mockSourceHandler = Internal.handlerArgs => promise<unit>
type mockSourceContractRegister = Internal.contractRegisterArgs => promise<unit>
type mockCallbacks = {
  handler?: mockSourceHandler,
  preloadHandler?: mockSourceHandler,
  contractRegister?: mockSourceContractRegister,
}
// Fetched items wait in the Rust event store as plain data, which can't hold a
// function, so an item carries its callbacks' id and the callbacks stay here.
let callbacksById: dict<mockCallbacks> = Dict.make()
let nextCallbacksId = ref(0)
let registerCallbacks = (callbacks: mockCallbacks) => {
  let id = nextCallbacksId.contents
  nextCallbacksId := id + 1
  callbacksById->Utils.Dict.setByInt(id, callbacks)
  id
}
type mockSourceEvent = {__mockCallbacksId?: int}
let callbacksOf = (event: mockSourceEvent) =>
  switch event.__mockCallbacksId {
  | Some(id) => callbacksById->Utils.Dict.dangerouslyGetByIntNonOption(id)
  | None => None
  }

// MockSource items choose their callback at response time, after the chain has
// already been made. Install one stable registration up front, whose callbacks
// dispatch through callback metadata carried only by the test payload.
let mockHandler: Internal.handler = args => {
  let callbacks = args.event->(Utils.magic: Internal.event => mockSourceEvent)->callbacksOf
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
let mockContractRegister: Internal.contractRegister = args => {
  switch args.event->(Utils.magic: Internal.event => mockSourceEvent)->callbacksOf {
  | Some({contractRegister}) => contractRegister(args)
  | _ => Promise.resolve()
  }
}

// The event a mock item without one of its own is delivered as. config.yaml
// declares no such event: MockSource appends it to its contract's events in the
// chain's config, where items find it by position.
let mockEventConfig = (~contractName) => {
  let eventConfig: Internal.evmEventConfig = {
    contractName,
    name: "MockEvent",
    paramsRawEventSchema: EventConfigBuilder.buildParamsSchema([]),
    sighash: Some("0x" ++ "0"->String.repeat(64)),
    topicCount: 1,
    paramsMetadata: [],
  }
  (eventConfig :> Internal.eventConfig)
}

// Two of one contract: an item with a contractRegister callback is delivered
// through the one that registers, so only its block waits on a
// contractRegister run, as a real chain's registering events do.
type mockSourceRegistrations = {
  plain: Core.compiledEvent,
  registering: Core.compiledEvent,
  eventConfig: Internal.eventConfig,
}

type mockSourceRegistrationRef = ref<option<mockSourceRegistrations>>
// `isWildcard` decides whether the chain's mock registration depends on
// addresses, and so whether its partition is an address partition or a wildcard
// one: the two take different paths through a rollback.
type mockSourceState = {
  mockRegistrationsRef: mockSourceRegistrationRef,
  // The chain's own registrations, for items that name the event they are.
  chainRegistrationsRef: ref<array<Core.compiledEvent>>,
  // The chain's contracts, for the config of an event an item names.
  contractsRef: ref<array<Config.contract>>,
  isWildcard: bool,
  mockEventContract: option<string>,
}

@get external getMockSourceState: Source.t => option<mockSourceState> = "__mockSourceState"

let setMockSourceState = (source: Source.t, state: mockSourceState) => {
  source
  ->Utils.Object.definePropertyWithValue("__mockSourceState", {enumerable: false, value: state})
  ->ignore
}

// Adds a registration of the mock event on `contractName`, at the given
// contract and event index in the chain's config, running the callbacks at the
// given slots, and returns its index.
@send
external addMockEvent: (
  Core.compiledRegistrations,
  ChainId.t,
  string,
  int,
  int,
  bool,
  int,
  Nullable.t<int>,
) => int = "addMockEvent"

let installMockSourceRegistrations = (
  ~config: Config.t,
  ~registrations: HandlerRegister.registrations,
) => {
  let keep = (callback: unknown) => {
    let slot = registrations.callbacks->Array.length
    registrations.callbacks->Array.push(callback)
    slot
  }
  let handlerSlot = keep(mockHandler->(Utils.magic: Internal.handler => unknown))
  let contractRegisterSlot = keep(
    mockContractRegister->(Utils.magic: Internal.contractRegister => unknown),
  )
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig => {
    let sourceStates = switch chainConfig.sourceConfig {
    | Config.CustomSources(sources) =>
      sources->Array.filterMap(source => source->getMockSourceState)
    | _ => []
    }
    // Mock items without an event of their own reach their callbacks through
    // the synthetic registration, so its contract's addresses are fetched like
    // any other's. It joins the contract a source names, or else the config's
    // first one. A chain without contracts has no address index for it to live
    // in, and nothing for a mock item to be delivered to.
    let contractName = switch sourceStates
    ->Array.filterMap(state => state.mockEventContract)
    ->Utils.Set.fromArray
    ->Utils.Set.toArray {
    | [] => chainConfig.contracts->Array.get(0)->Option.map(contract => contract.name)
    | [contractName] => Some(contractName)
    | contractNames =>
      JsError.throwWithMessage(
        `The mock sources of chain ${chainConfig.id->ChainId.toString} name different contracts for their mock event: ${contractNames->Array.join(
            ", ",
          )}. A chain has one.`,
      )
    }
    switch contractName {
    | Some(contractName) if !(sourceStates->Utils.Array.isEmpty) =>
      let chainRegistrations = (registrations.compiled->Core.compiledChain(chainConfig.id)).events
      let isWildcard = sourceStates->Array.some(state => state.isWildcard)
      let contractIndex =
        chainConfig.contracts->Array.findIndex(contract => contract.name === contractName)
      let contractEvents = (chainConfig.contracts->Array.getUnsafe(contractIndex)).events
      // A restart installs into the same config again.
      let eventIndex = switch contractEvents->Array.findIndex(event => event.name === "MockEvent") {
      | -1 =>
        contractEvents->Array.push(mockEventConfig(~contractName))->ignore
        contractEvents->Array.length - 1
      | eventIndex => eventIndex
      }
      let eventConfig = contractEvents->Array.getUnsafe(eventIndex)
      let add = (~contractRegisterSlot) => {
        let index =
          registrations.compiled->addMockEvent(
            chainConfig.id,
            contractName,
            contractIndex,
            eventIndex,
            isWildcard,
            handlerSlot,
            contractRegisterSlot,
          )
        (registrations.compiled->Core.compiledChain(chainConfig.id)).events->Array.getUnsafe(index)
      }
      let mockRegistrations = {
        plain: add(~contractRegisterSlot=Nullable.null),
        registering: add(~contractRegisterSlot=Nullable.make(contractRegisterSlot)),
        eventConfig,
      }
      sourceStates->Array.forEach(state => {
        state.mockRegistrationsRef := Some(mockRegistrations)
        state.chainRegistrationsRef := chainRegistrations
        state.contractsRef := chainConfig.contracts
      })
    | _ => ()
    }
  })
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
  handler?: mockSourceHandler,
  // Run in the handler's place while its batch preloads; the handler itself
  // only runs once preloading is done.
  preloadHandler?: mockSourceHandler,
  contractRegister?: mockSourceContractRegister,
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

// Non-enumerable on the query, so a whole-value `toEqual` snapshot of the
// pending queries doesn't have to spell them out.
@get external addresses: pendingItemsQuery => array<Address.t> = "addresses"
@get external reorgableFrom: pendingItemsQuery => option<int> = "reorgableFrom"
// The registrations the query fetches for.
@get external selection: pendingItemsQuery => Source.selection = "selection"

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
// reported for it.
type blockData = {
  blockHash: string,
  blockNumber: int,
}

type itemsResponse = {
  items: array<itemMock>,
  blocks?: array<blockMock>,
  transactions?: array<transactionMock>,
  // Defaults to the query's toBlock, or its fromBlock when unbounded.
  latestFetchedBlockNumber?: int,
  latestFetchedBlockHash?: string,
  knownHeight?: int,
  prevRangeLastBlock?: blockData,
  requestStats?: array<Source.requestStat>,
}

type reply =
  | Respond(itemsResponse)
  // For a response that depends on the query it matched, e.g. items at its fromBlock.
  | RespondWith(pendingItemsQuery => itemsResponse)
  // A reply no real source gives: past the query's toBlock, or with items
  // outside the range it reports. Only for testing the indexer's defence
  // against one; `Respond` refuses it.
  | RespondUnchecked(itemsResponse)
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

type expectedBlockHashLookup = {
  blockNumbers: array<int>,
  // Short hashes (`"0x200"`) are widened like a mocked items response's, so the
  // block's stored hash is `0x<blockNumber>` and anything else reads as re-orged.
  reply: array<BufferPage.observedBlock>,
}

type pendingItemsQueryControl = {
  respond: itemsResponse => unit,
  fail: (Source.failure, ~requestStats: array<Source.requestStat>) => unit,
  throw: exn => unit,
}
@get external control: pendingItemsQuery => pendingItemsQueryControl = "__control"

type t = {
  source: Source.t,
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
  // For a step whose number of polls rides on the clock's jitter, such as a
  // polling cadence started by a stall poke anywhere in its window.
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
    ~isRegisteringContracts: unit => bool,
    ~isIndexedAt: (Address.t, ~contractName: string, ~blockNumber: int) => bool,
  ) => unit,
  // Empty-responds every pending query, up to its own toBlock unless
  // `~latestFetchedBlockNumber` says otherwise. Never waits, and throws with none.
  drainPendingItemsQueries: (~latestFetchedBlockNumber: int=?) => unit,
  getBlockHashesCalls: array<array<int>>,
  // Answers every block-hash lookup in flight, and throws when there is none.
  resolveGetBlockHashes: array<BufferPage.observedBlock> => unit,
  // Answers every block-hash lookup in flight with a failure the source
  // reported, and throws when there is none. `requestStats` are the requests
  // the failed lookup made, reported on the response as a real source does.
  failGetBlockHashes: (Source.failure, ~requestStats: array<Source.requestStat>=?) => unit,
  // Rejects every block-hash lookup in flight with an error thrown, as a source
  // with a bug does, and throws when there is none.
  throwGetBlockHashes: string => unit,
  // Waits for the rollback's block-hash lookup of exactly `blockNumbers`, then
  // replies with `reply`. A lookup of other blocks, or more than one pending,
  // fails at once naming what was asked. A rollback only looks up hashes when
  // the chain has a stored block between its threshold and the reorged block.
  expectBlockHashLookup: (expectedBlockHashLookup, ~within: float=?) => promise<unit>,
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

// The Rust ledger (`mock_source.rs`) that records every call the source takes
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
    Core.mockSourceCtor,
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
  @send external recordReorg: t => unit = "recordReorg"
  @send external reorgCallCount: t => int = "reorgCallCount"
  @send external describeState: t => string = "describeState"
  @send external dropPendingCalls: t => array<int> = "dropPendingCalls"
}

let blockHashesResponse = (blocks: array<BufferPage.observedBlock>) => {
  Source.result: Ok(
    BufferPage.fromBlocks(
      blocks->Array.map((block): BufferPage.observedBlock => {
        ...block,
        blockHash: ?(block.blockHash->Option.map(evmBlockHash)),
      }),
      ~ecosystem=Evm,
    ),
  ),
  requestStats: [],
}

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
  ~mockEventContract=?,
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
  ~virtualTime=false,
) => {
  let implement = (method: method, fn) => {
    if methods->Array.includes(method) {
      fn
    } else {
      (() => JsError.throwWithMessage(`source.${(method :> string)} not implemented`))->Obj.magic
    }
  }

  let ledger = Core.getAddon().mockSource->Ledger.make(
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
    (Source.outcome<BufferPage.t> => unit, JsError.t => unit),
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
  // Height subscription state
  let heightSubscriptionCalls = []
  let heightSubscriptionCloseCalls = []
  let heightSubscriptionCallbacks: array<int => unit> = []
  let heightSubscriptionStatusCallbacks: array<Source.heightSubscriptionStatus => unit> = []
  let heightSubscriptionUnsubscribed = ref(false)
  let heightSubscriptionThrows = ref(None)
  let state: mockSourceState = {
    mockRegistrationsRef: ref(None),
    chainRegistrationsRef: ref([]),
    contractsRef: ref([]),
    isWildcard,
    mockEventContract,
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
  let isRegisteringContracts = ref(() => false)
  // The chain's own address gate, once a scenario attaches its indexer. A mock
  // outside one can't see the chain's store, so it lets every item through.
  let isIndexedAt = ref((_, ~contractName as _, ~blockNumber as _) => true)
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
          } else if isRegisteringContracts.contents() {
            // Real time: a contractRegister run builds off the JS thread and
            // runs handlers off the clock; the queries its registrations add
            // belong to this burst.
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
  // A burst still landing would have its first call taken for all of it.
  let awaitSettled = async (~deadline) =>
    if settling.contents {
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

  let makeEventItem = (
    item: itemMock,
    registration: Core.compiledEvent,
    ~eventConfig: Internal.eventConfig,
  ) => {
    let payload: Evm.payload = {
      contractName: eventConfig.contractName,
      eventName: eventConfig.name,
      params: item.params
      ->Option.getOr(Dict.make())
      ->(Utils.magic: dict<unknown> => Internal.eventParams),
      chainId,
      srcAddress: item.srcAddress
      ->Option.getOr("0x0000000000000000000000000000000000000000")
      ->Address.unsafeFromString,
      logIndex: item.logIndex,
      block: Dict.fromArray([
        ("number", item.blockNumber->(Utils.magic: int => unknown)),
        ("timestamp", item.blockNumber->(Utils.magic: int => unknown)),
        ("hash", `0x${item.blockNumber->Int.toString}`->(Utils.magic: string => unknown)),
      ])
      ->Dict.assign(item.blockFields->Option.getOr(Dict.make()))
      ->(Utils.magic: dict<unknown> => Internal.eventBlock),
      transaction: ?(
        item.transactionFields->Option.map(fields =>
          fields->(Utils.magic: dict<unknown> => Internal.eventTransaction)
        )
      ),
    }
    switch (item.handler, item.preloadHandler, item.contractRegister) {
    | (None, None, None) => ()
    | (handler, preloadHandler, contractRegister) =>
      payload
      ->(Utils.magic: Evm.payload => dict<int>)
      ->Dict.set(
        "__mockCallbacksId",
        registerCallbacks({?handler, ?preloadHandler, ?contractRegister}),
      )
    }
    BufferPage.SourceEvent({
      registrationIndex: registration.index,
      item: Internal.Event({
        eventConfig,
        chainId,
        blockNumber: item.blockNumber,
        logIndex: item.logIndex,
        transactionIndex: 0,
        payload: payload->Evm.fromPayload,
      }),
    })
  }

  // Like a real source, an item that names its emitter reaches an
  // address-bound registration only through a query fetching that address,
  // from the block it was registered at. A client-filtered contract is fetched
  // address-free and gated on the chain's address store. An item that names no
  // emitter arrives as given.
  let isFetchedFor = (
    item: itemMock,
    registration: Core.compiledEvent,
    ~selection: Source.selection,
    ~addressSet,
  ) => {
    let contractName = registration.contractName
    let isClientFiltered =
      selection.clientFilteredContracts->Option.mapOr(false, names =>
        names->Array.includes(contractName)
      )
    switch item.srcAddress {
    | Some(srcAddress) if registration.dependsOnAddresses =>
      let address = srcAddress->Address.unsafeFromString
      isClientFiltered
        ? isIndexedAt.contents(address, ~contractName, ~blockNumber=item.blockNumber)
        : addressSet->AddressSet.containsAt(address, contractName, item.blockNumber)
    | _ => true
    }
  }

  let makeItemsResponse = (
    response: itemsResponse,
    ~partitionId,
    ~fromBlock,
    ~toBlock,
    ~knownHeight,
    ~selection: Source.selection,
    ~addressSet: AddressSet.t,
  ): Source.itemsPage => {
    let items = response.items
    let blocks = response.blocks->Option.getOr([])
    let latestFetchedBlockNumber =
      response.latestFetchedBlockNumber->Option.getOr(toBlock->Option.getOr(fromBlock))

    // The store takes 32-byte hashes, so widen the decimal marker.
    let mockBlockHash = blockNumber => evmBlockHash(`0x${blockNumber->Int.toString}`)
    let latestFetchedBlockHash = switch response.latestFetchedBlockHash {
    | Some(latestFetchedBlockHash) => latestFetchedBlockHash
    | None => mockBlockHash(latestFetchedBlockNumber)
    }
    let observedBlocks = [
      (
        {
          blockNumber: latestFetchedBlockNumber,
          blockHash: evmBlockHash(latestFetchedBlockHash),
          blockTimestamp: latestFetchedBlockNumber,
        }: BufferPage.observedBlock
      ),
    ]
    let prevEntry = switch response.prevRangeLastBlock {
    | Some(prevRangeLastBlock: blockData) =>
      Some(
        (
          {
            blockNumber: prevRangeLastBlock.blockNumber,
            blockHash: evmBlockHash(prevRangeLastBlock.blockHash),
          }: BufferPage.observedBlock
        ),
      )
    | None =>
      if fromBlock > 0 {
        Some(
          (
            {
              blockNumber: fromBlock - 1,
              blockHash: mockBlockHash(fromBlock - 1),
            }: BufferPage.observedBlock
          ),
        )
      } else {
        None
      }
    }
    switch prevEntry {
    | Some(prev) => observedBlocks->Array.unshift(prev)->ignore
    | None => ()
    }
    // A real source returns the header of every block a matched item came
    // from, so those blocks carry a hash and a timestamp too. Without them the
    // store only ever learns the range's seam and end, and reorg detection
    // never sees the blocks events landed on.
    let transactions = response.transactions->Option.getOr([])
    let appendTransactions = page => {
      if transactions->Utils.Array.notEmpty {
        page->BufferPage.append(
          BufferPage.fromEvmJs(
            ~transactions=transactions->Array.map(({blockNumber, transactionIndex, fields}) =>
              fields->transactionRow(~blockNumber, ~transactionIndex)
            ),
            ~blocks=[],
          ),
        )
      }
      page
    }
    Array.concat(
      Array.concat(
        items->Array.map(item => item.blockNumber),
        blocks->Array.map(block => block.blockNumber),
      ),
      transactions->Array.map(transaction => transaction.blockNumber),
    )->Array.forEach(blockNumber => {
      if !(observedBlocks->Array.some(b => b.blockNumber === blockNumber)) {
        observedBlocks->Array.push({
          blockNumber,
          blockHash: mockBlockHash(blockNumber),
          blockTimestamp: blockNumber,
        })
      }
    })
    {
      Source.knownHeight: Some(response.knownHeight->Option.getOr(knownHeight)),
      page: appendTransactions(
        BufferPage.fromItems(
          ~blocks=observedBlocks,
          ~ecosystem=Evm,
          items
          ->Array.flatMap(item => {
            let (registrations, eventConfigOf) = switch item.event {
            | None =>
              let {plain, registering, eventConfig} =
                state.mockRegistrationsRef.contents->Option.getOrThrow(
                  ~message="MockSource on-event registration was not installed before resolving items",
                )
              ([item.contractRegister->Option.isSome ? registering : plain], _ => eventConfig)
            | Some(event) =>
              let name = (registration: Core.compiledEvent) =>
                `${registration.contractName}.${registration.eventName}`
              let eventConfigOf = (registration: Core.compiledEvent) =>
                (
                  state.contractsRef.contents
                  ->Array.find(contract => contract.name === registration.contractName)
                  ->Option.getOrThrow
                ).events
                ->Array.find(eventConfig => eventConfig.name === registration.eventName)
                ->Option.getOrThrow
              // Like a real source, one item per handler registered for the event.
              switch state.chainRegistrationsRef.contents->Array.filter(registration =>
                registration->name === event
              ) {
              | [] =>
                JsError.throwWithMessage(
                  `An item names event "${event}", but chain ${chainId->ChainId.toString} has no handler registered for it. Registered: ${state.chainRegistrationsRef.contents
                    ->Array.map(registration => `"${registration->name}"`)
                    ->Utils.Set.fromArray
                    ->Utils.Set.toArray
                    ->Array.join(", ")}`,
                )
              | registrations => (registrations, eventConfigOf)
              }
            }
            switch registrations->Array.filter(registration =>
              item->isFetchedFor(registration, ~selection, ~addressSet)
            ) {
            | [] =>
              droppedItems
              ->Array.push(
                `block ${item.blockNumber->Int.toString} log ${item.logIndex->Int.toString} from ${item.srcAddress->Option.getOr(
                    "",
                  )} by partition ${partitionId} at ${fromBlock->Int.toString}..${latestFetchedBlockNumber->Int.toString}`,
              )
              ->ignore
              []
            | fetched =>
              fetched->Array.map(registration =>
                makeEventItem(item, registration, ~eventConfig=registration->eventConfigOf)
              )
            }
          })
          ->Array.concat(
            blocks->Array.flatMap(({blockNumber, ?blockFields}) =>
              selection.onBlockRegistrations
              ->Array.filter(reg => reg->BlockItem.runsOn(~blockNumber, ~chainStartBlock=0))
              ->Array.map(registration => BufferPage.SourceBlock({
                registrationIndex: registration.index,
                blockNumber,
                block: Dict.fromArray([
                  ("number", blockNumber->(Utils.magic: int => unknown)),
                  ("timestamp", blockNumber->(Utils.magic: int => unknown)),
                  ("hash", mockBlockHash(blockNumber)->(Utils.magic: string => unknown)),
                ])
                ->Dict.assign(blockFields->Option.getOr(Dict.make()))
                ->(Utils.magic: dict<unknown> => Internal.eventBlock),
              }))
            ),
          ),
        ),
      ),
      latestFetchedBlockNumber,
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
      | Respond(response) => (query, Ok(response), true)
      | RespondWith(respond) => (query, Ok(respond(query)), true)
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
      | Ok(response) => (query->control).respond(response)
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
      ~isRegisteringContracts as registering,
      ~isIndexedAt as gate,
    ) => {
      waitUntilIdle := wait
      progressBlock := progress
      isRegisteringContracts := registering
      isIndexedAt := gate
    },
    drainPendingItemsQueries: (~latestFetchedBlockNumber=?) =>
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
      ),
    getBlockHashesCalls,
    resolveGetBlockHashes: blockHashes =>
      ledger
      ->Ledger.settleAllBlockHashLookups("resolveGetBlockHashes")
      ->settleBlockHashLookups(((resolve, _)) => resolve(blockHashes->blockHashesResponse)),
    failGetBlockHashes: (failure, ~requestStats=[]) =>
      ledger
      ->Ledger.settleAllBlockHashLookups("failGetBlockHashes")
      ->settleBlockHashLookups(((resolve, _)) =>
        resolve({Source.result: Error(failure), requestStats})
      ),
    throwGetBlockHashes: message =>
      ledger
      ->Ledger.settleAllBlockHashLookups("throwGetBlockHashes")
      ->settleBlockHashLookups(((_, reject)) => reject(JsError.make(message))),
    expectBlockHashLookup: async ({blockNumbers, reply}, ~within=2000.) => {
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
      [id]->settleBlockHashLookups(((resolve, _)) => resolve(reply->blockHashesResponse))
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
    source: {
      let getBlockHashes =
        methods->Array.includes(#getBlockHashes)
          ? Some(
              blockNumbers => {
                getBlockHashesCalls->Array.push(blockNumbers)->ignore
                let id = ledger->Ledger.takeBlockHashLookup(blockNumbers)
                let promise = Promise.make((resolve, reject) =>
                  blockHashCallers->Map.set(id, (resolve, reject))
                )
                notifyArrival()
                promise
              },
            )
          : None
      let source: Source.t = {
        name: "MockSource",
        sourceFor,
        poweredByHyperSync: false,
        pollingInterval,
        getHeight: implement(#getHeightOrThrow, () => {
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
        }),
        implementation: {
          getBlockHashes,
          getItems: implement(#getItemsOrThrow, (
            ~fromBlock,
            ~toBlock,
            ~addressSet,
            ~reorgableFrom,
            ~knownHeight,
            ~isHeadFetching as _,
            ~partitionId,
            ~selection,
            ~retry,
          ) => {
            let addresses = addressSet->AddressSet.addresses
            let id =
              ledger->Ledger.takeItemsQuery(
                partitionId,
                fromBlock,
                toBlock->Null.fromOption,
                retry,
                addresses->Array.map(address => address->Address.toString->String.toLowerCase),
                knownHeight,
              )
            note(
              `items query ${fromBlock->Int.toString}..${toBlock->Option.mapOr("", toBlock =>
                  toBlock->Int.toString
                )} (partition ${partitionId})`,
            )
            let promise = Promise.make((resolve, reject) => {
              let query: pendingItemsQuery = {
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
                switch pendingItemsQueries->Array.indexOf(query) {
                | -1 => ()
                | index =>
                  pendingItemsQueries->Array.splice(~start=index, ~remove=1, ~insert=[])->ignore
                }
              }
              let queryControl = {
                respond: response => {
                  // Built first, so a reply that can't be built leaves the query pending.
                  let built = makeItemsResponse(
                    response,
                    ~partitionId,
                    ~fromBlock,
                    ~toBlock,
                    ~knownHeight,
                    ~selection,
                    ~addressSet,
                  )
                  settle()
                  resolve({
                    Source.result: Ok(built),
                    requestStats: response.requestStats->Option.getOr([]),
                  })
                },
                fail: (failure, ~requestStats) => {
                  settle()
                  resolve({Source.result: Error(failure), requestStats})
                },
                throw: exn => {
                  settle()
                  reject(exn)
                },
              }
              query
              ->Utils.Object.definePropertyWithValue("__id", {enumerable: false, value: id})
              ->Utils.Object.definePropertyWithValue(
                "addresses",
                {enumerable: false, value: addresses},
              )
              ->Utils.Object.definePropertyWithValue(
                "reorgableFrom",
                {enumerable: false, value: reorgableFrom},
              )
              ->Utils.Object.definePropertyWithValue(
                "selection",
                {enumerable: false, value: selection},
              )
              ->Utils.Object.definePropertyWithValue(
                "__control",
                {enumerable: false, value: queryControl},
              )
              ->ignore
              queriesById->Map.set(id, query)
              pendingItemsQueries->Array.push(query)
            })
            notifyArrival()
            promise
          }),
          onReorg: () => ledger->Ledger.recordReorg,
          createHeightSubscription: ?switch methods->Array.includes(#createHeightSubscription) {
          | true =>
            Some(
              (~clock as _, ~onHeight, ~onStatus) => {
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
              },
            )
          | false => None
          },
        },
      }
      setMockSourceState(source, state)
      source
    },
  }
}
