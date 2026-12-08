// A source implemented in JavaScript (a test's, or `simulate`'s), as the fetch
// loop in Rust reaches it: each call arrives through `dispatch`, and its answer
// goes back with the call's id. Production sources are Rust's own and never come
// through here.

type native

type itemsQuery = {
  fromBlock: int,
  toBlock?: int,
  partitionId: string,
  onEventRegistrationIndexes: array<int>,
  onBlockRegistrationIndexes: array<int>,
  onTransactionRegistrationIndexes: array<int>,
  clientFilteredContracts?: array<string>,
  retry: int,
  reorgableFrom?: int,
  knownHeight: int,
  isHeadFetching: bool,
}

// Every kind arrives as an object, so `OnReorg` carries a payload ReScript
// would otherwise spell as a bare string.
@tag("kind")
type call =
  | GetHeight({call: int})
  | GetItems({call: int, query: itemsQuery, addressSet: AddressSet.t})
  | GetBlockHashes({call: int, blockNumbers: array<int>})
  | SetStream({enabled: bool})
  | OnReorg({})

type info = {
  name: string,
  sourceFor: Source.sourceFor,
  pollingInterval: int,
  poweredByHyperSync: bool,
  canReadBlockHashes: bool,
  canStream: bool,
}

@send external makeNative: (Core.jsSourceCtor, info, Clock.native, call => unit) => native = "make"
@send
external answerHeight: (
  native,
  int,
  option<int>,
  option<Source.failure>,
  array<Source.requestStat>,
) => unit = "answerHeight"
@send
external answerItems: (
  native,
  int,
  option<BufferPage.t>,
  option<int>,
  option<int>,
  option<Source.failure>,
  array<Source.requestStat>,
) => unit = "answerItems"
@send
external answerBlockHashes: (
  native,
  int,
  option<BufferPage.t>,
  option<Source.failure>,
  array<Source.requestStat>,
) => unit = "answerBlockHashes"
@send external threw: (native, int, string) => unit = "threw"
@send external pushHeight: (native, int) => unit = "pushHeight"
@send external pushLive: native => unit = "pushLive"
@send external pushDown: (native, string, option<string>) => unit = "pushDown"

// The selection a query names by registration index, as the source reads it.
type resolveSelection = (
  ~onEventRegistrationIndexes: array<int>,
  ~onBlockRegistrationIndexes: array<int>,
  ~onTransactionRegistrationIndexes: array<int>,
  ~clientFilteredContracts: option<array<string>>,
) => FetchState.selection

let unresolvable: resolveSelection = (
  ~onEventRegistrationIndexes as _,
  ~onBlockRegistrationIndexes as _,
  ~onTransactionRegistrationIndexes as _,
  ~clientFilteredContracts as _,
) => JsError.throwWithMessage("This source answers heights only, not items.")

// `then` with both handlers: a throw from `onFulfilled` rejects the promise it
// returns instead of reaching `onRejected`.
@send
external thenOrCatch: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"

let message = exn =>
  switch exn->Utils.exnMessage {
  | Some(message) => message
  | None => "The source threw instead of answering"
  }

let make = (source: Source.t, ~clock: Clock.t, ~resolveSelection: resolveSelection): native => {
  let nativeRef: ref<option<native>> = ref(None)
  let native = () => nativeRef.contents->Option.getUnsafe
  let unsubscribe = ref(None)
  // Only what the source's promise threw is the call's failure. An answer can
  // throw too, for a delivery it ran that threw, and that stays an unhandled
  // rejection rather than a failure of a call already answered.
  let answerWhenSettled = (promise, ~call, answer) =>
    promise->thenOrCatch(answer, exn => native()->threw(call, exn->message))->ignore
  let closeStream = () =>
    switch unsubscribe.contents {
    | Some(stop) =>
      unsubscribe := None
      stop()
    | None => ()
    }
  let dispatch = (call: call) =>
    switch call {
    | GetHeight({call}) =>
      switch source.getHeight() {
      | promise =>
        promise->answerWhenSettled(~call, ({result, requestStats}) =>
          switch result {
          | Ok(height) => native()->answerHeight(call, Some(height), None, requestStats)
          | Error(failure) => native()->answerHeight(call, None, Some(failure), requestStats)
          }
        )
      | exception exn => native()->threw(call, exn->message)
      }
    | GetItems({call, query, addressSet}) =>
      switch source.getItems(
        ~fromBlock=query.fromBlock,
        ~toBlock=query.toBlock,
        ~addressSet,
        ~reorgableFrom=query.reorgableFrom,
        ~knownHeight=query.knownHeight,
        ~isHeadFetching=query.isHeadFetching,
        ~partitionId=query.partitionId,
        ~selection=resolveSelection(
          ~onEventRegistrationIndexes=query.onEventRegistrationIndexes,
          ~onBlockRegistrationIndexes=query.onBlockRegistrationIndexes,
          ~onTransactionRegistrationIndexes=query.onTransactionRegistrationIndexes,
          ~clientFilteredContracts=query.clientFilteredContracts,
        ),
        ~retry=query.retry,
      ) {
      | promise =>
        promise->answerWhenSettled(~call, ({result, requestStats}) =>
          switch result {
          | Ok({page, latestFetchedBlockNumber, knownHeight}) =>
            native()->answerItems(
              call,
              Some(page),
              Some(latestFetchedBlockNumber),
              knownHeight,
              None,
              requestStats,
            )
          | Error(failure) =>
            native()->answerItems(call, None, None, None, Some(failure), requestStats)
          }
        )
      | exception exn => native()->threw(call, exn->message)
      }
    | GetBlockHashes({call, blockNumbers}) =>
      switch source.getBlockHashes {
      | Some(getBlockHashes) =>
        switch getBlockHashes(blockNumbers) {
        | promise =>
          promise->answerWhenSettled(~call, ({result, requestStats}) =>
            switch result {
            | Ok(page) => native()->answerBlockHashes(call, Some(page), None, requestStats)
            | Error(failure) => native()->answerBlockHashes(call, None, Some(failure), requestStats)
            }
          )
        | exception exn => native()->threw(call, exn->message)
        }
      | None => native()->threw(call, "The source can't read block hashes")
      }
    | SetStream({enabled: true}) =>
      closeStream()
      switch source.createHeightSubscription {
      | Some(subscribe) =>
        switch subscribe(
          ~clock,
          ~onHeight=height => native()->pushHeight(height),
          ~onStatus=status =>
            switch status {
            | Live => native()->pushLive
            | Down({reason, ?detail}) => native()->pushDown(reason->Source.downReasonLabel, detail)
            },
        ) {
        | stop => unsubscribe := Some(stop)
        | exception exn =>
          native()->pushDown(Source.TransportError->Source.downReasonLabel, Some(exn->message))
        }
      | None => ()
      }
    | SetStream({enabled: false}) => closeStream()
    | OnReorg(_) => source.onReorg->Option.forEach(onReorg => onReorg())
    }
  let made = Core.getAddon().jsSource->makeNative(
    {
      name: source.name,
      sourceFor: source.sourceFor,
      pollingInterval: source.pollingInterval,
      poweredByHyperSync: source.poweredByHyperSync,
      canReadBlockHashes: source.getBlockHashes->Option.isSome,
      canStream: source.createHeightSubscription->Option.isSome,
    },
    clock.native(),
    dispatch,
  )
  nativeRef := Some(made)
  made
}
