let getHostState = () =>
  EnvioGlobal.value.hostState->(Utils.magic: option<unknown> => option<HostState.t>)
let setHostState = (state: HostState.t) =>
  EnvioGlobal.value.hostState = Some(state->(Utils.magic: HostState.t => unknown))

// Set by Main.start before handler modules load, so the exported indexer value
// shows where each chain starts (startBlock, endBlock, isRealtime, contract
// addresses) and, once it runs, where it is.
let getGlobalIndexer = () =>
  EnvioGlobal.value.indexer->(Utils.magic: option<unknown> => option<Indexer.t>)
// None while a run is starting, so the getters read the config rather than a
// previous run's indexer.
let setGlobalIndexer = (indexer: option<Indexer.t>) =>
  EnvioGlobal.value.indexer = indexer->(Utils.magic: option<Indexer.t> => option<unknown>)

let getStartingChain = (~chainId: ChainId.t): option<Runtime.chainProgress> =>
  getGlobalIndexer()->Option.flatMap(indexer =>
    indexer->Indexer.chains->Array.find(chain => chain.id === chainId)
  )

// Importing `generated` must not trigger `Config.load()`,
// so the exported indexer calls this lazily on first `indexer.chains` access.
let buildChainsObject = (~config: Config.t) => {
  let chainIds = []
  let chains = Utils.Object.createNullObject()
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig => {
    let chainIdStr = chainConfig.id->ChainId.toString

    chainIds->Array.push(chainConfig.id)->ignore

    let chainObj = Utils.Object.createNullObject()
    chainObj
    ->Utils.Object.definePropertyWithValue("id", {enumerable: true, value: chainConfig.id})
    ->Utils.Object.defineProperty(
      "startBlock",
      {
        enumerable: true,
        get: () => {
          switch getStartingChain(~chainId=chainConfig.id) {
          | Some(chain) => chain.startBlock
          // Only before the indexer is made, which in a real run is before any
          // handler module has loaded. The test indexer sits here for good.
          | None => chainConfig->Config.startBlockOrZero
          }
        },
      },
    )
    ->Utils.Object.defineProperty(
      "endBlock",
      {
        enumerable: true,
        get: () => {
          // Only override the config when storage has an explicit value.
          switch getStartingChain(~chainId=chainConfig.id) {
          | Some({endBlock: Some(_) as endBlock}) => endBlock
          | _ => chainConfig.endBlock
          }
        },
      },
    )
    ->Utils.Object.definePropertyWithValue("name", {enumerable: true, value: chainConfig.name})
    ->Utils.Object.defineProperty(
      "isRealtime",
      {
        enumerable: true,
        get: () => getGlobalIndexer()->Option.mapOr(false, Runtime.isRealtime),
      },
    )
    ->ignore

    // Add contracts to chain object
    chainConfig.contracts->Array.forEach(contract => {
      let contractObj = Utils.Object.createNullObject()
      contractObj
      ->Utils.Object.definePropertyWithValue("name", {enumerable: true, value: contract.name})
      ->Utils.Object.definePropertyWithValue("abi", {enumerable: true, value: contract.abi})
      ->Utils.Object.defineProperty(
        "addresses",
        {
          enumerable: true,
          get: () =>
            switch getGlobalIndexer() {
            | Some(indexer) => indexer->Indexer.contractAddresses(chainConfig.id, contract.name)
            | None => contract.addresses
            },
        },
      )
      ->ignore

      chainObj
      ->Utils.Object.definePropertyWithValue(contract.name, {enumerable: true, value: contractObj})
      ->ignore
    })

    // Primary key is chain ID as string
    chains
    ->Utils.Object.definePropertyWithValue(chainIdStr, {enumerable: true, value: chainObj})
    ->ignore

    // If chain has a name different from ID, add non-enumerable alias
    if chainConfig.name !== chainIdStr {
      chains
      ->Utils.Object.definePropertyWithValue(chainConfig.name, {enumerable: false, value: chainObj})
      ->ignore
    }
  })
  (chains, chainIds)
}

