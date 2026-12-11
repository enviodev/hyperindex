// Per-chain onEvent + onBlock registrations. Used both as the live registration
// store (`activeRegistration`, where onEvent regs are raw: registration order,
// unmerged, unindexed, `where:false` ones kept) and as the finished output of
// `finishRegistration` (merged, backfilled, indexed).
type chainRegistrations = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
}

// The finished registration state returned by `finishRegistration`.
type registrationsByChainId = dict<chainRegistrations>

// The one registration, resolved once and reused. Handlers register into it at
// `onEvent`/`onBlock` call time (resolving for every chain in `config`, which is
// the full chain set), and it persists in `EnvioGlobal` across the many
// `finishRegistration` calls a single isolate makes (handler modules are
// import-cached and register only once). `finishRegistration` reads it and
// builds a fresh per-config output, never mutating the store.
type activeRegistration = {
  config: Config.t,
  // What registering itself has to say, e.g. an `onBlock` matching no chain.
  logger: Logger.t,
  registrationsByChainId: dict<chainRegistrations>,
  // Effects the handler files defined without `mode`, named in one warning.
  deprecatedEffectNames: array<string>,
  // Every effect the handler files created, by name.
  effects: Map.t<string, Internal.effect>,
  mutable finished: bool,
}

let getKey = (~contractName, ~eventName) => contractName ++ "." ++ eventName

// Test-only: reset to fresh-import state so a new registration cycle starts
// empty (production starts each isolate empty and registers once).
let resetOnEventRegistrations = () => {
  EnvioGlobal.value.activeRegistration = None
  EnvioGlobal.value.deprecatedEffectNames = None
  EnvioGlobal.value.effects = None
}

let effectsSlot = (effects: Map.t<string, Internal.effect>) => Some(
  effects->(Utils.magic: Map.t<string, Internal.effect> => Map.t<string, unknown>),
)

let getActiveRegistration = () =>
  EnvioGlobal.value.activeRegistration->(Utils.magic: option<unknown> => option<activeRegistration>)

// Might happen for tests when the handler file
// is imported by a non-envio process (eg mocha)
// and initialized before we started registration.
// So we track them here to register when the startRegistration is called.
// Theoretically we could keep preRegistration without an explicit start
// but I want it to be this way, so for the actual indexer run
// an error is thrown with the exact stack trace where the handler was registered.
let preRegistered =
  EnvioGlobal.value.preRegistered->(
    Utils.magic: array<unknown> => array<activeRegistration => unit>
  )

let withRegistration = (fn: activeRegistration => unit) => {
  switch getActiveRegistration() {
  | None => preRegistered->Array.push(fn)
  | Some(r) =>
    if r.finished {
      JsError.throwWithMessage(
        "The indexer finished initializing, so no more handlers can be registered. Make sure the handlers are registered on the top level of the file.",
      )
    } else {
      fn(r)
    }
  }
}

// Idempotent: handlers register once (import-cached), so the first call builds
// the registration and every later call reuses it. `config` must be the full
// chain set: registrations resolve for all its chains here, and
// `finishRegistration` later narrows to whatever config it's given.
let startRegistration = (~config: Config.t, ~logger) => {
  switch getActiveRegistration() {
  | Some(_) => ()
  | None =>
    let r = {
      config,
      logger,
      registrationsByChainId: Dict.make(),
      deprecatedEffectNames: [],
      effects: Map.make(),
      finished: false,
    }
    EnvioGlobal.value.activeRegistration = Some(r->(Utils.magic: activeRegistration => unknown))
    EnvioGlobal.value.deprecatedEffectNames = Some(r.deprecatedEffectNames)
    EnvioGlobal.value.effects = effectsSlot(r.effects)
    // Replay pre-registered callbacks in source (FIFO) order, then clear. For
    // multiple handlers on one event this replay order is the dispatch order, so
    // it must not reverse (which `Array.pop` would).
    let queued = preRegistered->Array.copy
    preRegistered->Array.splice(~start=0, ~remove=preRegistered->Array.length, ~insert=[])
    queued->Array.forEach(fn => fn(r))
  }
}

// A registration a caller owns, rather than the single implicit one
// `startRegistration` installs. Tests run several indexers in one process, each
// with its own config, and handlers must register against the config they were
// written for.
type registration = activeRegistration

let makeRegistration = (~config: Config.t, ~logger): registration => {
  config,
  logger,
  registrationsByChainId: Dict.make(),
  deprecatedEffectNames: [],
  effects: Map.make(),
  finished: false,
}

// The effects a registration's handler files created.
let effectsOf = (registration: registration) => registration.effects->Map.values->Array.fromIterator

// The effects of the registration `startRegistration` installed.
let activeEffects = () => getActiveRegistration()->Option.mapOr([], effectsOf)

