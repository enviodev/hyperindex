// What every handler run of an indexer shares. The run itself is read from
// the RunScope it was entered with, so one context object serves every run,
// concurrent ones included.
type params = {
  hostState: HostState.t,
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

// A chain-scoped effect always resolves against the chain of the handler run
// that triggered the call, even several effects deep.
//
// A failure in an event's first run is forgiven: that run is never the only one.
// So its calls make one attempt, and a failure aborts what made the call: later
// `context` accesses of the run throw, or an effect's output is discarded. The
// run after it calls again, and retries. What a call fails with then is the
// event's to keep: the next run is told at once.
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

  let run = run->RunScope.outlivingSlice
  let {attempt} = run
  let {event} = attempt
  let cacheKey = input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow
  let callKey = `${effect.name} ${cacheKey}`
  let block = run->RunScope.handlerChangeBlock
  let isAhead = switch attempt.kind {
  | Ahead(_) => true
  | Front(_) => false
  }
  let outputs = params.hostState->InMemoryStore.getEffectInMemTable(~effect, ~scope)
  let isInMemory = outputs->InMemoryStore.hasEffectOutput(cacheKey)
  if isAhead && isInMemory {
    outputs->InMemoryStore.keepEffectOutputFor(~chainId=handlerChainId, ~block, cacheKey)
  }
  let failed = switch caller {
  | None if !isInMemory => event->HandlerEvent.failedCall(callKey)
  | _ => None
  }
  switch (failed, attempt.kind) {
  | (Some(exn), Front(_)) => attempt->HandlerAttempt.handled(Promise.reject(exn))
  | _ =>
    let isForgiven = switch (caller, attempt.kind) {
    | (Some((_, {isForgiven})), _) => isForgiven
    | (None, Ahead(_)) => true
    | (None, Front({countsAnyway})) => attempt.isFirst && !countsAnyway
    }
    let waitsAhead = switch attempt.kind {
    | Ahead(ahead) =>
      // A run ahead isn't stopped at an effect, whose output only a call brings.
      attempt->HandlerAttempt.stopsNow(ahead)->ignore
      if isInMemory {
        None
      } else {
        attempt->HandlerAttempt.noteWaitAhead(ahead)
        Some(ahead)
      }
    | Front(_) =>
      if !isInMemory {
        attempt->HandlerAttempt.noteWait
      }
      None
    }
    let makeContext = () => {
      let effectRun: RunScope.effectRun = {
        caller: run,
        effectName: effect.name,
        isForgiven,
        sawAbort: false,
      }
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

    let rec load = () =>
      LoadLayer.loadEffect(
        ~effect,
        ~effectArgs={
          input,
          makeContext,
          cacheKey,
          chainId: handlerChainId,
          block,
          makesOneAttempt: isForgiven,
        },
        ~scope,
        ~hostState=params.hostState,
        ~shouldGroup=isAhead,
      )->Promise.catch(exn =>
        if isForgiven {
          switch caller {
          | Some((_, callerRun)) => callerRun.sawAbort = true
          | None => attempt.isAborted = true
          }
          Promise.reject(PreloadAbort.error)
        } else if exn->PreloadAbort.is {
          // It joined the one attempt of another run.
          load()
        } else {
          // `Promise.catch` hands over a JavaScript error wrapped; the handler
          // must get the effect's own error.
          let exn = exn->Utils.prettifyExn
          if caller->Option.isNone {
            event->HandlerEvent.noteFailedCall(callKey, exn)
          }
          Promise.reject(exn)
        }
      )
    let output = load()
    switch waitsAhead {
    | Some(ahead) =>
      let onAnswer = () => ahead->HandlerAttempt.noteAnswerAhead
      output->HandlerAttempt.onSettled(onAnswer, onAnswer)->ignore
    | None => ()
    }
    attempt->HandlerAttempt.handled(output)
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

// A failed read as the handler that made it gets it: a JavaScript error.
let toHandlerError = exn =>
  switch exn {
  | Persistence.StorageError({reason}) => reason
  | exn => exn
  }->Utils.prettifyExn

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
  let {table: schema} = entityConfig
  // The handler context is always chain-scoped, so a per-chain entity resolves
  // to the chain the handler runs on and a cross-chain one to the shared
  // partition.
  let scopeOf = (run: RunScope.handlerRun) =>
    entityConfig->InMemoryStore.entityScope(~chainId=run->RunScope.handlerChainId)
  let tableOf = (run: RunScope.handlerRun) =>
    params.hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope=run->scopeOf)

  // A read of a run ahead failed.
  let abort = (attempt: HandlerAttempt.t) => {
    attempt.isAborted = true
    Promise.reject(PreloadAbort.error)
  }

  // Settled once the read is over. One of the runs ahead may fail for what it
  // asked, which is nothing to the front: it asks again on its own. A run that is
  // over left the read unawaited: one that was kept hears nothing of the indexer
  // stopping, and one set aside has nothing left to hear.
  let landedFor = (attempt: HandlerAttempt.t, read: RowsLoader.read) =>
    read.landed
    ->Promise.then(() => attempt.isSetAside ? HandlerAttempt.never() : Promise.resolve())
    ->Promise.catch(exn =>
      if attempt.isSetAside {
        HandlerAttempt.never()
      } else {
        switch attempt.kind {
        | Ahead(_) => attempt->abort
        | Front(_) if read.isAhead => Promise.resolve()
        | Front(_) if attempt.isKept && params.hostState->HostState.isStopped =>
          HandlerAttempt.never()
        | Front(_) => Promise.reject(exn->toHandlerError)
        }
      }
    )

  // A row the batch holds, or one that is waited for. A read nobody awaits can
  // outlive its batch, and stays with the batch's own table.
  let rec loadAtFront = (
    attempt: HandlerAttempt.t,
    ~loader: RowsLoader.t,
    ~table: InMemoryTable.Entity.t,
    ~entityKey,
    entityId,
  ) =>
    switch table->InMemoryTable.Entity.latestChange(entityKey) {
    | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
    | None =>
      switch loader->RowsLoader.bringRow(~table, ~entityKey, entityId) {
      | AtHand => attempt->loadAtFront(~loader, ~table, ~entityKey, entityId)
      | InRead(read) =>
        attempt->HandlerAttempt.noteWait
        attempt
        ->landedFor(read)
        ->Promise.then(() => attempt->loadAtFront(~loader, ~table, ~entityKey, entityId))
      | exception exn => Promise.reject(exn->toHandlerError)
      }
    }

  // The row as far as it is known now: only what the run asks for next depends on
  // it, so one a batch is about to change will do. It is put in no table.
  let loadAhead = (
    {event: {position}} as attempt: HandlerAttempt.t,
    ~ahead: HandlerAttempt.ahead,
    ~scope,
    ~entityKey,
    entityId,
  ) => {
    let {rows} = ahead
    let table = rows->RowsAhead.tableOf(~entityConfig, ~scope)
    if attempt->HandlerAttempt.stopsNow(ahead) {
      switch rows->RowsAhead.want(table, ~position, ~entityKey, entityId) {
      | () => attempt->HandlerAttempt.stop(ahead)
      | exception exn => Promise.reject(exn->toHandlerError)
      }
    } else {
      let runtime = params.hostState->HostState.runtime
      let find = () =>
        runtime->EntityRow.find(~entityConfig, ~scope, ~wantedUntil=position, entityId)
      switch table->RowsAhead.changed(~entityKey, ~position) {
      | Some({entity}) => Promise.resolve(entity)
      | None =>
        switch params.hostState
        ->InMemoryStore.findInMemTable(~entityConfig, ~scope)
        ->Option.flatMap(table => table->InMemoryTable.Entity.latestChange(entityKey)) {
        | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
        | None =>
          switch find() {
          | Known(entity) => Promise.resolve(entity)
          | Unknown =>
            attempt->HandlerAttempt.noteWaitAhead(ahead)
            rows
            ->RowsAhead.bring(table, ~position, entityId)
            ->Promise.then(isBrought => {
              ahead->HandlerAttempt.noteAnswerAhead
              if attempt.isSetAside {
                HandlerAttempt.never()
              } else if !isBrought || attempt.isAborted {
                attempt->abort
              } else {
                switch find() {
                | Known(entity) => Promise.resolve(entity)
                | Unknown => Promise.resolve(None)
                }
              }
            })
          | exception exn => Promise.reject(exn->toHandlerError)
          }
        }
      }
    }
  }

  // The row as the run sees it. What the run wrote is looked at once, as it
  // asks: what it writes while the row is waited for is not what it asked for.
  let loadById = ({attempt} as run: RunScope.handlerRun, entityId: EntityId.t) =>
    if attempt.isSetAside {
      HandlerAttempt.never()
    } else if entityId->(Utils.magic: EntityId.t => unknown)->EntityFilter.nullish {
      // No row has no id, and storage would only say so.
      Promise.resolve(None)
    } else {
      let entityKey = schema.entityIdToKey(entityId)
      switch attempt
      ->HandlerAttempt.writtenOf(~entityConfig)
      ->Option.flatMap(changes => changes->Utils.Map.get(entityKey)) {
      | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
      | None =>
        attempt->HandlerAttempt.handled(
          switch attempt.kind {
          | Front({loader}) =>
            attempt->loadAtFront(~loader, ~table=run->tableOf, ~entityKey, entityId)
          | Ahead(ahead) => attempt->loadAhead(~ahead, ~scope=run->scopeOf, ~entityKey, entityId)
          },
        )
      }
    }

  // `ownChanges` is what the run had written of the entity when it asked.
  let rec getWhereWith = (
    attempt: HandlerAttempt.t,
    ~loader: RowsLoader.t,
    ~table: InMemoryTable.Entity.t,
    ~ownChanges: option<Utils.Map.t<string, Change.t<Internal.entity>>>,
    filter: EntityFilter.t,
  ) => {
    let filterKey = filter->EntityFilter.toString(~table=schema)
    if !(table->InMemoryTable.Entity.hasIndex)(filterKey) {
      table->InMemoryTable.Entity.tryIndexFromLoadedValues(~filter, ~table=schema)
    }
    let wait = read => {
      switch attempt.kind {
      | Ahead(ahead) => attempt->HandlerAttempt.noteWaitAhead(ahead)
      | Front(_) => attempt->HandlerAttempt.noteWait
      }
      let ownChanges = ownChanges->Option.map(Utils.Map.copy)
      attempt
      ->landedFor(read)
      ->Promise.then(() => {
        switch attempt.kind {
        | Ahead(ahead) => ahead->HandlerAttempt.noteAnswerAhead
        | Front(_) => ()
        }
        attempt->getWhereWith(~loader, ~table, ~ownChanges, filter)
      })
    }
    switch loader->RowsLoader.filterInFlight(~table, ~filterKey) {
    | Some(read) => wait(read)
    | None if (table->InMemoryTable.Entity.hasIndex)(filterKey) =>
      let held = (table->InMemoryTable.Entity.getUnsafeOnIndex)(filterKey)
      switch ownChanges {
      // The run's own writes of the entity replace what the batch holds of
      // the same rows.
      | Some(ownChanges) =>
        let matches = filter->EntityFilter.makeMatcher(~table=schema)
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
      let isAhead = switch attempt.kind {
      | Ahead(_) => true
      | Front(_) => false
      }
      wait(loader->RowsLoader.bringFilter(~isAhead, ~table, ~filterKey, filter))
    }
  }
  let getWhereParsed = ({attempt} as run: RunScope.handlerRun, filter) =>
    if attempt.isSetAside {
      HandlerAttempt.never()
    } else {
      let ownChanges = attempt->HandlerAttempt.writtenOf(~entityConfig)
      attempt->HandlerAttempt.handled(
        switch attempt.kind {
        | Front({loader}) =>
          attempt->getWhereWith(~loader, ~table=run->tableOf, ~ownChanges, filter)
        | Ahead({filters, isBatchRunning} as ahead) =>
          let scope = run->scopeOf
          let table = if isBatchRunning {
            run->tableOf
          } else {
            // There is no table of its batch yet, so the batch has the rows read
            // once more as it starts: with every filter asked for by then, in few
            // queries.
            attempt.event.askedFilters =
              attempt.event.askedFilters->HandlerAttempt.push({
                HandlerEvent.entityConfig,
                scope,
                filter,
              })
            filters->RowsLoader.ownTable(~entityConfig, ~scope)
          }
          if attempt->HandlerAttempt.stopsNow(ahead) {
            if isBatchRunning {
              filters->RowsLoader.bringFilterAhead(~table, filter)
            }
            attempt->HandlerAttempt.stop(ahead)
          } else {
            attempt->getWhereWith(~loader=filters, ~table, ~ownChanges, filter)
          }
        },
      )
    }
  let getWhere = filter => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    // Rejecting rather than throwing keeps a bad filter failing only its own
    // call, even when the caller batches several with Promise.all.
    switch filter->EntityFilter.parseOrThrow(~entityName=entityConfig.name, ~table=schema) {
    | exception exn => run.attempt->HandlerAttempt.handled(Promise.reject(exn->Utils.prettifyExn))
    | filter => run->getWhereParsed(filter)
    }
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
  let write = (~op, ~entityId: EntityId.t, ~entity: option<Internal.entity>) => {
    let (run, item) = writingRunOrThrow(~op)
    let attempt = run.attempt
    let isSeen = switch attempt.kind {
    | Ahead({isStopped}) => !isStopped
    | Front(_) => !attempt.isSetAside
    }
    if isSeen {
      let chainId = item->Internal.getItemChainId
      let block = ChangeBlock.Block(item->Internal.getItemBlockNumber)
      let entityKey = schema.entityIdToKey(entityId)
      attempt->HandlerAttempt.write(
        ~entityConfig,
        ~entityKey,
        switch entity {
        | Some(entity) => Set({entityId, entity, chainId, block})
        | None => Delete({entityId, chainId, block})
        },
      )
      switch attempt.kind {
      // One that stops leaves nothing behind.
      | Ahead({rows, stopAt}) if stopAt === RunDepth.toEnd =>
        rows
        ->RowsAhead.tableOf(~entityConfig, ~scope=run->scopeOf)
        ->RowsAhead.change(~entityKey, ~position=attempt.event.position, entity)
      | Ahead(_) | Front(_) => ()
      }
    }
  }

  let set = (entity: Internal.entity) =>
    write(~op="set", ~entityId=entity.id->EntityId.unsafeOfString, ~entity=Some(entity))

  let deleteUnsafe = entityId => write(~op="deleteUnsafe", ~entityId, ~entity=None)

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
        ->HandlerAttempt.goOn(entity =>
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
        ->(call => run.attempt->HandlerAttempt.handled(call))
      },
      getOrCreate: entity => {
        let run = RunScope.currentHandlerRunOrThrow(~prop)
        run
        ->loadById(entity.id->EntityId.unsafeOfString)
        ->HandlerAttempt.goOn(stored =>
          switch stored {
          | Some(stored) => stored
          | None =>
            set(entity)
            entity
          }
        )
        ->(call => run.attempt->HandlerAttempt.handled(call))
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

  define("log", (run: RunScope.handlerRun) =>
    run
    ->RunScope.handlerLogger
    ->Logger.asContextLog(~dropsLine=RunScope.dropsLine)
    ->(Utils.magic: Envio.logger => unknown)
  )
  // Reads the run when called, so a kept `context.effect` is refused once its
  // handler resolved, like a kept entity accessor. Recorded for the run the
  // batch keeps.
  let effect = (effect: Internal.effect, input) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop="effect")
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
        ->(call => run.attempt->HandlerAttempt.handled(call))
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
