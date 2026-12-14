// What the delivery loop keeps: the deliveries handlers called, waiting for
// the write that saves them, and the saved ones it sends. Data only, so the
// host state can hold it; `DeliveryLoop` is what acts on it.

// A call of an effect with mode "durableDeliveryAfterCommit", waiting for the
// write that saves it with the block that made it.
type queued = {
  effect: Internal.effect,
  chainId: ChainId.t,
  // The handler's block, or for onRollback the rollback's diff.
  block: ChangeBlock.t,
  // Called from onRollback: sent before any later delivery of its chain.
  isRollbackBoundary: bool,
  input: Internal.effectInput,
  // The input as saved: JSON text.
  inputJson: string,
  // Unix milliseconds.
  requestedAt: float,
}

// A saved delivery, pending until an attempt of its function succeeds or it is
// given up.
type rec row = {
  // Its effect and chain. A delivery called from onRollback is held in
  // `boundaries` instead of its lane's window.
  lane: lane,
  checkpointId: Internal.checkpointId,
  index: int,
  isRollbackBoundary: bool,
  input: Internal.effectInput,
  // The input as saved: JSON text.
  inputJson: string,
  mutable attemptCount: int,
  // Unix milliseconds.
  mutable firstAttemptedAt: option<float>,
  // Waiting out the backoff after a failed attempt, until its retry timer
  // fires. A flag, not a time: a Node timer can fire a little before the
  // monotonic clock reaches the time it was armed for.
  mutable isBackingOff: bool,
  mutable isAttempting: bool,
  // A rollback removed its block while an attempt was on the way. The attempt
  // finishes, and nothing is tried again.
  mutable isCancelled: bool,
}

// One effect's deliveries on one chain, read from storage a window at a time.
and lane = {
  effect: Internal.effect,
  effectId: int,
  chainId: ChainId.t,
  // What the window holds and has not finished.
  rows: Set.t<row>,
  // The last key the window took, from a read or a commit.
  mutable cursor: option<(Internal.checkpointId, int)>,
  // Storage holds pending rows past the cursor.
  mutable hasMore: bool,
  mutable isReading: bool,
  // Counts the rollbacks of the chain. A read that began before one may hold
  // rows the rollback cancelled, so it is read again.
  mutable rollbacks: int,
}

type outcome = {
  row: row,
  // Unix milliseconds.
  firstAttemptedAt: float,
  error: option<string>,
}

type outcomes = {
  succeeded: array<outcome>,
  failed: array<outcome>,
  givenUp: array<outcome>,
}

type state =
  // Not started, or a run that sends nothing: createTestIndexer only lists
  // the calls.
  | Idle
  // Registering the effects and reading what is pending.
  | Starting(promise<unit>)
  | Running

type t = {
  mutable queued: array<queued>,
  mutable state: state,
  // The id storage gave each effect, by name.
  effectIds: Map.t<string, int>,
  // By `laneKey`.
  lanes: Map.t<string, lane>,
  // Pending deliveries called from onRollback, by chain, in key order.
  boundaries: Map.t<ChainId.t, array<row>>,
  // A rollback is on its way: nothing starts until its write commits.
  mutable isPaused: bool,
  // Waiting for the one `recordDeliveryOutcomes` at a time.
  mutable outcomes: outcomes,
  mutable isRecording: bool,
  mutable drainWaiters: array<unit => unit>,
}

let emptyOutcomes = () => {succeeded: [], failed: [], givenUp: []}

let make = () => {
  queued: [],
  state: Idle,
  effectIds: Map.make(),
  lanes: Map.make(),
  boundaries: Map.make(),
  isPaused: false,
  outcomes: emptyOutcomes(),
  isRecording: false,
  drainWaiters: [],
}

let laneKey = (~effectId, ~chainId) => `${effectId->Int.toString}.${chainId->ChainId.toString}`
