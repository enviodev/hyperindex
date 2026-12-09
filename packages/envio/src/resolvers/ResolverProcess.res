// What `envio resolvers` runs once the Rust CLI hands over: find the module
// named by `resolvers:` in config.yaml, import it so its declarations register,
// then either write the artefacts the image carries or serve them.
//
// Declaring is registering, so importing the module is the whole of "loading
// the resolvers" -- the same way importing a handler module registers its
// handlers.

type manifestBundle = {manifest: JSON.t, sdl: string}

@module("./index.js")
external buildRegisteredManifest: unit => manifestBundle = "buildRegisteredManifest"

@module("./index.js")
external getRegisteredResolvers: unit => array<unknown> = "getRegisteredResolvers"

type hasuraMetadataOptions = {handlerUrl: string}

@module("./hasuraMetadata.js")
external buildHasuraMetadata: (JSON.t, hasuraMetadataOptions) => JSON.t = "buildHasuraMetadata"

type applyOptions = {endpoint: string, adminSecret: string, metadata: JSON.t}
type applyResult = {applied: bool, reasons: array<string>}

@module("./hasuraApply.js")
external applyResolverMetadata: applyOptions => promise<applyResult> = "applyResolverMetadata"

type reassertOptions = {
  endpoint: string,
  adminSecret: string,
  metadata: JSON.t,
  intervalMs: int,
  onApplied: array<string> => unit,
  onError: exn => unit,
}

@module("./hasuraApply.js")
external startMetadataReassert: reassertOptions => unit => unit = "startMetadataReassert"

type schemaNames = {entities: array<string>, enums: array<string>}

@module("./collisions.js")
external checkCollisions: (JSON.t, schemaNames) => unit = "checkCollisions"

// Only the entities and enums serve builds its schema from, which is what
// decides whether a custom name is already taken.
let schemaNamesOf = (config: Config.t) => {
  entities: config->Config.getPgUserEntities->Array.map(entity => entity.name),
  enums: config.allEnums->Array.map(enumConfig => enumConfig.name),
}

type pool

type poolOptions = {
  entities: dict<Internal.entityConfig>,
  pgSchema: string,
  logger: Logger.t,
}

@module("./db.js")
external createResolverPoolFromEnv: poolOptions => pool = "createResolverPoolFromEnv"

@send external endPool: pool => promise<unit> = "end"

type server = {port: int, close: unit => promise<unit>}

type serverOptions = {
  resolvers: array<unknown>,
  pool: pool,
  port?: int,
  exposeErrors?: bool,
  privateKeys?: array<string>,
  // `null` means ready. A string is the reason it is not, and reaches the
  // probe's body, so an operator reads it wherever the failed probe surfaces
  // rather than by correlating logs.
  checkCompatible?: unit => promise<Nullable.t<string>>,
  logger: Logger.t,
}

@module("./server.js")
external startResolverServer: serverOptions => promise<server> = "startResolverServer"

@module("./server.js") external readyzProbeMs: int = "READYZ_PROBE_MS"

let toImportUrl = (~projectRoot, ~relativePath) =>
  NodeJs.Url.pathToFileURL(
    NodeJs.Path.resolve([projectRoot, relativePath])->NodeJs.Path.toString,
  )->NodeJs.Url.toString

type stats
@module("node:fs") external statSync: string => stats = "statSync"
@send external isDirectory: stats => bool = "isDirectory"

type globOptions = {cwd: string}
@module("node:fs/promises")
external globIn: (string, globOptions) => Utils.asyncIterator<string> = "glob"

// `resolvers:` may name a directory as well as a file, because the reference
// implementation keeps its resolvers as `resolvers/<name>/index.ts` -- a
// parent of subdirectories -- and `handlers:` has auto-loaded exactly that
// shape since before this feature existed. Same glob, same exclusions, so the
// two config fields do not need separate explanations.
let sourceFilesIn = async (~absoluteDir, ~relativePath) => {
  let files = try {
    let iterator = globIn("**/*.{js,mjs,ts}", {cwd: absoluteDir})
    await iterator->Utils.Array.fromAsyncIterator
  } catch {
  | exn =>
    JsError.throwWithMessage(
      `Failed to read the resolvers directory '${relativePath}'. Node 22 or newer is required for directory auto-loading. Cause: ${exn
        ->Utils.prettifyExn
        ->Obj.magic}`,
    )
  }
  files
  // Specs live beside the code they cover in the reference layout, and
  // importing one runs `describe` outside a test runner. Same exclusions as
  // `handlers:`, plus declaration files, which have nothing to execute.
  ->Array.filter(file =>
    !(
      file->String.includes(".test.") ||
      file->String.includes(".spec.") ||
      file->String.includes("_test.") ||
      file->String.endsWith(".d.ts")
    )
  )
  // Sorted, so the manifest and the SDL derived from it are the same on every
  // machine rather than following whatever order the filesystem returns.
  ->Array.toSorted(String.compare)
}

