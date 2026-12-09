// Prune of stale entity-history rows below the safe checkpoint.
//
// Pruning must never run concurrently with a write to the same entity's history
// table: the prune's anchor deletion relies on "no history after the safe
// checkpoint", which a concurrently committing batch can falsify, losing the
// anchor and breaking a later rollback. The write loop enforces the safety by
// running the concurrent group only for entities absent from the batch being
// written (and awaiting it before the next write starts), and the forced group
// alone after the write.

let maxEntitiesPerWrite = 5
let forcedIntervalMultiplier = 5.

type targets = {
  safeCheckpoints: CheckpointSequence.checkpointBoundsByChain,
  concurrent: array<Internal.entityConfig>,
  forced: array<Internal.entityConfig>,
  // Whether the checkpoints are due. They are pruned on an interval of their
  // own: with every entity kept in ClickHouse, Postgres has no entity history
  // to prune beside them.
  checkpoints: bool,
  // A rollback's write must not overlap their prune, so beside one they wait
  // for the forced group, after the write.
  isRollback: bool,
}

// Where the checkpoints' last prune is kept, beside the entities' own: `$` can't
// occur in an entity's name.
let checkpointsKey = "$checkpoints"

// Where each chain's history may be pruned back to, or None while nowhere can.
//
// A rollback only ever deletes a chain's rows down to that chain's own floor,
// which is set by its own reorg and so never reaches below its own safe
// checkpoint. Each chain can therefore prune to its own, and a chain with
// nothing safe yet holds only itself back.
//
// Unless the schema has a cross-chain entity: a reorg on any chain then rolls
// every chain back to one checkpoint, which can sit below another chain's safe
// point, so the lowest is the only bound every chain agrees on.
let selectSafeCheckpoints = (state: IndexerState.t) => {
  let sequence = (state->IndexerState.config).checkpointSequence
  let byChain = state->IndexerState.getSafeCheckpointIdByChain
  let safe =
    byChain->Array.filterMap(((chainId, checkpointId)) =>
      checkpointId->Option.map(checkpointId => (chainId, checkpointId))
    )
  // Under one shared sequence the bound is the lowest of them, which only
  // exists once every chain has one.
  let hasBound = switch sequence {
  | PerChain => safe->Utils.Array.notEmpty
  | SharedAcrossChains => safe->Array.length === byChain->Array.length
  }
  hasBound ? Some({CheckpointSequence.sequence, byChain: Frontier.fromEntries(safe)}) : None
}

let selectFrom = (
  ~allEntities: array<Internal.entityConfig>,
  ~lastPrunedAtMillis: dict<float>,
  ~writtenEntityNames: Utils.Set.t<string>,
  ~isRollback,
  ~nowMillis,
  ~intervalMillis,
  ~safeCheckpoints,
) => {
  let byOldestPrune = ((a, _), (b, _)) => a -. b
  let toEntities = candidates => candidates->Array.map(((_, entityConfig)) => entityConfig)
  let lastPrunedAtOf = key =>
    lastPrunedAtMillis->Utils.Dict.dangerouslyGetNonOption(key)->Option.getOr(0.)

  let concurrentCandidates = []
  let forcedCandidates = []
  allEntities->Array.forEach(entityConfig => {
    if entityConfig.storage.postgres {
      let lastPrunedAt = lastPrunedAtOf(entityConfig.name)
      if (
        !isRollback &&
        !(writtenEntityNames->Utils.Set.has(entityConfig.name)) &&
        nowMillis -. lastPrunedAt >= intervalMillis
      ) {
        concurrentCandidates->Array.push((lastPrunedAt, entityConfig))
      } else if nowMillis -. lastPrunedAt >= intervalMillis *. forcedIntervalMultiplier {
        forcedCandidates->Array.push((lastPrunedAt, entityConfig))
      }
    }
  })

  let sortedConcurrent = concurrentCandidates->Array.toSorted(byOldestPrune)
  // Concurrent candidates beyond the cap are not selected, so the starved
  // ones among them still qualify for the forced group.
  for idx in maxEntitiesPerWrite to sortedConcurrent->Array.length - 1 {
    let (lastPrunedAt, _) = sortedConcurrent->Array.getUnsafe(idx)
    if nowMillis -. lastPrunedAt >= intervalMillis *. forcedIntervalMultiplier {
      forcedCandidates->Array.push(sortedConcurrent->Array.getUnsafe(idx))
    }
  }

  {
    safeCheckpoints,
    concurrent: sortedConcurrent->Array.slice(~start=0, ~end=maxEntitiesPerWrite)->toEntities,
    forced: forcedCandidates
    ->Array.toSorted(byOldestPrune)
    ->Array.slice(~start=0, ~end=maxEntitiesPerWrite)
    ->toEntities,
    checkpoints: nowMillis -. lastPrunedAtOf(checkpointsKey) >= intervalMillis,
    isRollback,
  }
}