let getGlobalIndexer = (): 'indexer => {
  // Parse eventIdentity config `{contract, event, wildcard?, where?, fields?}`
  // to extract contractName, eventName, and options.
  let parseIdentityConfig = (identityConfig: 'a) => {
    let raw =
      identityConfig->(
        Utils.magic: 'a => {
          "contract": string,
          "event": string,
          "wildcard": option<bool>,
          "where": option<JSON.t>,
          "fields": option<unknown>,
        }
      )
    let contractName = raw["contract"]
    let eventName = raw["event"]
    let wildcard = raw["wildcard"]
    let where = raw["where"]
    let fields = raw["fields"]
    let eventOptions: option<Internal.eventOptions<_>> = switch (wildcard, where, fields) {
    | (None, None, None) => None
    | (wildcard, where, fields) =>
      Some({
        ?wildcard,
        where: ?(where->(Utils.magic: option<JSON.t> => option<_>)),
        ?fields,
      })
    }
    (contractName, eventName, eventOptions)
  }

  // onEvent: delegates to HandlerRegister.setHandler
  let onEventFn = (identityConfig: 'a, handler: 'b) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="onEvent")
    let (contractName, eventName, eventOptions) = parseIdentityConfig(identityConfig)
    HandlerRegister.setHandler(
      ~contractName,
      ~eventName,
      handler->(
        Utils.magic: 'b => Internal.genericHandler<
          Internal.genericHandlerArgs<Internal.event, Internal.handlerContext>,
        >
      ),
      ~eventOptions,
    )
  }

  // SVM identity `{program, instruction, where?, fields?}`: the EVM
  // `parseIdentityConfig` with the SVM-native field names.
  let parseSvmIdentityConfig = (identityConfig: 'a) => {
    let raw =
      identityConfig->(
        Utils.magic: 'a => {
          "program": string,
          "instruction": string,
          "where": option<JSON.t>,
          "fields": option<unknown>,
        }
      )
    let programName = raw["program"]
    let instructionName = raw["instruction"]
    let where = raw["where"]
    let fields = raw["fields"]
    let eventOptions: option<Internal.eventOptions<_>> = switch (where, fields) {
    | (None, None) => None
    | (where, fields) =>
      Some({
        where: ?(where->(Utils.magic: option<JSON.t> => option<_>)),
        ?fields,
      })
    }
    (programName, instructionName, eventOptions)
  }

  // onInstruction: delegates to HandlerRegister.setHandler. The SVM analog of
  // onEvent; the registration store keys on `(contractName, eventName)` which
  // for SVM is `(programName, instructionName)`.
  let onInstructionFn = (identityConfig: 'a, handler: 'b) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="onInstruction")
    let (programName, instructionName, eventOptions) = parseSvmIdentityConfig(identityConfig)
    // The generic dispatch hands every handler `{event, context}`. SVM handlers
    // receive the instruction under `instruction`, so remap the field here; the
    // payload object itself is the `svmInstruction` built in SvmHyperSyncSource.
    let userHandler =
      handler->(
        Utils.magic: 'b => Envio.svmOnInstructionArgs<Internal.handlerContext> => promise<unit>
      )
    HandlerRegister.setHandler(
      ~contractName=programName,
      ~eventName=instructionName,
      (args: Internal.genericHandlerArgs<Internal.event, Internal.handlerContext>) =>
        userHandler({
          instruction: args.event->(Utils.magic: Internal.event => Envio.svmInstruction),
          context: args.context,
        }),
      ~eventOptions,
    )
  }

  // contractRegister: delegates to HandlerRegister.setContractRegister
  let contractRegisterFn = (identityConfig: 'a, handler: 'b) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="contractRegister")
    let (contractName, eventName, eventOptions) = parseIdentityConfig(identityConfig)
    HandlerRegister.setContractRegister(
      ~contractName,
      ~eventName,
      handler->(
        Utils.magic: 'b => Internal.genericContractRegister<
          Internal.genericContractRegisterArgs<Internal.event, Internal.contractRegisterContext>,
        >
      ),
      ~eventOptions,
    )
  }

  let onRollbackCommitFn = (callback: 'a) => {
    HandlerRegister.throwIfFinishedRegistration(
      ~methodName="~internalAndWillBeRemovedSoon_onRollbackCommit",
    )
    let _ = RollbackCommit.register(callback->(Utils.magic: 'a => RollbackCommit.callback))
  }

  let onRollbackFn = (handler: 'a) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="onRollback")
    HandlerRegister.registerOnRollback(handler->(Utils.magic: 'a => Internal.onRollbackHandler))
  }

  let getChainsObject = config => {
    let (chains, _) = buildChainsObject(~config)
    chains->(Utils.magic: {..} => dict<unknown>)
  }

  let onBlockFn = (rawOptions: 'a, handler: 'b) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="onBlock")
    let raw = rawOptions->(Utils.magic: 'a => {"name": string, "where": unknown, "fields": unknown})
    HandlerRegister.registerOnBlock(
      ~name=raw["name"],
      ~where=raw["where"],
      ~fields=raw["fields"],
      ~handler=handler->(Utils.magic: 'b => Internal.onBlockArgs => promise<unit>),
      ~getChainsObject,
    )
  }

  let onTransactionFn = (rawOptions: 'a, handler: 'b) => {
    HandlerRegister.throwIfFinishedRegistration(~methodName="onTransaction")
    let raw = rawOptions->(Utils.magic: 'a => {"name": string, "where": unknown, "fields": unknown})
    HandlerRegister.registerOnTransaction(
      ~name=raw["name"],
      ~where=raw["where"],
      ~fields=raw["fields"],
      ~handler=handler->(Utils.magic: 'b => Internal.onTransactionArgs => promise<unit>),
      ~getChainsObject,
    )
  }

  // Ecosystem-specific surface: EVM/Fuel expose event + block handlers; SVM
  // exposes slot handlers only. The TS `.d.ts` already models this separation.
  // The Proxy mirrors it at runtime so `Object.keys(indexer)` reflects the
  // actually-callable methods and typos surface via the unknown-prop throw
  // rather than silent `undefined` returns.
  //
  // `Api.res` calls `getGlobalIndexer()` at envio-package load, so the keys
  // array is memoized lazily: an early `createEffect` / `S` import that
  // never touches the indexer must not trigger a config parse. The memo is
  // safe because `Config.load` is itself pure.
  let keysMemo: ref<option<array<string>>> = ref(None)
  let getKeys = () =>
    switch keysMemo.contents {
    | Some(k) => k
    | None => {
        let keys = switch Config.load().ecosystem.name {
        | (Evm | Fuel) as ecosystem =>
          [
            "name",
            "description",
            "chainIds",
            "chains",
            "onEvent",
            "contractRegister",
            "onBlock",
            ...ecosystem === Evm ? ["onTransaction"] : [],
            "onRollback",
            "~internalAndWillBeRemovedSoon_onRollbackCommit",
          ]
        | Svm => [
            "name",
            "description",
            "chainIds",
            "chains",
            "onInstruction",
            "onSlot",
            "onRollback",
            "~internalAndWillBeRemovedSoon_onRollbackCommit",
          ]
        }
        keysMemo := Some(keys)
        keys
      }
    }

  let get = (~prop: string) =>
    switch prop {
    | "name" => Config.load().name->(Utils.magic: string => unknown)
    | "description" => Config.load().description->(Utils.magic: option<string> => unknown)
    | "chainIds" => {
        let (_, chainIds) = buildChainsObject(~config=Config.load())
        chainIds->(Utils.magic: array<ChainId.t> => unknown)
      }
    | "chains" => {
        let (chains, _) = buildChainsObject(~config=Config.load())
        chains->(Utils.magic: {..} => unknown)
      }
    | "onEvent" => onEventFn->(Utils.magic: (('a, 'b) => unit) => unknown)
    | "onInstruction" => onInstructionFn->(Utils.magic: (('a, 'b) => unit) => unknown)
    | "contractRegister" => contractRegisterFn->(Utils.magic: (('a, 'b) => unit) => unknown)
    | "onBlock" | "onSlot" => onBlockFn->(Utils.magic: (('a, 'b) => unit) => unknown)
    // Reached on Fuel and SVM too, where registering says why it can't.
    | "onTransaction" => onTransactionFn->(Utils.magic: (('a, 'b) => unit) => unknown)
    | "onRollback" => onRollbackFn->(Utils.magic: ('a => unit) => unknown)
    | "~internalAndWillBeRemovedSoon_onRollbackCommit" =>
      onRollbackCommitFn->(Utils.magic: ('a => unit) => unknown)
    | _ =>
      JsError.throwWithMessage(
        `Field \`${prop}\` does not exist on \`indexer\`. Available fields: ${getKeys()->Array.join(
            ", ",
          )}.`,
      )
    }

  let traps: Utils.Proxy.traps<{..}> = {
    // Engine internals (`Symbol.toStringTag`, `Symbol.toPrimitive`, inspect
    // hooks, etc.) read symbol-keyed properties: fall through to the
    // underlying null-proto target so stringification / inspection of the
    // indexer value stays well-behaved instead of throwing.
    get: (~target, ~prop) =>
      if typeof(prop) === #string {
        get(~prop=prop->(Utils.magic: unknown => string))
      } else {
        target
        ->(Utils.magic: {..} => dict<unknown>)
        ->Dict.getUnsafe(prop->(Utils.magic: unknown => string))
      },
    ownKeys: (~target as _) => getKeys(),
    getOwnPropertyDescriptor: (~target as _, ~prop) =>
      if (
        typeof(prop) === #string &&
          getKeys()->Array.includes(prop->(Utils.magic: unknown => string))
      ) {
        Some({
          value: get(~prop=prop->(Utils.magic: unknown => string)),
          enumerable: true,
          configurable: true,
        })
      } else {
        None
      },
  }

  Utils.Proxy.make(Utils.Object.createNullObject(), traps)->(Utils.magic: {..} => 'indexer)
}

let migrate = async (~logger, ~reset) => {
  let config = Config.load()
  let indexer = await Indexer.make(
    ~storage=Storage.optionsFromEnv(~config),
    ~config,
    ~purpose=Migrate,
    ~reset,
    ~isDevelopmentMode=false,
    ~logger,
  )
  await indexer->StorageClient.close
}

let dropSchema = async (~logger) => {
  let config = Config.load()
  let storage = Storage.makeStorageFromEnv(~config, ~logger)
  await storage.reset()
  await storage.close()
}

// Rejection carried by `onError`: the failure is already logged with full
// context, so callers should act on it (exit / re-throw) without logging again.
exception FatalError(exn)

%%private(
  let startIndexer = async (
    ~config: Config.t,
    ~logger,
    ~reset=false,
    ~isTest=false,
    ~exitAfterFirstEventBlock=false,
    ~patchConfig: option<(Config.t, HandlerRegister.registrationsByChainId) => Config.t>=?,
  ) => {
    // A worker reports to its supervisor, which draws for the whole run.
    let shouldUseTui = Tui.shouldUse(~suppressed=isTest || Worker.isEnabled(), ~config)
    // isDevelopmentMode controls whether the indexer stays alive after all
    // chains finish (keepProcessAlive) and whether the console API is exposed.
    // Set by `envio dev` via the public config's `isDev` field; `envio start`
    // leaves it false so the process exits cleanly when indexing completes.
    let isDevelopmentMode = !isTest && config.isDev
    setGlobalIndexer(None)
    let autoLoadFiles = await HandlerLoader.getAutoLoadFiles(~config)
    // A worker's supervisor has checked the handlers already, and the test
    // indexer leaves type checking to the user's test setup.
    let typeCheck =
      isTest || Worker.isEnabled()
        ? Promise.resolve()
        : HandlerLoader.typeCheck(~config, ~logger, ~autoLoadFiles)
    let (indexer, ()) = await Promise.all2((
      Indexer.make(
        ~storage=Storage.optionsFromEnv(~config),
        ~config,
        ~purpose=Index,
        ~reset,
        ~isDevelopmentMode,
        ~logger,
      ),
      typeCheck,
    ))
    let storage = Storage.make(~client=indexer)
    // Before handler files load: they may read the indexer's chains at module
    // top level, which should show the database's state.
    setGlobalIndexer(Some(indexer))

    // Loads user handler files, which register handler/contractRegister/where
    // state into the global `HandlerRegister` registry as a side effect; this
    // returns that state resolved into per-chain registrations. `config` itself
    // is never mutated by registration: it holds only event definitions.
    let registrationsByChainId = await HandlerLoader.registerAllHandlers(
      ~config,
      ~logger,
      ~autoLoadFiles,
    )
    let config = if isTest {
      {...config, shouldRollbackOnReorg: false}
    } else {
      config
    }

    let config = switch patchConfig {
    | Some(patchConfig) => patchConfig(config, registrationsByChainId)
    | None => config
    }
    // The single fatal-error handler, invoked once via HostState.errorExit.
    // It logs the failure once (with chain context) and rejects the run wrapped in
    // `FatalError` so callers know it's already logged: `Bin.res` just exits, the
    // test worker unwraps and re-throws it to the parent thread. `runUntilFatalError`
    // only ever rejects: on a clean run it stays pending and the process exits via
    // ExitOnCaughtUp / when the indexer loop drains.
    let onErrorReject = ref(None)
    let runUntilFatalError: promise<unit> = Promise.make((_resolve, reject) =>
      onErrorReject := Some(reject)
    )
    // `onErrorReject` is filled synchronously by `Promise.make` above, before the
    // indexer can run and call `onError`, so it's always present here.
    let onError = (errHandler: ErrorHandling.t) => {
      errHandler->ErrorHandling.log
      (onErrorReject.contents->Option.getUnsafe)(FatalError(errHandler.exn->Utils.prettifyExn))
    }
    let envioVersion = Utils.EnvioPackage.value.version

    let getMetrics = () => getHostState()->Option.map(HostState.toMetrics)
    let dumpEffectCache = () => storage.dumpEffectCache()

    // A worker reports through its supervisor, which owns the one server and the
    // one display the run has.
    if !isTest && !Worker.isEnabled() {
      Metrics.startRuntimeCollectors()
      Server.startServer(
        ~logger,
        ~onSyncCache=() => dumpEffectCache()->Promise.thenResolve(ignore),
        ~collectRuntime=Metrics.collectRuntime,
        ~isDevelopmentMode,
        ~envioVersion,
        ~getMetrics,
        ~env=config.env,
      )
    }

    let state = HostState.makeFromDbState(
      ~config,
      ~logger,
      ~storage,
      ~indexer,
      ~registrationsByChainId,
      ~isDevelopmentMode,
      ~shouldUseTui,
      ~exitAfterFirstEventBlock,
      ~holdRealtime=Worker.config()->Option.mapOr(false, worker => worker.holdRealtime),
      ~onError,
      ~effects=HandlerRegister.activeEffects(),
    )
    setHostState(state)
    // Before what reads the run's metrics: the TUI draws its first frame at once.
    state->RuntimeHost.start
    if shouldUseTui {
      Tui.start(~config, ~logger, ~getMetrics=() => state->HostState.toMetrics)
    }
    Worker.bindRun(
      ~getMetrics=() => state->HostState.toMetrics,
      ~onReleaseRealtime=() => state->HostState.runtime->Runtime.releaseRealtime,
    )
    await runUntilFatalError
  }
)

// Starts this process's part of a run: the group's supervisor when the budget
// and the schema afford splitting the chains across processes, and the indexer
// itself otherwise. A worker is already one process's part, so it never splits
// again: `planForRun` refuses an isolated config.
let start = async (
  ~logger,
  ~reset=false,
  ~isTest=false,
  ~exitAfterFirstEventBlock=false,
  ~patchConfig: option<(Config.t, HandlerRegister.registrationsByChainId) => Config.t>=?,
) => {
  // A worker parses the project's files itself rather than being handed the
  // config: a public config carries every contract's ABI, which is far more
  // than a spawn environment should. What the command decided rides along
  // instead, and re-applying it is what makes the two configs the same one.
  Worker.config()->Option.forEach(({chainIds, isDev}) =>
    Config.prime(Config.getPublicConfigJson()->Config.withCommandFields(~chainIds, ~isDev))
  )
  // Handler files log through `console` as they load and run; routed, their
  // lines reach the run's log, its levels and the display like the indexer's,
  // and nothing in the process writes the terminal behind the display's back.
  let _: unit => unit = logger->Logger.routeConsole(~loggerFor=RunScope.loggerFor)
  // An unsupported Node fails here, before the database is touched.
  HandlerLoader.registerTsHooks()
  let config = Config.load()
  switch isTest ? None : Supervisor.planForRun(~config) {
  | Some(workers) => await Supervisor.run(~config, ~logger, ~workers, ~reset)
  | None =>
    await startIndexer(~config, ~logger, ~reset, ~isTest, ~exitAfterFirstEventBlock, ~patchConfig?)
  }
}
