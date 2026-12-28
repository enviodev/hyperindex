// What every handler run of an indexer shares. The run itself is read from
// the RunScope it was entered with, so one context object serves every run,
// concurrent ones included.
type params = {
  hostState: HostState.t,
  config: Config.t,
  rows: HandlerRows.t,
  // Some handler reads context.isPreload, as far as its source or a run of it told.
  mutable readsIsPreload: bool,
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
external newEffectContext: (
  ~chainId: option<ChainId.t>,
  ~effectName: string,
  ~defaultShouldCache: bool,
  ~callEffect: (Internal.effect, Internal.effectInput) => promise<Internal.effectOutput>,
) => Internal.effectContext = "EffectContext"

let makeEffectContext = (~chainId, ~effectName, ~defaultShouldCache, ~callEffect) =>
  newEffectContext(~chainId, ~effectName, ~defaultShouldCache, ~callEffect)

// An effect that didn't state a scope follows the config: cross-chain by
// default, per-chain under `disable_default_cross_chain`.
let isCrossChain = (params: params, effect: Internal.effect) =>
  effect.crossChain->Option.getOr(params.config.defaultCrossChain)

let deliveryResult: promise<Internal.effectOutput> = Promise.resolve(%raw(`undefined`))

// A delivery is saved with the handler's block and sent once that commits, so
// the call returns nothing and starts nothing. Only the run that is stored
// saves it.
let callDelivery = (
  {hostState}: params,
  ~chainId,
  ~block,
  ~isRollbackBoundary,
  ~onStored: (unit => unit) => unit,
  ~caller: option<Internal.effect>,
  effect: Internal.effect,
  input: Internal.effectInput,
) => {
  switch caller {
  | Some(callerEffect) =>
    JsError.throwWithMessage(
      `The effect "${callerEffect.name}" cannot call "${effect.name}", an effect with mode "${EffectOptions.deliveryMode}": an effect's function also runs ahead of time, before anything is committed. Return the value from "${callerEffect.name}" and call "${effect.name}" from the handler.`,
    )
  | None => ()
  }

  // Saved under its effect's id, which storage gave each effect the handler
  // files created as the run started. A run that sends nothing has no ids.
  let effectId = hostState->HostState.effectIdOf(effect)
  if hostState->HostState.runsDeliveries && effectId->Option.isNone {
    JsError.throwWithMessage(
      `The effect "${effect.name}" was created after the indexer started, so its deliveries can't be saved. Create every effect with mode "${EffectOptions.deliveryMode}" at the top level of a handler file.`,
    )
  }
  let inputJson = input->S.reverseConvertToJsonStringOrThrow(effect.input)
  effectId->Option.forEach(effectId =>
    onStored(() =>
      hostState->HostState.queueDelivery({
        effectId,
        chainId,
        block,
        isRollbackBoundary,
        inputJson,
      })
    )
  )
  deliveryResult
}

// Where the effect's outputs are kept when it is called for an event of the chain.
let scopeOf = (params: params, effect, ~caller: option<Internal.effect>, ~chainId) =>
  switch caller {
  | _ if params->isCrossChain(effect) => Internal.CrossChain
  | Some(callerEffect) if params->isCrossChain(callerEffect) =>
    // A cross-chain effect isn't tied to a single chain, so it has no chain
    // to resolve a chain-scoped child against. Reject before any cache work.
    JsError.throwWithMessage(
      `The cross-chain effect "${callerEffect.name}" cannot call the chain-scoped effect "${effect.name}", because a cross-chain effect isn't tied to a single chain. Make "${effect.name}" cross-chain (\`crossChain: true\`), or make "${callerEffect.name}" chain-scoped (\`crossChain: false\`).`,
    )
  | _ => Chain(chainId)
  }

// A chain-scoped effect always resolves against the chain of the handler run
// that triggered the call, even several effects deep.
//
// A failure in an early run, or in the only run an event had so far, is forgiven: another
// run follows. So its calls make one attempt, and a failure aborts what made the call:
// later `context` accesses of the run throw, or an effect's output is discarded. The run
// after it calls again, and retries. What a call fails with then is the event's to keep:
// the next run is told at once.
let rec callEffect = (
  params: params,
  ~run: HandlerRun.run,
  ~caller: option<(Internal.effect, RunScope.effectRun)>,
  ~onOutput: Internal.effectOutput => unit=_ => (),
  effect: Internal.effect,
  input: Internal.effectInput,
): promise<Internal.effectOutput> =>
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) =>
    let {chainId, block, subject} = run.event
    params->callDelivery(
      ~chainId,
      ~block,
      ~isRollbackBoundary=switch subject {
      | Rollback(_) => true
      | Item(_) => false
      },
      ~onStored=apply => run->HandlerRun.onStored(apply),
      ~caller=caller->Option.map(((effect, _)) => effect),
      effect,
      input,
    )
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    params->callRead(~run, ~caller, ~onOutput, effect, input)
  }
