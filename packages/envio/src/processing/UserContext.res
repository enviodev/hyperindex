// What every handler run of an indexer shares. The run itself is read from
// the RunScope it was entered with, so one context object serves every run,
// concurrent ones included.
type params = {
  hostState: HostState.t,
  loadManager: LoadManager.t,
  config: Config.t,
  // Refreshed by HandlerRuntime when a batch changes it.
  mutable chains: Internal.chains,
}

let effectContextPrototype = %raw(`Object.create(null)`)
Utils.Object.defineProperty(
  effectContextPrototype,
  "log",
  {
    // Wrap with toMethod so `this` binds to the EffectContext instance.
    get: Utils.toMethod(() =>
      %raw(`this`)->RunScope.effectRunOf->RunScope.effectLogger->Logger.asContextLog
    ),
  },
)
%%raw(`
// Top-level so the getter is created once, not per context. \`this\` is the
// EffectContext instance; only cross-chain contexts install it.
function throwCrossChainChainAccess() {
  throw new Error('context.chain is not available on the cross-chain effect "' + this._effectName + '". Set \`crossChain: false\` in its options to scope the effect to a single chain, then read context.chain.id.');
}
var crossChainChainDescriptor = { get: throwCrossChainChainAccess, enumerable: true };
var EffectContext = function(chainId, effectName, defaultShouldCache, callEffect) {
  this.effect = callEffect;
  this.cache = defaultShouldCache;
  if (chainId === undefined) {
    // Cross-chain: reading context.chain throws, via the shared getter.
    Object.defineProperty(this, "_effectName", { value: effectName });
    Object.defineProperty(this, "chain", crossChainChainDescriptor);
  } else {
    this.chain = { id: chainId };
  }
};
EffectContext.prototype = effectContextPrototype;
`)

@new
external makeEffectContext: (
  ~chainId: option<ChainId.t>,
  ~effectName: string,
  ~defaultShouldCache: bool,
  ~callEffect: (Internal.effect, Internal.effectInput) => promise<Internal.effectOutput>,
) => Internal.effectContext = "EffectContext"

// An effect that didn't state a scope follows the config: cross-chain by
// default, per-chain under `disable_default_cross_chain`.
let isCrossChain = (params: params, effect: Internal.effect) =>
  effect.crossChain->Option.getOr(params.config.defaultCrossChain)

let deliveryResult: promise<Internal.effectOutput> = Promise.resolve(%raw(`undefined`))

// A delivery is saved with the handler's block and sent once that commits, so
// the call returns nothing and starts nothing. Only the run its batch keeps
// saves it.
let callDelivery = (
  params: params,
  ~run: RunScope.handlerRun,
  ~caller: option<(Internal.effect, RunScope.effectRun)>,
  effect: Internal.effect,
  input: Internal.effectInput,
) => {
  switch caller {
  | Some((callerEffect, _)) =>
    JsError.throwWithMessage(
      `The effect "${callerEffect.name}" cannot call "${effect.name}", an effect with mode "${EffectOptions.deliveryMode}": an effect's function also runs ahead of time, before anything is committed. Return the value from "${callerEffect.name}" and call "${effect.name}" from the handler.`,
    )
  | None => ()
  }

  // Saved under its effect's id, which storage gave each effect the handler
  // files created as the run started. A run that sends nothing has no ids.
  let effectId = params.hostState->HostState.effectIdOf(effect)
  if params.hostState->HostState.runsDeliveries && effectId->Option.isNone {
    JsError.throwWithMessage(
      `The effect "${effect.name}" was created after the indexer started, so its deliveries can't be saved. Create every effect with mode "${EffectOptions.deliveryMode}" at the top level of a handler file.`,
    )
  }
  let inputJson = input->S.reverseConvertToJsonStringOrThrow(effect.input)
  effectId->Option.forEach(effectId =>
    run.attempt->HandlerAttempt.onKeep(() =>
      params.hostState->HostState.queueDelivery({
        effectId,
        chainId: run->RunScope.handlerChainId,
        block: run->RunScope.handlerChangeBlock,
        isRollbackBoundary: switch run.subject {
        | Rollback(_) => true
        | Item(_) => false
        },
        inputJson,
      })
    )
  )
  deliveryResult
}

// The indexer exits on an unhandled rejection. A run started ahead may fail
// with a call it made and doesn't await, which is no reason to: the event runs
// again in order.
let asHandledIfAhead = (call: promise<'a>, ~run: RunScope.handlerRun) => {
  let {attempt} = run
  if !attempt.isInOrder {
    let close = _ => attempt.openCalls = attempt.openCalls - 1
    attempt.openCalls = attempt.openCalls + 1
    call->Promise.thenResolve(close)->Promise.catch(exn => exn->close->Promise.resolve)->ignore
  }
  call
}