let loadOrThrow = async (~projectRoot, ~relativePath, ~logger) => {
  let absolute = NodeJs.Path.resolve([projectRoot, relativePath])->NodeJs.Path.toString
  // A missing path deliberately falls through to the single-module import, so
  // the error still names the file and says what Node made of it.
  let isDir = switch statSync(absolute) {
  | stats => stats->isDirectory
  | exception _ => false
  }

  let relativePaths = if isDir {
    let files = await sourceFilesIn(~absoluteDir=absolute, ~relativePath)
    if files->Utils.Array.isEmpty {
      logger->ResolverLog.warn(
        `'${relativePath}' is a directory with no .js, .mjs or .ts files in it, so no resolvers were loaded.`,
      )
    }
    // Kept relative, so a load failure names the path the user wrote in
    // config.yaml plus the file under it, not an absolute machine path.
    files->Array.map(file => `${relativePath}/${file}`)
  } else {
    [relativePath]
  }

  // The resolver module is the user's TypeScript, loaded through the same
  // hooks as the handlers.
  HandlerLoader.registerTsHooks()
  for index in 0 to relativePaths->Array.length - 1 {
    let path = relativePaths->Array.getUnsafe(index)
    switch await Utils.importPath(toImportUrl(~projectRoot, ~relativePath=path)) {
    | _ => ()
    | exception exn =>
      // `anyToExnInternal`, not `prettifyExn`: the latter hands back the raw JS
      // error cast to `exn`, so matching `JsExn(_)` on it never fires and every
      // cause reads "unknown error".
      let cause = switch exn->JsExn.anyToExnInternal {
      | JsExn(e) => e->JsExn.message->Option.getOr("no message")
      | _ => "unknown error"
      }
      JsError.throwWithMessage(
        `Failed to load the resolvers module '${path}' named by \`resolvers:\` in config.yaml. Cause: ${cause}`,
      )
    }
  }
}

// Emitted whether or not the project declares any, so nothing downstream needs
// a "file missing" branch. An empty manifest is still a manifest serve can
// parse -- it registers no custom fields rather than refusing to start.
let emptyManifest: JSON.t = %raw(`{ schemaVersion: 1, resolvers: [], types: [] }`)

@module("./actionsFile.js") external buildActions: JSON.t => JSON.t = "buildActions"
@module("./actionsFile.js") external renderActionsFile: JSON.t => string = "renderActionsFile"
@module("./actionsFile.js") external actionsFileHeader: string = "GENERATED_HEADER"

let actionsFileName = "actions.yaml"

// `actions.yaml` at the project root: the same manifest rendered as the
// actions file envio-serve reads, committed with the project. Only a file that
// starts with the generated header is rewritten or removed -- one without it
// was written by someone else, and overwriting it would lose their work.
// `None` is a project that declares no resolvers: a generated file left over
// from when it did is removed, so serve cannot publish fields nothing answers.
let writeActionsFile = async (~manifest: option<JSON.t>, ~projectRoot) => {
  let path = NodeJs.Path.resolve([projectRoot, actionsFileName])
  let generated = if NodeJs.Fs.existsSync(path->NodeJs.Path.toString) {
    let content = await NodeJs.Fs.Promises.readFile(~filepath=path, ~encoding=Utf8)
    Some(content->String.startsWith(actionsFileHeader))
  } else {
    None
  }
  switch (manifest, generated) {
  | (Some(manifest), None | Some(true)) =>
    await NodeJs.Fs.Promises.writeFile(
      ~filepath=path,
      ~content=manifest->buildActions->renderActionsFile,
    )
  | (Some(_), Some(false)) =>
    JsError.throwWithMessage(
      `${actionsFileName} in the project root was not generated by envio, so it is not overwritten. Move or delete it: envio writes the resolvers' actions file for envio-serve there.`,
    )
  | (None, Some(true)) => await NodeJs.Fs.Promises.rm(path)
  | (None, None | Some(false)) => ()
  }
}

