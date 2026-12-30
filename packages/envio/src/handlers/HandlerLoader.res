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

// The exception's own message and the user code it came from, such as the line
// of a handler file that threw while loading. Wrapping it in an `err` field
// buries the real cause under a nested `err: { type, message, stack, ... }`
// block.
let failureMessage = exn =>
  switch exn->JsExn.anyToExnInternal {
  | JsExn(e) => e->UserStack.summarize->Option.getOr("Failed at initialization")
  | _ => "Failed at initialization"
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

let getAutoLoadFiles = async (~config: Config.t) => {
  let srcPattern = `./${config.handlers}/**/*.{js,mjs,ts}`
  try {
    let iterator = globIterator(srcPattern)
    let files = await iterator->Utils.Array.fromAsyncIterator
    // Filter out test and spec files
    files->Array.filter(file => {
      !(
        file->String.includes(".test.") ||
        file->String.includes(".spec.") ||
        file->String.includes("_test.")
      )
    })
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

  HandlerRegister.finishRegistration(~config)
}