// A chain-scoped effect always resolves against the chain of the handler run
// that triggered the call, even several effects deep.
//
// In a run started ahead, a failed call aborts its caller: the handler run,
// whose later `context` accesses then throw, or the effect run, whose output
// is then discarded. A run in order that joined a call a run ahead started and
// that aborted calls again.
let rec callEffect = (
  params: params,
  ~run: RunScope.handlerRun,
  ~caller: option<(Internal.effect, RunScope.effectRun)>,
  effect: Internal.effect,
  input: Internal.effectInput,
) =>
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) => params->callDelivery(~run, ~caller, effect, input)
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    params->callRead(~run, ~caller, effect, input)
  }
and callRead = (
  params: params,
  ~run: RunScope.handlerRun,
  ~caller: option<(Internal.effect, RunScope.effectRun)>,
  effect: Internal.effect,
  input: Internal.effectInput,
) => {
  let handlerChainId = run->RunScope.handlerChainId
  let scope = params->isCrossChain(effect) ? Internal.CrossChain : Internal.Chain(handlerChainId)

  switch (caller, scope) {
  | (Some((callerEffect, _)), Chain(_)) if params->isCrossChain(callerEffect) =>
    // A cross-chain effect isn't tied to a single chain, so it has no chain
    // to resolve a chain-scoped child against. Reject before any cache work.
    JsError.throwWithMessage(
      `The cross-chain effect "${callerEffect.name}" cannot call the chain-scoped effect "${effect.name}", because a cross-chain effect isn't tied to a single chain. Make "${effect.name}" cross-chain (\`crossChain: true\`), or make "${callerEffect.name}" chain-scoped (\`crossChain: false\`).`,
    )
  | _ => ()
  }

  let makeContext = () => {
    let effectRun: RunScope.effectRun = {caller: run, effectName: effect.name, sawAbort: false}
    let effectContext = makeEffectContext(
      ~chainId=switch scope {
      | Internal.Chain(chainId) => Some(chainId)
      | Internal.CrossChain => None
      },
      ~effectName=effect.name,
      ~defaultShouldCache=effect.defaultShouldCache,
      ~callEffect=(child, input) =>
        params->callEffect(~run, ~caller=Some((effect, effectRun)), child, input),
    )
    effectContext->RunScope.attachEffectRun(effectRun)
    effectContext
  }
  let cacheKey = input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow
  let isInMemory =
    params.hostState
    ->InMemoryStore.getEffectInMemTable(~effect, ~scope)
    ->InMemoryStore.hasEffectOutput(cacheKey)
  if !isInMemory {
    run.attempt.rows.noteWait(run.attempt)
  }
  let isAhead = !run.attempt.isInOrder
  let call = LoadLayer.loadEffect(
    ~loadManager=params.loadManager,
    ~effect,
    ~effectArgs={
      input,
      makeContext,
      cacheKey,
      chainId: handlerChainId,
      block: run->RunScope.handlerChangeBlock,
      isAhead,
    },
    ~scope,
    ~hostState=params.hostState,
    ~shouldGroup=isAhead,
  )

  // One started ahead waits for an output in memory too, with others' calls.
  if caller->Option.isNone && (isAhead || !isInMemory) {
    run.attempt->HandlerAttempt.watchWait(call)
  }
  if isAhead {
    let aborted = call->Promise.catch(_ => {
      switch caller {
      | Some((_, callerRun)) => callerRun.sawAbort = true
      | None => run.attempt.isAborted = true
      }
      Promise.reject(PreloadAbort.error)
    })
    aborted->asHandledIfAhead(~run)
  } else {
    call->Promise.catch(exn =>
      if exn->PreloadAbort.is {
        params->callEffect(~run, ~caller, effect, input)
      } else {
        // `Promise.catch` hands over a JavaScript error wrapped; the handler
        // must get the effect's own error.
        Promise.reject(exn->Utils.prettifyExn)
      }
    )
  }
}

// A TTL drops an entity's rows whenever ClickHouse merges them, so for one kept
// there alone a read would turn on merge timing rather than on the events.
let expiresUnread = (entityConfig: Internal.entityConfig) =>
  !entityConfig.storage.postgres &&
  entityConfig.storage.clickhouseOptions
  ->Option.flatMap(options => options.ttl)
  ->Option.isSome

