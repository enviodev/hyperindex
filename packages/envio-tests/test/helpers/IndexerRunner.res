type metric = {
  value: string,
  labels: dict<string>,
}

// What a worker's metrics snapshot holds, as far as tests read it.
type reportedChain = {chainId: ChainId.t, poweredByHyperSync: bool}
type reportedHost = {effects: array<HostCounters.effectMetrics>}
type reported = {rollbackCount: int, chains: array<reportedChain>, host: reportedHost}
type workerReport = {snapshot: reported}
let reported = (snapshot: string) =>
  (snapshot->JSON.parseOrThrow->(Utils.magic: JSON.t => workerReport)).snapshot

type response
@val external fetch: string => promise<response> = "fetch"
@send external text: response => promise<string> = "text"
let scrape = async url => await (await fetch(url))->text

// A metric's samples, parsed back out of a /metrics body.
let samplesOf = (body: string, name) =>
  body
  ->String.split("\n")
  ->Array.filterMap(line =>
    if line->String.startsWith(name ++ "{") || line->String.startsWith(name ++ " ") {
      let rest = line->String.slice(~start=name->String.length)
      let (labelsPart, value) = switch rest->String.lastIndexOf(" ") {
      | -1 => ("", rest)
      | i => (rest->String.slice(~start=0, ~end=i), rest->String.slice(~start=i + 1))
      }
      let labels = Dict.make()
      // Quoted values may contain escaped `\"`, `\\` and `\n`, so match
      // label pairs instead of splitting on commas/equals.
      let labelRe = RegExp.fromString(
        `([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\\\]|\\\\.)*)"`,
        ~flags="g",
      )
      let break = ref(false)
      while !break.contents {
        switch labelRe->RegExp.exec(labelsPart) {
        | Some(result) =>
          let matches = result->RegExp.Result.matches
          switch (matches->Array.get(0), matches->Array.get(1)) {
          | (Some(Some(key)), Some(Some(escaped))) =>
            labels->Dict.set(
              key,
              escaped
              ->String.replaceAll("\\n", "\n")
              ->String.replaceAll("\\\"", "\"")
              ->String.replaceAll("\\\\", "\\"),
            )
          | _ => ()
          }
        | None => break := true
        }
      }
      Some({value, labels})
    } else {
      None
    }
  )

// The entity as its stored rows hold it: the handler-visible schema, and the
// chain-id column a per-chain entity's table carries.
let storedRowSchema = (entityConfig: Internal.entityConfig): S.t<Internal.entity> =>
  switch entityConfig.table->Table.getChainIdField {
  | None => entityConfig.schema
  | Some(chainIdField) =>
    S.schema(s => {
      let dict = Dict.make()
      switch entityConfig.schema->S.classify {
      | Object({items}) =>
        items->Array.forEach(({location, schema}) => dict->Dict.set(location, s.matches(schema)))
      | _ => ()
      }
      dict->Dict.set(chainIdField.fieldName, s.matches(ChainId.schema->S.toUnknown))
      dict
    })->(Utils.magic: S.t<dict<unknown>> => S.t<Internal.entity>)
  }

let loadAllQuery = (~pgSchema, ~tableName) => `SELECT * FROM "${pgSchema}"."${tableName}";`

