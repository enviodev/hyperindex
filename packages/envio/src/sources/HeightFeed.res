// A source's current height, kept in Rust (`cli/src/sources/heights`): polled,
// or pushed by a height stream while one is connected. Callers register a wait
// and get called back with the first height above it; they never learn which
// path answered.
//
// A production source's feed and streams run wholly in Rust. A source
// implemented in JavaScript, a test's or the simulate source, is asked for its
// height and opens its stream through the feed's `dispatch`.
//
// Each call below that can set something off passes `dispatch`, and Rust runs
// what it set off before the call returns, in order. What the feed sets off on
// its own (a timer, a Rust source's answer) reaches `dispatch` a turn later.

type native
type nativeWaiter

@tag("kind")
type call =
  // Call the wait's callback.
  | Answer({waiterId: int, height: int})
  // Ask the JavaScript source for its height.
  | RequestHeight({request: int})
  // Open or close the JavaScript source's stream.
  | SetStream({enabled: bool})

type t = {native: native, dispatch: call => unit, logger: Logger.t}

// The wait a failing poll earns: `initialMillis` first, then
// `initialMillis * n * backoffMultiplicative` on the n-th retry, never past
// `maxMillis`.
type retrySchedule = {initialMillis: int, backoffMultiplicative: int, maxMillis: int}

type options = {
  pollTimeoutMillis: int,
  retryInitialMillis: int,
  retryBackoffMultiplicative: int,
  retryMaxMillis: int,
}

type jsSource = {name: string, pollingInterval: int, canStream: bool}

type wait = {waiterId: int, knownHeight: int, intervalMillis: int, pollsBehindStream: bool}

type disconnects = {reason: string, count: int}
type nativeSample = {connectCount: int, disconnects: array<disconnects>}

@send
external forSource: (
  Core.heightFeedCtor,
  Source.native,
  options,
  Clock.native,
  call => unit,
  Logger.native,
  array<string>,
) => native = "forSource"
@send
external forJsSource: (
  Core.heightFeedCtor,
  jsSource,
  options,
  Clock.native,
  call => unit,
  Logger.native,
  array<string>,
) => native = "forJsSource"
@get external nativeKnownHeight: native => int = "knownHeight"
@send external nativeSample: native => Null.t<nativeSample> = "sample"
type requestTotals = {
  method: string,
  count: int,
  seconds: float,
  responseBlocks: Null.t<int>,
  emptyResponseCount: int,
}
@send external nativeTakeRequestTotals: native => array<requestTotals> = "takeRequestTotals"
@send external nativeRecordHeight: (native, int, call => unit) => unit = "recordHeight"
@send external nativeEnableStream: (native, call => unit) => unit = "enableStream"
@send external nativeStop: (native, call => unit) => unit = "stop"
@send
external nativeOnHeightAbove: (native, wait, call => unit) => nativeWaiter = "onHeightAbove"
@send
external resolveHeight: (native, int, ChainSources.heightAnswer, call => unit) => unit =
  "resolveHeight"
@send external heightThrew: (native, int, string, call => unit) => unit = "heightThrew"
@send external pushHeight: (native, int, call => unit) => unit = "pushHeight"
@send external pushLive: (native, call => unit) => unit = "pushLive"
@send external pushDown: (native, string, option<string>, call => unit) => unit = "pushDown"
@send external nativeUnsubscribe: (nativeWaiter, call => unit) => unit = "unsubscribe"
@send external nativeDistrustStream: (nativeWaiter, call => unit) => unit = "distrustStream"
@send external nativeSetInterval: (nativeWaiter, int) => unit = "setInterval"

module WeakRef = {
  type t<'a>
  @new external make: 'a => t<'a> = "WeakRef"
  @send external deref: t<'a> => Nullable.t<'a> = "deref"
}

// Every live wait's callback, across feeds.
let callbacks: Map.t<int, int => unit> = Map.make()
let nextWaiterId = ref(0)

// Each wait is answered once: its callback leaves the map as it runs, so a wait
// unsubscribed before Rust's answer arrived is never called.
let answer = (~waiterId, ~height) =>
  switch callbacks->Map.get(waiterId) {
  | Some(callback) =>
    callbacks->Map.delete(waiterId)->ignore
    callback(height)
  | None => ()
  }

let toHeightAnswer = (outcome: Source.outcome<int>): ChainSources.heightAnswer =>
  switch outcome {
  | {result: Ok(height), requestStats} => Height({height, requestStats})
  | {result: Error(failure), requestStats} => Failed({failure, requestStats})
  }