let writeManifest = async (~config: Config.t, ~projectRoot, ~logger=?) => {
  let logger = logger->ResolverLog.orDefault
  let {manifest, sdl} = switch config.resolvers {
  | None => {manifest: emptyManifest, sdl: ""}
  | Some(relativePath) =>
    await loadOrThrow(~projectRoot, ~relativePath, ~logger)
    let bundle = buildRegisteredManifest()
    checkCollisions(bundle.manifest, schemaNamesOf(config))
    bundle
  }

  let dir = NodeJs.Path.resolve([projectRoot, ".envio"])
  await NodeJs.Fs.Promises.mkdir(~path=dir, ~options={recursive: true})
  // Pretty-printed: `envio dev` diffs it, and so do the people reviewing what
  // an image is about to publish.
  await NodeJs.Fs.Promises.writeFile(
    ~filepath=dir->NodeJs.Path.join("resolvers.json"),
    ~content=JSON.stringify(manifest, ~space=2) ++ "\n",
  )
  await NodeJs.Fs.Promises.writeFile(
    ~filepath=dir->NodeJs.Path.join("resolvers.graphql"),
    ~content=sdl,
  )
  await writeActionsFile(~manifest=config.resolvers->Option.map(_ => manifest), ~projectRoot)
}

/// Where Hasura's metadata API lives and what may write to it, or a message
/// naming what is missing. Shared by `serve` and `migrate` so the two cannot
/// disagree about what "configured for Hasura" means.
let hasuraTarget = () =>
  switch (Env.Resolvers.hasuraEndpoint(), Env.Resolvers.hasuraAdminSecret()) {
  | (Some(endpoint), Some(adminSecret)) => Ok((endpoint, adminSecret))
  | (None, _) =>
    Error(
      "HASURA_GRAPHQL_ENDPOINT is not set, so there is no Hasura to update. It is the full metadata URL, ending in /v1/metadata.",
    )
  | (_, None) =>
    Error(
      "HASURA_GRAPHQL_ADMIN_SECRET is not set. Writing metadata is an admin operation, so Hasura will refuse without it.",
    )
  }

let handlerUrlOrThrow = () =>
  switch Env.Resolvers.publicUrl() {
  | Some(url) => url
  | None =>
    JsError.throwWithMessage(
      "ENVIO_RESOLVERS_PUBLIC_URL is not set. It is the URL Hasura posts to, which is not the address the resolver process binds -- Hasura has no other way to reach the resolvers, and it is baked into every action.",
    )
  }

/// The Hasura metadata for this project's resolvers, as `envio resolvers
/// metadata` prints it.
let metadataJson = async (~config: Config.t, ~projectRoot, ~handlerUrl, ~logger=?) => {
  let logger = logger->ResolverLog.orDefault
  let manifest = switch config.resolvers {
  | None => emptyManifest
  | Some(relativePath) =>
    await loadOrThrow(~projectRoot, ~relativePath, ~logger)
    let bundle = buildRegisteredManifest()
    checkCollisions(bundle.manifest, schemaNamesOf(config))
    bundle.manifest
  }
  buildHasuraMetadata(manifest, {handlerUrl: handlerUrl})
}

/// `envio resolvers migrate`: brings a running indexer's Hasura metadata in
/// line with these resolvers, then exits. The same shape as `db-migrate up` --
/// reconcile and stop -- for the metadata rather than the schema.
///
/// Strict where `serve` is forgiving. Serving keeps answering when an apply
/// fails, because Hasura simply sends it nothing until the metadata lands; a
/// deploy step that cannot land it has to be a failure the pipeline sees.
let migrate = async (~config: Config.t, ~projectRoot, ~logger=?) => {
  let (endpoint, adminSecret) = switch hasuraTarget() {
  | Ok(target) => target
  | Error(message) => JsError.throwWithMessage(message)
  }
  let handlerUrl = handlerUrlOrThrow()
  let metadata = await metadataJson(~config, ~projectRoot, ~handlerUrl, ~logger?)
  await applyResolverMetadata({endpoint, adminSecret, metadata})
}

@val @scope("process") external onSignal: (string, unit => unit) => unit = "on"

// Node closes the server but leaves keep-alive connections to time out on
// their own, and serve holds those open by design. Bounded so a rolling
// update can't be held up by an idle socket.
let closeGracePeriodMs = 5000

