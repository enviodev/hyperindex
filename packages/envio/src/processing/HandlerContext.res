// The context every handler run shares: rows, effects and logs. The run itself is read from the
// RunScope it was entered with, so one object serves them all.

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

// The run that a call of the context belongs to. In a test, a context kept from an earlier
// `process()` is of an indexer that is gone.
let currentRunOrThrow = ({runtime}: RunState.t, ~prop) => {
  let run = RunScope.currentHandlerRunOrThrow(~prop)
  if run.hostState !== runtime.hostState {
    JsError.throwWithMessage(
      `Impossible to use context.${prop} of an earlier process() call. Use the context that the handler is called with, and don't keep it outside the handler.`,
    )
  }
  run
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

// Refuses what a handler's context doesn't have.
let makeContextShell = () =>
  Utils.StrictObject.make(
    Utils.StrictObject.makePrototype(prop =>
      JsError.throwWithMessage(
        `Invalid context access by '${prop}' property. ${EntityFilter.codegenHelpMessage}`,
      )
    ),
  )

let makeEntityContext = (loop: RunState.t, ~entityConfig: Internal.entityConfig): entityContext => {
  let prop = entityConfig.name
  // Most runs are of the chain the one before was.
  let lastTable = ref(None)
  let tableOf = chainId =>
    switch lastTable.contents {
    | Some((of_, table)) if of_ === chainId => table
    | _ =>
      let table =
        loop->RowsAtHand.tableFor(
          ~entityConfig,
          ~scope=entityConfig->Internal.entityScope(~chainId),
        )
      lastTable := Some((chainId, table))
      table
    }
  let cellOf = ({event: {subject}}: HandlerRun.run, id) =>
    tableOf(subject->HandlerRun.chainIdOf)->RowsAtHand.cellOf(id)
  let found = (_: HandlerRun.run, row: HandlerRun.row) => Ok(
    row->Null.toOption->(Utils.magic: 'a => unknown),
  )
  let get = (entityId, ~answer) => {
    let run = loop->currentRunOrThrow(~prop)
    entityId->isNoId
      ? RunAsks.toPromise(run->answer(Null.null))
      : loop->RowReads.ask(run, run->cellOf(entityId), ~answer)
  }
  let write = (id, row, ~op) => {
    let run = loop->currentRunOrThrow(~prop)
    run.event.subject->throwIfRollback(~prop, ~op)
    run->RunAsks.write(run->cellOf(id), row)
  }
  let set = (entity: Internal.entity) =>
    write(entity.id->EntityId.unsafeOfString, entity->Null.make, ~op="set")
  let deleteUnsafe = id => write(id, Null.null, ~op="deleteUnsafe")
  let throwExpires = op => entityConfig->throwExpiresUnread(op)

  entityConfig->guardEntityContext(
    if entityConfig->expiresUnread {
      {
        get: _ => throwExpires("get"),
        getWhere: _ => throwExpires("getWhere"),
        getOrThrow: (_, ~message as _=?) => throwExpires("getOrThrow"),
        getOrCreate: _ => throwExpires("getOrCreate"),
        set,
        deleteUnsafe,
      }
    } else {
      {
        get: entityId =>
          entityId
          ->EntityId.unsafeOfString
          ->get(~answer=found)
          ->(Utils.magic: promise<unknown> => promise<option<Internal.entity>>),
        getWhere: filter => {
          let {event: {subject}} as run = loop->currentRunOrThrow(~prop)
          let table = tableOf(subject->HandlerRun.chainIdOf)
          // Rejecting rather than throwing keeps a bad filter failing only its own
          // call, even when the caller batches several with Promise.all.
          switch loop->RowsAtHand.filterOf(
            table,
            filter->EntityFilter.parseOrThrow(~entityName=prop, ~table=entityConfig.table),
          ) {
          | exception exn => Promise.reject(exn->Utils.prettifyExn)
          | cell => loop->RowReads.askWhere(run, cell, cell.filter->Null.getUnsafe)
          }
        },
        getOrThrow: (entityId, ~message=?) =>
          entityId
          ->EntityId.unsafeOfString
          ->get(~answer=(run, row) =>
            row === Null.null
              ? Error(entityConfig->missingEntityError(~entityId, ~message))
              : run->found(row)
          )
          ->(Utils.magic: promise<unknown> => promise<Internal.entity>),
        getOrCreate: entity => {
          let run = loop->currentRunOrThrow(~prop)
          run.event.subject->throwIfRollback(~prop, ~op="getOrCreate")
          let id = entity.id->EntityId.unsafeOfString
          let {table} as cell = run->cellOf(id)
          loop
          ->RowReads.ask(run, cell, ~answer=(run, row) =>
            switch row->Null.toOption {
            | Some(stored) => Ok(stored->(Utils.magic: Internal.entity => unknown))
            | None =>
              // The run may be another one, after all rows were let go of.
              let cell = table->RowsAtHand.cellOf(id)
              // What the run wrote of it since it asked comes after.
              switch run->RunAsks.writtenIn(cell) {
              | Some(written) if written !== Null.null => ()
              | _ => run->RunAsks.write(cell, entity->Null.make)
              }
              Ok(entity->(Utils.magic: Internal.entity => unknown))
            }
          )
          ->(Utils.magic: promise<unknown> => promise<Internal.entity>)
        },
        set,
        deleteUnsafe,
      }
    },
  )
}

let make = (loop: RunState.t): Internal.handlerContext => {
  let {runtime} = loop
  let context = makeContextShell()
  let define = (name, get) =>
    context
    ->Utils.Object.defineProperty(
      name,
      {enumerable: true, get: () => get(loop->currentRunOrThrow(~prop=name))},
    )
    ->ignore
  define("log", run =>
    run
    ->HandlerRun.logger
    ->Logger.asContextLog(~print=RunScope.print)
    ->(Utils.magic: Envio.logger => unknown)
  )
  define("chain", ({event: {subject}}) =>
    runtime.chains
    ->ChainId.Dict.dangerouslyGetNonOption(subject->HandlerRun.chainIdOf)
    ->(Utils.magic: option<Internal.chainInfo> => unknown)
  )
  // Reads the run when called: a kept `context.effect` is refused once its handler resolved.
  let effect = (effect: Internal.effect, input) =>
    loop->EffectCalls.call(loop->currentRunOrThrow(~prop="effect"), effect, input)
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
  define("isPreload", run => loop->RunLoop.readIsPreload(run)->(Utils.magic: bool => unknown))
  (runtime.hostState->HostState.config).userEntitiesByName->Utils.Dict.forEachWithKey((
    entityConfig,
    name,
  ) => {
    let entityContext =
      loop->makeEntityContext(~entityConfig)->(Utils.magic: entityContext => unknown)
    define(name, _ => entityContext)
  })
  context
}
