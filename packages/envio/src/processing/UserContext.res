// What every handler run of an indexer shares. The run itself (its item and
// whether it's a preload) is read from the RunScope it was
// entered with, so one context object serves every run, concurrent ones and
// both passes included.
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
// the call returns nothing and starts nothing. A preload run's call is the same
// call its handler run makes again, so only the handler run's is saved.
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
  if !run.isPreload {
    let inputJson = input->S.reverseConvertToJsonStringOrThrow(effect.input)
    effectId->Option.forEach(effectId =>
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
  }
  deliveryResult
}

// A chain-scoped effect always resolves against the chain of the handler run
// that triggered the call, even several effects deep.
//
// In a preload run, a failed call aborts its caller: the handler run, whose
// later `context` accesses then throw, or the effect run, whose output is then
// discarded. A handler's own run that joined a call its preload run started and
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
  let call = LoadLayer.loadEffect(
    ~loadManager=params.loadManager,
    ~effect,
    ~effectArgs={
      input,
      makeContext,
      cacheKey: input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow,
      chainId: handlerChainId,
      block: run->RunScope.handlerChangeBlock,
      isPreload: run.isPreload,
    },
    ~scope,
    ~hostState=params.hostState,
    ~shouldGroup=run.isPreload,
  )
  if run.isPreload {
    let aborted = call->Promise.catch(_ => {
      switch caller {
      | Some((_, callerRun)) => callerRun.sawAbort = true
      | None => run.isAborted = true
      }
      Promise.reject(PreloadAbort.error)
    })
    // The indexer exits on an unhandled rejection, and a handler may start a
    // call without awaiting it.
    aborted->Promise.catch(_ => Promise.resolve(%raw(`undefined`)))->ignore
    aborted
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
  let scopeOf = (run: RunScope.handlerRun) =>
    entityConfig->InMemoryStore.entityScope(~chainId=run->RunScope.handlerChainId)

  let loadById = entityId => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    LoadLayer.loadById(
      ~loadManager=params.loadManager,
      ~entityConfig,
      ~scope=run->scopeOf,
      ~hostState=params.hostState,
      ~shouldGroup=run.isPreload,
      ~entityId,
    )
  }

  let write = (run, change: Change.t<Internal.entity>) => {
    let scope = run->scopeOf
    params.hostState
    ->InMemoryStore.getInMemTable(~entityConfig, ~scope)
    ->InMemoryTable.Entity.set(~writtenBlocks=params.hostState->HostState.writtenBlocks, change)
  }

  // An onRollback run only reads, preload included.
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

  // A preload run's writes are no-ops: its run proper makes them.
  let set = (entity: Internal.entity) => {
    let (run, item) = writingRunOrThrow(~op="set")
    if !run.isPreload {
      run->write(
        Set({
          entityId: entity.id->EntityId.unsafeOfString,
          entity,
          chainId: item->Internal.getItemChainId,
          block: Block(item->Internal.getItemBlockNumber),
        }),
      )
    }
  }

  let deleteUnsafe = entityId => {
    let (run, item) = writingRunOrThrow(~op="deleteUnsafe")
    if !run.isPreload {
      run->write(
        Delete({
          entityId,
          chainId: item->Internal.getItemChainId,
          block: Block(item->Internal.getItemBlockNumber),
        }),
      )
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
      get: loadById,
      getWhere: filter => {
        let run = RunScope.currentHandlerRunOrThrow(~prop)
        LoadLayer.loadByFilter(
          ~loadManager=params.loadManager,
          ~entityConfig,
          ~scope=run->scopeOf,
          ~hostState=params.hostState,
          ~shouldGroup=run.isPreload,
          ~filter,
        )
      },
      getOrThrow: (entityId, ~message=?) =>
        loadById(entityId)->Promise.thenResolve(entity =>
          switch entity {
          | Some(entity) => entity
          | None =>
            JsError.throwWithMessage(
              message->Option.getOr(
                `Entity '${entityConfig.name}' with ID '${entityId}' is expected to exist.`,
              ),
            )
          }
        ),
      getOrCreate: entity =>
        loadById(entity.id)->Promise.thenResolve(storageEntity =>
          switch storageEntity {
          | Some(entity) => entity
          | None =>
            set(entity)
            entity
          }
        ),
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
    (run.isPreload ? Logger.silentContextLog : run->RunScope.handlerLogger->Logger.asContextLog)->(
      Utils.magic: Envio.logger => unknown
    )
  )
  // Reads the run when called, so a kept `context.effect` is refused once its
  // handler resolved, like a kept entity accessor. Recorded here rather than in
  // `callEffect`, which calls itself again after a preload abort.
  let effect = (effect: Internal.effect, input) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop="effect")
    // Recorded before the call starts: building its cache key can throw.
    // createTestIndexer, the only recorder, never runs onRollback.
    switch (params.hostState->HostState.effectCallRecorder, run.subject) {
    | (Some(record), Item(item)) if !run.isPreload =>
      let call: HostState.effectCall = {input: input}
      record(
        ~effectName=effect.name,
        ~chainId=item->Internal.getItemChainId,
        ~blockNumber=item->Internal.getItemBlockNumber,
        call,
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
  define("isPreload", run => run.isPreload->(Utils.magic: bool => unknown))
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