@module("node:fs") external copyFileSync: (string, string) => unit = "copyFileSync"
@module("node:fs") external existsSync: string => bool = "existsSync"

type spawnOptions = {env: dict<string>, stdio: string, detached: bool, cwd?: string}
type child
@module("node:child_process")
external spawn: (string, array<string>, spawnOptions) => child = "spawn"
@send external unref: child => unit = "unref"
@get external childPid: child => option<int> = "pid"
@send external killChild: (child, string) => bool = "kill"
@send
external onChildExit: (child, string, (Nullable.t<int>, Nullable.t<string>) => unit) => unit = "on"
@val external processEnv: dict<string> = "process.env"

@module("node:path") external pathDirname: string => string = "dirname"

type httpResponse
type fetchInit = {method: string}
@val external fetchUrl: (string, fetchInit) => promise<httpResponse> = "fetch"
@get external responseOk: httpResponse => bool = "ok"

// The resolver process is started by re-invoking this package's own `bin.mjs`,
// resolved from this module rather than from `process.argv` -- dev is not
// always what argv names (a test runner isn't), and `node_modules/.bin/envio`
// is a shim into whichever version is published rather than this one.
let cliEntry = () =>
  NodeJs.Path.resolve([
    pathDirname(NodeJs.Url.fileURLToPath(NodeJs.ImportMeta.importMeta.url)),
    "..",
    "..",
    "bin.mjs",
  ])->NodeJs.Path.toString

@val @scope("process") external execPath: string = "execPath"

type dbHandle
type sqlFn
type resolverRef = {name: string, timeoutMs: int}
@send external forResolver: (pool, resolverRef) => dbHandle = "forResolver"
@get external sqlOf: dbHandle => sqlFn = "sql"
@send
external unsafe: (sqlFn, string, array<JSON.t>) => promise<array<{"n": int}>> = "unsafe"
@send
external readConfigRows: (sqlFn, string, array<JSON.t>) => promise<array<{"config": string}>> =
  "unsafe"

// Created by the Rust storage, which owns the indexer's own tables.
let envioInfoTableName = "envio_info"

// Postgres' SQLSTATE for undefined_table: what a read gets from a schema an
// envio without the table initialized.
@get external getSqlStateCode: JsExn.t => option<string> = "code"
let isUndefinedTable = exn =>
  switch exn->JsExn.anyToExnInternal {
  | JsExn(e) => e->getSqlStateCode === Some("42P01")
  | _ => false
  }

// The compat check the indexer runs on resume, run instead against the database
// a resolver process was pointed at.
//
// It reads on every probe rather than once at startup because the mismatch it
// exists for arrives later: the indexer is redeployed with a new config while
// this process keeps serving, and readiness is the only thing that can still
// take it out of rotation.
let compatibilityOf = (~pool, ~pgSchema, ~envioInfo) =>
  async () => {
    // The probe's bound, not its own: this runs inside the same readiness check
    // and shares its budget.
    let sql = pool->forResolver({name: "readyz", timeoutMs: readyzProbeMs})->sqlOf
    switch await readConfigRows(
      sql,
      `SELECT "config" FROM "${pgSchema}"."${envioInfoTableName}" LIMIT 1;`,
      [],
    ) {
    | rows =>
      switch rows->Array.get(0) {
      | None =>
        Nullable.make(
          "The database records no config, so it cannot be checked against this build. It was initialized by an envio version that predates the check.",
        )
      | Some(row) =>
        switch Config.diffPaths(~stored=row["config"]->JSON.parseOrThrow, ~current=envioInfo) {
        | [] => Nullable.null
        | changedPaths =>
          Nullable.make(
            `The database was indexed with a different config: ${changedPaths->Array.join(
                ", ",
              )}. This build must not answer for it.`,
          )
        }
      }
    | exception exn =>
      isUndefinedTable(exn)
        ? Nullable.make(
            "The database has no envio_info table, so it was not initialized by this indexer.",
          )
        : throw(exn)
    }
  }

type running = {
  server: server,
  pool: pool,
  shutdown: unit => promise<unit>,
  logger: Logger.t,
}

