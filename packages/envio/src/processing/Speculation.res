// A handler's first run in its batch, when its policy says it is worth one.
// Every handler of the batch runs at once, so their loads go out together. A
// speculative run records what it read and holds what it wrote. Then, in event
// order, the batch keeps a run that read nothing an earlier event wrote since,
// and runs any other again.

type read =
  // Entities are read-only, so the one the run was given stays the table's
  // latest while nothing replaced it.
  | ById({table: InMemoryTable.Entity.t, key: string, seen: option<Internal.entity>})
  // A filter is checked by table: any handler write to it since invalidates it.
  | ByFilter({table: InMemoryTable.Entity.t, handlerWrites: int})

// Held until the batch reaches the run's event and keeps it.
type heldWrite = {
  table: InMemoryTable.Entity.t,
  change: Change.t<Internal.entity>,
}

type heldEffectCall = {effectName: string, call: HostState.effectCall}

// Per handler: whether its first runs are worth speculating on. A speculative
// run that isn't kept costs more than a preload run, which drops its writes
// and records nothing, so a handler whose speculative runs are mostly not kept
// gets preload runs, with a speculative one every `probeInterval` runs to
// notice when that changes. Outcomes decay, so recent batches weigh most.
module Policy = {
  type t = {
    mutable speculated: int,
    mutable kept: int,
    mutable runsSinceProbe: int,
  }

  let make = () => {speculated: 0, kept: 0, runsSinceProbe: 0}

  let probeInterval = 16
  let outcomeWindow = 1024

  let shouldSpeculate = (policy: t) =>
    if policy.kept * 2 >= policy.speculated {
      true
    } else {
      policy.runsSinceProbe = policy.runsSinceProbe + 1
      if policy.runsSinceProbe >= probeInterval {
        policy.runsSinceProbe = 0
        true
      } else {
        false
      }
    }

  let recordOutcome = (policy: t, ~kept) => {
    policy.speculated = policy.speculated + 1
    if kept {
      policy.kept = policy.kept + 1
    }
    if policy.speculated >= outcomeWindow {
      policy.speculated = policy.speculated / 2
      policy.kept = policy.kept / 2
    }
  }
}

type t = {
  reads: array<read>,
  writes: array<heldWrite>,
  // Set when the run can't be kept whatever it read: it read
  // `context.isPreload`, logged, threw, used its context once resolved, or read
  // an entity or filtered a table it holds writes to.
  mutable mustRunAgain: bool,
  // How long the run took, recorded as its event's handler time if it's kept.
  mutable seconds: float,
  // The `context.effect` calls the run made, recorded if it's kept. Only a
  // test indexer records calls, so the array is made on the first one.
  mutable effectCalls: option<array<heldEffectCall>>,
  policy: Policy.t,
}

let make = (~policy) => {
  reads: [],
  writes: [],
  mustRunAgain: false,
  seconds: 0.,
  effectCalls: None,
  policy,
}

let holdEffectCall = (speculation: t, call: heldEffectCall) =>
  switch speculation.effectCalls {
  | Some(calls) => calls->Array.push(call)
  | None => speculation.effectCalls = Some([call])
  }

// Whether the run holds a write to `key`. A first run doesn't read its own
// writes back, so one that reads an entity it wrote can't be kept. The key is
// worked out here rather than held with each write: most handlers write without
// reading back.
let holdsWriteTo = (speculation: t, ~table: InMemoryTable.Entity.t, ~key) =>
  speculation.writes->Array.some(write =>
    write.table === table && table.entityIdToKey(write.change->Change.getEntityId) === key
  )

// Whether the run is kept, decided once the batch has reached its event, with
// every earlier event's writes in the tables. Feeds its handler's policy.
let settle = (speculation: t) => {
  let kept =
    !speculation.mustRunAgain &&
    speculation.reads->Array.every(read =>
      switch read {
      | ById({table, key, seen}) =>
        table.latestEntityChangeById
        ->Utils.Map.get(key)
        ->Option.flatMap(InMemoryTable.Entity.mapChangeToEntity) === seen
      | ByFilter({table, handlerWrites}) => table.handlerWrites === handlerWrites
      }
    )
  speculation.policy->Policy.recordOutcome(~kept)
  kept
}