let select = (state: IndexerState.t, ~writtenEntityNames, ~isRollback) => {
  let config = state->IndexerState.config
  let anyChainSavesHistory =
    state
    ->IndexerState.runtime
    ->Runtime.shouldSaveHistory
    ->Array.some(chain => chain.shouldSaveHistory)
  if config->HistoryPolicy.mayPrune(~anyChainSavesHistory) {
    state
    ->selectSafeCheckpoints
    ->Option.map(safeCheckpoints =>
      selectFrom(
        ~allEntities=(state->IndexerState.config).userEntities,
        ~lastPrunedAtMillis=state->IndexerState.lastPrunedAtMillis,
        ~writtenEntityNames,
        ~isRollback,
        ~nowMillis=Date.now(),
        ~intervalMillis=config.env.throttle.pruneStaleDataIntervalMillis->Int.toFloat,
        ~safeCheckpoints,
      )
    )
  } else {
    None
  }
}

let pruneEntity = async (
  state: IndexerState.t,
  ~entityConfig: Internal.entityConfig,
  ~safeCheckpoints,
) => {
  let storage = state->IndexerState.storage
  let timeRef = Performance.now()
  // Recorded for failures too, so a failing prune retries on the same
  // interval instead of on every write.
  state->IndexerState.lastPrunedAtMillis->Dict.set(entityConfig.name, Date.now())
  switch await storage.pruneStaleEntityHistory(~entityConfig, ~safeCheckpoints) {
  | () =>
    state->IndexerState.recordHistoryPrune(
      ~timeSeconds=Performance.secondsSince(timeRef),
      ~entityName=entityConfig.name,
    )
  | exception exn =>
    // Pruning is cleanup; a failure must not fail the write loop.
    state
    ->IndexerState.logger
    ->Logger.error(
      `Failed to prune stale entity history`,
      ~params={
        "entityName": entityConfig.name,
        "safeCheckpoints": safeCheckpoints,
        "err": exn->Utils.prettifyExn,
      },
    )
  }
}

let pruneEntities = (state: IndexerState.t, ~entities, ~safeCheckpoints) =>
  entities->Utils.Array.awaitEach(entityConfig =>
    state->pruneEntity(~entityConfig, ~safeCheckpoints)
  )

let pruneCheckpoints = async (state: IndexerState.t, ~safeCheckpoints) => {
  state->IndexerState.lastPrunedAtMillis->Dict.set(checkpointsKey, Date.now())
  switch await (state->IndexerState.storage).pruneStaleCheckpoints(~safeCheckpoints) {
  | () => ()
  | exception exn =>
    state
    ->IndexerState.logger
    ->Logger.error(
      `Failed to prune stale checkpoints`,
      ~params={"safeCheckpoints": safeCheckpoints, "err": exn->Utils.prettifyExn},
    )
  }
}

let runConcurrent = async (state: IndexerState.t, ~targets) =>
  switch targets {
  | Some({safeCheckpoints, concurrent, checkpoints, isRollback}) =>
    if checkpoints && !isRollback {
      await pruneCheckpoints(state, ~safeCheckpoints)
    }
    await pruneEntities(state, ~entities=concurrent, ~safeCheckpoints)
  | None => ()
  }

let runForced = async (state: IndexerState.t, ~targets) =>
  switch targets {
  | Some({safeCheckpoints, forced, checkpoints, isRollback}) =>
    if checkpoints && isRollback {
      await pruneCheckpoints(state, ~safeCheckpoints)
    }
    await pruneEntities(state, ~entities=forced, ~safeCheckpoints)
  | None => ()
  }