// Which persistence a run is exercised against: Postgres alone, every entity
// kept in ClickHouse alone instead, or every entity kept in both, where a batch
// writes each store and a read checks the two copies agree. A scenario whose
// config sets its own storage keeps it on every leg. CI runs the suite once per
// backend.
type backend = [#postgres | #clickhouse | #both]

@module("node:os") external tmpdir: unit => string = "tmpdir"
@module("node:fs") external rmSync: (string, {"recursive": bool, "force": bool}) => unit = "rmSync"

let backendName = (backend: backend) =>
  switch backend {
  | #postgres => "postgres"
  | #clickhouse => "clickhouse"
  | #both => "both"
  }

let selectedBackend: backend = switch NodeJs.Process.process.env->Dict.get("ENVIO_TEST_STORAGE") {
| None | Some("") | Some("postgres") => #postgres
| Some("clickhouse") => #clickhouse
| Some("both") => #both
| Some(other) =>
  JsError.throwWithMessage(
    `Unknown ENVIO_TEST_STORAGE value "${other}". Expected postgres, clickhouse or both.`,
  )
}

// One row of `envio_addresses`, with its key rendered back to a string.
type addressRow = {
  chainId: ChainId.t,
  address: Address.t,
  contractName: string,
  registrationBlock: int,
}

// A chain's `envio_chains` row, as Postgres keeps it.
type chainRow = {
  id: ChainId.t,
  startBlock: int,
  progressBlock: int,
  firstEventBlock: option<int>,
  readyAt: option<Date.t>,
}

// An `envio_deliveries` row, with its effect named and each time in
// milliseconds since the Unix epoch: a virtual clock's start at 0.
type deliveryRow = {
  chainId: int,
  checkpointId: int,
  index: int,
  effect: string,
  isRollbackBoundary: bool,
  input: string,
  status: string,
  attemptCount: int,
  firstAttemptedAt: option<float>,
  lastAttemptedAt: option<float>,
  finishedAt: option<float>,
  lastError: option<string>,
}

// A logged line as a test reads it: what was said, and the fields said with it.
type logEntry = {msg: string, params: dict<JSON.t>}

type rec t = {
  getBatchWritePromise: unit => promise<unit>,
  getRollbackReadyPromise: unit => promise<unit>,
  waitUntilIdle: unit => promise<unit>,
  // A contractRegister run is in flight: its handlers run off the clock, and
  // the registrations it makes reach fetching only once it ends.
  isRegisteringContracts: unit => bool,
  // A reorg rollback is under way: no chain dispatches a query until it ends.
  isResolvingReorg: unit => bool,
  // The host prepared a rollback and has not yet armed its diff for a write.
  isPreparingRollback: unit => bool,
  // A write or another storage call is in flight. A wait that bounds itself by
  // ticks counts none of these: slow storage is progress, not a hang, and the
  // test's own timeout still catches a call that never returns.
  isWaitingOnStorage: unit => bool,
  // Moves a virtual-time run's clock forward, firing every source timer due
  // on the way. Only a run on virtual time has a clock to move.
  advanceTime: int => promise<unit>,
  // Waits on the run's virtual clock, so a handler can take an exact amount of
  // the time the indexer measures it by. Resolves once `advanceTime` passes it.
  delay: int => promise<unit>,
  waitUntilReady: unit => promise<unit>,
  query: 'entity. string => promise<array<'entity>>,
  queryHistory: 'entity. string => promise<array<HistoryRow.t<'entity>>>,
  // `envio_addresses` isn't an entity, so it has a read path of its own. The
  // stored key is rendered back here, the only place a test needs a string.
  queryAddresses: unit => promise<array<addressRow>>,
  queryCheckpoints: unit => promise<array<InternalTable.Checkpoints.t>>,
  // Ordered by chain id.
  queryChains: unit => promise<array<chainRow>>,
  // In key order: chain, checkpoint, then call order.
  queryDeliveries: unit => promise<array<deliveryRow>>,
  // `envio_effects` as each effect's name and mode, ordered by name.
  queryEffects: unit => promise<array<(string, string)>>,
  queryEffectCache: 'input 'output. (
    Envio.effect<'input, 'output>,
    ~scope: Internal.chainScope,
  ) => promise<array<{"id": string, "output": JSON.t}>>,
  metric: string => promise<array<metric>>,
  // Every name's samples, from one scrape: the run moves on while a scrape is
  // answered, so names read in separate scrapes can disagree.
  metrics: array<string> => promise<array<array<metric>>>,
  // The snapshot a worker reports to its supervisor, opaque to both.
  snapshot: unit => string,
  pgSchema: string,
  // A Postgres client on the run's schema, for a test to hold a lock with or
  // watch one from. Teardown closes it first, so a lock a failed test still
  // holds doesn't keep the run from stopping and its schema from dropping.
  postgresClient: (~maxConnections: int=?, unit) => StorageClient.t,
  // The config the indexer runs under, storage settings included.
  config: Config.t,
  // Skipped, without calling back, when the run's config keeps no entity in
  // Postgres, as the harness ClickHouse leg does: for entity tables. A
  // statement on the indexer's own tables goes to `queryInternalTables`.
  usePostgresSql: (StorageClient.t => promise<unit>) => promise<unit>,
  // Runs a statement on the indexer's own tables, which stay in Postgres
  // whatever stores the entities.
  queryInternalTables: string => promise<unit>,
  // Quiesce the run: its loops keep driving the database otherwise, and the
  // schema is dropped out from under them at the end of `run`.
  stop: unit => promise<unit>,
  // Ends the run as a killed process would: no flush, and from here nothing
  // it sends reaches the database. A call already on its way lands, but the
  // run never hears back.
  crash: unit => unit,
  // `~chains` resumes the same schema driving only those chains, the way
  // `envio start --chain` does. The chains left out keep their stored state.
  // `~config` resumes under an edited config.yaml, and later restarts keep it.
  // `~reset` starts over on an emptied schema, the way `envio dev --restart` does.
  restart: (~config: Config.t=?, ~chains: array<ChainId.t>=?, ~reset: bool=?, unit) => promise<t>,
  // Another process on the same schema, started while this one keeps running,
  // the way the workers of a split run share one. The global initial state is
  // the last one started's, so a handler can't tell siblings apart.
  sibling: (~chains: array<ChainId.t>) => promise<t>,
  // Writes the effect cache out to this run's own cache directory, where the
  // next initialize uploads it from.
  dumpEffectCache: unit => promise<unit>,
  // What an operator sees by default: every line at info and above this run has
  // logged so far, in order: the run's own and its chains'.
  infoAndAboveLogs: unit => array<logEntry>,
  // Every line this run has logged so far, trace included, as the JSON objects
  // the logger wrote: `level` and `msg`, then the fields.
  allLogsAsJson: unit => array<dict<JSON.t>>,
  // Stands in for the supervisor's go-ahead in a run started with
  // `~holdRealtime`.
  releaseRealtime: unit => unit,
}

// What handlers logged with `context.log.info` or the console, in order.
let handlerMessages = (indexer: t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("uinfo")), Some(String(message))) => Some(message)
    | _ => None
    }
  )

// How long `advanceTime` waits on a database call or a source's request before
// counting it as held by the test, as a row lock or a server it keeps from
// answering holds it.
let realCallLimitMillis = 2_000.

// After `crash`, a storage call never answers: the dead process can't hear
// back, and nothing it would do next reaches the database.
let killable: (
  Persistence.storage,
  ~isDead: ref<bool>,
) => Persistence.storage = %raw(`(storage, isDead) =>
  Object.fromEntries(Object.entries(storage).map(([name, value]) => [
    name,
    typeof value !== "function" || name === "close"
      ? value
      : (...args) => {
          const never = new Promise(() => {});
          if (isDead.contents) return never;
          const result = value(...args);
          return result && typeof result.then === "function"
            ? result.then((v) => (isDead.contents ? never : v), (e) => (isDead.contents ? never : Promise.reject(e)))
            : result;
        },
  ]))`)

// Storage the indexer awaits outside a processing pass or a write, as
// catching up does on its way to realtime, is still the indexer at work. A
// settle that can't see it returns while a slow store is answering, and the
// step the indexer takes next lands after the test's.
let countStorageCalls: (
  Persistence.storage,
  ~inFlight: ref<int>,
) => Persistence.storage = %raw(`(storage, inFlight) =>
  new Proxy(storage, {
    get: (target, key) => {
      const value = target[key];
      if (typeof value !== "function") return value;
      return (...args) => {
        const result = value.apply(target, args);
        if (!result || typeof result.then !== "function") return result;
        inFlight.contents = inFlight.contents + 1;
        return result.finally(() => { inFlight.contents = inFlight.contents - 1; });
      };
    },
  })`)

let entityConfigByName = (config: Config.t, name): Internal.entityConfig =>
  config.userEntitiesByName->Dict.get(name)->Option.getOrThrow

