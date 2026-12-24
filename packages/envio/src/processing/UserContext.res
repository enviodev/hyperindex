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
  | (None, Front(_)) if isInMemory =>
    outputs->InMemoryStore.getEffectOutputUnsafe(cacheKey)->Promise.resolve
  | _ =>
    let isForgiven = switch (caller, attempt.kind) {
    | (Some((_, {isForgiven})), _) => isForgiven
    | (None, Ahead(_)) => true
    | (None, Front(_)) => attempt.isFirst && !attempt.countsAnyway
    }
    switch attempt.kind {
    | Ahead(ahead) =>
      // A run ahead isn't stopped at an effect, whose output only a call brings.
      ahead->HandlerAttempt.stopsNow->ignore
      if !isInMemory {
        attempt->HandlerAttempt.noteMissAhead(ahead, ~go=ahead.go)
      }
    | Front(_) =>
      if !isInMemory {
        attempt->HandlerAttempt.noteWait
      }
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

type rowAtFront = Held(option<Internal.entity>) | AwaitingRead(RowsLoader.read)
type rowAhead = Held(option<Internal.entity>) | Missing | Stopped
type heldRow = Held(option<Internal.entity>) | NotHeld | RunIsOver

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
    ->Promise.then(() =>
      attempt->HandlerAttempt.isUnheard ? HandlerAttempt.never() : Promise.resolve()
    )
    ->Promise.catch(exn =>
      switch attempt.kind {
      | Ahead(_) => attempt->abort
      | Front(_) if attempt->HandlerAttempt.isUnheard => HandlerAttempt.never()
      | Front(_) if read.isAhead => Promise.resolve()
      | Front(_) if attempt.isKept && params.hostState->HostState.isStopped =>
        HandlerAttempt.never()
      | Front(_) => Promise.reject(exn->toHandlerError)
      }
    )

  // A row the batch holds, or the read it is to come with. A read nobody awaits can
  // outlive its batch, and stays with the batch's own table.
  let rec rowAtFront = (
    attempt: HandlerAttempt.t,
    ~loader: RowsLoader.t,
    ~rows: RowsAhead.t,
    ~table: InMemoryTable.Entity.t,
    ~entityKey,
    entityId,
  ): rowAtFront =>
    switch table->InMemoryTable.Entity.latestChange(entityKey) {
    | Some(change) => Held(change->InMemoryTable.Entity.mapChangeToEntity)
    | None =>
      let {entityConfig, scope} = table
      let ahead = rows->RowsAhead.tableOf(~entityConfig, ~scope)
      switch ahead->RowsAhead.findBrought(entityKey) {
      | Some(entity) =>
        let entity = entity->Null.toOption
        ahead->RowsAhead.forgetBrought(entityKey)
        table->InMemoryTable.Entity.initValue(~entityId, ~entity)
        Held(entity)
      | None =>
        switch loader->RowsLoader.bringRow(~table, ~entityKey, entityId) {
        | AtHand => attempt->rowAtFront(~loader, ~rows, ~table, ~entityKey, entityId)
        | InRead(read) =>
          if !(ahead->RowsAhead.wasAskedFor(entityKey)) {
            attempt->HandlerAttempt.noteUnforeseen
          }
          attempt->HandlerAttempt.noteWait
          AwaitingRead(read)
        }
      }
    }

  let rec loadAtFront = (attempt, ~loader, ~rows, ~table, ~entityKey, entityId) =>
    switch attempt->rowAtFront(~loader, ~rows, ~table, ~entityKey, entityId) {
    | Held(entity) => Promise.resolve(entity)
    | AwaitingRead(read) =>
      attempt
      ->landedFor(read)
      ->Promise.then(() => attempt->loadAtFront(~loader, ~rows, ~table, ~entityKey, entityId))
    | exception exn => Promise.reject(exn->toHandlerError)
    }

  let findAhead = (
    {event: {position}}: HandlerAttempt.t,
    ~table: RowsAhead.table,
    ~entityKey,
  ): rowAhead => {
    let {scope} = table
    switch table->RowsAhead.changed(~entityKey, ~position) {
    | Some({entity}) => Held(entity)
    | None =>
      switch params.hostState
      ->InMemoryStore.findInMemTable(~entityConfig, ~scope)
      ->Option.flatMap(table => table->InMemoryTable.Entity.latestChange(entityKey)) {
      | Some(change) => Held(change->InMemoryTable.Entity.mapChangeToEntity)
      | None =>
        switch table->RowsAhead.findBrought(entityKey) {
        | Some(entity) => Held(entity->Null.toOption)
        | None => Missing
        }
      }
    }
  }

  // The row as far as it is known now: only what the run asks for next depends on
  // it, so one a batch is about to change will do. It is put in no table. A run that
  // is to stop here has it loaded, and gets no answer.
  let rowAhead = (
    {event: {position}} as attempt: HandlerAttempt.t,
    ~ahead: HandlerAttempt.ahead,
    ~table: RowsAhead.table,
    ~entityKey,
    entityId,
  ): rowAhead => {
    let {rows} = ahead
    if ahead->HandlerAttempt.stopsNow {
      switch attempt->findAhead(~table, ~entityKey) {
      | Missing =>
        rows->RowsAhead.want(table, ~position, ~entityKey, entityId)
        if !ahead.isShared {
          rows->RowsAhead.askSend
        }
      | Held(_) | Stopped => ()
      }
      attempt->HandlerAttempt.stop(ahead)
      Stopped
    } else {
      attempt->findAhead(~table, ~entityKey)
    }
  }

  let cut = read => LazyPromise.make(~ask=read, ~answer=RunScope.answerCutRead)

  let rec loadAhead = (
    {event: {position}} as attempt: HandlerAttempt.t,
    ~ahead: HandlerAttempt.ahead,
    ~scope,
    ~entityKey,
    entityId,
  ) => {
    let {rows} = ahead
    let table = rows->RowsAhead.tableOf(~entityConfig, ~scope)
    switch attempt->rowAhead(~ahead, ~table, ~entityKey, entityId) {
    | Held(entity) => Promise.resolve(entity)
    | Stopped => cut(run => run->loadById(entityId))
    | Missing =>
      // Rust may have it in memory. Asking there and then would wait for its lock,
      // which it holds as it takes in what other runs asked for.
      let {go} = ahead
      rows
      ->RowsAhead.bring(table, ~position, ~entityKey, entityId)
      ->Promise.then(brought => {
        if brought === FromStorage {
          attempt->HandlerAttempt.noteMissAhead(ahead, ~go)
        }
        if brought === Refused || attempt.isAborted {
          attempt->abort
        } else {
          switch attempt->findAhead(~table, ~entityKey) {
          | Held(entity) => Promise.resolve(entity)
          | Missing | Stopped =>
            // It came as a batch changed other rows.
            switch params.hostState
            ->HostState.runtime
            ->EntityRow.find(~entityConfig, ~scope=table.scope, ~wantedUntil=position, entityId) {
            | Known(entity) => Promise.resolve(entity)
            | Unknown => Promise.resolve(None)
            }
          }
        }
      })
      ->(call => attempt->HandlerAttempt.handled(call))
    | exception exn => attempt->HandlerAttempt.handled(Promise.reject(exn->toHandlerError))
    }
  }

  // The row as the run sees it. What the run wrote is looked at once, as it
  // asks: what it writes while the row is waited for is not what it asked for.
  and loadById = ({attempt} as run: RunScope.handlerRun, entityId: EntityId.t) =>
    if attempt->HandlerAttempt.isUnheard {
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
        switch attempt.kind {
        | Front({loader, rows}) =>
          attempt
          ->loadAtFront(~loader, ~rows, ~table=run->tableOf, ~entityKey, entityId)
          ->(call => attempt->HandlerAttempt.handled(call))
        | Ahead(ahead) => attempt->loadAhead(~ahead, ~scope=run->scopeOf, ~entityKey, entityId)
        }
      }
    }

  // The row the run needn't wait for: it goes on at once, with no promise in between.
  let heldRow = ({attempt} as run: RunScope.handlerRun, entityId): heldRow =>
    if (
      attempt->HandlerAttempt.isUnheard ||
        entityId->(Utils.magic: EntityId.t => unknown)->EntityFilter.nullish
    ) {
      NotHeld
    } else {
      let entityKey = schema.entityIdToKey(entityId)
      switch attempt
      ->HandlerAttempt.writtenOf(~entityConfig)
      ->Option.flatMap(changes => changes->Utils.Map.get(entityKey)) {
      | Some(change) => Held(change->InMemoryTable.Entity.mapChangeToEntity)
      | None =>
        switch switch attempt.kind {
        | Front({loader, rows}) =>
          switch attempt->rowAtFront(~loader, ~rows, ~table=run->tableOf, ~entityKey, entityId) {
          | Held(entity) => Held(entity)
          | AwaitingRead(_) => NotHeld
          }
        | Ahead({rows} as ahead) =>
          let table = rows->RowsAhead.tableOf(~entityConfig, ~scope=run->scopeOf)
          switch attempt->rowAhead(~ahead, ~table, ~entityKey, entityId) {
          | Held(entity) => Held(entity)
          | Missing => NotHeld
          | Stopped => RunIsOver
          }
        } {
        | held => held
        // Asked for the usual way, it fails the call.
        | exception _ => NotHeld
        }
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
      | Ahead(ahead) => attempt->HandlerAttempt.noteMissAhead(ahead, ~go=ahead.go)
      | Front(_) => attempt->HandlerAttempt.noteWait
      }
      let ownChanges = ownChanges->Option.map(Utils.Map.copy)
      attempt
      ->landedFor(read)
      ->Promise.then(() => {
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
      | Front(_) =>
        attempt->HandlerAttempt.noteUnforeseen
        false
      }
      wait(loader->RowsLoader.bringFilter(~isAhead, ~table, ~filterKey, filter))
    }
  }
  let rec getWhereParsed = ({attempt} as run: RunScope.handlerRun, filter) =>
    if attempt->HandlerAttempt.isUnheard {
      HandlerAttempt.never()
    } else {
      let ownChanges = attempt->HandlerAttempt.writtenOf(~entityConfig)
      attempt->HandlerAttempt.handled(
        switch attempt.kind {
        | Front({loader}) =>
          attempt->getWhereWith(~loader, ~table=run->tableOf, ~ownChanges, filter)
        | Ahead({loader} as ahead) =>
          let loader = loader->RowsLoader.current
          let scope = run->scopeOf
          let table = loader->RowsLoader.tableOf(~entityConfig, ~scope)
          if entityConfig.crossChain && loader.stage === AheadOfBatch {
            attempt.event.askedFilters =
              attempt.event.askedFilters->HandlerAttempt.push({
                HandlerEvent.entityConfig,
                scope,
                filter,
              })
          }
          if ahead->HandlerAttempt.stopsNow {
            loader->RowsLoader.bringFilterAhead(~table, filter)
            attempt->HandlerAttempt.stop(ahead)
            cut(run => run->getWhereParsed(filter))
          } else {
            attempt->getWhereWith(~loader, ~table, ~ownChanges, filter)
          }
        },
      )
    }
  let getWhere = filter => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    // Rejecting rather than throwing keeps a bad filter failing only its own
    // call, even when the caller batches several with Promise.all.
    run->RunScope.inAskedOrder(
      ~asked=Rows,
      switch filter->EntityFilter.parseOrThrow(~entityName=entityConfig.name, ~table=schema) {
      | exception exn => run.attempt->HandlerAttempt.handled(Promise.reject(exn->Utils.prettifyExn))
      | filter => run->getWhereParsed(filter)
      },
    )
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
    | Ahead({isStopped}) => !isStopped && !attempt.isSetAside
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

  // The row as the run itself left it, if it wrote it.
  let ownRow = (attempt: HandlerAttempt.t, entityId) =>
    attempt
    ->HandlerAttempt.writtenOf(~entityConfig)
    ->Option.flatMap(changes => changes->Utils.Map.get(schema.entityIdToKey(entityId)))
    ->Option.flatMap(InMemoryTable.Entity.mapChangeToEntity)

  // The row the run is to create if it turns out to be missing, while it isn't there
  // yet: what the run asks of it meanwhile waits for that one.
  let rowBeingCreated = ({attempt}: RunScope.handlerRun, entityId: EntityId.t) =>
    switch attempt.creations->Null.toOption {
    | None => None
    | Some(creations) =>
      let entityKey = schema.entityIdToKey(entityId)
      switch attempt->HandlerAttempt.writtenOf(~entityConfig) {
      | Some(changes) if changes->Utils.Map.has(entityKey) => None
      | _ =>
        creations
        ->Array.find(creation =>
          creation.entityConfig === entityConfig && creation.entityKey === entityKey
        )
        ->Option.map(({row}) => row)
      }
    }

  let rec getOrThrow = (run: RunScope.handlerRun, ~message, entityId) =>
    switch run->heldRow(entityId) {
    | Held(Some(entity)) => Promise.resolve(entity)
    | RunIsOver => cut(run => run->getOrThrow(~message, entityId))
    | Held(None) => run.attempt->HandlerAttempt.handled(Promise.reject(Utils.Error.make(message)))
    | NotHeld =>
      run
      ->loadById(entityId)
      ->Promise.thenResolve(entity =>
        switch entity {
        | Some(entity) => entity
        | None => JsError.throwWithMessage(message)
        }
      )
      ->(call => run.attempt->HandlerAttempt.handled(call))
    }

  let rec getOrCreate = (run: RunScope.handlerRun, entity: Internal.entity) => {
    let entityId = entity.id->EntityId.unsafeOfString
    let {attempt} = run
    switch attempt->HandlerAttempt.isHeldUp ? NotHeld : run->heldRow(entityId) {
    | NotHeld if run->rowBeingCreated(entityId) !== None =>
      run->rowBeingCreated(entityId)->Option.getUnsafe
    | Held(Some(stored)) => Promise.resolve(stored)
    | Held(None) =>
      set(entity)
      Promise.resolve(entity)
    | RunIsOver => cut(run => run->getOrCreate(entity))
    | NotHeld =>
      let row =
        run
        ->RunScope.inAskedOrder(~asked=Rows, run->loadById(entityId))
        ->Promise.thenResolve(stored =>
          // The run may have made the row while this waited.
          switch stored->Option.isSome ? stored : attempt->ownRow(entityId) {
          | Some(stored) => stored
          | None =>
            set(entity)
            entity
          }
        )
      if attempt.countsAnyway {
        attempt.creations =
          attempt.creations->HandlerAttempt.push({
            HandlerAttempt.entityConfig,
            entityKey: schema.entityIdToKey(entityId),
            row,
          })
      }
      attempt->HandlerAttempt.handled(row)
    }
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
    let get = entityId => {
      let run = RunScope.currentHandlerRunOrThrow(~prop)
      let entityId = entityId->EntityId.unsafeOfString
      switch run->rowBeingCreated(entityId) {
      | Some(row) => row->Promise.thenResolve(row => Some(row))
      | None => run->RunScope.inAskedOrder(~asked=Rows, run->loadById(entityId))
      }
    }
    {
      get,
      getWhere,
      getOrThrow: (entityId, ~message=?) => {
        let run = RunScope.currentHandlerRunOrThrow(~prop)
        let entityId = entityId->EntityId.unsafeOfString
        switch run->rowBeingCreated(entityId) {
        | Some(row) => row
        | None =>
          run->RunScope.inAskedOrder(
            ~asked=Rows,
            run->getOrThrow(
              ~message=message->Option.getOr(
                `Entity '${entityConfig.name}' with ID '${entityId->(
                    Utils.magic: EntityId.t => string
                  )}' is expected to exist.`,
              ),
              entityId,
            ),
          )
        }
      },
      getOrCreate: entity => RunScope.currentHandlerRunOrThrow(~prop)->getOrCreate(entity),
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
    let output = switch (params.hostState->HostState.effectCallRecorder, run.subject) {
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
    run->RunScope.inAskedOrder(~asked=Effect, output)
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