let serve = async (
  ~config: Config.t,
  ~projectRoot,
  ~port=?,
  ~exposeErrors=?,
  ~pgSchema=Env.Db.publicSchema,
  ~envioInfo=Config.getPublicConfigJson()->Config.toEnvioInfo,
  ~logger=?,
) => {
  let logger = logger->ResolverLog.orDefault
  let exposeErrors = exposeErrors->Option.getOr(Env.Resolvers.exposeErrors())
  let relativePath = switch config.resolvers {
  | Some(relativePath) => relativePath
  | None =>
    JsError.throwWithMessage(
      "There is nothing to serve: config.yaml has no `resolvers:` entry. Add one naming the module that declares them, e.g. `resolvers: src/Resolvers.ts`.",
    )
  }
  await loadOrThrow(~projectRoot, ~relativePath, ~logger)

  // Checked here too, not only at manifest time: `envio dev` never writes the
  // artefacts, and a collision it doesn't catch becomes a schema serve refuses.
  let manifest = buildRegisteredManifest().manifest
  checkCollisions(manifest, schemaNamesOf(config))

  let resolvers = getRegisteredResolvers()
  if resolvers->Utils.Array.isEmpty {
    logger->ResolverLog.warn(
      `'${relativePath}' declared no resolvers, so this process will answer nothing. Every resolver has to be created with createResolver at module scope to register.`,
    )
  }

  // Only the Postgres-backed entities: an entity kept elsewhere has no table
  // for a loader to read, and leaving it out is what makes the unknown-entity
  // error name what is actually queryable.
  let entities = Dict.make()
  config->Config.getPgUserEntities->Array.forEach(entity => entities->Dict.set(entity.name, entity))

  // Read before the socket opens. It is a misconfiguration, not a runtime
  // failure, so it should stop the process before anything can route to it.
  // The interval belongs here for the same reason, and for one more: read
  // after the bind, a malformed one throws from a `serve` that has already
  // opened a port and a pool and returns neither, so nothing can close them.
  let hasuraTargetOrNone = hasuraTarget()
  switch hasuraTargetOrNone {
  | Ok(_) =>
    handlerUrlOrThrow()->ignore
    Env.Resolvers.metadataIntervalMs()->ignore
  | Error(_) => ()
  }

  let pool = createResolverPoolFromEnv({entities, pgSchema, logger})
  // The pool is opened before the socket, and a bind that fails -- the port is
  // already taken -- returns nothing, so no caller can reach `shutdown` to
  // release it later. It has to go back here or not at all.
  let server = try await startResolverServer({
    resolvers,
    pool,
    ?port,
    exposeErrors,
    privateKeys: Env.Resolvers.privateKeys(),
    checkCompatible: compatibilityOf(~pool, ~pgSchema, ~envioInfo),
    logger,
  }) catch {
  | exn =>
    try await pool->endPool catch {
    | _ => ()
    }
    throw(exn)
  }
  logger->ResolverLog.info(
    `Serving ${resolvers
      ->Array.length
      ->Int.toString} custom resolvers on port ${server.port->Int.toString}`,
  )

  // After the socket is listening, never before: an action Hasura knows about
  // is one it will send traffic to.
  let stopReassert = switch hasuraTargetOrNone {
  | Ok((endpoint, adminSecret)) =>
    let handlerUrl = handlerUrlOrThrow()
    let metadata = buildHasuraMetadata(manifest, {handlerUrl: handlerUrl})
    let intervalMs = Env.Resolvers.metadataIntervalMs()

    // Best effort, deliberately. Replicas rolling out together all find the
    // same empty Hasura and all try to create the actions; the losers are told
    // `already-exists`. That is a race to converge out of, not a reason to
    // exit -- a process that dies here crash-loops through the rollout, while
    // the metadata it wanted is already correct. Serving continues either way:
    // until the metadata lands, Hasura simply sends nothing here.
    switch await applyResolverMetadata({endpoint, adminSecret, metadata}) {
    | {applied, reasons} =>
      logger->ResolverLog.info(
        applied
          ? `Registered custom resolvers with Hasura: ${reasons->Array.join("; ")}`
          : "Hasura already publishes these custom resolvers; nothing to register",
      )
    | exception exn =>
      logger->ResolverLog.error(
        `Failed to register the custom resolvers with Hasura, so Hasura will not route to this process yet: ${exn
          ->Utils.prettifyExn
          ->Obj.magic}. ${intervalMs === 0
            ? "ENVIO_RESOLVERS_METADATA_INTERVAL_MS is 0, so this will not be retried."
            : `Retrying every ${intervalMs->Int.toString}ms.`}`,
      )
    }

    if intervalMs === 0 {
      () => ()
    } else {
      startMetadataReassert({
        endpoint,
        adminSecret,
        metadata,
        intervalMs,
        // Not defensive: `Hasura.trackDatabase` opens with a wholesale
        // `clear_metadata`, so a re-initialised indexer deletes these actions
        // while this process keeps running.
        onApplied: reasons =>
          logger->ResolverLog.warn(
            `Hasura had lost the custom resolvers and they were restored: ${reasons->Array.join(
                "; ",
              )}`,
          ),
        onError: exn =>
          logger->ResolverLog.error(
            `Failed to re-assert the custom resolver metadata: ${exn
              ->Utils.prettifyExn
              ->Obj.magic}`,
          ),
      })
    }
  | Error(message) =>
    logger->ResolverLog.info(
      `${message} Nothing was registered with Hasura; this process still answers /hasura-action and /resolve.`,
    )
    () => ()
  }

  let stopped = ref(None)
  let shutdown = () =>
    switch stopped.contents {
    | Some(promise) => promise
    | None =>
      let promise = (
        async () => {
          stopReassert()
          // In-flight requests finish; the grace period only bounds how long
          // an idle connection can delay the exit.
          switch await Promise.race([server.close(), Utils.delay(closeGracePeriodMs)]) {
          | () => ()
          | exception _ => ()
          }
          switch await pool->endPool {
          | () => ()
          | exception _ => ()
          }
        }
      )()
      stopped := Some(promise)
      promise
    }

  {server, pool, shutdown, logger}
}