and callRead = (params: params, ~run: HandlerRun.run, ~caller, ~onOutput, effect, input) => {
  let {hostState, rows} = params
  let {event} = run
  let {chainId, block} = event
  let scope = params->scopeOf(effect, ~caller=caller->Option.map(((effect, _)) => effect), ~chainId)

  let cacheKey = input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow
  let outputs = hostState->InMemoryStore.getEffectInMemTable(~effect, ~scope)
  let isInMemory = outputs->InMemoryStore.hasEffectOutput(cacheKey)
  let used: EffectState.usedOutput = {outputs, cacheKey, isStored: false}

  let rec load = (~isForgiven, ~onLoaded: Internal.effectOutput => unit, ~onFailed: exn => unit) =>
    LoadLayer.loadEffect(
      ~effect,
      ~effectArgs={
        input,
        makeContext: () => {
          let effectRun: RunScope.effectRun = {
            makeLogger: () => run->HandlerRun.handlerLogger,
            effectName: effect.name,
            isForgiven,
            sawAbort: false,
            usedOutputs: [],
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
        },
        cacheKey,
        chainId,
        block,
        makesOneAttempt: isForgiven,
      },
      ~scope,
      ~hostState,
      ~canWait=!run.isAtTurn,
      ~onNew=() => run.hasCalledAnew = true,
    )->RunWaits.settle(
      output => {
        // Nobody awaited it, and its event is stored.
        if used.isStored {
          used->InMemoryStore.storeEffectOutput
        }
        onLoaded(output)
      },
      exn =>
        // It may have joined the one attempt of another run.
        !isForgiven && exn->PreloadAbort.is
          ? load(~isForgiven, ~onLoaded, ~onFailed)
          : onFailed(exn),
    )

  switch caller {
  | Some((_, callerRun)) =>
    callerRun.usedOutputs->Array.push(used)->ignore
    if isInMemory {
      outputs->InMemoryStore.getEffectOutputUnsafe(cacheKey)->Promise.resolve
    } else {
      let {isForgiven} = callerRun
      Promise.make((resolve, reject) =>
        load(
          ~isForgiven,
          ~onLoaded=output => resolve(output),
          ~onFailed=exn =>
            if isForgiven {
              callerRun.sawAbort = true
              reject(PreloadAbort.error)
            } else {
              reject(exn)
            },
        )
      )
    }
  | None =>
    run.usedOutputs = run.usedOutputs->HandlerRun.push(used)
    let callKey = () => `${effect.name} ${cacheKey}`
    let known: option<result<unknown, exn>> = if isInMemory {
      if !run.isAtTurn {
        outputs->InMemoryStore.keepEffectOutputFor(~chainId, ~block, cacheKey)
      }
      let output = outputs->InMemoryStore.getEffectOutputUnsafe(cacheKey)
      onOutput(output)
      Some(Ok(output->(Utils.magic: Internal.effectOutput => unknown)))
    } else {
      switch event.failedCalls->Null.toOption {
      | Some(calls) if run.isAtTurn => calls->Map.get(callKey())->Option.map(exn => Error(exn))
      | _ => None
      }
    }
    let askFor = run =>
      params
      ->callEffect(~run, ~caller=None, effect, input)
      ->(Utils.magic: promise<Internal.effectOutput> => promise<unknown>)
    switch known {
    | Some(outcome) if run->RunWaits.getsAnswersAtOnce => run->RunWaits.toPromise(outcome)
    | Some(outcome) =>
      rows->RunWaits.toLazy(
        rows->RunWaits.waitFor(run, ~what=OutputOf({outcome: Some(outcome)}), ~askFor),
      )
    | None =>
      let isForgiven =
        !(run.isAtTurn && run->HandlerRun.isGoingOn) ||
        (event.runs === 1 &&
          switch run.storing {
          | WhateverItWaitsFor => false
          | IfItWaitsForNothing | Never => true
          })
      let call = wait =>
        load(
          ~isForgiven,
          ~onLoaded=output => {
            onOutput(output)
            rows->RunWaits.outputArrived(
              wait,
              Ok(output->(Utils.magic: Internal.effectOutput => unknown)),
            )
          },
          ~onFailed=exn => {
            if isForgiven {
              rows.listener.effectFailed(run)
              wait->RunWaits.answerWith(Error(PreloadAbort.error))
            } else {
              let calls = switch event.failedCalls->Null.toOption {
              | Some(calls) => calls
              | None =>
                let calls = Map.make()
                event.failedCalls = calls->Null.make
                calls
              }
              calls->Map.set(callKey(), exn)
            }
            rows->RunWaits.outputArrived(wait, Error(exn))
          },
        )
      rows->RunWaits.askOutput(run, ~call, ~askFor)
    }->(Utils.magic: promise<unknown> => promise<Internal.effectOutput>)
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

// An onRollback run only reads.
let throwIfRollback = (subject: HandlerRun.subject, ~prop, ~op) =>
  switch subject {
  | Rollback(_) =>
    JsError.throwWithMessage(
      `context.${prop}.${op}() is unavailable in indexer.onRollback: the rollback already restored the entities. Only read them there, with get, getOrThrow or getWhere.`,
    )
  | Item(_) => ()
  }

type entityContext = {
  get: string => promise<option<Internal.entity>>,
  getWhere: dict<dict<unknown>> => promise<array<Internal.entity>>,
  getOrThrow: (string, ~message: string=?) => promise<Internal.entity>,
  getOrCreate: Internal.entity => promise<Internal.entity>,
  set: Internal.entity => unit,
  deleteUnsafe: EntityId.t => unit,
}

let guardEntityContext = (entityConfig: Internal.entityConfig, entityContext: entityContext) =>
  Utils.StrictObject.make(
    Utils.StrictObject.makePrototype(op =>
      JsError.throwWithMessage(`Invalid context.${entityConfig.name}.${op} operation.`)
    ),
  )->Utils.StrictObject.assign(entityContext)

let missingEntityError = (entityConfig: Internal.entityConfig, ~entityId, ~message) =>
  Utils.Error.make(
    message->Option.getOr(
      `Entity '${entityConfig.name}' with ID '${entityId}' is expected to exist.`,
    ),
  )

let isNoId = (entityId: EntityId.t) =>
  entityId->(Utils.magic: EntityId.t => unknown)->EntityFilter.nullish

let makeEntityContext = (params: params, ~entityConfig: Internal.entityConfig) => {
  let prop = entityConfig.name
  let {table: schema} = entityConfig
  let {rows} = params

  // The handler context is always chain-scoped, so a per-chain entity resolves to the
  // chain the handler runs on and a cross-chain one to the shared partition. Most runs
  // are of the chain the one before was.
  let lastTable = ref(None)
  let tableOf = ({event: {chainId}}: HandlerRun.run) => {
    let scope = entityConfig->InMemoryStore.entityScope(~chainId)
    switch lastTable.contents {
    | Some((of_, table)) if of_ === chainId => table
    | _ =>
      let table = rows->HandlerRows.tableOf(~entityConfig, ~scope)
      lastTable := Some((chainId, table))
      table
    }
  }

  let foundRow = (row: HandlerRun.row) => Ok(row->Null.toOption->(Utils.magic: 'a => unknown))
  let rec get = (run: HandlerRun.run, entityId, ~answer): promise<unknown> =>
    if entityId->isNoId {
      // No row has no id, and storage would only say so.
      run->RunWaits.toPromise(answer(Null.null))
    } else {
      rows->RunWaits.askRow(
        run,
        rows->HandlerRows.cellOf(run->tableOf, entityId),
        ~answer,
        ~askFor=run => run->get(entityId, ~answer),
      )
    }

  let write = (~op, entityId, row: HandlerRun.row) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    run.event.subject->throwIfRollback(~prop, ~op)
    rows->HandlerRows.write(run, rows->HandlerRows.cellOf(run->tableOf, entityId), row)
  }
  let set = (entity: Internal.entity) =>
    write(~op="set", entity.id->EntityId.unsafeOfString, entity->Null.make)
  let deleteUnsafe = entityId => write(~op="deleteUnsafe", entityId, Null.null)

  let rec getOrCreate = (run: HandlerRun.run, entity: Internal.entity): promise<unknown> => {
    run.event.subject->throwIfRollback(~prop, ~op="getOrCreate")
    let cell = rows->HandlerRows.cellOf(run->tableOf, entity.id->EntityId.unsafeOfString)
    if run->HandlerRun.writtenIn(cell) === Some(Null.null) {
      // The run deleted it.
      rows->HandlerRows.write(run, cell, entity->Null.make)
    }
    rows->RunWaits.askRow(
      run,
      cell,
      ~answer=row =>
        switch row->Null.toOption {
        | Some(stored) => Ok(stored->(Utils.magic: Internal.entity => unknown))
        | None =>
          rows->RunWaits.create(run, cell, entity)
          Ok(entity->(Utils.magic: Internal.entity => unknown))
        },
      ~askFor=run => run->getOrCreate(entity),
    )
  }

  let rec getWhereParsed = (run: HandlerRun.run, filter): promise<unknown> =>
    rows->RunWaits.askRows(run, rows->HandlerRows.answerOf(run->tableOf, filter), ~askFor=run =>
      run->getWhereParsed(filter)
    )
  let getWhere = filter => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    // Rejecting rather than throwing keeps a bad filter failing only its own
    // call, even when the caller batches several with Promise.all.
    switch filter->EntityFilter.parseOrThrow(~entityName=entityConfig.name, ~table=schema) {
    | exception exn => run->RunWaits.rejection(exn)
    | filter =>
      run
      ->getWhereParsed(filter)
      ->(Utils.magic: promise<unknown> => promise<array<Internal.entity>>)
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
    {
      get: entityId =>
        RunScope.currentHandlerRunOrThrow(~prop)
        ->get(entityId->EntityId.unsafeOfString, ~answer=foundRow)
        ->(Utils.magic: promise<unknown> => promise<option<Internal.entity>>),
      getWhere,
      getOrThrow: (entityId, ~message=?) =>
        RunScope.currentHandlerRunOrThrow(~prop)
        ->get(entityId->EntityId.unsafeOfString, ~answer=row =>
          switch row->Null.toOption {
          | Some(_) => foundRow(row)
          | None => Error(entityConfig->missingEntityError(~entityId, ~message))
          }
        )
        ->(Utils.magic: promise<unknown> => promise<Internal.entity>),
      getOrCreate: entity =>
        RunScope.currentHandlerRunOrThrow(~prop)
        ->getOrCreate(entity)
        ->(Utils.magic: promise<unknown> => promise<Internal.entity>),
      set,
      deleteUnsafe,
    }
  }

  entityConfig->guardEntityContext(entityContext)
}

// Refuses what a handler's context doesn't have.
let makeContextShell = () =>
  Utils.StrictObject.make(
    Utils.StrictObject.makePrototype(prop =>
      JsError.throwWithMessage(
        `Invalid context access by '${prop}' property. ${EntityFilter.codegenHelpMessage}`,
      )
    ),
  )

// One context for every handler run of an indexer.
let makeHandlerContext = (params: params): Internal.handlerContext => {
  let context = makeContextShell()
  let define = (name, get) =>
    context
    ->Utils.Object.defineProperty(
      name,
      {enumerable: true, get: () => get(RunScope.currentHandlerRunOrThrow(~prop=name))},
    )
    ->ignore

  define("log", run =>
    run
    ->HandlerRun.handlerLogger
    ->Logger.asContextLog(~print=RunScope.print)
    ->(Utils.magic: Envio.logger => unknown)
  )
  // Reads the run when called, so a kept `context.effect` is refused once its
  // handler resolved, like a kept entity accessor. Recorded for the run that is
  // stored.
  let effect = (effect: Internal.effect, input) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop="effect")
    // Recorded before the call starts: building its cache key can throw.
    // createTestIndexer, the only recorder, never runs onRollback.
    switch (params.hostState->HostState.effectCallRecorder, run.event.subject) {
    | (Some(record), Item(item)) =>
      let call: HostState.effectCall = {input: input}
      run->HandlerRun.onStored(() =>
        record(
          ~effectName=effect.name,
          ~chainId=item->Internal.getItemChainId,
          ~blockNumber=item->Internal.getItemBlockNumber,
          call,
        )
      )
      params->callEffect(
        ~run,
        ~caller=None,
        ~onOutput=output => call->HostState.setEffectCallOutput(output),
        effect,
        input,
      )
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
  define("isPreload", run => {
    params.readsIsPreload = true
    run->HandlerRun.readIsPreload->(Utils.magic: bool => unknown)
  })
  define("chain", run =>
    params.chains
    ->ChainId.Dict.dangerouslyGetNonOption(run.event.chainId)
    ->(Utils.magic: option<Internal.chainInfo> => unknown)
  )
  params.config.userEntitiesByName->Utils.Dict.forEachWithKey((entityConfig, name) => {
    let entityContext =
      params->makeEntityContext(~entityConfig)->(Utils.magic: entityContext => unknown)
    define(name, _ => entityContext)
  })
  context
}