// Makes `registration` the target of `indexer.onEvent` & co. for the duration
// of `fn`, restoring whatever was active before, so one caller's handlers
// never land in another's registration. Concurrent scopes would still clobber
// each other: the pointer they swap is process-global.
let useRegistration = async (registration: registration, fn) => {
  let previous = EnvioGlobal.value.activeRegistration
  let previousDeprecatedEffectNames = EnvioGlobal.value.deprecatedEffectNames
  let previousEffects = EnvioGlobal.value.effects
  EnvioGlobal.value.activeRegistration = Some(registration->(Utils.magic: registration => unknown))
  EnvioGlobal.value.deprecatedEffectNames = Some(registration.deprecatedEffectNames)
  EnvioGlobal.value.effects = effectsSlot(registration.effects)
  let restore = () => {
    EnvioGlobal.value.activeRegistration = previous
    EnvioGlobal.value.deprecatedEffectNames = previousDeprecatedEffectNames
    EnvioGlobal.value.effects = previousEffects
  }
  switch await fn() {
  | result =>
    restore()
    result
  | exception exn =>
    restore()
    throw(exn)
  }
}

let getChainRegistrations = (r: activeRegistration, ~chainId: ChainId.t): chainRegistrations => {
  let key = chainId->ChainId.toString
  switch r.registrationsByChainId->Utils.Dict.dangerouslyGetNonOption(key) {
  | Some(existing) => existing
  | None =>
    let fresh: chainRegistrations = {
      onEventRegistrations: [],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
      onRollbackHandlers: [],
    }
    r.registrationsByChainId->Dict.set(key, fresh)
    fresh
  }
}

let buildOnEventRegistrationWith = (
  ~config: Config.t,
  ~chainId: ChainId.t,
  ~eventConfig: Internal.eventConfig,
  ~isWildcard: bool,
  ~handler: option<Internal.handler>,
  ~contractRegister: option<Internal.contractRegister>,
  ~where: option<JSON.t>,
  ~fieldSelection: option<Internal.fieldSelection>,
  ~startBlock=?,
): Internal.onEventRegistration => {
  switch config.ecosystem.name {
  | Fuel =>
    (EventConfigBuilder.buildFuelOnEventRegistration(
      ~eventConfig=eventConfig->(Utils.magic: Internal.eventConfig => Internal.fuelEventConfig),
      ~isWildcard,
      ~handler,
      ~contractRegister,
      ~where,
      ~chainId,
      ~onEventBlockFilterSchema=config.ecosystem.onEventBlockFilterSchema,
      ~startBlock?,
    ) :> Internal.onEventRegistration)
  | Svm =>
    (EventConfigBuilder.buildSvmOnEventRegistration(
      ~eventConfig=eventConfig->(
        Utils.magic: Internal.eventConfig => Internal.svmInstructionEventConfig
      ),
      ~isWildcard,
      ~handler,
      ~contractRegister,
      ~where,
      ~fieldSelection?,
      ~startBlock?,
    ) :> Internal.onEventRegistration)
  | Evm =>
    (EventConfigBuilder.buildEvmOnEventRegistration(
      ~eventConfig=eventConfig->(Utils.magic: Internal.eventConfig => Internal.evmEventConfig),
      ~isWildcard,
      ~handler,
      ~contractRegister,
      ~where,
      ~chainId,
      ~onEventBlockFilterSchema=config.ecosystem.onEventBlockFilterSchema,
      ~fieldSelection?,
      ~startBlock?,
    ) :> Internal.onEventRegistration)
  }
}

let getResolvedWhere = (reg: Internal.onEventRegistration) =>
  (
    reg->(Utils.magic: Internal.onEventRegistration => Internal.evmOnEventRegistration)
  ).resolvedWhere

let isFuelSkippedByWhere = (reg: Internal.onEventRegistration) =>
  (
    reg->(Utils.magic: Internal.onEventRegistration => Internal.fuelOnEventRegistration)
  ).skippedByWhere

// Two chain registrations target the same fetched log when they share the
// event, the wildcard flag, and (on EVM and Fuel) the resolved `where`: a handler and
// a contractRegister that agree on all three can be merged into one
// registration (so one item per log runs both). `where` is compared on the
// resolved structure (each topic constraint, `Values` by hex arrays and
// `ContractAddresses` by contract name, plus `startBlock`); differing filters
// stay separate registrations.
let sameEventAndFilter = (
  a: Internal.onEventRegistration,
  b: Internal.onEventRegistration,
  ~config: Config.t,
) =>
  a.eventConfig.contractName === b.eventConfig.contractName &&
  a.eventConfig.name === b.eventConfig.name &&
  a.isWildcard === b.isWildcard &&
  switch config.ecosystem.name {
  | Evm => getResolvedWhere(a) == getResolvedWhere(b)
  | Fuel => a.startBlock == b.startBlock && isFuelSkippedByWhere(a) == isFuelSkippedByWhere(b)
  | Svm => true
  }

// The merged registration keeps `base`'s handler and slot, picks up the
// contractRegister from `other`, and carries the union of what both callbacks
// read. Relies on `onEventRegistration` having an optional field so the spread
// stays a runtime spread and keeps `other`'s ecosystem-only fields.
let mergeInto = (
  base: Internal.onEventRegistration,
  ~other: Internal.onEventRegistration,
): Internal.onEventRegistration => {
  ...base,
  contractRegister: other.contractRegister,
  fieldSelection: Internal.unionFieldSelection(base.fieldSelection, other.fieldSelection),
}

// Merge each contractRegister into a matching handler registration (either
// registration order; the merged registration takes the handler's slot so
// dispatch order follows handler registration order). Two handlers (or two
// contractRegisters) for one event never merge. Operates on the raw per-chain
// registrations stored at `onEvent` time; shared by `finishRegistration` and
// simulate so both see the same registrations.
let mergeRegistrations = (resolved: array<Internal.onEventRegistration>, ~config: Config.t): array<
  Internal.onEventRegistration,