let throwExpiresUnread = (entityConfig: Internal.entityConfig, op: string) => {
  let {name} = entityConfig
  JsError.throwWithMessage(
    `context.${name}.${op}() is unavailable: ${name} is kept in ClickHouse alone with a ttl, which drops its rows whenever ClickHouse merges them, so a handler would read it differently from one run to the next. Keep it in Postgres too, with @storage(postgres: true, clickhouse: {...}), or drop the ttl.`,
  )
}

type entityContext = {
  get: string => promise<option<Internal.entity>>,
  getWhere: dict<dict<unknown>> => promise<array<Internal.entity>>,
  getOrThrow: (string, ~message: string=?) => promise<Internal.entity>,
  getOrCreate: Internal.entity => promise<Internal.entity>,
  set: Internal.entity => unit,
  deleteUnsafe: EntityId.t => unit,
}

let makeEntityContext = (params: params, ~entityConfig: Internal.entityConfig) => {
  let prop = entityConfig.name
  // The handler context is always chain-scoped, so a per-chain entity resolves
  // to the chain the handler runs on and a cross-chain one to the shared
  // partition.
  let tableOf = (run: RunScope.handlerRun) =>
    params.hostState->InMemoryStore.getInMemTable(
      ~entityConfig,
      ~scope=entityConfig->InMemoryStore.entityScope(~chainId=run->RunScope.handlerChainId),
    )

  // The row as the run sees it: its own write, else what the batch holds. A
  // row the batch doesn't hold yet is waited for. A read nobody awaits can
  // outlive its batch, and stays with the batch's own table.
  let rec loadFromBatch = (
    run: RunScope.handlerRun,
    ~table: InMemoryTable.Entity.t,
    ~entityKey,
    entityId,
  ) => {
    let attempt = run.attempt
    if attempt.isAbandoned {
      HandlerAttempt.never()
    } else {
      attempt->HandlerAttempt.read(~table, ~entityKey)
      switch table->InMemoryTable.Entity.latestChange(entityKey) {
      | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
      | None =>
        switch attempt.rows.bring(attempt, ById({table, entityId}))->Null.toOption {
        | None => loadFromBatch(run, ~table, ~entityKey, entityId)
        | Some(pending) =>
          attempt->HandlerAttempt.watchWait(pending)
          pending->Promise.then(() => loadFromBatch(run, ~table, ~entityKey, entityId))
        | exception exn => Promise.reject(exn->Utils.prettifyExn)
        }
      }
    }
  }
  // What the run wrote is looked at once, as it asks: what it writes while the
  // row is waited for is not what it asked for.
  let loadByIdIn = (run: RunScope.handlerRun, ~table: InMemoryTable.Entity.t, entityId) => {
    let entityKey = table.entityIdToKey(entityId)
    let ownChange = switch run.attempt->HandlerAttempt.writtenIn(~table) {
    | Some(changes) if !run.attempt.isAbandoned => changes->Utils.Map.get(entityKey)
    | _ => None
    }
    switch ownChange {
    | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
    | None => loadFromBatch(run, ~table, ~entityKey, entityId)
    }
  }
  let loadById = (run: RunScope.handlerRun, entityId: EntityId.t) => {
    run.attempt->HandlerAttempt.noteStep

    // No row has no id, and storage would only say so.
    if entityId->(Utils.magic: EntityId.t => unknown)->EntityFilter.nullish {
      Promise.resolve(None)
    } else {
      loadByIdIn(run, ~table=run->tableOf, entityId)->asHandledIfAhead(~run)
    }
  }

  // `ownChanges` is what the run had written to the table when it asked.
  let rec getWhereWith = (
    run: RunScope.handlerRun,
    ~table: InMemoryTable.Entity.t,
    ~ownChanges: option<Utils.Map.t<string, Change.t<Internal.entity>>>,
    filter: EntityFilter.t,
  ) => {
    let attempt = run.attempt
    if attempt.isAbandoned {
      HandlerAttempt.never()
    } else {
      attempt->HandlerAttempt.filtered(~table)
      let filterKey = filter->EntityFilter.toString(~table=entityConfig.table)
      if !(table->InMemoryTable.Entity.hasIndex)(filterKey) {
        table->InMemoryTable.Entity.tryIndexFromLoadedValues(~filter, ~table=entityConfig.table)
      }
      switch attempt.rows.filterPending(attempt, ~table, ~filterKey) {
      | Some(pending) => run->getWhereOnce(pending, ~table, ~ownChanges, filter)
      | None if (table->InMemoryTable.Entity.hasIndex)(filterKey) =>
        let held = (table->InMemoryTable.Entity.getUnsafeOnIndex)(filterKey)
        switch ownChanges {
        // The run's own writes to the table replace what the batch holds of
        // the same rows.
        | Some(ownChanges) =>
          let matches = filter->EntityFilter.makeMatcher(~table=entityConfig.table)
          let rows =
            held->Array.filter(entity =>
              !(ownChanges->Utils.Map.has(table->InMemoryTable.Entity.getEntityKeyUnsafe(entity)))
            )
          ownChanges->Utils.Map.forEach((change, _) =>
            switch change->InMemoryTable.Entity.mapChangeToEntity {
            | Some(entity) if matches(entity) => rows->Array.push(entity)->ignore
            | _ => ()
            }
          )
          Promise.resolve(rows)
        | None => Promise.resolve(held)
        }
      | None =>
        switch attempt.rows.bring(attempt, ByFilter({table, filter}))->Null.toOption {
        | None => getWhereWith(run, ~table, ~ownChanges, filter)
        | Some(pending) => run->getWhereOnce(pending, ~table, ~ownChanges, filter)
        }
      }
    }
  }
  and getWhereOnce = (run, pending, ~table, ~ownChanges, filter) => {
    run.attempt->HandlerAttempt.watchWait(pending)
    let ownChanges = ownChanges->Option.map(Utils.Map.copy)
    pending->Promise.then(() => getWhereWith(run, ~table, ~ownChanges, filter))
  }
  let getWhereParsed = (run: RunScope.handlerRun, ~table, filter) =>
    getWhereWith(run, ~table, ~ownChanges=run.attempt->HandlerAttempt.writtenIn(~table), filter)
  let getWhere = filter => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    run.attempt->HandlerAttempt.noteStep
    // Rejecting rather than throwing keeps a bad filter failing only its own
    // call, even when the caller batches several with Promise.all.
    switch filter->EntityFilter.parseOrThrow(
      ~entityName=entityConfig.name,
      ~table=entityConfig.table,
    ) {
    | exception exn => Promise.reject(exn->Utils.prettifyExn)
    | filter => getWhereParsed(run, ~table=run->tableOf, filter)
    }->asHandledIfAhead(~run)
  }

  // An onRollback run only reads.
  let writingRunOrThrow = (~op) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    switch run.subject {
    | Rollback(_) =>
      JsError.throwWithMessage(
        `context.${prop}.${op}() is unavailable in indexer.onRollback: the rollback already restored the entities. Only read them there, with get, getOrThrow or getWhere.`,
      )
    | Item(item) => (run, item)
    }
  }

  // Seen by the run's own reads at once, and written to the batch once the
  // batch keeps the run.
  let write = ((run: RunScope.handlerRun, item), ~entityId: EntityId.t, ~entity) => {
    let attempt = run.attempt
    if !attempt.isAbandoned {
      let table = run->tableOf
      let chainId = item->Internal.getItemChainId
      let block = ChangeBlock.Block(item->Internal.getItemBlockNumber)
      attempt->HandlerAttempt.write(
        ~table,
        ~entityKey=table.entityIdToKey(entityId),
        switch entity {
        | Some(entity) => Set({entityId, entity, chainId, block})
        | None => Delete({entityId, chainId, block})
        },
      )
    }
  }

  let set = (entity: Internal.entity) => {
    let (run, _) as writing = writingRunOrThrow(~op="set")
    run.attempt->HandlerAttempt.noteStep
    writing->write(~entityId=entity.id->EntityId.unsafeOfString, ~entity=Some(entity))
  }

  let deleteUnsafe = entityId => {
    let (run, _) as writing = writingRunOrThrow(~op="deleteUnsafe")
    run.attempt->HandlerAttempt.noteStep
    writing->write(~entityId, ~entity=None)
  }

  let entityContext: entityContext = if entityConfig->expiresUnread {
    {
      get: _ => throwExpiresUnread(entityConfig, "get"),
      getWhere: _ => throwExpiresUnread(entityConfig, "getWhere"),
      getOrThrow: (_, ~message as _=?) => throwExpiresUnread(entityConfig, "getOrThrow"),
      getOrCreate: _ => throwExpiresUnread(entityConfig, "getOrCreate"),
      set,
      deleteUnsafe,
    }
  } else {
    let get = entityId =>
      RunScope.currentHandlerRunOrThrow(~prop)->loadById(entityId->EntityId.unsafeOfString)
    {
      get,
      getWhere,
      getOrThrow: (entityId, ~message=?) => {
        let run = RunScope.currentHandlerRunOrThrow(~prop)
        run
        ->loadById(entityId->EntityId.unsafeOfString)
        ->Promise.thenResolve(entity =>
          switch entity {
          | Some(entity) => entity
          | None =>
            JsError.throwWithMessage(
              message->Option.getOr(
                `Entity '${entityConfig.name}' with ID '${entityId}' is expected to exist.`,
              ),
            )
          }
        )
        ->asHandledIfAhead(~run)
      },
      getOrCreate: entity => {
        let run = RunScope.currentHandlerRunOrThrow(~prop)
        run
        ->loadById(entity.id->EntityId.unsafeOfString)
        ->Promise.thenResolve(stored =>
          switch stored {
          | Some(stored) => stored
          | None =>
            // Part of the call: no step of its own the handler took.
            writingRunOrThrow(~op="set")->write(
              ~entityId=entity.id->EntityId.unsafeOfString,
              ~entity=Some(entity),
            )
            entity
          }
        )
        ->asHandledIfAhead(~run)
      },
      set,
      deleteUnsafe,
    }
  }

  Utils.StrictObject.make(
    Utils.StrictObject.makePrototype(op =>
      JsError.throwWithMessage(`Invalid context.${entityConfig.name}.${op} operation.`)
    ),
  )->Utils.StrictObject.assign(entityContext)
}

