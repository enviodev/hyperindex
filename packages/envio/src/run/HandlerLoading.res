// Gets a JavaScript thread ready to run handlers: each of an indexer's threads
// loads the user's handler files itself, since a function can't be passed from
// one thread to another.

type loaded = {
  config: Config.t,
  storage: Persistence.storage,
  registrations: HandlerRegister.registrations,
  registeredEffects: array<(Internal.effect, int)>,
}

// Makes `native` the thread's config, and gets it ready to load handler files:
// they log through `console` as they load and run, so routed, their lines reach
// the run's log, its levels and the display like the indexer's, and nothing in
// the process writes the terminal behind the display's back. Until `isHeard`
// they repeat what an earlier thread has logged.
let prepare = (~logger, ~isHeard=() => true, native) => {
  Config.setLoaded(native)
  let _: unit => unit =
    logger->Logger.routeConsole(~loggerFor=root => isHeard() ? root->RunScope.loggerFor : None)
  // An unsupported Node fails here, before the database is touched.
  HandlerLoader.registerTsHooks()
}

let load = async (~logger, ~indexer, ~autoLoadFiles) => {
  let config = Config.load()
  let storage = Storage.make(~client=indexer)
  // Before handler files load: they may read the indexer's chains at module
  // top level, which should show the database's state.
  Main.setGlobalIndexer(Some(indexer))

  // Loads user handler files, which register their calls into the global
  // `HandlerRegister` as a side effect; this returns them compiled into
  // per-chain registrations. `config` itself holds only event definitions.
  let registrations = await HandlerLoader.registerAllHandlers(~config, ~logger, ~autoLoadFiles)
  // After the handler files loaded, which create the effects. A delivery is
  // saved under the id its effect is registered with.
  let registeredEffects = await DeliveryLoop.registerEffects(
    ~storage,
    ~effects=HandlerRegister.activeEffects(),
  )
  {config, storage, registrations, registeredEffects}
}

// Hands this worker, ready to run handlers, to the run the main thread starts.
let start = (loaded, ~logger, ~indexer, ~onError, ~onExit) => {
  NodeRuntime.startCollectors()
  HostState.makeFromDbState(
    ~config=loaded.config,
    ~logger,
    ~storage=loaded.storage,
    ~indexer,
    ~registrations=loaded.registrations,
    ~registeredEffects=loaded.registeredEffects,
    ~isMainThread=false,
    ~onError,
    ~isWorkerThread=true,
    ~onExit,
  )->RuntimeHost.start
}