/// Wires SIGTERM/SIGINT to `shutdown`, so a rolling update drains rather than
/// severs. Separate from `serve` because a caller embedding it -- a test, or
/// `envio dev` -- owns the process's signals itself.
let handleSignals = (running: running) =>
  ["SIGTERM", "SIGINT"]->Array.forEach(signal =>
    onSignal(signal, () => {
      running.logger->ResolverLog.info(`Received ${signal}, draining custom resolvers...`)
      let _ = (
        async () => {
          await running.shutdown()
          NodeJs.process->NodeJs.exitWithCode(Success)
        }
      )()
    })
  )

// `envio dev` only. `envio start` never calls it — a deployment runs the
// resolvers as their own service.
//
// Dev spawns `envio resolvers` as a child rather than serving in-process, so
// local and hosted run the same command over the same HTTP seam, with a pool
// and a lifetime of their own. It also makes a resolver edit a restart of that
// process alone: the indexer keeps its place, and a resolver that crashes
// takes nothing with it.
//
// `ENVIO_SERVE_BIN` points at a local envio-serve build and this starts it;
// without it, everything else still runs and the hint says what is missing.
type devResolvers = {port: int, pid: option<int>, stop: unit => promise<unit>}

// Bounded: a resolver module that throws on import never binds the port, and
// waiting forever would leave `envio dev` looking hung rather than saying so.
let healthzTimeoutMs = 20_000

let waitForHealthz = async (~port) => {
  let deadline = Date.now() +. healthzTimeoutMs->Int.toFloat
  let rec attempt = async () => {
    let answered = switch await fetchUrl(
      `http://127.0.0.1:${port->Int.toString}/healthz`,
      {method: "GET"},
    ) {
    | response => response->responseOk
    | exception _ => false
    }
    if answered {
      true
    } else if Date.now() > deadline {
      false
    } else {
      await Utils.delay(200)
      await attempt()
    }
  }
  await attempt()
}

let stopChild = (child): promise<unit> =>
  Promise.make((resolve, _) => {
    switch child->childPid {
    | None => resolve()
    | Some(_) =>
      child->onChildExit("exit", (_, _) => resolve())
      let _ = child->killChild("SIGTERM")
      // SIGTERM runs the child's drain; the race only bounds how long an idle
      // connection can hold the exit up.
      let _ = (
        async () => {
          await Utils.delay(closeGracePeriodMs)
          resolve()
        }
      )()
    }
  })