let toInfoLogEntry = (line: dict<JSON.t>) =>
  switch (line->Dict.get("level"), line->Dict.get("msg")) {
  | (Some(String(level)), Some(String(msg)))
    if level->(Utils.magic: string => Logger.level)->Logger.levelNumber >=
      Logger.levelNumber(#info) =>
    Some({
      msg,
      params: line
      ->Dict.toArray
      ->Array.filter(((key, _)) => key !== "msg" && key !== "level")
      ->Dict.fromArray,
    })
  | _ => None
  }

@set external setErrorMessage: (JsExn.t, string) => unit = "message"
type rescriptExn = {@as("RE_EXN_ID") id: string, mutable message?: string}

// Adds to what a failure says without replacing it: vitest still gets the
// AssertionError itself to diff, and a ReScript exception still matches as the
// same exception. A thrown string or a frozen error can't carry the text, and
// stays the failure as thrown.
let appendToFailureMessage = (exn, text) =>
  try {
    switch exn {
    | JsExn(error) => error->setErrorMessage(error->JsExn.message->Option.getOr("") ++ text)
    | exn =>
      let raw = exn->(Utils.magic: exn => rescriptExn)
      raw.message = Some(raw.message->Option.getOr(raw.id) ++ text)
    }
  } catch {
  | _ => ()
  }

let logsLinkPrefix = "\n\nLogs: "

// What a failure said before the link to its run's logs, which differs per run.
let stripLogsLink = message =>
  switch message->String.lastIndexOf(logsLinkPrefix) {
  | -1 => message
  | index => message->String.slice(~start=0, ~end=index)
  }

@module("vitest") @scope("expect")
external vitestState: unit => {"currentTestName": Nullable.t<string>} = "getState"

// A failed run's logs go to a file its failure names, rather than into the test
// output: most failures don't need them, and the ones that do need all of them.
let writeLogsForFailure = (logger, ~pgSchema) => {
  let testName =
    vitestState()["currentTestName"]
    ->Nullable.toOption
    ->Option.mapOr("", name => name->String.replaceRegExp(/[^A-Za-z0-9]+/g, "-") ++ "-")
  let path =
    NodeJs.Path.resolve([
      NodeJs.Process.cwd(),
      ".test-logs",
      `${testName->String.slice(~start=0, ~end=120)}${pgSchema}.jsonl`,
    ])->NodeJs.Path.toString
  logger->Logger.writeInMemoryLinesToFile(~path)
  path
}

// Runs `body` against a fresh indexer in a Postgres schema of its own, then
// tears both down, so tests never stop an indexer by hand, and files can run
// in parallel against one database. Cleanup runs even when the body throws,
// otherwise a failing test would leave its schema and connections behind.
//
// `config` is already fully resolved: the chains it indexes, its source
// configs and every knob the yaml owns are decided by the caller.
let run = async (
  ~config: Config.t,
  ~resolveRegistrations: (~config: Config.t) => promise<HandlerRegister.registrations>,
  // The effects the handlers created, as the run reads them after loading the
  // handlers. Deliveries are sent only for these.
  ~resolveEffects: unit => array<Internal.effect>=() => [],
  // One capture for the whole run, `restart` and siblings included, so a test
  // reads the resumed indexer's lines after the ones that led to them.
  ~logger=Logger.makeInMemory(),
  ~sourceTiming: option<Runtime.timing>=?,
  // Runs the source layer's timers on this clock instead of real time.
  ~clock: option<VirtualClock.t>=?,
  ~startBlockRetry=?,
  ~targetBufferSize=?,
  // Uncommitted changes at which processing waits for writes. The default,
  // read from the environment, is more than any scenario makes.
  ~inMemoryObjectsTarget=?,
  // Runs the indexer the way a supervised worker runs: it waits to be released
  // before entering the reorg threshold or switching to realtime.
  ~holdRealtime=false,
  // Runs it behind the same barrier with a stand-in supervisor releasing it on
  // the real predicate, so a scenario exercises the held path without a test
  // having to drive it. A split run can't be simulated here (the sources a
  // test drives are objects in this process, which a forked worker wouldn't
  // have), but the hold, the predicate and the release are the production ones.
  ~superviseRun=false,
  ~onError=?,
  ~onExit=() => (),
  ~mapStorage: Persistence.storage => Persistence.storage=storage => storage,
  // Sees every storage call the engine makes, and may hold or fail it: the
  // writes are the engine's, which `mapStorage` doesn't reach.
  ~interceptStorage: option<IndexerForTests.storageCall => promise<unit>>=?,
  // Where the indexer reaches Postgres, for a test standing a proxy in front of
  // it. The test's own reads still go straight to the server.
  ~postgresPort=?,
  // Runs after `restart` has stopped the previous indexer and before the next
  // one starts, so mocked sources can void what the stopped one left in flight.
  ~onIndexerStopped: unit => unit=() => (),
  // Runs with every indexer the run starts, a restart's and a sibling's
  // included, with the chains it drives (`None`: every chain), so mocked
  // sources answer for the one now running their chain.
  ~onIndexerStarted: (t, ~chains: option<array<ChainId.t>>) => unit=(_, ~chains as _) => (),
  // Gives the run no ClickHouse settings at all instead of a database of its
  // own, for a test about a run that has none.
  ~provideClickHouse=true,
  // Starts the first process the way `envio start --chain` does, on storage
  // nothing has set up yet.
  ~chains=?,
  body: t => promise<unit>,
) => {
  // Startup keeps the real clock: it runs before the body can step anything,
  // so there is no step for a timer to race, and nothing that could advance
  // a virtual one.
  let startupTiming = sourceTiming
  let sourceTiming = switch clock {
  | Some(clock) => Some({...sourceTiming->Option.getOr({}), clock: clock->VirtualClock.toClock})
  | None => sourceTiming
  }

  // Postgres resources this run owns: one schema, plus every client and
  // indexer built inside it (`restart` adds more).
  let pgSchema = TestPgSchema.make()
  // Handler files log through `console` as they load and run, so the run's
  // capture holds those lines too.
  let restoreConsole =
    logger->Logger.routeConsole(~loggerFor=RunScope.loggerFor, ~print=RunScope.print)
  let cacheDir = NodeJs.Path.resolve([tmpdir(), `envio-cache-${pgSchema}`])
  let clients = []
  let testClients = []
  let storages: array<Persistence.storage> = []
  let stops = []

  // Unless the test handles indexer errors itself, the first one fails the run
  // with its own message. Exiting the process instead kills the vitest worker
  // without naming the test or the error.
  let indexerFailure = ref(None)
  let resolveFailure = ref(None)
  let failed = Promise.make((resolve, _) => resolveFailure := Some(resolve))
  let failWith = (errHandler: ErrorHandling.t) =>
    if indexerFailure.contents->Option.isNone {
      let exn = errHandler->ErrorHandling.toExn
      indexerFailure := Some(exn)
      resolveFailure.contents->Option.forEach(resolve => resolve(exn))
    }

  // The run stops waiting on a body once its indexer fails, but the body keeps
  // going. An indexer it starts after that would outlive the teardown.
  let isClosing = ref(false)
  let throwIfClosing = () =>
    if isClosing.contents {
      JsError.throwWithMessage("Can't start an indexer once the run is tearing down.")
    }

  // ClickHouse writes into a database of this run's own, whenever the config it
  // runs under enables it, a restart's included. Only a run that pointed an
  // indexer at it drops it, so a run that never does needs no server.
  let clickHouseDatabase = provideClickHouse ? Some(TestClickHouse.make()) : None
  let usedClickHouse = ref(false)

  // The builder is only reachable here and from `restart`, so it takes just
  // what differs between them and reads the rest off this call.
  let rec make = async (~reset, ~config as baseConfig, ~chains=?) => {
    throwIfClosing()
    // Startup runs on the real clock, a restart's included.
    Clock.refuseReal := false
    let storageCallsInFlight = ref(0)
    // The calls that reached the database, past whatever `mapStorage` holds.
    let databaseCallsInFlight = ref(0)
    let config = switch chains {
    | Some(chainIds) => baseConfig->Config.Testing.isolate(~chainIds)
    | None => baseConfig
    }
    let config = config->Config.Testing.withClickHouse(
      switch clickHouseDatabase {
      | Some(database) if config.storage.clickhouse =>
        usedClickHouse := true
        Some(TestClickHouse.use(~database))
      | _ => None
      },
    )
    let config = config->Config.Testing.withOverrides({
      indexingMaxBufferSize: ?targetBufferSize,
      ?inMemoryObjectsTarget,
      holdRealtime: holdRealtime || superviseRun,
    })
    let sql = TestPgSchema.client(~logger)
    clients->Array.push(sql)->ignore
    Main.setGlobalIndexer(None)

    let onError = switch onError {
    | Some(onError) => onError
    | None => failWith
    }

    // The chains this run drives that the test gave scripted sources, each
    // made afresh for the run on the clock `timing` names.
    let scriptedSources = (timing: option<Runtime.timing>) => {
      let clock = timing->Option.flatMap(timing => timing.clock)->Option.getOr(Clock.real)
      baseConfig
      ->ScriptedSource.sourcesOf
      ->Array.filter(((chainId, _)) => config.chainMap->ChainMap.keys->Array.includes(chainId))
      ->Array.map(((_, source)) => source.native(~clock))
    }
    let client = await IndexerForTests.make(
      ~scriptedSources=scriptedSources(startupTiming),
      ~storage={pgSchema, port: ?postgresPort},
      ~config,
      ~purpose=Index,
      ~reset,
      ~logger,
      ~cacheDir,
      ~headRetry=?startBlockRetry,
      ~sourceTiming=?startupTiming,
      // Any free port: tests run side by side, and `metric` scrapes it.
      ~serve={port: 0, keepProcessAlive: false, drawsProgress: false},
    )
    let isDead = ref(false)
    let storage =
      Storage.make(~client, ~cacheDir)
      ->killable(~isDead)
      ->countStorageCalls(~inFlight=databaseCallsInFlight)
      ->mapStorage
      ->countStorageCalls(~inFlight=storageCallsInFlight)
    storages->Array.push(storage)
    // `CliHost.run` does this before handler modules load, so the exported
    // indexer can expose persisted state. Without it every `indexer.chains[N]`
    // getter silently falls back to static config.
    Main.setGlobalIndexer(Some(client))

    // Same order as a CLI run: storage is initialized - which is where a
    // `start_block: latest` chain reads its head - before handler modules load,
    // so a registration-time `chain.startBlock` sees the resolved block.
    let registrations = await resolveRegistrations(~config)
    // The client above is already in `clients`, so teardown still closes it;
    // only the loop must not start, since teardown may have passed `stops`.
    throwIfClosing()
    ScriptedSource.installScriptedRegistrations(
      ~config,
      ~registrations,
      ~sources=baseConfig->ScriptedSource.sourcesOf,
    )

    // Only when the test didn't ask for the hold itself: one that did is
    // testing the barrier and owns its own release. The stand-in supervisor
    // releases in the processing pass that arrives, as a real one would on the
    // report that says so, but at a point in the indexer's progress instead of
    // on a timer that can land between two of the test's steps. Off the pass's
    // own stack, as a release arrives from outside it.
    let stateRef = ref(None)
    let onArrivedAtHead = if superviseRun && !holdRealtime {
      Some(
        () =>
          Promise.resolve()
          ->Promise.thenResolve(() =>
            stateRef.contents->Option.forEach(state =>
              state->HostState.runtime->IndexerForTests.releaseRealtime
            )
          )
          ->ignore,
      )
    } else {
      None
    }
    let registeredEffects = await DeliveryLoop.registerEffects(~storage, ~effects=resolveEffects())
    // The test may have started its teardown while the effects registered.
    throwIfClosing()
    let state = HostState.makeFromDbState(
      ~scriptedSources=scriptedSources(sourceTiming),
      ~config,
      ~logger,
      ~storage,
      ~indexer=client,
      ~registrations,
      ~sourceTiming?,
      ~onError,
      ~onExit,
      ~onArrivedAtHead?,
      ~registeredEffects,
    )
    stateRef := Some(state)
    // A call the hook holds is in flight, as a held JavaScript storage call
    // is: a call whose start the hook refuses never gets an end.
    interceptStorage->Option.forEach(hook =>
      client->IndexerForTests.interceptStorage(call => {
        let settle = () => storageCallsInFlight := storageCallsInFlight.contents - 1
        // A hook that throws before it returns a promise settles too.
        let run = () =>
          try hook(call) catch {
          | exn => Promise.reject(exn)
          }
        switch call.phase {
        | #start =>
          storageCallsInFlight := storageCallsInFlight.contents + 1
          run()->Promise.catch(
            exn => {
              settle()
              Promise.reject(exn)
            },
          )
        | #end => run()->Promise.finally(settle)
        }
      })
    )
    Clock.refuseReal := clock->Option.isSome
    state->RuntimeHost.start
    let activity = () => state->HostState.runtime->Runtime.activity
    // Bounded on the real clock: a write the test holds is the test's to
    // release, and one parked on a retry timer waits on the test's clock.
    let waitForCommits = async (~timeoutMillis) => {
      let deadline = Date.now() +. timeoutMillis
      while activity().isCommitting && Date.now() < deadline {
        await Utils.delay(1)
      }
    }

    // Lets any in-flight batch or write settle so nothing from this run lands
    // on the database afterwards.
    // Idempotent: `restart` stops the previous indexer, and so does the `run`
    // teardown that stops every indexer the scope created.
    let stopped = ref(None)
    let stop = () =>
      switch stopped.contents {
      | Some(promise) => promise
      | None =>
        let promise = (
          async () => {
            // Persist before stopping, else a resumed indexer reads chain
            // metadata older than this run's.
            client->IndexerForTests.flushChainMeta
            await waitForCommits(~timeoutMillis=30_000.)
            state->HostState.stop
            // Tests deliberately leave handlers that never resolve, which pins
            // `isRunningHandlers` for good, so that wait is short and giving up
            // on it is expected.
            let processingDeadline = Date.now() +. 2000.
            while state->HostState.isRunningHandlers && Date.now() < processingDeadline {
              await Utils.delay(1)
            }
            // A write is different: `run` drops the schema straight after, and
            // a write landing on the dropped schema fails the whole worker. No
            // test blocks one indefinitely, so this bound is a backstop rather
            // than something any run is expected to hit.
            await waitForCommits(~timeoutMillis=30_000.)
          }
        )()
        stopped := Some(promise)
        promise
      }
    stops->Array.push(stop)->ignore

    // An entity's ClickHouse copy is read through the run's own client, which
    // sees what the indexer has committed.
    let clickHouseRows = (entityConfig: Internal.entityConfig) =>
      client
      ->StorageClient.clickHouseRowsForTests(~entity=entityConfig.index)
      ->(Utils.magic: promise<array<dict<unknown>>> => promise<array<unknown>>)
    let postgresRows = (entityConfig: Internal.entityConfig) =>
      sql->Sql.queryForTests(loadAllQuery(~pgSchema, ~tableName=entityConfig.table.tableName))

    // Rows come back decoded: both stores' rows parse with the table's field
    // schemas.
    let parseRows = (entityConfig: Internal.entityConfig, rows): array<unknown> =>
      rows->S.parseOrThrow(entityConfig.table->Table.pgRowsSchema)

    // Two chains can keep an entity under the same id, so the chain is part of
    // what orders the rows.
    let sortedRows = (entityConfig: Internal.entityConfig, rows: array<unknown>) => {
      let chainField =
        entityConfig.table->Table.getChainIdField->Option.map(field => field.fieldName)
      let keyOf = row => {
        let row = row->(Utils.magic: unknown => dict<unknown>)
        let id = entityConfig.table.entityIdToKey(row->Dict.getUnsafe("id")->EntityId.unsafeOfAny)
        switch chainField {
        | Some(field) => `${id}|${row->Dict.getUnsafe(field)->Utils.Hash.makeOrThrow}`
        | None => id
        }
      }
      rows->Array.toSorted((a, b) => String.compare(keyOf(a), keyOf(b)))
    }

    // An entity kept in both stores is read from Postgres, and its ClickHouse
    // copy is held to the same rows: each store is written apart, and this is
    // where a copy that drifted shows up. ClickHouse publishes a batch just
    // after Postgres commits it, inside the same write, so the copies may
    // differ while a write is in flight or when one committed between the two
    // reads. A difference is read again once any write is done, and is a
    // drift only if it outlasts every round.
    let rec postgresRowsClickHouseAgreesWith = async (entityConfig, ~rounds) => {
      let rows = parseRows(entityConfig, await postgresRows(entityConfig))
      let copy = parseRows(entityConfig, await clickHouseRows(entityConfig))
      let assertAgrees = () =>
        Vitest.expect(
          sortedRows(entityConfig, copy),
          ~message=`ClickHouse's copy of ${entityConfig.name} holds what Postgres does`,
        ).toEqual(sortedRows(entityConfig, rows))
      switch assertAgrees() {
      | () => rows
      | exception _ if rounds > 1 =>
        // A write the test holds fails the comparison instead of hanging the
        // test.
        await waitForCommits(~timeoutMillis=5000.)
        if activity().isCommitting {
          assertAgrees()
        }
        await postgresRowsClickHouseAgreesWith(entityConfig, ~rounds=rounds - 1)
      }
    }

    let queryEntity = async (entityConfig: Internal.entityConfig) =>
      switch entityConfig.storage {
      | {postgres: false} =>
        // Progress is in Postgres, so a test that saw it move reads what
        // ClickHouse publishes later in the same write.
        await waitForCommits(~timeoutMillis=5000.)
        parseRows(entityConfig, await clickHouseRows(entityConfig))
      | {clickhouse: false} => parseRows(entityConfig, await postgresRows(entityConfig))
      | _ => await postgresRowsClickHouseAgreesWith(entityConfig, ~rounds=100)
      }

    // Which chain a stored row belongs to, for a table that has chains at all.
    // Read off the row rather than the change decoded from it: a delete keeps
    // only its id and checkpoint, and two chains can share both.
    let chainIdOfRow = (entityConfig: Internal.entityConfig) =>
      switch entityConfig.table->Table.getChainIdField {
      | None => _ => 0.
      | Some(field) =>
        row =>
          switch row
          ->(Utils.magic: unknown => dict<unknown>)
          ->Utils.Dict.dangerouslyGetNonOption(field->Table.getPgDbFieldName) {
          // Text when the chain-id column is a bigint.
          | Some(value) if typeof(value) === #string =>
            value->(Utils.magic: unknown => string)->Float.fromString->Option.getOr(0.)
          | Some(value) => value->(Utils.magic: unknown => float)
          | None => 0.
          }
      }

    // ClickHouse's history is its state, so it holds every change: those a
    // rollback reverted stay, followed by the rows restoring them. Postgres's
    // holds only changes in the reorg window, pruned, and a rollback deletes
    // what it reverts.
    let historyRows = (entityConfig: Internal.entityConfig): promise<array<unknown>> =>
      switch entityConfig.storage {
      | {postgres: false} =>
        client
        ->StorageClient.historyForTests(~entity=entityConfig.index)
        ->(Utils.magic: promise<array<dict<unknown>>> => promise<array<unknown>>)
      | _ =>
        sql->Sql.queryForTests(
          loadAllQuery(
            ~pgSchema,
            ~tableName=EntityHistory.historyTableName(
              ~entityName=entityConfig.name,
              ~entityIndex=entityConfig.index,
            ),
          ),
        )
      }

    let queryEntityHistory = (entityConfig: Internal.entityConfig) => {
      let chainIdOfRow = chainIdOfRow(entityConfig)
      let {entityIdToKey} = entityConfig.table
      historyRows(entityConfig)->Promise.thenResolve(items => {
        // Rows aren't ordered by the query, and insert order isn't meaningful
        // since checkpointId is the source of truth. Sort for stable assertions.
        let changes = items->S.parseOrThrow(
          S.array(
            S.union([
              S.object((s): HistoryRow.t<Internal.entity> => {
                s.tag(EntityHistory.changeFieldName, EntityHistory.RowAction.SET)
                Set({
                  checkpointId: s.field(
                    EntityHistory.checkpointIdFieldName,
                    EntityHistory.unsafeCheckpointIdSchema,
                  ),
                  entityId: s.field(Table.idFieldName, entityConfig.table->Table.getIdSchema),
                  entity: s.flatten(entityConfig->storedRowSchema),
                })
              }),
              S.object((s): HistoryRow.t<Internal.entity> => {
                s.tag(EntityHistory.changeFieldName, EntityHistory.RowAction.DELETE)
                Delete({
                  entityId: s.field("id", entityConfig.table->Table.getIdSchema),
                  checkpointId: s.field(
                    EntityHistory.checkpointIdFieldName,
                    EntityHistory.unsafeCheckpointIdSchema,
                  ),
                })
              }),
            ]),
          ),
        )
        changes
        ->Array.mapWithIndex((change, index) => (
          change,
          chainIdOfRow(items->Array.getUnsafe(index)),
        ))
        ->Array.toSorted(((a, aChain), (b, bChain)) => {
          switch String.compare(
            entityIdToKey(a->HistoryRow.getEntityId),
            entityIdToKey(b->HistoryRow.getEntityId),
          ) {
          | 0. =>
            // Compared as bigints: checkpoint ids are unbounded, and past 2^53
            // a float comparison would call distinct ids equal.
            let (aCheckpoint, bCheckpoint) = (
              a->HistoryRow.getCheckpointId,
              b->HistoryRow.getCheckpointId,
            )
            if aCheckpoint < bCheckpoint {
              -1.
            } else if aCheckpoint > bCheckpoint {
              1.
            } else {
              // A per-chain entity gives every chain its own row under the same
              // id and checkpoint, and nothing above tells those apart. The
              // statements that wrote them run together in one transaction, so
              // which landed first says nothing.
              Float.compare(aChain, bChain)
            }
          | order => order
          }
        })
        ->Array.map(((change, _)) => change)
      })
    }

    // Nothing in the indexer's hands: no pass, no write, no storage call. Each
    // wait below adds what else it needs settled.
    let isProcessing = () => activity().isProcessing || state->HostState.isRunningHandlers
    let isQuiet = () =>
      !isProcessing() &&
      !activity().isRegisteringContracts &&
      !activity().isCommitting &&
      storageCallsInFlight.contents === 0

    // Not whether storage holds everything processed: a rollback's diff is
    // written only beside the next batch, so after a rollback it waits until
    // the source answers, and an indexer waiting on the source is idle.
    let isWaitingOnStorage = () => activity().isCommitting || storageCallsInFlight.contents > 0

    let waitUntilIdle = async () => {
      // Settling takes several ticks: the loop dispatches follow-up actions
      // (the next query, the finalize pass) from inside the tick that looks
      // idle, so one observation isn't enough.
      let settled = ref(0)
      let attempts = ref(0)
      while settled.contents < 5 && attempts.contents < 5000 {
        if !isWaitingOnStorage() {
          attempts := attempts.contents + 1
        }
        settled := if isQuiet() && !activity().shouldFinalizeIndexes {
            settled.contents + 1
          } else {
            0
          }
        await Utils.delay(0)
      }
      if settled.contents < 5 {
        let busy =
          [
            (isProcessing(), "processing a batch"),
            (activity().isRegisteringContracts, "registering contracts"),
            (activity().isCommitting, "writing"),
            (storageCallsInFlight.contents > 0, "waiting on a storage call"),
            (activity().shouldFinalizeIndexes, "due to finalize indexes"),
          ]
          ->Array.filter(((isBusy, _)) => isBusy)
          ->Array.map(((_, what)) => what)
        JsError.throwWithMessage(
          `Timed out waiting for the indexer to go idle: still ${busy->Array.join(", ")}`,
        )
      }
    }

    // Lets whatever a timer started run to where it waits on the test or on
    // another timer. Weaker than `waitUntilIdle`: a chain mid-rollback, or left
    // waiting on a query, is settled without being idle. So is a batch or write
    // a test keeps from finishing, once nothing has touched the clock or the
    // sources for a while,.
    let settleOn = async clock => {
      let idle = ref(0)
      let still = ref(0)
      let events = ref(clock->VirtualClock.activity)
      // A batch, write or storage call in flight gets a far longer quiet
      // spell before it counts as held: a real one on a loaded runner can
      // outlast the short one, and returning mid-flight would let the next
      // step read stale rows.
      let quietLimit = () =>
        isProcessing() || activity().isCommitting || storageCallsInFlight.contents > 0 ? 500 : 50
      // A database call or a source's request is waited out on the real
      // clock, however few turns its round trips take: a slow server
      // answers in its own time. One a test keeps from answering counts
      // as held after `realCallLimitMillis`.
      let waitsOnRealCalls = inFlight => {
        let idleAt = ref(Date.now())
        () =>
          if inFlight() > 0 {
            Date.now() -. idleAt.contents < realCallLimitMillis
          } else {
            idleAt := Date.now()
            false
          }
      }
      let isWaitingOnDatabaseCall = waitsOnRealCalls(() => databaseCallsInFlight.contents)
      let isWaitingOnNetworkCall = waitsOnRealCalls(() => clock->VirtualClock.networkCalls)
      // Each observation follows a yield, so the one that ends the wait
      // is read after the last yield: a batch started or Rust work woken
      // during it keeps the wait going, and the next timer never fires
      // under it.
      let busyTurns = ref(0)
      let settling = ref(true)
      while settling.contents {
        await Utils.delay(0)
        // Rust work on the clock is the indexer still moving, the same as
        // JavaScript work is.
        let busy = clock->VirtualClock.isBusy
        busyTurns := if busy {
            busyTurns.contents + 1
          } else {
            0
          }
        if busyTurns.contents > 5000 {
          JsError.throwWithMessage(
            `advanceTime: Rust work on the virtual clock never settled. It may wake itself on every poll or hold a busy count it never releases. Busy: ${clock
              ->VirtualClock.busyCount
              ->Int.toString}.\n${clock->VirtualClock.describe}`,
          )
        }
        idle := if isQuiet() && !busy {
            idle.contents + 1
          } else {
            0
          }
        let activity = clock->VirtualClock.activity
        still := (activity === events.contents && !busy ? still.contents + 1 : 0)
        events := activity
        // Read on busy turns too, so a call's wait starts when it does.
        let waitingOnDatabaseCall = isWaitingOnDatabaseCall()
        let waitingOnNetworkCall = isWaitingOnNetworkCall()
        settling :=
          busy ||
          waitingOnDatabaseCall ||
          waitingOnNetworkCall ||
          (idle.contents < 5 && still.contents < quietLimit())
      }
    }

    // What /metrics serves the run now.
    let scrapeMetrics = () => {
      let port = client->Indexer.httpPort->Nullable.toOption->Option.getOrThrow
      scrape(`http://127.0.0.1:${port->Int.toString}/metrics`)
    }

    {
      getBatchWritePromise: () => {
        Utils.Promise.makeAsync(async (resolve, _reject) => {
          let before = activity().processedBatchesCount
          // Wait until a new batch is processed and written. A reorg batch can
          // land before this call (e.g. while the test awaits the rollback), so
          // also stop once the indexer has fully settled.
          let idleChecks = ref(0)
          let rec wait = async () => {
            let isIdle = isQuiet()

            // Catching up hands off to the FinalizingIndexes phase, which is
            // where readiness is decided, so a batch isn't settled until that
            // phase is over. The idle fallback below still bounds the wait.
            if (
              before < activity().processedBatchesCount &&
              !activity().shouldFinalizeIndexes &&
              !activity().isCommitting
            ) {
              ()
            } else if isIdle && idleChecks.contents >= 5 {
              ()
            } else {
              idleChecks := if isIdle {
                  idleChecks.contents + 1
                } else {
                  0
                }
              await Utils.delay(1)
              await wait()
            }
          }
          await wait()
          resolve()
        })
      },
      waitUntilIdle,
      isRegisteringContracts: () => activity().isRegisteringContracts,
      isResolvingReorg: () => state->HostState.runtime->Runtime.isResolvingReorg,
      isPreparingRollback: () =>
        switch (state->HostState.deliveries).state {
        | Paused({isPreparingRollback}) => isPreparingRollback
        | Idle | Sending => false
        },
      isWaitingOnStorage,
      advanceTime: millis =>
        switch clock {
        | Some(clock) => clock->VirtualClock.advance(millis, ~settle=() => settleOn(clock))
        | None =>
          JsError.throwWithMessage(
            "advanceTime needs a run on virtual time, and this one opted out of it.",
          )
        },
      delay: millis =>
        switch clock {
        | Some(clock) => clock->VirtualClock.toClock->Clock.delay(~label="test delay", millis)
        | None =>
          JsError.throwWithMessage(
            "indexer.delay waits on virtual time, and this run opted out of it.",
          )
        },
      releaseRealtime: () => state->HostState.runtime->IndexerForTests.releaseRealtime,
      waitUntilReady: async () => {
        let isReady = () => state->HostState.runtime->Runtime.isRealtime
        let attempts = ref(0)
        while !isReady() && attempts.contents < 5000 {
          attempts := attempts.contents + 1
          await Utils.delay(0)
        }
        if !isReady() {
          JsError.throwWithMessage("Timed out waiting for the indexer to report ready")
        }
      },
      // Waits for the in-progress rollback to be fully applied. RollbackReady
      // itself is transient (the reprocessing batch consumes it), so this
      // observes the rollback flag clearing instead.
      getRollbackReadyPromise: async () => {
        let isResolvingReorg = () => state->HostState.runtime->Runtime.isResolvingReorg
        switch clock {
        | Some(clock) => await settleOn(clock)
        | None => ()
        }
        // Bounded on the real clock: a rollback held on a storage call the test
        // keeps from answering fails here instead of hanging the test.
        let deadline = Date.now() +. 5000.
        while isResolvingReorg() && Date.now() < deadline {
          await Utils.delay(1)
        }
        if isResolvingReorg() {
          JsError.throwWithMessage("Timed out waiting for the rollback to finish")
        }
      },
      query: (type entity, name) =>
        queryEntity(config->entityConfigByName(name))->(
          Utils.magic: promise<array<unknown>> => promise<array<entity>>
        ),
      queryAddresses: async () => {
        let rows =
          (
            await sql->Sql.queryForTests(
              `SELECT "chain_id" AS "chainId", "address", "contract_id" AS "contractId", "registration_block" AS "registrationBlock" FROM "${pgSchema}"."envio_addresses";`,
            )
          )->(Utils.magic: array<unknown> => array<AddressRows.row>)
        let addresses =
          rows->AddressRows.render(
            ~ecosystem=(config.ecosystem.name :> string),
            ~shouldChecksum=!config.lowercaseAddresses,
          )
        rows->Array.mapWithIndex((row, idx): addressRow => {
          chainId: row.chainId->ChainId.normalizeOrThrow,
          address: addresses->Array.getUnsafe(idx),
          contractName: config.contractMapping->ContractMapping.nameOfOrThrow(row.contractId),
          registrationBlock: row.registrationBlock,
        })
      },
      queryHistory: (type entity, name) =>
        queryEntityHistory(config->entityConfigByName(name))->(
          Utils.magic: promise<array<HistoryRow.t<Internal.entity>>> => promise<
            array<HistoryRow.t<entity>>,
          >
        ),
      queryCheckpoints: () =>
        sql
        ->Sql.queryForTests(
          `SELECT * FROM "${pgSchema}"."${InternalTable.Checkpoints.tableName}" ORDER BY "id", "chain_id";`,
        )
        ->Promise.thenResolve(rows =>
          rows->Array.map(row => row->S.convertOrThrow(InternalTable.Checkpoints.dbSchema))
        ),
      queryChains: async () => {
        let rows: array<{
          "id": unknown,
          "startBlock": int,
          "progressBlock": int,
          "firstEventBlock": Null.t<int>,
          "readyAt": Null.t<Date.t>,
        }> = await sql->Sql.queryForTests(
          `SELECT "id", "start_block" AS "startBlock", "progress_block" AS "progressBlock", "first_event_block" AS "firstEventBlock", "ready_at" AS "readyAt" FROM "${pgSchema}"."envio_chains" ORDER BY "id";`,
        )
        rows->Array.map(row => {
          id: row["id"]->ChainId.normalizeOrThrow,
          startBlock: row["startBlock"],
          progressBlock: row["progressBlock"],
          firstEventBlock: row["firstEventBlock"]->Null.toOption,
          readyAt: row["readyAt"]->Null.toOption,
        })
      },
      queryDeliveries: async () => {
        let rows: array<{
          "chainId": int,
          "checkpointId": int,
          "index": int,
          "effect": string,
          "isRollbackBoundary": bool,
          "input": string,
          "status": string,
          "attemptCount": int,
          "firstAttemptedAt": Null.t<float>,
          "lastAttemptedAt": Null.t<float>,
          "finishedAt": Null.t<float>,
          "lastError": Null.t<string>,
        }> = await sql->Sql.queryForTests(
          `SELECT d."chain_id"::int AS "chainId", d."checkpoint_id"::int AS "checkpointId", d."delivery_index_in_checkpoint" AS "index", e."effect_name" AS "effect", d."is_rollback_boundary" AS "isRollbackBoundary", d."input", d."status"::text AS "status", d."attempt_count" AS "attemptCount", (extract(epoch from d."first_attempted_at") * 1000)::float8 AS "firstAttemptedAt", (extract(epoch from d."last_attempted_at") * 1000)::float8 AS "lastAttemptedAt", (extract(epoch from d."finished_at") * 1000)::float8 AS "finishedAt", d."last_error" AS "lastError" FROM "${pgSchema}"."envio_deliveries" d JOIN "${pgSchema}"."envio_effects" e ON e."effect_id" = d."effect_id" ORDER BY d."chain_id", d."checkpoint_id", d."delivery_index_in_checkpoint";`,
        )
        rows->Array.map(row => {
          chainId: row["chainId"],
          checkpointId: row["checkpointId"],
          index: row["index"],
          effect: row["effect"],
          isRollbackBoundary: row["isRollbackBoundary"],
          input: row["input"],
          status: row["status"],
          attemptCount: row["attemptCount"],
          firstAttemptedAt: row["firstAttemptedAt"]->Null.toOption,
          lastAttemptedAt: row["lastAttemptedAt"]->Null.toOption,
          finishedAt: row["finishedAt"]->Null.toOption,
          lastError: row["lastError"]->Null.toOption,
        })
      },
      queryEffects: async () => {
        let rows: array<{
          "name": string,
          "mode": string,
        }> = await sql->Sql.queryForTests(
          `SELECT "effect_name" AS "name", "mode"::text AS "mode" FROM "${pgSchema}"."envio_effects" ORDER BY "effect_name";`,
        )
        rows->Array.map(row => (row["name"], row["mode"]))
      },
      queryEffectCache: (type input output, effect: Envio.effect<input, output>, ~scope) => {
        let effect = effect->(Utils.magic: Envio.effect<input, output> => Internal.effect)
        let tableName = Internal.EffectCache.toTableName(~effectName=effect.name, ~scope)
        sql
        ->Sql.queryForTests(loadAllQuery(~pgSchema, ~tableName))
        ->(Utils.magic: promise<array<unknown>> => promise<array<{"id": string, "output": JSON.t}>>)
      },
      snapshot: () => state->IndexerForTests.metricsSnapshot,
      metric: async name => (await scrapeMetrics())->samplesOf(name),
      metrics: async names => {
        let body = await scrapeMetrics()
        names->Array.map(name => body->samplesOf(name))
      },
      pgSchema,
      postgresClient: (~maxConnections=?, ()) => {
        let client = TestPgSchema.client(~pgSchema, ~maxConnections?)
        testClients->Array.push(client)->ignore
        client
      },
      config,
      usePostgresSql: check =>
        if config.userEntities->Array.some(e => e.storage.postgres) {
          check(sql)
        } else {
          Promise.resolve()
        },
      queryInternalTables: async query => {
        let _: array<unknown> = await sql->Sql.queryForTests(query)
      },
      stop,
      crash: () => {
        isDead := true
        state->HostState.stop
        stopped := Some(Promise.resolve())
      },
      infoAndAboveLogs: () => logger->Logger.inMemoryLines->Array.filterMap(toInfoLogEntry),
      allLogsAsJson: () => logger->Logger.inMemoryLines,
      sibling: async (~chains) => {
        let indexer = await make(~reset=false, ~config=baseConfig, ~chains)
        onIndexerStarted(indexer, ~chains=Some(chains))
        indexer
      },
      restart: async (~config=baseConfig, ~chains=?, ~reset=false, ()) => {
        // The previous run has to be quiet before the resumed one takes over the
        // shared storage, else the two race against the same db.
        await stop()
        onIndexerStopped()
        let indexer = await make(~reset, ~config, ~chains?)
        onIndexerStarted(indexer, ~chains)
        indexer
      },
      dumpEffectCache: () => storage.dumpEffectCache(),
    }
  }

  let outcome = try {
    let indexer = await make(~reset=chains->Option.isNone, ~config, ~chains?)
    onIndexerStarted(indexer, ~chains)
    // A body waiting on progress the failed indexer will never make would
    // otherwise sit until the test times out.
    await Promise.race([
      body(indexer)->Promise.thenResolve(() => indexerFailure.contents),
      failed->Promise.thenResolve(exn => Some(exn)),
    ])
  } catch {
  | exn => Some(exn)
  }
  isClosing := true
  Clock.refuseReal := false

  // Every step runs even if an earlier one throws, and a teardown failure
  // never replaces the body's: losing the real failure behind a cleanup
  // error is how a broken test becomes unreadable.
  let teardownFailure = ref(None)
  let attempt = async step =>
    switch await step() {
    | () => ()
    | exception exn =>
      if teardownFailure.contents->Option.isNone {
        teardownFailure := Some(exn)
      }
    }

  // Stop before dropping: a still-running loop would fail its next query
  // against the vanished schema and report that instead of the real failure.
  // After a failed body, a stop can wait on a write the body stalled and was
  // never going to release, which would bury the failure under a suite timeout.
  // Only a run that already failed waits on this, so it bounds how long its
  // report takes rather than whether anything passes.
  let boundedStop = stop =>
    switch outcome {
    | Some(_) =>
      () =>
        Promise.race([
          stop(),
          Promise.make((resolve, _reject) => setTimeout(() => resolve(), 2000)->ignore),
        ])
    | None => stop
    }
  for i in 0 to testClients->Array.length - 1 {
    switch testClients->Array.get(i) {
    | Some(sql) => await attempt(() => sql->StorageClient.close)
    | None => ()
    }
  }
  for i in 0 to stops->Array.length - 1 {
    switch stops->Array.get(i) {
    | Some(stop) => await attempt(stop->boundedStop)
    | None => ()
    }
  }
  // Dropped whether the body passed or threw: a leaked schema outlives the
  // information it could have carried, and the sweeper only covers workers
  // that died before getting here.
  switch clients->Array.get(0) {
  | Some(sql) => await attempt(() => sql->TestPgSchema.drop(~pgSchema))
  | None => ()
  }
  switch clickHouseDatabase {
  | Some(database) if usedClickHouse.contents => await attempt(() => TestClickHouse.drop(~database))
  | _ => ()
  }
  await attempt(async () =>
    rmSync(cacheDir->NodeJs.Path.toString, {"recursive": true, "force": true})
  )
  for i in 0 to clients->Array.length - 1 {
    switch clients->Array.get(i) {
    | Some(sql) => await attempt(() => sql->StorageClient.close)
    | None => ()
    }
  }
  for i in 0 to storages->Array.length - 1 {
    switch storages->Array.get(i) {
    | Some(storage) => await attempt(() => storage.close())
    | None => ()
    }
  }

  restoreConsole()

  switch (outcome, indexerFailure.contents, teardownFailure.contents) {
  | (Some(exn), _, _)
  | (None, Some(exn), _)
  | (None, None, Some(exn)) =>
    // Written after the teardown, which is still this run's to log. A failed
    // write must not replace the failure it was meant to explain.
    let link = try logger->writeLogsForFailure(~pgSchema) catch {
    | writeExn =>
      `not written (${writeExn
        ->Utils.prettifyExn
        ->Utils.exnMessage
        ->Option.getOr("unknown error")})`
    }
    exn->appendToFailureMessage(logsLinkPrefix ++ link)
    switch exn {
    // Rethrown as caught, so vitest gets the AssertionError itself and can diff
    // it, not a ReScript wrapper it prints as a plain object.
    | JsExn(error) => JsExn.throw(error)
    | exn => throw(exn)
    }
  | (None, None, None) => ()
  }
}
