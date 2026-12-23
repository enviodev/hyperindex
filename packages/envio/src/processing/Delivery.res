// What the delivery loop keeps: the deliveries handlers called, waiting for
// the write that saves them, and the saved ones it sends. Data only, so the
// host state can hold it; `DeliveryLoop` is what acts on it.

// A call of an effect with mode "durableDeliveryAfterCommit", waiting for the
// write that saves it with the block that made it.
type queued = {
  // The id storage registered its effect under.
  effectId: int,
  chainId: ChainId.t,
  // The handler's block, or for onRollback the rollback's diff.
  block: ChangeBlock.t,
  // Called from onRollback: sent before any later delivery of its chain.
  isRollbackBoundary: bool,
  // The input as saved: JSON text. Every attempt parses it afresh, so what is
  // sent is what is saved, whatever the handler does with its object later.
  inputJson: string,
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
  // The input as saved: JSON text.
  inputJson: string,
  mutable attemptCount: int,
  // Unix milliseconds.
  mutable firstAttemptedAt: option<float>,
  mutable lastAttemptedAt: option<float>,
  mutable state: rowState,
}

// One effect's deliveries on one chain, read from storage a window at a time.
and lane = {
  effect: Internal.effect,
  options: Internal.deliveryOptions,
  effectId: int,
  chainId: ChainId.t,
  // What the window holds and has not finished, in key order.
  rows: Set.t<row>,
  // The last key the window took, from a read or a commit.
  mutable cursor: option<(Internal.checkpointId, int)>,
  // Storage holds pending rows past the cursor.
  mutable hasMore: bool,
  mutable isReading: bool,
  // Counts the rollbacks of the chain. A read that began before one may hold
  // rows the rollback cancelled, so it is read again.
  mutable rollbacks: int,
  // Attempts on their way for rows whose block a rollback removed. The
  // chain's onRollback deliveries wait for them.
  mutable removedAttempting: int,
  // A row waits for the rate limit's next window, which pumps the lane again.
  mutable waitsForWindow: bool,
  // Pending rows storage holds past the cursor.
  mutable unread: int,
  // How `unread` changed since the recount the latest rollback started.
  mutable unreadChangeSinceRecount: int,
  // Rows of the lane, in its window or onRollback deliveries, with an attempt
  // on its way for a block no rollback removed.
  mutable attempting: int,
  // What the lane last added to the effect's queue metric: its pending rows
  // with no attempt on its way, wherever they wait.
  mutable countedInQueue: int,
}

and rowState =
  // Its turn comes when the loop starts it: once nothing holds it back and
  // the rate limit has a slot.
  | Waiting
  // An attempt is on its way. `isBlockRemoved`: a rollback removed its block
  // meanwhile, so the attempt finishes and nothing is tried again.
  | Attempting({isBlockRemoved: bool})
  // Waiting out the backoff after a failed attempt, until its retry timer
  // fires. A state, not a time: a Node timer can fire a little before the
  // monotonic clock reaches the time it was armed for.
  | BackingOff

type outcome = {
  row: row,
  // The row's count with the attempt this outcome ends: a later attempt may
  // have started by the time it is recorded.
  attemptCount: int,
  // Unix milliseconds.
  firstAttemptedAt: float,
  // When the attempt this outcome ends started, and when it ended. Unix
  // milliseconds. One given up before its next attempt has the latest
  // attempt's start, ends when it was given up, and no error: storage keeps
  // the last one.
  lastAttemptedAt: float,
  attemptEndedAt: float,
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
  | Sending

// A chain a rollback is on its way for: nothing of it starts until the write
// that carries the rollback commits.
type paused =
  // What the rollback restores isn't loaded, so no write carries it yet.
  | PreparingRollback
  | WaitingForRollbackWrite

type t = {
  mutable queued: array<queued>,
  mutable state: state,
  paused: Map.t<ChainId.t, paused>,
  // The effects with mode "durableDeliveryAfterCommit" this run created, with
  // their options, by the id storage gave them.
  deliveryEffects: Map.t<int, (Internal.effect, Internal.deliveryOptions)>,
  // By `laneKey`.
  lanes: Map.t<string, lane>,
  // Pending deliveries called from onRollback, by chain, in key order.
  boundaries: Map.t<ChainId.t, array<row>>,
  // Waiting for the one `recordDeliveryOutcomes` at a time.
  mutable outcomes: outcomes,
  mutable isRecording: bool,
  mutable drainWaiters: array<unit => unit>,
}

let emptyOutcomes = () => {succeeded: [], failed: [], givenUp: []}

let make = () => {
  queued: [],
  state: Idle,
  paused: Map.make(),
  deliveryEffects: Map.make(),
  lanes: Map.make(),
  boundaries: Map.make(),
  outcomes: emptyOutcomes(),
  isRecording: false,
  drainWaiters: [],
}

let laneKey = (~effectId, ~chainId) => `${effectId->Int.toString}.${chainId->ChainId.toString}`
