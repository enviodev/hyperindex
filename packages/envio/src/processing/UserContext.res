// What every handler run of an indexer shares. The run itself — its item and
// whether it's a preload — is read from the RunScope it was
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

// A chain-scoped effect always resolves against the chain of the handler run
// that triggered the call, even several effects deep.
//
// In a first run, a failed call aborts its caller: the handler run, whose
// later `context` accesses then throw and whose event runs again, or the effect
// run, whose output is then discarded. A handler's final run that joined a call
// a first run started and that aborted calls again.
let rec callEffect = (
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
  let mode = run->RunScope.modeOf
  let isFirstRun = mode->RunScope.isFirstRun
  let call = LoadLayer.loadEffect(
    ~loadManager=params.loadManager,
    ~effect,
    ~effectArgs={
      input,
      makeContext,
      cacheKey: input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow,
      chainId: handlerChainId,
      block: run->RunScope.handlerChangeBlock,
      isPreload: isFirstRun,
    },
    ~scope,
    ~hostState=params.hostState,
    ~shouldGroup=isFirstRun,
  )
  if isFirstRun {
    let aborted = call->Promise.catch(_ => {
      // The handler may catch the abort and return: its writes are partial.
      switch mode {
      | Speculative(speculation) => speculation.mustRunAgain = true
      | Preload | Final => ()
      }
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

  let tableFor = scope => params.hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)

  let loadById = entityId => {
    let run = RunScope.currentHandlerRunOrThrow(~prop)
    let scope = run->scopeOf
    let mode = run->RunScope.modeOf
    let loaded = LoadLayer.loadById(
      ~loadManager=params.loadManager,
      ~entityConfig,
      ~scope,
      ~hostState=params.hostState,
      ~shouldGroup=mode->RunScope.isFirstRun,
      ~entityId,
    )
    switch mode {
    | Speculative(speculation) =>
      let table = scope->tableFor
      // The id is typed as a string but holds whatever scalar the id is.
      let key = table.entityIdToKey(entityId->EntityId.unsafeOfString)
      if speculation->Speculation.holdsWriteTo(~table, ~key) {
        speculation.mustRunAgain = true
        loaded
      } else {
        loaded->Promise.thenResolve(seen => {
          speculation.reads->Array.push(ById({table, key, seen}))
          seen
        })
      }
    | Preload | Final => loaded
    }
  }

  // A preload run's writes are dropped: the event's final run makes them.
  let write = (run: RunScope.handlerRun, change: Change.t<Internal.entity>) => {
    let table = run->scopeOf->tableFor
    switch run->RunScope.modeOf {
    | Speculative(speculation) => speculation.writes->Array.push({table, change})
    | Preload => ()
    | Final =>
      table->InMemoryTable.Entity.setFromHandler(
        ~writtenBlocks=params.hostState->HostState.writtenBlocks,
        change,
      )
    }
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

  let set = (entity: Internal.entity) => {
    let (run, item) = writingRunOrThrow(~op="set")
    run->write(
      Set({
        entityId: entity.id->EntityId.unsafeOfString,
        entity,
        chainId: item->Internal.getItemChainId,
        block: Block(item->Internal.getItemBlockNumber),
      }),
    )
  }

  let deleteUnsafe = entityId => {
    let (run, item) = writingRunOrThrow(~op="deleteUnsafe")
    run->write(
      Delete({
        entityId,
        chainId: item->Internal.getItemChainId,
        block: Block(item->Internal.getItemBlockNumber),
      }),
    )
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
        let scope = run->scopeOf
        let mode = run->RunScope.modeOf
        switch mode {
        | Speculative(speculation) =>
          let table = scope->tableFor

          // The run's held writes aren't in the table the filter reads.
          if speculation.writes->Array.some(write => write.table === table) {
            speculation.mustRunAgain = true
          }
          speculation.reads->Array.push(ByFilter({table, handlerWrites: table.handlerWrites}))
        | Preload | Final => ()
        }
        LoadLayer.loadByFilter(
          ~loadManager=params.loadManager,
          ~entityConfig,
          ~scope,
          ~hostState=params.hostState,
          ~shouldGroup=mode->RunScope.isFirstRun,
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

  // A first run that logs runs again, so its lines come from the run that is kept.
  define("log", (run: RunScope.handlerRun) =>
    switch run.mode {
    | Speculative(speculation) =>
      speculation.mustRunAgain = true
      Logger.silentContextLog->(Utils.magic: Envio.logger => unknown)
    | Preload => Logger.silentContextLog->(Utils.magic: Envio.logger => unknown)
    | Final =>
      run->RunScope.handlerLogger->Logger.asContextLog->(Utils.magic: Envio.logger => unknown)
    }
  )
  // Reads the run when called, so a kept `context.effect` is refused once its
  // handler resolved, like a kept entity accessor. Recorded here rather than in
  // `callEffect`, which calls itself again after a preload abort. A speculative
  // run's calls are held, like its writes, and recorded if the batch keeps it.
  let effect = (effect: Internal.effect, input) => {
    let run = RunScope.currentHandlerRunOrThrow(~prop="effect")
    // Recorded before the call starts: building its cache key can throw.
    // createTestIndexer, the only recorder, never runs onRollback.
    let recorded = switch (
      params.hostState->HostState.effectCallRecorder,
      run.subject,
      run->RunScope.modeOf,
    ) {
    | (Some(_), Item(_), Speculative(speculation)) =>
      let call: HostState.effectCall = {input: input}
      speculation->Speculation.holdEffectCall({effectName: effect.name, call})
      Some(call)
    | (Some(record), Item(item), Final) =>
      let call: HostState.effectCall = {input: input}
      record(
        ~effectName=effect.name,
        ~chainId=item->Internal.getItemChainId,
        ~blockNumber=item->Internal.getItemBlockNumber,
        call,
      )
      Some(call)
    | (Some(_), Item(_), Preload) | (Some(_), Rollback(_), _) | (None, _, _) => None
    }
    let output = params->callEffect(~run, ~caller=None, effect, input)
    switch recorded {
    | Some(call) =>
      output->Promise.thenResolve(output => {
        call->HostState.setEffectCallOutput(output)
        output
      })
    | None => output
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
  // A handler that asks may act on the answer outside its context, so the
  // run that is kept is one where it is false.
  define("isPreload", run =>
    switch run.mode {
    | Speculative(speculation) =>
      speculation.mustRunAgain = true
      true->(Utils.magic: bool => unknown)
    | Preload => true->(Utils.magic: bool => unknown)
    | Final => false->(Utils.magic: bool => unknown)
    }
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