// One context for every handler run of an indexer.
let makeHandlerContext = (params: params): Internal.handlerContext => {
  let context = Utils.StrictObject.make(
    Utils.StrictObject.makePrototype(prop =>
      JsError.throwWithMessage(
        `Invalid context access by '${prop}' property. ${EntityFilter.codegenHelpMessage}`,
      )
    ),
  )
  let define = (name, get) =>
    context
    ->Utils.Object.defineProperty(
      name,
      {enumerable: true, get: () => get(RunScope.currentHandlerRunOrThrow(~prop=name))},
    )
    ->ignore

  // Lines are held until the batch keeps the run.
  define("log", (run: RunScope.handlerRun) =>
    run
    ->RunScope.handlerLogger
    ->Logger.asContextLog(~holdLine=RunScope.holdLine)
    ->(Utils.magic: Envio.logger => unknown)
  )
  // Reads the run when called, so a kept `context.effect` is refused once its
  // handler resolved, like a kept entity accessor. Recorded for the run the
  // batch keeps.
  let effect = (effect: Internal.effect, input) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop="effect")
    run.attempt->HandlerAttempt.noteStep
    // Recorded before the call starts: building its cache key can throw.
    // createTestIndexer, the only recorder, never runs onRollback.
    switch (params.hostState->HostState.effectCallRecorder, run.subject) {
    | (Some(record), Item(item)) =>
      let call: HostState.effectCall = {input: input}
      run.attempt->HandlerAttempt.onKeep(() =>
        record(
          ~effectName=effect.name,
          ~chainId=item->Internal.getItemChainId,
          ~blockNumber=item->Internal.getItemBlockNumber,
          call,
        )
      )
      switch effect.mode {
      // A delivery returns nothing, so its call lists no output.
      | DurableDeliveryAfterCommit(_) => params->callEffect(~run, ~caller=None, effect, input)
      | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
        params
        ->callEffect(~run, ~caller=None, effect, input)
        ->Promise.thenResolve(output => {
          call->HostState.setEffectCallOutput(output)
          output
        })
        ->asHandledIfAhead(~run)
      }
    | _ => params->callEffect(~run, ~caller=None, effect, input)
    }
  }
  context
  ->Utils.Object.definePropertyWithValue(
    "effect",
    {
      enumerable: true,
      value: effect->(
        Utils.magic: (
          (Internal.effect, Internal.effectInput) => promise<Internal.effectOutput>
        ) => unknown
      ),
    },
  )
  ->ignore
  define("isPreload", run =>
    run.attempt->HandlerAttempt.readIsPreload->(Utils.magic: bool => unknown)
  )
  define("chain", run =>
    params.chains
    ->ChainId.Dict.dangerouslyGetNonOption(run->RunScope.handlerChainId)
    ->(Utils.magic: option<Internal.chainInfo> => unknown)
  )
  params.config.userEntitiesByName->Utils.Dict.forEachWithKey((entityConfig, name) => {
    let entityContext =
      params->makeEntityContext(~entityConfig)->(Utils.magic: entityContext => unknown)
    define(name, _ => entityContext)
  })
  context
}