> => {
  let merged: ref<array<Internal.onEventRegistration>> = ref([])
  resolved->Array.forEach((reg: Internal.onEventRegistration) => {
    if reg.handler->Option.isSome {
      // A handler absorbs a matching contractRegister-only registration,
      // dropping it and taking its own (handler) slot.
      switch merged.contents->Array.findIndex(m =>
        m.handler->Option.isNone &&
        m.contractRegister->Option.isSome &&
        sameEventAndFilter(m, reg, ~config)
      ) {
      | -1 => merged := merged.contents->Array.concat([reg])
      | i =>
        let target = merged.contents->Array.getUnsafe(i)
        merged :=
          merged.contents
          ->Array.filterWithIndex((_, j) => j !== i)
          ->Array.concat([reg->mergeInto(~other=target)])
      }
    } else {
      // A contractRegister merges into a matching handler registration,
      // keeping the handler's slot.
      switch merged.contents->Array.findIndex(m =>
        m.handler->Option.isSome &&
        m.contractRegister->Option.isNone &&
        sameEventAndFilter(m, reg, ~config)
      ) {
      | -1 => merged := merged.contents->Array.concat([reg])
      | i =>
        let target = merged.contents->Array.getUnsafe(i)
        let next = merged.contents->Array.copy
        next->Array.setUnsafe(i, target->mergeInto(~other=reg))
        merged := next
      }
    }
  })
  merged.contents
}

// A `where` that is `false` for this chain (on EVM, resolved to no topic
// filters) should never be fetched or dispatched here, so drop it.
let isDroppedByWhere = (~config: Config.t, reg: Internal.onEventRegistration) =>
  switch config.ecosystem.name {
  | Evm => (reg->getResolvedWhere).topicFilters->Utils.Array.isEmpty
  | Fuel => reg->isFuelSkippedByWhere
  | Svm => false
  }

// Names configured across every chain, used to explain a registration that
// matched nothing. Only built on the failure path.
let describeConfigured = (registration: activeRegistration, ~contractName) => {
  let contractNames = Utils.Set.make()
  let eventNames = Utils.Set.make()
  registration.config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig =>
    chainConfig.contracts->Array.forEach(contract => {
      contractNames->Utils.Set.add(contract.name)->ignore
      if contract.name === contractName {
        contract.events->Array.forEach(e => eventNames->Utils.Set.add(e.name)->ignore)
      }
    })
  )
  let sorted = set => set->Utils.Set.toArray->Array.toSorted(String.compare)
  (sorted(contractNames), sorted(eventNames))
}

// Resolve one `onEvent`/`contractRegister` call into a registration for every
// chain in the config (the full chain set) and store it in registration order.
// Building runs the user's `where` callback here (once per chain), so a broken
// filter throws at the call site. A chain that doesn't define the event is
// skipped.
let addOnEventRegistration = (
  registration: activeRegistration,
  ~contractName,
  ~eventName,
  ~handler: option<Internal.handler>,
  ~contractRegister: option<Internal.contractRegister>,
  ~eventOptions: option<Internal.eventOptions<JSON.t>>,
) => {
  let isWildcard = eventOptions->Option.flatMap(v => v.wildcard)->Option.getOr(false)
  let where = eventOptions->Option.flatMap(v => v.where)
  // The inline selection doesn't vary by chain: resolve it once here and share
  // the one value (and its sets) across every chain's registration.
  let fieldSelection = switch eventOptions->Option.flatMap(v => v.fields) {
  | None => None
  | Some(fields) =>
    switch registration.config.ecosystem.name {
    | Evm =>
      Some(
        EventConfigBuilder.resolveInlineFieldSelection(
          fields,
          ~contractName,
          ~eventName,
          ~enableRawEvents=registration.config.enableRawEvents,
        ),
      )
    | Svm =>
      Some(EventConfigBuilder.resolveSvmInlineFieldSelection(fields, ~contractName, ~eventName))
    | Fuel =>
      JsError.throwWithMessage(
        `The fields option of the "${eventName}" event registration on contract "${contractName}" is not supported on Fuel. Select the fields in your config instead.`,
      )
    }
  }
  let matched = ref(false)
  registration.config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig =>
    switch chainConfig.contracts->Array.find(c => c.name === contractName) {
    | None => ()
    | Some(contract) =>
      switch contract.events->Array.find(e => e.name === eventName) {
      | None => ()
      | Some(eventConfig) =>
        matched := true
        switch (registration.config.ecosystem.name, fieldSelection) {
        | (Svm, Some(fieldSelection)) if fieldSelection.instructionFields->Utils.Set.has("args") =>
          let svmEventConfig =
            eventConfig->(Utils.magic: Internal.eventConfig => Internal.svmInstructionEventConfig)
          // An empty layout is still a layout: it decodes to `{}` and filters
          // out the calls that carry a payload. Only an absent one has nothing
          // to decode.
          let declaresArgs = switch svmEventConfig.args {
          | JSON.Array(_) => true
          | _ => false
          }
          if !declaresArgs {
            JsError.throwWithMessage(
              `Invalid "args" field in the fields.instruction option of the "${eventName}" instruction on program "${contractName}". The instruction attaches no args layout in config.yaml, so there is nothing to decode. Remove "args" from the selection, or give the instruction an \`args\` layout (\`args: []\` if it takes none).`,
            )
          }
        | _ => ()
        }
        let reg = buildOnEventRegistrationWith(
          ~config=registration.config,
          ~chainId=chainConfig.id,
          ~eventConfig,
          ~isWildcard,
          ~handler,
          ~contractRegister,
          ~where,
          ~fieldSelection,
          ~startBlock=?contract.startBlock,
        )
        (registration->getChainRegistrations(~chainId=chainConfig.id)).onEventRegistrations
        ->Array.push(reg)
        ->ignore
      }
    }
  )

  // Nothing matched on any chain, so the callback could never be dispatched.
  // Reported at the registration call site, where the stack still points at the
  // offending `onEvent`/`contractRegister`.
  if !matched.contents {
    let (contractNames, eventNames) = registration->describeConfigured(~contractName)
    let listOr = (names, empty) =>
      names->Utils.Array.isEmpty ? empty : names->Utils.Array.quotedJoin
    let {contractNoun, eventNoun} = registration.config.ecosystem
    if eventNames->Utils.Array.isEmpty {
      JsError.throwWithMessage(
        `${contractNoun->Utils.String.capitalize} "${contractName}" is not configured on any chain, so its handler for "${eventName}" would never run. Add it to your config, or remove the registration. Configured ${contractNoun}s: ${listOr(
            contractNames,
            "none",
          )}.`,
      )
    } else {
      JsError.throwWithMessage(
        `${eventNoun->Utils.String.capitalize} "${eventName}" is not configured on ${contractNoun} "${contractName}", so its handler would never run. Add it to your config, or remove the registration. Configured ${eventNoun}s on "${contractName}": ${listOr(
            eventNames,
            "none",
          )}.`,
      )
    }
  }
}