let startForDev = async (~config: Config.t, ~projectRoot, ~logger=?) => {
  let logger = logger->ResolverLog.orDefault
  switch config.resolvers {
  | None => None
  // Set when you are running `envio resolvers` and envio-serve yourself —
  // under a debugger, or with env of your own.
  | Some(_) if processEnv->Dict.get("ENVIO_RESOLVERS_EXTERNAL") == Some("true") =>
    logger->ResolverLog.info(
      "ENVIO_RESOLVERS_EXTERNAL=true — not starting resolvers here. Run `envio resolvers` in another terminal, and envio-serve against .envio/serve-project.",
    )
    None
  | Some(_) =>
    let configFile = processEnv->Dict.get("ENVIO_CONFIG")->Option.getOr("config.yaml")
    let port = Env.Resolvers.port()

    let childEnv = Dict.copy(processEnv)
    childEnv->Dict.set("ENVIO_RESOLVERS_PORT", port->Int.toString)
    // Locally the caller is the person who wrote the resolver, so an
    // unexpected error's own message is what they need to see.
    childEnv->Dict.set("ENVIO_RESOLVERS_EXPOSE_ERRORS", "true")
    childEnv->Dict.set("ENVIO_CONFIG", configFile)

    // Point the child at the Hasura `envio dev` is already running, so a
    // resolver shows up in the same endpoint as the generated entity fields.
    // Without this, dev serves the resolvers on their own port and the schema
    // a developer actually opens knows nothing about them.
    //
    // Read here rather than from `Env.Hasura`, whose values are fixed when that
    // module loads -- dev sets its own port and secret and this has to follow
    // them.
    if Env.Hasura.enabled {
      let endpoint = switch Env.Resolvers.hasuraEndpoint() {
      | Some(endpoint) => endpoint
      | None =>
        let hasuraPort = processEnv->Dict.get("HASURA_EXTERNAL_PORT")->Option.getOr("8080")
        `http://localhost:${hasuraPort}/v1/metadata`
      }
      childEnv->Dict.set("HASURA_GRAPHQL_ENDPOINT", endpoint)
      childEnv->Dict.set(
        "HASURA_GRAPHQL_ADMIN_SECRET",
        Env.Resolvers.hasuraAdminSecret()->Option.getOr("testing"),
      )
      // Hasura is a container and this process is on the host, so the handler
      // it registers is the host's address rather than the one bound here.
      switch Env.Resolvers.publicUrl() {
      | Some(_) => ()
      | None =>
        childEnv->Dict.set(
          "ENVIO_RESOLVERS_PUBLIC_URL",
          `http://host.docker.internal:${port->Int.toString}/hasura-action`,
        )
      }
    }

    let resolverChild = spawn(
      execPath,
      [cliEntry(), "resolvers"],
      {env: childEnv, stdio: "inherit", detached: false, cwd: projectRoot},
    )
    // The indexer owns this process's lifetime; a resolver exiting is reported,
    // never fatal.
    resolverChild->onChildExit("exit", (code, signal) =>
      switch (code->Nullable.toOption, signal->Nullable.toOption) {
      | (Some(0), _) => ()
      | (_, Some(s)) => logger->ResolverLog.info(`Custom resolvers stopped (${s}).`)
      | (Some(c), _) =>
        logger->ResolverLog.error(
          `The custom resolvers process exited with code ${c->Int.toString}. The indexer keeps running; fix the resolver and run \`envio dev\` again.`,
        )
      | _ => logger->ResolverLog.info("Custom resolvers stopped.")
      }
    )

    if !(await waitForHealthz(~port)) {
      logger->ResolverLog.warn(
        `The custom resolvers process did not answer /healthz on port ${port->Int.toString} within ${(healthzTimeoutMs / 1000)
            ->Int.toString}s. Its own output above says why.`,
      )
    }

    // Rewritten first: the copy below hands serve whatever `.envio/resolvers.json`
    // holds, and that is whatever the last codegen left. A resolver edited since
    // then would be served against a manifest describing the previous shape.
    await writeManifest(~config, ~projectRoot, ~logger)

    let serveDir = NodeJs.Path.resolve([projectRoot, ".envio", "serve-project"])
    await NodeJs.Fs.Promises.mkdir(~path=serveDir, ~options={recursive: true})
    let envioDir = NodeJs.Path.resolve([projectRoot, ".envio"])->NodeJs.Path.toString
    let root = NodeJs.Path.resolve([projectRoot])->NodeJs.Path.toString
    [
      (NodeJs.Path.resolve([root, configFile])->NodeJs.Path.toString, "config.yaml"),
      (NodeJs.Path.resolve([root, "schema.graphql"])->NodeJs.Path.toString, "schema.graphql"),
      (`${envioDir}/resolvers.json`, "resolvers.json"),
    ]->Array.forEach(((from, to_)) =>
      if existsSync(from) {
        copyFileSync(from, `${serveDir->NodeJs.Path.toString}/${to_}`)
      }
    )

    let serveChild = ref(None)
    switch processEnv->Dict.get("ENVIO_SERVE_BIN") {
    | Some(bin) if existsSync(bin) =>
      let servePort = processEnv->Dict.get("ENVIO_SERVE_PORT")->Option.getOr("8080")
      let startServe = () => {
        let serveEnv = Dict.copy(processEnv)
        serveEnv->Dict.set("ENVIO_SERVE_RESOLVERS_URL", `http://127.0.0.1:${port->Int.toString}`)
        let child = spawn(
          bin,
          [
            "--directory",
            serveDir->NodeJs.Path.toString,
            "--config",
            "config.yaml",
            "--port",
            servePort,
          ],
          {env: serveEnv, stdio: "inherit", detached: false},
        )
        child->unref
        serveChild := Some(child)
        logger->ResolverLog.info(
          `Custom resolvers ready — GraphQL with custom fields on port ${servePort}`,
        )
      }

      // Serve refuses to boot against a database with no tables, and the
      // indexer is what creates them — but the indexer only starts once this
      // function returns. So the wait runs detached: awaiting it here would
      // block the very thing it is waiting for.
      let pool = createResolverPoolFromEnv({
        entities: Dict.make(),
        pgSchema: Env.Db.publicSchema,
        logger,
      })
      let sql = pool->forResolver({name: "dev-wait", timeoutMs: 5000})->sqlOf
      let rec waitForTables = async attempt =>
        if attempt >= 120 {
          logger->ResolverLog.warn(
            "Timed out waiting for the indexer's tables; starting envio-serve anyway.",
          )
          startServe()
          await pool->endPool
        } else {
          let count = switch await sql->unsafe(
            "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = $1;",
            [JSON.Encode.string(Env.Db.publicSchema)],
          ) {
          | rows => rows->Array.get(0)->Option.mapOr(0, row => row["n"])
          | exception _ => 0
          }
          if count > 0 {
            startServe()
            await pool->endPool
          } else {
            await Utils.delay(1000)
            await waitForTables(attempt + 1)
          }
        }
      // Detached on purpose -- it polls in the background while dev carries on
      // -- so its rejection has to be caught here or it is unhandled.
      waitForTables(0)
      ->Promise.catch(exn => {
        logger->ResolverLog.warn(
          `Stopped waiting for the resolver tables: ${exn->Utils.prettifyExn->Obj.magic}`,
        )
        Promise.resolve()
      })
      ->ignore
    | _ =>
      // Not a warning when Hasura is running: it publishes the resolvers as
      // actions, so they are already in the endpoint a developer opens.
      if Env.Hasura.enabled {
        logger->ResolverLog.info(`Custom resolvers are published by Hasura as actions. Set ENVIO_SERVE_BIN to serve them through envio-serve instead.`)
      } else {
        logger->ResolverLog.warn(
          `Resolvers are declared, but ENVIO_HASURA=false and ENVIO_SERVE_BIN is unset, so nothing publishes them. ` ++
          `Drop ENVIO_HASURA=false to have Hasura serve them as actions, or point ENVIO_SERVE_BIN at an envio-serve binary and run it against ${serveDir->NodeJs.Path.toString}.`,
        )
      }
    }

    let stop = async () => {
      switch serveChild.contents {
      | Some(child) => await stopChild(child)
      | None => ()
      }
      await stopChild(resolverChild)
    }
    // Ctrl-C reaches the children through the process group, but a bare
    // SIGTERM to `envio dev` does not — without this the resolver process
    // outlives it and the next run cannot bind the port.
    let killChildren = () => {
      switch serveChild.contents {
      | Some(child) => ignore(child->killChild("SIGTERM"))
      | None => ()
      }
      ignore(resolverChild->killChild("SIGTERM"))
    }
    onSignal("exit", killChildren)
    // Registering a signal listener replaces Node's default handler, which is
    // what terminates the process — so having taken the signal, this has to
    // finish the job the default would have done. Nothing else in the indexer
    // handles these.
    ["SIGTERM", "SIGINT"]->Array.forEach(signal =>
      onSignal(signal, () => {
        killChildren()
        NodeJs.process->NodeJs.exitWithCode(Success)
      })
    )

    Some({port, pid: resolverChild->childPid, stop})
  }
}
