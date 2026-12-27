@module("node:fs/promises")
external globIterator: string => Utils.asyncIterator<string> = "glob"

type tsHooksAddon = {
  loadTs: string => string,
  tsResolveCandidates: (string, Null.t<string>) => array<string>,
  tsNotFoundCandidates: (string, Null.t<string>, string) => array<string>,
}

@module("../TsModuleHooks.mjs")
external registerTsHooksWith: tsHooksAddon => unit = "register"

// The resolve hook calls into the addon, and loading the addon goes through
// the resolve hook, so the addon has to be loaded before the hooks exist.
let registerTsHooks = () => {
  let addon = Core.getAddon()
  registerTsHooksWith({
    loadTs: addon.loadTs,
    tsResolveCandidates: addon.tsResolveCandidates,
    tsNotFoundCandidates: addon.tsNotFoundCandidates,
  })
}

let isTypeScript = file => /\.m?tsx?$/->RegExp.test(file)

// Paths are relative to the project root, which is the working directory.
let toAbsolutePath = (file: string) =>
  NodeJs.Path.resolve([NodeJs.Process.cwd(), file])->NodeJs.Path.toString

let importHandler = async file => {
  if isTypeScript(file) {
    Core.getAddon().tsCheckHandlerFormat(toAbsolutePath(file))
  }
  await Utils.importPath(toAbsolutePath(file)->NodeJs.Url.pathToFileURL->NodeJs.Url.toString)
}

let isTestFile = file =>
  file->String.includes(".test.") ||
  file->String.includes(".spec.") ||
  file->String.includes("_test.")

let getAutoLoadFiles = async (~config: Config.t) => {
  let srcPattern = `./${config.handlers}/**/*.{js,mjs,ts}`
  try {
    let iterator = globIterator(srcPattern)
    let files = await iterator->Utils.Array.fromAsyncIterator
    files->Array.filter(file => !(file->isTestFile))
  } catch {
  | exn =>
    JsError.throwWithMessage(
      `Failed to glob src/handlers directory for auto-loading handlers. Pattern: ${srcPattern}. Error: ${exn
        ->Utils.prettifyExn
        ->Obj.magic}`,
    )
  }
}

let typeCheck = async (~config: Config.t, ~logger, ~autoLoadFiles) => {
  // A contract's `handler:` may also be an auto-loaded file.
  let files =
    autoLoadFiles
    ->Array.concat(config.contractHandlers->Array.filterMap(({handler}) => handler))
    ->Array.filter(isTypeScript)
    ->Array.map(toAbsolutePath)
    ->Utils.Set.fromArray
    ->Utils.Set.toArray
  if files->Array.length > 0 {
    switch await HandlerTypeCheck.check(~cwd=NodeJs.Process.cwd(), ~files) {
    | TypeErrors(errors) =>
      JsError.throwWithMessage(
        `The handler type check found errors. Fix them to start the indexer:\n\n${errors}`,
      )
    | Skipped(warning) => logger->Logger.warn(warning)
    | Passed => ()
    }
  }
}

@module("node:fs/promises")
external readFile: (string, @as("utf8") _) => promise<string> = "readFile"

// The first of the files that names context.isPreload.
let findIsPreloadIn = async files =>
  (
    await files
    ->Array.map(async file =>
      switch await file->readFile {
      | source => source->String.includes("isPreload") ? Some(file) : None
      // What is wrong with a handler file, importing it says.
      | exception _ => None
      }
    )
    ->Promise.all
  )->Array.findMap(file => file)

let namesMoreThanRowsById = /getWhere|isPreload|effect|onRollback/i

// Whether the handlers read nothing but rows by their id, as far as their source tells.
// Rust plans their runs then.
let usesOnlyRowsById = async files =>
  NodeJs.Process.process.env->Dict.get("ENVIO_PLANS_RUNS_IN_RUST") !== Some("false") &&
    (
      await files
      ->Array.map(async file =>
        switch await file->readFile {
        | source => !(namesMoreThanRowsById->RegExp.test(source))
        // What is wrong with a handler file, importing it says.
        | exception _ => true
        }
      )
      ->Promise.all
    )->Array.every(isOnly => isOnly)

// The file that names context.isPreload, if any does. Handlers that never read it may be
// stored from a run that started before their event's turn, and one that does reads what
// the others left in variables outside handlers. By the time some handler did read it,
// others may have run, so this goes by the source: of the handler files and of all else in
// the source folder they may import.
let sourceFiles = async (~config: Config.t, ~autoLoadFiles) => {
  let sources = await globIterator(
    "./src/**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}",
  )->Utils.Array.fromAsyncIterator
  sources
  ->Array.filter(file => !(file->isTestFile))
  ->Array.concat(autoLoadFiles)
  ->Array.concat(config.contractHandlers->Array.filterMap(({handler}) => handler))
  ->Array.map(toAbsolutePath)
  ->Utils.Set.fromArray
  ->Utils.Set.toArray
}

// `Config` holds only event definitions; the handlers and their `where` are
// layered on by `HandlerRegister.finishRegistration`. This loads the user
// handler files (registering into the global `HandlerRegister` as a side
// effect) and returns the compiled registrations.
let registerAllHandlers = async (
  ~config: Config.t,
  ~logger,
  ~autoLoadFiles,
): HandlerRegister.registrations => {
  HandlerRegister.startRegistration(~config, ~logger)
  registerTsHooks()

  await HandlerRegister.whileLoading(async () => {
    let _ = await autoLoadFiles->Array.map(importHandler)->Promise.all
    let _ = await config.contractHandlers
    ->Array.filterMap(({handler}) => handler)
    ->Array.map(importHandler)
    ->Promise.all
  })

  let files = await sourceFiles(~config, ~autoLoadFiles)
  let isPreloadFile = await files->findIsPreloadIn
  isPreloadFile->Option.forEach(file =>
    logger->Logger.info(
      `context.isPreload is named in ${NodeJs.Path.relative(
          NodeJs.Process.cwd(),
          file,
        )}, so no handler run that starts before its event's turn is kept, and indexing is slower. If no handler needs it, remove it from the files in src, comments included.`,
    )
  )
  HandlerRegister.finishRegistration(
    ~config,
    ~readsIsPreload=isPreloadFile->Option.isSome,
    ~usesOnlyRowsById=await files->usesOnlyRowsById,
  )
}
