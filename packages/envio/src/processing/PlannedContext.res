// The handler context for the runs Rust plans: rows, effects and logs. An indexer whose
// sources name anything else runs on `RunLoop` (see `HandlerLoader.mayPlanRunsInRust`).

let throwUnplanned = (~prop) =>
  JsError.throwWithMessage(
    `context.${prop} is used in a way Envio didn't find in the source of the handlers, for example in a package they import. Start the indexer with the environment variable ENVIO_PLANS_RUNS_IN_RUST=false.`,
  )

let makeEntityContext = (
  loop: PlannedLoop.t,
  ~entityConfig: Internal.entityConfig,
): UserContext.entityContext => {
  let prop = entityConfig.name
  // Most runs are of the chain the one before was.
  let lastTable = ref(None)
  let tableOf = chainId =>
    switch lastTable.contents {
    | Some((of_, table)) if of_ === chainId => table
    | _ =>
      let table =
        loop->PlannedLoop.tableFor(
          ~entityConfig,
          ~scope=entityConfig->InMemoryStore.entityScope(~chainId),
        )
      lastTable := Some((chainId, table))
      table
    }
  let cellOf = ({event: {subject}}: PlannedRun.run, id) =>
    tableOf(subject->PlannedRun.chainIdOf)->PlannedLoop.cellOf(id)
  let found = (_: PlannedRun.run, row: PlannedRun.row) => Ok(
    row->Null.toOption->(Utils.magic: 'a => unknown),
  )
  let get = (entityId, ~answer) => {
    let run = RunScope.currentPlannedRunOrThrow(~prop)
    entityId->UserContext.isNoId
      ? PlannedRuns.toPromise(run->answer(Null.null))
      : loop->PlannedRuns.ask(run, run->cellOf(entityId), ~answer)
  }
  let write = (id, row, ~op) => {
    let run = RunScope.currentPlannedRunOrThrow(~prop)
    run.event.subject->UserContext.throwIfRollback(~prop, ~op)
    run->PlannedRuns.write(run->cellOf(id), row)
  }
  let set = (entity: Internal.entity) =>
    write(entity.id->EntityId.unsafeOfString, entity->Null.make, ~op="set")
  let deleteUnsafe = id => write(id, Null.null, ~op="deleteUnsafe")
  let throwExpires = op => entityConfig->UserContext.throwExpiresUnread(op)

  entityConfig->UserContext.guardEntityContext(
    if entityConfig->UserContext.expiresUnread {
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
          let {event: {subject}} as run = RunScope.currentPlannedRunOrThrow(~prop)
          let table = tableOf(subject->PlannedRun.chainIdOf)
          // Rejecting rather than throwing keeps a bad filter failing only its own
          // call, even when the caller batches several with Promise.all.
          switch loop->PlannedLoop.filterOf(
            table,
            filter->EntityFilter.parseOrThrow(~entityName=prop, ~table=entityConfig.table),
          ) {
          | exception exn => Promise.reject(exn->Utils.prettifyExn)
          | cell => loop->PlannedRuns.askWhere(run, cell, cell.filter->Null.getUnsafe)
          }
        },
        getOrThrow: (entityId, ~message=?) =>
          entityId
          ->EntityId.unsafeOfString
          ->get(~answer=(run, row) =>
            row === Null.null
              ? Error(entityConfig->UserContext.missingEntityError(~entityId, ~message))
              : run->found(row)
          )
          ->(Utils.magic: promise<unknown> => promise<Internal.entity>),
        getOrCreate: entity => {
          let run = RunScope.currentPlannedRunOrThrow(~prop)
          run.event.subject->UserContext.throwIfRollback(~prop, ~op="getOrCreate")
          let cell = run->cellOf(entity.id->EntityId.unsafeOfString)
          loop
          ->PlannedRuns.ask(run, cell, ~answer=(run, row) =>
            switch row->Null.toOption {
            | Some(stored) => Ok(stored->(Utils.magic: Internal.entity => unknown))
            | None =>
              // What the run wrote of it since it asked comes after.
              switch run->PlannedRuns.writtenIn(cell) {
              | Some(written) if written !== Null.null => ()
              | _ => run->PlannedRuns.write(cell, entity->Null.make)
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

let make = (loop: PlannedLoop.t): Internal.handlerContext => {
  let {params} = loop.runtime
  let context = UserContext.makeContextShell()
  let define = (name, get) =>
    context
    ->Utils.Object.defineProperty(
      name,
      {enumerable: true, get: () => get(RunScope.currentPlannedRunOrThrow(~prop=name))},
    )
    ->ignore
  define("log", run =>
    run
    ->PlannedRun.logger
    ->Logger.asContextLog(~print=RunScope.print)
    ->(Utils.magic: Envio.logger => unknown)
  )
  define("chain", ({event: {subject}}) =>
    params.chains
    ->ChainId.Dict.dangerouslyGetNonOption(subject->PlannedRun.chainIdOf)
    ->(Utils.magic: option<Internal.chainInfo> => unknown)
  )
  // Reads the run when called: a kept `context.effect` is refused once its handler resolved.
  let effect = (effect: Internal.effect, input) =>
    loop->PlannedEffects.call(RunScope.currentPlannedRunOrThrow(~prop="effect"), effect, input)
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
  define("isPreload", _ => throwUnplanned(~prop="isPreload"))
  params.config.userEntitiesByName->Utils.Dict.forEachWithKey((entityConfig, name) => {
    let entityContext =
      loop->makeEntityContext(~entityConfig)->(Utils.magic: UserContext.entityContext => unknown)
    define(name, _ => entityContext)
  })
  context
}