let make = (
  ~source: Source.t,
  ~logger: Logger.t,
  ~retry: retrySchedule,
  ~pollTimeoutMillis,
  ~clock: Clock.t,
): t => {
  let options = {
    pollTimeoutMillis,
    retryInitialMillis: retry.initialMillis,
    retryBackoffMultiplicative: retry.backoffMultiplicative,
    retryMaxMillis: retry.maxMillis,
  }
  let ctor = Core.getAddon().heightFeed
  // Weak: Rust holds `dispatch` for as long as the feed lives, and a strong
  // reference back to the feed from here would keep both forever. Set before
  // Rust can dispatch anything that needs the feed: nothing is dispatched
  // while it is being built.
  let nativeRef = ref(None)
  let withNative = use =>
    nativeRef.contents->Option.forEach(weak => weak->WeakRef.deref->Nullable.forEach(use))
  let closeStream = ref(None)
  let rec dispatch = call =>
    switch call {
    | Answer({waiterId, height}) => answer(~waiterId, ~height)
    | RequestHeight({request}) =>
      let threw = exn =>
        withNative(native =>
          native->heightThrew(request, exn->Utils.prettifyExn->String.make, dispatch)
        )
      // A source that throws rather than rejecting is answered the same way.
      switch source.getHeight() {
      | promise =>
        promise
        ->Promise.thenResolve(outcome =>
          withNative(native => native->resolveHeight(request, outcome->toHeightAnswer, dispatch))
        )
        ->Promise.catch(exn => {
          threw(exn)
          Promise.resolve()
        })
        ->Promise.ignore
      | exception exn => threw(exn)
      }
    | SetStream({enabled: true}) =>
      source.createHeightSubscription->Option.forEach(createSubscription =>
        closeStream :=
          Some(
            createSubscription(
              ~clock,
              ~onHeight=height => withNative(native => native->pushHeight(height, dispatch)),
              ~onStatus=status =>
                withNative(native =>
                  switch status {
                  | Live => native->pushLive(dispatch)
                  | Down({reason} as down) =>
                    native->pushDown(reason->Source.downReasonLabel, down.detail, dispatch)
                  }
                ),
            ),
          )
      )
    | SetStream({enabled: false}) =>
      closeStream.contents->Option.forEach(close => close())
      closeStream := None
    }
  let native = switch source.native {
  | Some(sourceNative) =>
    ctor->forSource(
      sourceNative,
      options,
      clock.native(),
      dispatch,
      logger.output.native,
      logger.boundFieldsJson,
    )
  | None =>
    ctor->forJsSource(
      {
        name: source.name,
        pollingInterval: source.pollingInterval,
        canStream: source.createHeightSubscription->Option.isSome,
      },
      options,
      clock.native(),
      dispatch,
      logger.output.native,
      logger.boundFieldsJson,
    )
  }
  nativeRef := Some(WeakRef.make(native))
  {native, dispatch, logger: logger->Logger.withFields({"source": source.name})}
}

type streamSample = {connectCount: int, disconnectsByReason: array<(string, int)>}

let knownHeight = (feed: t) => feed.native->nativeKnownHeight

// None until the feed has asked for a stream, so a chain that only ever polls
// renders none of the height stream families.
let sample = (feed: t): option<streamSample> =>
  feed.native
  ->nativeSample
  ->Null.toOption
  ->Option.map(({connectCount, disconnects}) => {
    connectCount,
    disconnectsByReason: disconnects->Array.map(({reason, count}) => (reason, count)),
  })

// The requests the feed made since the last call, for the source's metrics.
let takeRequestTotals = (feed: t) => feed.native->nativeTakeRequestTotals

// A height another part of the indexer observed for this source. If a wait is
// in flight, it can settle it.
let recordHeight = (feed: t, height) => feed.native->nativeRecordHeight(height, feed.dispatch)

// Explicit and lazy: a caller subscribes when it starts wanting heights in
// realtime. Idempotent.
let enableStream = (feed: t) => feed.native->nativeEnableStream(feed.dispatch)

// Closes the stream of a benched source, which is never asked for one again.
// Whoever is still waiting keeps being polled for.
let stop = (feed: t) => feed.native->nativeStop(feed.dispatch)

type waiter = {id: int, native: nativeWaiter, dispatch: call => unit}

// Calls `onHeight` once, at the first height above `knownHeight`: from a push, a
// poll or a recorded height, or before returning when the feed is already past
// it.
let onHeightAbove = (
  feed: t,
  ~knownHeight,
  ~intervalMillis,
  ~onHeight,
  ~pollsBehindStream=false,
): waiter => {
  nextWaiterId := nextWaiterId.contents + 1
  let id = nextWaiterId.contents
  callbacks->Map.set(id, height =>
    try onHeight(height) catch {
    | exn =>
      feed.logger->Logger.error(
        "A height waiter threw. Dropping it rather than losing the height for the others.",
        ~params={"err": exn->Utils.prettifyExn},
      )
    }
  )
  let native =
    feed.native->nativeOnHeightAbove(
      {waiterId: id, knownHeight, intervalMillis, pollsBehindStream},
      feed.dispatch,
    )
  {id, native, dispatch: feed.dispatch}
}

// Every function below acts on this waiter alone, and does nothing once it has
// been answered or removed.
let unsubscribe = (waiter: waiter) => {
  callbacks->Map.delete(waiter.id)->ignore
  waiter.native->nativeUnsubscribe(waiter.dispatch)
}

// Stop taking a connected stream's word for it and poll alongside it until it
// delivers something: a transport that keeps its keep-alives flowing while its
// heights stop is the one failure its own staleness detector cannot see.
let distrustStream = (waiter: waiter) => waiter.native->nativeDistrustStream(waiter.dispatch)

// Takes effect from the next poll's sleep.
let setInterval = (waiter: waiter, intervalMillis) =>
  waiter.native->nativeSetInterval(intervalMillis)