let setHandler = (~contractName, ~eventName, handler, ~eventOptions) => {
  withRegistration(registration => {
    let newHandler = handler->(Utils.magic: Internal.genericHandler<'args> => Internal.handler)
    let eventOptions =
      eventOptions->Option.map(v =>
        v->(Utils.magic: Internal.eventOptions<'where> => Internal.eventOptions<JSON.t>)
      )
    registration->addOnEventRegistration(
      ~contractName,
      ~eventName,
      ~handler=Some(newHandler),
      ~contractRegister=None,
      ~eventOptions,
    )
  })
}

let setContractRegister = (~contractName, ~eventName, contractRegister, ~eventOptions) => {
  withRegistration(registration => {
    let newContractRegister =
      contractRegister->(
        Utils.magic: Internal.genericContractRegister<
          Internal.genericContractRegisterArgs<'event, 'context>,
        > => Internal.contractRegister
      )
    let eventOptions =
      eventOptions->Option.map(v =>
        v->(Utils.magic: Internal.eventOptions<'where> => Internal.eventOptions<JSON.t>)
      )
    registration->addOnEventRegistration(
      ~contractName,
      ~eventName,
      ~handler=None,
      ~contractRegister=Some(newContractRegister),
      ~eventOptions,
    )
  })
}

// Raw onEvent registrations stored for a chain (empty if the chain has none).
let storedOnEventRegistrations = (r: activeRegistration, ~chainId: ChainId.t): array<
  Internal.onEventRegistration,
> =>
  switch r.registrationsByChainId->Utils.Dict.dangerouslyGetNonOption(chainId->ChainId.toString) {
  | Some(chainRegs) => chainRegs.onEventRegistrations
  | None => []
  }

// True when any registration for the event is a wildcard. Used by simulate to
// decide whether a src address needs deriving.
let isWildcard = (~contractName, ~eventName) =>
  switch getActiveRegistration() {
  | Some(r) =>
    r.registrationsByChainId
    ->Dict.valuesToArray
    ->Array.some(chainRegs =>
      chainRegs.onEventRegistrations->Array.some(reg =>
        reg.eventConfig.contractName === contractName &&
        reg.eventConfig.name === eventName &&
        reg.isWildcard
      )
    )
  | None => false
  }

// Every registration for one event on a chain, so simulate fans a simulated
// event out to each the way real matching does.
let getSimulateOnEventRegistrations = (
  ~config: Config.t,
  ~chainId: ChainId.t,
  ~eventConfig: Internal.eventConfig,
): array<Internal.onEventRegistration> => {
  let stored = switch getActiveRegistration() {
  | Some(r) => r->storedOnEventRegistrations(~chainId)
  | None => []
  }
  mergeRegistrations(stored, ~config)->Array.filter(reg =>
    reg.eventConfig.contractName === eventConfig.contractName &&
      reg.eventConfig.name === eventConfig.name
  )
}

// Without a `where` naming its topic0 values, an anonymous event has no logs
// to select, so it can't get a bare raw-events registration.
let isAnonymousEvent = (~config: Config.t, eventConfig: Internal.eventConfig) =>
  config.ecosystem.name === Evm &&
    (
      eventConfig->(Utils.magic: Internal.eventConfig => Internal.evmEventConfig)
    ).sighash->Option.isNone

let finishRegistration = (~config: Config.t): registrationsByChainId => {
  switch getActiveRegistration() {
  | Some(r) => {
      r.finished = true
      let notRegisteredEventsByContract: dict<Utils.Set.t<string>> = Dict.make()
      let registrationsByChainId: registrationsByChainId = Dict.make()
      config.chainMap
      ->ChainMap.values
      ->Array.forEach(chainConfig => {
        let chainId = chainConfig.id
        let key = chainId->ChainId.toString

        let builtRegs = mergeRegistrations(r->storedOnEventRegistrations(~chainId), ~config)
        let registeredKeys = Utils.Set.make()
        builtRegs->Array.forEach(reg =>
          registeredKeys
          ->Utils.Set.add(
            getKey(~contractName=reg.eventConfig.contractName, ~eventName=reg.eventConfig.name),
          )
          ->ignore
        )

        // Events with no handler/contractRegister aren't fetched or dispatched
        // unless raw events are enabled, in which case a bare registration is
        // added to fetch them. Otherwise they're reported once below. Keyed on
        // the resolved registrations (before the where-empty drop) so a
        // `where: false` event still counts as registered: its handler opted
        // out of this chain, so it gets no raw-event registration either.
        let rawEventRegs = []
        chainConfig.contracts->Array.forEach(contract => {
          contract.events->Array.forEach(
            eventConfig => {
              if (
                !(
                  registeredKeys->Utils.Set.has(
                    getKey(~contractName=contract.name, ~eventName=eventConfig.name),
                  )
                )
              ) {
                if config.enableRawEvents && !isAnonymousEvent(~config, eventConfig) {
                  rawEventRegs
                  ->Array.push(
                    buildOnEventRegistrationWith(
                      ~config,
                      ~chainId,
                      ~eventConfig,
                      ~isWildcard=false,
                      ~handler=None,
                      ~contractRegister=None,
                      ~where=None,
                      ~fieldSelection=None,
                      ~startBlock=?contract.startBlock,
                    ),
                  )
                  ->ignore
                } else {
                  let eventNames = switch notRegisteredEventsByContract->Utils.Dict.dangerouslyGetNonOption(
                    contract.name,
                  ) {
                  | Some(set) => set
                  | None => {
                      let set = Utils.Set.make()
                      notRegisteredEventsByContract->Dict.set(contract.name, set)
                      set
                    }
                  }
                  eventNames->Utils.Set.add(eventConfig.name)->ignore
                }
              }
            },
          )
        })

        // Drop registrations whose `where` opts out of this chain, then assign
        // each survivor its chain-scoped index by position.
        let onEventRegistrations: array<Internal.onEventRegistration> = []
        builtRegs
        ->Array.concat(rawEventRegs)
        ->Array.forEach(reg => {
          if !isDroppedByWhere(~config, reg) {
            onEventRegistrations
            ->Array.push({...reg, index: onEventRegistrations->Array.length})
            ->ignore
          }
        })

        // Copies, so a consumer appending to the output (e.g. simulate source
        // registration) never mutates the persistent store.
        let stored = r.registrationsByChainId->Utils.Dict.dangerouslyGetNonOption(key)
        registrationsByChainId->Dict.set(
          key,
          {
            onEventRegistrations,
            onBlockRegistrations: stored->Option.mapOr([], chainRegs =>
              chainRegs.onBlockRegistrations->Array.copy
            ),
            onTransactionRegistrations: stored->Option.mapOr([], chainRegs =>
              chainRegs.onTransactionRegistrations->Array.copy
            ),
            onRollbackHandlers: stored->Option.mapOr([], chainRegs =>
              chainRegs.onRollbackHandlers->Array.copy
            ),
          },
        )
      })

      // Reported once for the whole indexer (a shared contract on multiple
      // chains would otherwise repeat the same message per chain).
      let notRegisteredEntries = notRegisteredEventsByContract->Dict.toArray
      if notRegisteredEntries->Utils.Array.notEmpty {
        let groups =
          notRegisteredEntries
          ->Array.map(((contractName, eventNames)) =>
            `${contractName} (${eventNames->Utils.Set.toArray->Array.joinUnsafe(", ")})`
          )
          ->Array.joinUnsafe(", ")
        r.logger->Logger.info(`Events without a handler, skipped for indexing: ${groups}`)
      }

      if r.deprecatedEffectNames->Utils.Array.notEmpty {
        let names = r.deprecatedEffectNames->Array.map(name => `"${name}"`)->Array.joinUnsafe(", ")
        r.logger->Logger.warn(
          `Deprecated: these effects call createEffect without "mode": ${names}. To migrate each: (1) add mode: "readWithSpeculativeInput", "crossChain", "timeout" and "retry"; (2) a throw is then retried without end and blocks indexing, so catch a failure that will not pass and return it through "output" (null, or a tagged union), with context.cache = false unless it should be stored; (3) remove try/catch around context.effect in handlers and branch on the returned value.`,
        )
      }

      registrationsByChainId
    }
  | None =>
    JsError.throwWithMessage(
      "The indexer has not started registering handlers, so can't finish it.",
    )
  }
}

// Early guard called from `indexer.onEvent` / `.contractRegister` / `.onBlock` /
// `.onSlot` so the user sees a method-specific error at the call site, instead
// of hitting the generic `withRegistration` throw deep inside `setHandler` etc.
let throwIfFinishedRegistration = (~methodName) => {
  switch getActiveRegistration() {
  | Some({finished: true}) =>
    JsError.throwWithMessage(
      `Cannot call \`indexer.${methodName}\` after the indexer has started. Make sure all handlers are registered at the top level of your handler module.`,
    )
  | _ => ()
  }
}

// Shape of the user-returned `{_gte?, _lte?, _every?}` filter chunk after
// the ecosystem-specific wrapper is stripped. Shared across all ecosystems:
// the outer `block.number` / `block.height` / `slot` unwrap lives on each
// ecosystem's `onBlockFilterSchema`, and the inner range fields are the
// same everywhere.
type blockRange = {
  _gte: option<int>,
  _lte: option<int>,
  _every: int,
}

// `S.strict` rejects unknown fields so typos like `_gt` / `_evry` surface
// with a readable schema error pointing at the offending key, instead of
// silently registering a broken filter. `_every` defaults to 1 inside the
// schema so the caller always sees a plain `int`, and `intMin(1)` rejects
// zero/negative strides: `(blockNumber - startBlock) % 0` would crash and
// any negative stride would never match.
let blockRangeSchema: S.t<blockRange> = S.object(s => {
  _gte: s.field("_gte", S.option(S.int)),
  _lte: s.field("_lte", S.option(S.int)),
  _every: s.field("_every", S.option(S.int->S.intMin(1))->S.Option.getOr(1)),
})->S.strict

let defaultBlockRange: blockRange = {_gte: None, _lte: None, _every: 1}

// Two-stage parse: first the ecosystem-specific outer schema unwraps the
// wrapper (`block.number` / `block.height` / `slot`) and surfaces the
// inner chunk as raw `unknown`; then the shared `blockRangeSchema`
// validates the `{_gte?, _lte?, _every?}` fields. Keeping the inner
// validation in one place means typos and shape mismatches surface with
// the same user-friendly error regardless of ecosystem.
let extractRange = (filter: unknown, ~name, ~ecosystem: Ecosystem.t): blockRange =>
  try {
    switch filter->S.parseOrThrow(ecosystem.onBlockFilterSchema) {
    | None => defaultBlockRange
    | Some(inner) => inner->S.parseOrThrow(blockRangeSchema)
    }
  } catch {
  | S.Raised(exn) =>
    JsError.throwWithMessage(
      `\`indexer.${ecosystem.onBlockMethodName}("${name}")\` \`where\` returned an invalid filter: ${exn
        ->Utils.prettifyExn
        ->(Utils.magic: exn => string)}`,
    )
  }

// The argument of the `indexer.onBlock` / `onSlot` `where` callback.
type onBlockWhereArgs = {chain: unknown}

let isPlainObject = (value: unknown) =>
  typeof(value) === #object && value !== %raw(`null`) && !Array.isArray(value)

// `where` is evaluated once per configured chain at registration time.
// Decoded ranges/stride feed directly into the per-chain registration store
// so the fetcher's `(blockNumber - handlerStartBlock) % interval === 0`
// math in the Rust fetch state stays untouched. Deferred via `withRegistration` so
// the per-chain loop sees the registration's config, which may be a narrowed
// version of the generated one (TestIndexer runs with a per-test chain
// subset). `where` arrives unvalidated (`unknown`) straight from the user's
// options object.
let registerOnBlock = (
  ~name: string,
  ~where: unknown,
  ~fields: unknown,
  ~handler: Internal.onBlockArgs => promise<unit>,
  ~getChainsObject: Config.t => dict<unknown>,
) => {
  withRegistration(registration => {
    let config = registration.config
    let ecosystem = config.ecosystem
    let blockFieldMask = EventConfigBuilder.resolveOnBlockFieldMask(fields, ~name, ~ecosystem)
    let chainsDict = getChainsObject(config)
    let logger = registration.logger->Logger.withFields({"onBlock": name})

    // `where` must be a function (unlike onEvent, which also accepts a static
    // value). A static value would have to be evaluated against every chain
    // independently, which has no useful semantic for block handlers.
    // Normalize undefined/null to None up front so the per-chain loop below
    // can't accidentally call `null` as a predicate.
    let where = switch where {
    | w if w === %raw(`undefined`) || w === %raw(`null`) => None
    | w if typeof(w) === #function => Some(w->(Utils.magic: unknown => onBlockWhereArgs => unknown))
    | w =>
      JsError.throwWithMessage(
        `\`indexer.${ecosystem.onBlockMethodName}("${name}")\` expected \`where\` to be a function or omitted, but got ${(typeof(
            w,
          ) :> string)}.`,
      )
    }

    let matchedAny = ref(false)

    config.chainMap
    ->ChainMap.values
    ->Array.forEach(chainConfig => {
      let chainId = chainConfig.id
      let chainObj = chainsDict->Dict.getUnsafe(chainId->ChainId.toString)

      // Predicate returns `true` → match with no filter; `false` → skip;
      // any plain object → structured filter. `undefined`/`null` returns
      // are rejected: the TS type excludes `void`, so a missing return is
      // a user bug we surface early rather than silently match-all.
      let result = switch where {
      | None => %raw(`true`)
      | Some(predicate) => predicate({chain: chainObj})
      }

      let (shouldRegister, range) = if result === %raw(`true`) {
        (true, defaultBlockRange)
      } else if result === %raw(`false`) {
        (false, defaultBlockRange)
      } else if isPlainObject(result) {
        (true, extractRange(result, ~name, ~ecosystem))
      } else {
        // Reject numbers, strings, functions, arrays, undefined, null:
        // anything that isn't bool or a plain object would silently
        // misregister.
        JsError.throwWithMessage(
          `\`indexer.${ecosystem.onBlockMethodName}("${name}")\` \`where\` predicate returned an invalid value of type ${(typeof(
              result,
            ) :> string)}. Expected boolean or a filter object.`,
        )
      }

      if shouldRegister {
        matchedAny := true
        // Off the same object the predicate above was handed, not off
        // `chainConfig`: that one still says whatever config.yaml said, and for
        // `start_block: latest` the resolved head only lives in persisted state.
        let chainStartBlock = (
          chainObj->(Utils.magic: unknown => {"startBlock": int})
        )["startBlock"]
        if range._gte->Option.getOr(chainStartBlock) < chainStartBlock {
          JsError.throwWithMessage(
            `The start block for onBlock handler "${name}" is less than the chain start block (${chainStartBlock->Int.toString}). This is not supported yet.`,
          )
        }
        switch chainConfig.endBlock {
        | Some(chainEndBlock) =>
          if range._lte->Option.getOr(chainEndBlock) > chainEndBlock {
            JsError.throwWithMessage(
              `The end block for onBlock handler "${name}" is greater than the chain end block (${chainEndBlock->Int.toString}). This is not supported yet.`,
            )
          }
        | None => ()
        }
        let chainRegs = registration->getChainRegistrations(~chainId)
        chainRegs.onBlockRegistrations
        ->Array.push(
          (
            {
              index: chainRegs.onBlockRegistrations->Array.length,
              name,
              startBlock: range._gte,
              endBlock: range._lte,
              interval: range._every,
              chainId,
              handler,
              blockFieldMask,
            }: Internal.onBlockRegistration
          ),
        )
        ->ignore
      }
    })

    // Catches misconfigured `where` predicates that return `false` for every
    // configured chain: the handler would otherwise never fire with no hint.
    // Includes the ecosystem-specific method name so SVM users see "onSlot"
    // and don't get confused looking for a "Block handler" they never wrote.
    if !matchedAny.contents {
      logger->Logger.warn(
        `\`indexer.${ecosystem.onBlockMethodName}\` matched 0 chains. Check the \`where\` predicate.`,
      )
    }
  })
}

// Runs for every chain a rollback moves.
let registerOnRollback = (handler: Internal.onRollbackHandler) =>
  withRegistration(registration =>
    registration.config.chainMap
    ->ChainMap.values
    ->Array.forEach(chainConfig =>
      (registration->getChainRegistrations(~chainId=chainConfig.id)).onRollbackHandlers
      ->Array.push(handler)
      ->ignore
    )
  )

let addressPattern = RegExp.fromString(`^0x[0-9a-fA-F]{40}$`)

// A filter naming no `status` runs on succeeded transactions only, as a
// reverted transaction emits no events either.
let succeeded = Some(1)

// The `chain` a transaction `where` is handed: the chain object, with every
// contract's `addresses` refusing to be read. A filter is evaluated once at
// registration, so addresses registered later would never reach it.
let makeOnTransactionChainArg = (chainObj: unknown, ~chainConfig: Config.chain, ~name) => {
  let chainArg =
    Utils.Object.createNullObject()
    ->Object.assign(chainObj->(Utils.magic: unknown => {..}))
    ->(Utils.magic: {..} => dict<unknown>)
  chainConfig.contracts->Array.forEach(contract => {
    let contractArg = Utils.Object.createNullObject()
    contractArg
    ->Utils.Object.definePropertyWithValue("name", {enumerable: true, value: contract.name})
    ->Utils.Object.definePropertyWithValue("abi", {enumerable: true, value: contract.abi})
    ->Utils.Object.defineProperty(
      "addresses",
      {
        enumerable: true,
        get: () =>
          JsError.throwWithMessage(
            `\`indexer.onTransaction("${name}")\` filters on static values, so \`chain.${contract.name}.addresses\` can't be used: contracts registered while indexing would never reach the filter. List the addresses instead.`,
          ),
      },
    )
    ->ignore
    chainArg->Dict.set(contract.name, contractArg->(Utils.magic: {..} => unknown))
  })
  chainArg
}

let parseTransactionFilterOrThrow = (
  result: unknown,
  ~name,
  ~chainId: ChainId.t,
): Internal.transactionFilter => {
  let fail = message =>
    JsError.throwWithMessage(
      `\`indexer.onTransaction("${name}")\` \`where\` returned an invalid filter for chain ${chainId->ChainId.toString}: ${message}`,
    )
  let shape = "Expected `true`, `false` or { transaction: { from?, to?, status? } }."
  let outer = result->(Utils.magic: unknown => dict<unknown>)
  if outer->Dict.keysToArray != ["transaction"] {
    fail(shape)
  }
  let inner = outer->Dict.getUnsafe("transaction")
  if !isPlainObject(inner) {
    fail(shape)
  }
  let inner = inner->(Utils.magic: unknown => dict<unknown>)
  inner
  ->Dict.keysToArray
  ->Array.forEach(key =>
    if !(["from", "to", "status"]->Array.includes(key)) {
      fail(`Unknown field \`${key}\`. ${shape}`)
    }
  )
  let given = key => inner->Dict.get(key)->Option.filter(value => value !== %raw(`undefined`))
  let addresses = key =>
    switch given(key) {
    | None => None
    | Some(value) =>
      if !Array.isArray(value) {
        fail(`\`${key}\` must be an array of 20-byte hex addresses.`)
      }
      let values = value->(Utils.magic: unknown => array<unknown>)
      if values->Utils.Array.isEmpty {
        fail(`\`${key}\` lists no value, so it would match no transaction.`)
      }
      Some(
        values->Array.map(value =>
          switch value->(Utils.magic: unknown => JSON.t) {
          | JSON.String(text) if addressPattern->RegExp.test(text) => text
          | _ =>
            fail(
              `\`${key}\` value ${value
                ->JSON.stringifyAny
                ->Option.getOr("undefined")} is not a 20-byte hex address.`,
            )
          }
        ),
      )
    }
  let status = switch given("status") {
  | None => succeeded
  | Some(value) =>
    if !Array.isArray(value) {
      fail("`status` must be an array of 0 (reverted) and 1 (succeeded).")
    }
    let outcomes = value->(Utils.magic: unknown => array<unknown>)
    if outcomes->Utils.Array.isEmpty {
      fail("`status` lists no value, so it would match no transaction.")
    }
    outcomes->Array.forEach(outcome =>
      if outcome !== %raw(`0`) && outcome !== %raw(`1`) {
        fail(
          `\`status\` value ${outcome
            ->JSON.stringifyAny
            ->Option.getOr("undefined")} is not 0 (reverted) or 1 (succeeded).`,
        )
      }
    )
    switch (outcomes->Array.includes(%raw(`0`)), outcomes->Array.includes(%raw(`1`))) {
    | (true, true) => None
    | (true, false) => Some(0)
    | _ => succeeded
    }
  }
  {
    from: ?addresses("from"),
    to: ?addresses("to"),
    ?status,
  }
}

// `where` is evaluated once per configured chain at registration time, like a
// block handler's.
let registerOnTransaction = (
  ~name: string,
  ~where: unknown,
  ~fields: unknown,
  ~handler: Internal.onTransactionArgs => promise<unit>,
  ~getChainsObject: Config.t => dict<unknown>,
) => {
  if typeof(name) !== #string || name === "" {
    JsError.throwWithMessage(
      `\`indexer.onTransaction\` expected \`name\` to be a non-empty string, but got ${(typeof(
          name,
        ) :> string)}.`,
    )
  }
  if typeof(handler) !== #function {
    JsError.throwWithMessage(
      `\`indexer.onTransaction("${name}")\` expected a handler function as the second argument, but got ${(typeof(
          handler,
        ) :> string)}.`,
    )
  }
  withRegistration(registration => {
    let config = registration.config
    if config.ecosystem.name !== Evm {
      JsError.throwWithMessage(
        `\`indexer.onTransaction\` is supported on EVM chains only, and this indexer indexes ${(config.ecosystem.name :> string)}.`,
      )
    }
    if typeof(where) !== #function {
      JsError.throwWithMessage(
        `\`indexer.onTransaction("${name}")\` expected \`where\` to be a function returning the filter for a chain, but got ${(typeof(
            where,
          ) :> string)}.`,
      )
    }
    let where = where->(Utils.magic: unknown => onBlockWhereArgs => unknown)
    let (transactionFieldMask, blockFieldMask) = EventConfigBuilder.resolveOnTransactionFieldMasks(
      fields,
      ~name,
    )
    let chainsDict = getChainsObject(config)
    let logger = registration.logger->Logger.withFields({"onTransaction": name})
    let matchedAny = ref(false)

    config.chainMap
    ->ChainMap.values
    ->Array.forEach(chainConfig => {
      let chainId = chainConfig.id
      let chain =
        chainsDict
        ->Dict.getUnsafe(chainId->ChainId.toString)
        ->makeOnTransactionChainArg(~chainConfig, ~name)
      let result = where({chain: chain->(Utils.magic: dict<unknown> => unknown)})
      let filter = if result === %raw(`true`) {
        Some(({status: ?succeeded}: Internal.transactionFilter))
      } else if result === %raw(`false`) {
        None
      } else if isPlainObject(result) {
        Some(result->parseTransactionFilterOrThrow(~name, ~chainId))
      } else {
        JsError.throwWithMessage(
          `\`indexer.onTransaction("${name}")\` \`where\` returned an invalid value of type ${(typeof(
              result,
            ) :> string)}. Expected \`true\`, \`false\` or a filter object.`,
        )
      }
      switch filter {
      | None => ()
      | Some(filter) =>
        matchedAny := true
        let chainRegs = registration->getChainRegistrations(~chainId)
        chainRegs.onTransactionRegistrations
        ->Array.push({
          index: chainRegs.onTransactionRegistrations->Array.length,
          name,
          chainId,
          filter,
          transactionFieldMask,
          blockFieldMask,
          handler,
        })
        ->ignore
      }
    })

    if !matchedAny.contents {
      logger->Logger.warn(
        `\`indexer.onTransaction("${name}")\` matched 0 chains. Check the \`where\` predicate.`,
      )
    }
  })
}
