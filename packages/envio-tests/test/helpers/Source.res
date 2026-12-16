// A single backend request a source method actually made (cache/dedup hits
// aren't requests), with the time it took and how much it brought back.
// SourceManager aggregates these per (source, method) into the
// envio_source_request_* and envio_source_response_* metrics.
type requestStat = {
  method: string,
  seconds: float,
  // Blocks the backend returned for this request, before any matching drops
  // them. Absent for methods whose responses aren't measured in blocks, so a
  // zero always means the request came back empty.
  responseBlocks?: int,
}

// Every way a source call can fail that the caller is expected to handle. A
// source never throws for one of these; an exception escaping a source is a
// bug and stops the indexer.
@tag("kind")
type failure =
  // The backend asked to be left alone until its window resets.
  | RateLimited({resetMs: int})
  // The queried block hasn't reached the backend instance that served the
  // request. Load-balanced backends drift from each other around the head, so
  // this is expected there and resolves by retrying.
  | BehindHead({blockNumber: int})
  // Ask again for the same range ending at `toBlock`, with no wait.
  // `attemptedToBlock` is where the refused attempt ended, which tells a
  // suggestion that doesn't narrow anything apart from one that does.
  | NarrowRange({toBlock: int, attemptedToBlock: int})
  // Wait, then ask the same thing again. Without `backoffMillis` the caller's
  // retry schedule decides how long.
  | Backoff({message: string, backoffMillis?: int, cause?: string})
  // This source cannot answer this query, though it is not broken: the caller
  // tries another source for it.
  | WrongSourceForQuery({message: string})
  // This source can never serve the chain's selection, so the caller stops
  // using it.
  | Unusable({message: string, blockNumber?: int})

// A call's result with the requests it made, which count towards the source's
// metrics whether or not the call succeeded.
type outcome<'a> = {result: result<'a, failure>, requestStats: array<requestStat>}

type sourceFor = Sync | Fallback | Realtime

// Why a height subscription's connection ended. Closed, so a consumer decides
// what a failure means by matching on it rather than by recognising a string,
// and so every transport describes an outage in the same words.
type heightSubscriptionDownReason =
  // Ended cleanly after serving long enough to have been worth making: a load
  // balancer moving a connection, and routine.
  | Rotated
  // Ended cleanly without having served: a server dropping connections it
  // ought to be keeping.
  | Closed
  // Delivered nothing at all for a whole staleness window.
  | Stale
  // Sent frames the transport could not read. Alone among these it never heals
  // on its own, which is why consumers tell an operator about it.
  | Unreadable
  // No connection was established to begin with.
  | ConnectFailed
  // The provider refused the subscription.
  | SubscribeRejected
  // The socket itself reported an error.
  | TransportError
  // Refused with an HTTP status, which is the whole of what an SSE stream is
  // told about a refusal.
  | Http(int)
  // The consumer gave the source up. Not an outage, but the connection is gone
  // and a count that omitted it would leave the source looking connected.
  | Unsubscribed

// Bounded, so it is safe as a metric label. Whatever the provider said about
// one failure belongs in `detail` and in a log line, never here.
let downReasonLabel = reason =>
  switch reason {
  | Rotated => "rotated"
  | Closed => "closed"
  | Stale => "stale"
  | Unreadable => "unreadable"
  | ConnectFailed => "connect-failed"
  | SubscribeRejected => "subscribe-rejected"
  | TransportError => "error"
  | Http(code) => `http-${code->Int.toString}`
  | Unsubscribed => "unsubscribed"
  }

// Connection state of a height subscription, reported by every transport.
// `Down` repeats on each failed retry while the stream stays broken, and `Live`
// fires on every (re)connect, so consumers must treat both as idempotent.
// `detail` is whatever the provider said for this one failure: an error
// message, or the frame nobody could read.
type heightSubscriptionStatus = Live | Down({reason: heightSubscriptionDownReason, detail?: string})
