// Records each `indexer.onEvent`, `contractRegister`, `onBlock` and
// `onTransaction` call as data for Rust (`cli/src/indexer/registration.rs`),
// once it has run the call's `where` for every chain, and keeps the call's
// callback by the slot Rust gives it. Rust validates the calls and compiles
// them into each chain's registrations; JavaScript only runs user code.

// One chain's registrations, as items dispatch them.
type chainRegistrations = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
}

// What `finishRegistration` returns: the compiled registrations Rust indexes
// by, and the same registrations by chain with their callbacks. Simulate adds
// to both, in step.
type registrations = {
  compiled: Core.compiledRegistrations,
  byChainId: dict<chainRegistrations>,
}

// The one registration, made once and reused. Handlers register into it at
// call time, for every chain in `config`, the full chain set, and it persists
// in `EnvioGlobal` across the many `finishRegistration` calls a single isolate
// makes (handler modules are import-cached and register only once).
type activeRegistration = {
  config: Config.t,
  // What registering itself has to say, e.g. an `onBlock` matching no chain.
  logger: Logger.t,
  registry: Core.registry,
  // By slot: the handler, contractRegister, block or transaction handler of
  // each call.
  callbacks: array<unknown>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
  // Every effect the handler files created, by name. Those without `mode` are
  // named in one warning.
  effects: Map.t<string, Internal.effect>,
  mutable finished: bool,
  // While envio's loader imports the handler files.
  mutable loading: bool,
}

// Test-only: reset to fresh-import state so a new registration cycle starts
// empty (production starts each isolate empty and registers once).
let resetOnEventRegistrations = () => {
  EnvioGlobal.value.activeRegistration = None
  EnvioGlobal.value.effects = None
}

let effectsSlot = (effects: Map.t<string, Internal.effect>) => Some(
  effects->(Utils.magic: Map.t<string, Internal.effect> => Map.t<string, unknown>),
)

let getActiveRegistration = () =>
  EnvioGlobal.value.activeRegistration->(Utils.magic: option<unknown> => option<activeRegistration>)

// Handler files a non-envio process (eg mocha) imports before registration
// starts register here, and replay once it does. An indexer run starts
// registration first, so a stray registration throws with its own stack.
let preRegistered =
  EnvioGlobal.value.preRegistered->(
    Utils.magic: array<unknown> => array<activeRegistration => unit>
  )

// The user code that made a registration call, innermost first: its stack
// frames, for an error to name, and their files, for Rust to compare.
type callSite = {frames: array<string>, files: array<string>}

let captureCallSite = (): callSite => {
  let located =
    UserStack.current()
    ->UserStack.frames
    ->Array.filterMap(frame => frame->UserStack.location->Option.map(location => (frame, location)))
  {
    frames: located->Array.map(((frame, _)) => frame),
    files: located->Array.map(((_, (file, _))) => NodeJs.Path.relative(NodeJs.Process.cwd(), file)),
  }
}

// An error the registration raised, in Rust or here, gets the user's frames as
// its stack, which name the line of the call and nothing else. An error user
// code threw from a `where` callback keeps its own.
let pointAtCallSite = (error, callSite) =>
  if error->UserStack.isRaisedByEnvio && callSite.frames->Utils.Array.notEmpty {
    let name = error->JsExn.name->Option.getOr("Error")
    let message = error->JsExn.message->Option.getOr("")
    error->UserStack.setStack(`${name}: ${message}\n${callSite.frames->Array.join("\n")}`)
  }

let withRegistration = (fn: (activeRegistration, ~callSite: Core.callSite) => unit) => {
  let callSite = captureCallSite()
  let run = (r: activeRegistration, ~loadedByEnvio) =>
    try {
      if r.finished {
        JsError.throwWithMessage(
          "The indexer finished initializing, so no more handlers can be registered. Make sure the handlers are registered on the top level of the file.",
        )
      }
      fn(r, ~callSite={files: callSite.files, loadedByEnvio})
    } catch {
    | JsExn(error) =>
      error->pointAtCallSite(callSite)
      JsExn.throw(error)
    }
  switch getActiveRegistration() {
  // A call queued before registration starts came from a module something
  // else imported: envio's loader imports the handler files after.
  | None => preRegistered->Array.push(r => run(r, ~loadedByEnvio=false))
  | Some(r) => run(r, ~loadedByEnvio=r.loading)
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
  registry: Core.makeRegistry(config.native),
  callbacks: [],
  onRollbackHandlers: [],
  effects: Map.make(),
  finished: false,
  loading: false,
}

// Idempotent: handlers register once (import-cached), so the first call makes
// the registration and every later call reuses it. `config` must be the full
// chain set: calls resolve for all its chains here, and `finishRegistration`
// later narrows to whatever config it's given.
let startRegistration = (~config: Config.t, ~logger) => {
  switch getActiveRegistration() {
  | Some(_) => ()
  | None =>
    let r = makeRegistration(~config, ~logger)
    EnvioGlobal.value.activeRegistration = Some(r->(Utils.magic: activeRegistration => unknown))
    EnvioGlobal.value.effects = effectsSlot(r.effects)
    // Replayed in source order: for several handlers of one event this order
    // is the dispatch order.
    let queued = preRegistered->Array.copy
    preRegistered->Array.splice(~start=0, ~remove=preRegistered->Array.length, ~insert=[])
    queued->Array.forEach(fn => fn(r))
  }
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
  let previousEffects = EnvioGlobal.value.effects
  EnvioGlobal.value.activeRegistration = Some(registration->(Utils.magic: registration => unknown))
  EnvioGlobal.value.effects = effectsSlot(registration.effects)
  let restore = () => {
    EnvioGlobal.value.activeRegistration = previous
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

// Keeps the callback of a call Rust kept. Whether it did: a call a test's copy
// of its file already made is left out, so the handler runs once.
let keepCallback = (r: activeRegistration, ~slot: Nullable.t<int>, callback: 'callback) =>
  switch slot->Nullable.toOption {
  | Some(slot) =>
    r.callbacks->Array.setUnsafe(slot, callback->(Utils.magic: 'callback => unknown))
    true
  | None => false
  }

let callbackOf = (r: activeRegistration, slot): 'callback =>
  r.callbacks->Array.getUnsafe(slot)->(Utils.magic: unknown => 'callback)

let isPlainObject = (value: unknown) =>
  typeof(value) === #object && value !== %raw(`null`) && !Array.isArray(value)

// --- onEvent, onInstruction and contractRegister ---

// `{_gte?}`, strict: `_lte` and `_every` are `onBlock` concepts.
type eventBlockRange = {_gte: option<int>}
let eventBlockRangeSchema: S.t<eventBlockRange> = S.object(s => {
  _gte: s.field("_gte", S.option(S.int)),
})->S.strict

// The `_gte` of an EVM or Fuel `where`'s `block` filter.
let extractStartBlock = (
  where: unknown,
  ~onEventBlockFilterSchema: S.t<option<unknown>>,
  ~contractName: string,
): option<int> =>
  try {
    switch where->S.parseOrThrow(onEventBlockFilterSchema) {
    | None => None
    | Some(inner) => (inner->S.parseOrThrow(eventBlockRangeSchema))._gte
    }
  } catch {
  | S.Raised(exn) =>
    JsError.throwWithMessage(
      `Invalid where configuration for ${contractName}. \`block\` filter is invalid: ${exn
        ->Utils.prettifyExn
        ->(
          Utils.magic: exn => string
        )}. Only \`_gte\` is supported on event filters. Use \`indexer.onBlock\` for \`_lte\` or \`_every\`.`,
    )
  }

// `{slot: {_gte?}}`, strict at both levels.
type svmBlockFilter = {slot?: eventBlockRange}
let svmBlockFilterSchema: S.t<svmBlockFilter> = S.object(s => {
  slot: ?s.field("slot", S.option(eventBlockRangeSchema)),
})->S.strict

// The `_gte` of an `onInstruction` `where`'s `block` filter.
let extractSvmStartBlock = (where: unknown, ~contractName, ~eventName): option<int> =>
  switch where->(Utils.magic: unknown => dict<unknown>)->Dict.get("block") {
  | None => None
  | Some(block) =>
    let filter = try block->S.parseOrThrow(svmBlockFilterSchema) catch {
    | S.Raised(exn) =>
      JsError.throwWithMessage(
        `Invalid where configuration for the "${eventName}" instruction on program "${contractName}". The "block" filter is invalid: ${exn
          ->Utils.prettifyExn
          ->(
            Utils.magic: exn => string
          )}. Only \`_gte\` is supported on instruction filters. Use \`indexer.onSlot\` for \`_lte\` or \`_every\`.`,
      )
    }
    switch filter.slot {
    | Some({_gte}) => _gte
    | None => None
    }
  }

// What `chain.<Contract>.addresses` returns: a Proxy whose traps throw on any
// access, so the only non-throwing use is passing it straight through as a
// param filter value, where `whereDataWithAddresses` finds it by identity.
let makeAddressesProbe: (~contractName: string) => unknown = %raw(`function (contractName) {
  var trap = function () {
    throw new Error(
      'Invalid where configuration for "' + contractName +
      '": chain.' + contractName + '.addresses must be passed directly as an indexed-param ' +
      'filter value (e.g. { params: { to: chain.' + contractName + '.addresses } }). ' +
      'It cannot be spread, mapped, indexed, or otherwise transformed.'
    );
  };
  return new Proxy([], {get: trap});
}`)

// A `where` or `fields` value as data: `probe` becomes `marker`, an absent
// key is left out and a function becomes null.
let toWhereData: (unknown, unknown, unknown) => unknown = %raw(`
  function record(value, probe, marker) {
    if (probe !== undefined && value === probe) return marker;
    if (typeof value === "function" || value === undefined) return null;
    if (Array.isArray(value)) return value.map(function (item) { return record(item, probe, marker); });
    if (value !== null && typeof value === "object") {
      var out = Object.create(null);
      Object.keys(value).forEach(function (key) {
        if (value[key] !== undefined) out[key] = record(value[key], probe, marker);
      });
      return out;
    }
    return value;
  }
`)

let plainData = value => toWhereData(value, %raw(`undefined`), %raw(`undefined`))

// The addresses probe becomes `{"$addressesOf": "<Contract>"}`.
let whereDataWithAddresses = (value, ~probe, ~contractName) =>
  toWhereData(value, probe, {"$addressesOf": contractName}->(Utils.magic: {..} => unknown))

// Runs an EVM or Fuel `where` for one chain. A callback is handed the chain
// with `chain.<Contract>.addresses`; a static value applies to every chain.
let evaluateWhere = (
  where: unknown,
  ~config: Config.t,
  ~contractName,
  ~chainId,
): Core.chainWhere => {
  let probe = makeAddressesProbe(~contractName)
  let readsAddresses = ref(false)
  let value = if typeof(where) === #function {
    let contractObj = Utils.Object.createNullObject()
    contractObj
    ->Utils.Object.defineProperty(
      "addresses",
      {
        enumerable: true,
        get: () => {
          readsAddresses := true
          probe
        },
      },
    )
    ->ignore
    let chain = Dict.make()
    chain->Dict.set("id", chainId->(Utils.magic: ChainId.t => unknown))
    chain->Dict.set(contractName, contractObj->(Utils.magic: {..} => unknown))
    UserStack.runUserCode(() =>
      (where->(Utils.magic: unknown => Internal.onEventWhereArgs<dict<unknown>> => unknown))({
        chain: chain,
      })
    )
  } else {
    where
  }
  {
    chainId,
    value: value->whereDataWithAddresses(~probe, ~contractName),
    startBlock: ?(
      isPlainObject(value)
        ? value->extractStartBlock(
            ~onEventBlockFilterSchema=config.ecosystem.onEventBlockFilterSchema,
            ~contractName,
          )
        : None
    ),
    readsAddresses: readsAddresses.contents,
  }
}

// An `onInstruction` `where` is a static value.
let svmChainWhere = (where: unknown, ~contractName, ~eventName, ~chainId): Core.chainWhere => {
  chainId,
  value: where->plainData,
  startBlock: ?(
    isPlainObject(where) ? where->extractSvmStartBlock(~contractName, ~eventName) : None
  ),
  readsAddresses: false,
}

let declaresEvent = (chainConfig: Config.chain, ~contractName, ~eventName) =>
  switch chainConfig.contracts->Array.find(contract => contract.name === contractName) {
  | Some(contract) => contract.events->Array.some(event => event.name === eventName)
  | None => false
  }

// The `where` runs here, once per chain that declares the event, so a broken
// filter throws at the call site.
let addOnEventRegistration = (
  r: activeRegistration,
  ~callSite,
  ~contractName,
  ~eventName,
  ~callback: unknown,
  ~isContractRegister,
  ~eventOptions: option<Internal.eventOptions<unknown>>,
) => {
  let config = r.config
  let whereByChain =
    eventOptions
    ->Option.flatMap(options => options.where)
    ->Option.map(where =>
      config.chainMap
      ->ChainMap.values
      ->Array.filter(declaresEvent(_, ~contractName, ~eventName))
      ->Array.map(chainConfig =>
        switch config.ecosystem.name {
        | Svm => where->svmChainWhere(~contractName, ~eventName, ~chainId=chainConfig.id)
        | Evm | Fuel => where->evaluateWhere(~config, ~contractName, ~chainId=chainConfig.id)
        }
      )
    )
  let slot = r.registry->Core.registryOnEvent({
    contractName,
    eventName,
    isContractRegister,
    isWildcard: eventOptions->Option.flatMap(options => options.wildcard)->Option.getOr(false),
    fields: ?(eventOptions->Option.flatMap(options => options.fields)),
    ?whereByChain,
    callSite,
  })
  r->keepCallback(~slot, callback)->ignore
}

let setHandler = (~contractName, ~eventName, handler, ~eventOptions) =>
  withRegistration((r, ~callSite) =>
    r->addOnEventRegistration(
      ~callSite,
      ~contractName,
      ~eventName,
      ~callback=handler->(Utils.magic: Internal.genericHandler<'args> => unknown),
      ~isContractRegister=false,
      ~eventOptions=eventOptions->(
        Utils.magic: option<Internal.eventOptions<'where>> => option<Internal.eventOptions<unknown>>
      ),
    )
  )

let setContractRegister = (~contractName, ~eventName, contractRegister, ~eventOptions) =>
  withRegistration((r, ~callSite) =>
    r->addOnEventRegistration(
      ~callSite,
      ~contractName,
      ~eventName,
      ~callback=contractRegister->(
        Utils.magic: Internal.genericContractRegister<
          Internal.genericContractRegisterArgs<'event, 'context>,
        > => unknown
      ),
      ~isContractRegister=true,
      ~eventOptions=eventOptions->(
        Utils.magic: option<Internal.eventOptions<'where>> => option<Internal.eventOptions<unknown>>
      ),
    )
  )

// Called from `indexer.onEvent` & co. so the user sees a method-specific error
// at the call site.
let throwIfFinishedRegistration = (~methodName) => {
  switch getActiveRegistration() {
  | Some({finished: true}) =>
    JsError.throwWithMessage(
      `Cannot call \`indexer.${methodName}\` after the indexer has started. Make sure all handlers are registered at the top level of your handler module.`,
    )
  | _ => ()
  }
}

// --- onBlock and onSlot ---

// The user-returned `{_gte?, _lte?, _every?}` once the ecosystem's wrapper
// (`block.number` / `block.height` / `slot`) is stripped. Strict, so typos like
// `_gt` surface; `_every` defaults to 1 and must be positive.
type blockRange = {
  _gte: option<int>,
  _lte: option<int>,
  _every: int,
}

let blockRangeSchema: S.t<blockRange> = S.object(s => {
  _gte: s.field("_gte", S.option(S.int)),
  _lte: s.field("_lte", S.option(S.int)),
  _every: s.field("_every", S.option(S.int->S.intMin(1))->S.Option.getOr(1)),
})->S.strict

let defaultBlockRange: blockRange = {_gte: None, _lte: None, _every: 1}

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

// The argument of the `indexer.onBlock` / `onSlot` / `onTransaction` `where`.
type onBlockWhereArgs = {chain: unknown}

// `where` runs once per configured chain at registration time.
let registerOnBlock = (
  ~name: string,
  ~where: unknown,
  ~fields: unknown,
  ~handler: Internal.onBlockArgs => promise<unit>,
  ~getChainsObject: Config.t => dict<unknown>,
) => {
  withRegistration((r, ~callSite) => {
    let config = r.config
    let ecosystem = config.ecosystem
    let chainsDict = getChainsObject(config)

    // A static `where` would apply to every chain alike, which has no use for
    // block handlers.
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

    let ranges =
      config.chainMap
      ->ChainMap.values
      ->Array.filterMap(chainConfig => {
        let chainId = chainConfig.id
        let chainObj = chainsDict->Dict.getUnsafe(chainId->ChainId.toString)
        // `true` matches with no filter, `false` skips, a plain object filters.
        // A missing return is a user bug, surfaced rather than read as `true`.
        let result = switch where {
        | None => %raw(`true`)
        | Some(predicate) => UserStack.runUserCode(() => predicate({chain: chainObj}))
        }
        let range = if result === %raw(`true`) {
          Some(defaultBlockRange)
        } else if result === %raw(`false`) {
          None
        } else if isPlainObject(result) {
          Some(extractRange(result, ~name, ~ecosystem))
        } else {
          JsError.throwWithMessage(
            `\`indexer.${ecosystem.onBlockMethodName}("${name}")\` \`where\` predicate returned an invalid value of type ${(typeof(
                result,
              ) :> string)}. Expected boolean or a filter object.`,
          )
        }
        range->Option.map(
          (range): Core.chainBlockRange => {
            chainId,
            // Off the object the predicate was handed: for `start_block: latest`
            // the resolved head only lives there.
            chainStartBlock: (
              chainObj->(Utils.magic: unknown => {"startBlock": int})
            )["startBlock"],
            startBlock: ?range._gte,
            endBlock: ?range._lte,
            interval: range._every,
          },
        )
      })

    let slot = r.registry->Core.registryOnBlock({
      name,
      fields: ?(fields === %raw(`undefined`) ? None : Some(fields->plainData)),
      ranges,
      callSite,
    })
    let kept = r->keepCallback(~slot, handler)

    if kept && ranges->Utils.Array.isEmpty {
      r.logger
      ->Logger.withFields({"onBlock": name})
      ->Logger.warn(
        `\`indexer.${ecosystem.onBlockMethodName}\` matched 0 chains. Check the \`where\` predicate.`,
      )
    }
  })
}

// Runs for every chain a rollback moves.
let registerOnRollback = (handler: Internal.onRollbackHandler) =>
  withRegistration((r, ~callSite) =>
    if r.registry->Core.registryOnRollback(callSite) {
      r.onRollbackHandlers->Array.push(handler)->ignore
    }
  )

// --- onTransaction ---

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

// `where` runs once per configured chain at registration time, like a block
// handler's.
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
  withRegistration((r, ~callSite) => {
    let config = r.config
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
    let chainsDict = getChainsObject(config)
    let whereByChain =
      config.chainMap
      ->ChainMap.values
      ->Array.filterMap(chainConfig => {
        let chainId = chainConfig.id
        let chain =
          chainsDict
          ->Dict.getUnsafe(chainId->ChainId.toString)
          ->makeOnTransactionChainArg(~chainConfig, ~name)
        let result = UserStack.runUserCode(
          () => where({chain: chain->(Utils.magic: dict<unknown> => unknown)}),
        )
        if result === %raw(`false`) {
          None
        } else if result === %raw(`true`) || isPlainObject(result) {
          Some(
            (
              {
                chainId,
                value: result->plainData,
              }: Core.chainTransactionWhere
            ),
          )
        } else {
          JsError.throwWithMessage(
            `\`indexer.onTransaction("${name}")\` \`where\` returned an invalid value of type ${(typeof(
                result,
              ) :> string)}. Expected \`true\`, \`false\` or a filter object.`,
          )
        }
      })
    let slot = r.registry->Core.registryOnTransaction({
      name,
      fields: ?(fields === %raw(`undefined`) ? None : Some(fields->plainData)),
      whereByChain,
      callSite,
    })
    let kept = r->keepCallback(~slot, handler)

    if kept && whereByChain->Utils.Array.isEmpty {
      r.logger
      ->Logger.withFields({"onTransaction": name})
      ->Logger.warn(
        `\`indexer.onTransaction("${name}")\` matched 0 chains. Check the \`where\` predicate.`,
      )
    }
  })
}

// --- Finishing ---

let fieldSelectionOf = (fields: Core.compiledFields): Internal.fieldSelection => {
  blockFields: fields.blockFields->Utils.Set.fromArray,
  transactionFields: fields.transactionFields->Utils.Set.fromArray,
  instructionFields: fields.instructionFields->Utils.Set.fromArray,
  accountActivityFields: fields.accountActivityFields->Utils.Set.fromArray,
  logFields: fields.logFields->Utils.Set.fromArray,
  blockMask: fields.blockMask,
  transactionMask: fields.transactionMask,
}

let withTopicFilters = (
  registration: Internal.onEventRegistration,
  topicFilters,
): Internal.evmOnEventRegistration => {
  index: registration.index,
  eventConfig: registration.eventConfig,
  handler: ?registration.handler,
  contractRegister: registration.contractRegister,
  isWildcard: registration.isWildcard,
  filterByAddresses: registration.filterByAddresses,
  dependsOnAddresses: registration.dependsOnAddresses,
  startBlock: registration.startBlock,
  fieldSelection: registration.fieldSelection,
  topicFilters,
}

// A chain's compiled registrations, with their callbacks.
let chainRegistrationsOf = (
  r: activeRegistration,
  ~compiled: Core.compiledRegistrations,
  ~chainConfig: Config.chain,
): chainRegistrations => {
  let chainId = chainConfig.id
  let {events, blocks, transactions} = compiled->Core.compiledChain(chainId)
  {
    onEventRegistrations: events->Array.map(event => {
      let eventConfig =
        chainConfig.contracts
        ->Array.find(contract => contract.name === event.contractName)
        ->Option.flatMap(contract =>
          contract.events->Array.find(eventConfig => eventConfig.name === event.eventName)
        )
        ->Option.getOrThrow
      let registration: Internal.onEventRegistration = {
        index: event.index,
        eventConfig,
        handler: ?(event.handlerSlot->Option.map(slot => r->callbackOf(slot))),
        contractRegister: event.contractRegisterSlot->Option.map(slot => r->callbackOf(slot)),
        isWildcard: event.isWildcard,
        filterByAddresses: event.filterByAddresses,
        dependsOnAddresses: event.dependsOnAddresses,
        startBlock: event.startBlock,
        fieldSelection: switch event.fields {
        | Some(fields) => fields->fieldSelectionOf
        | None => eventConfig.fieldSelection
        },
      }
      switch event.topicFilters {
      | Some(topicFilters) =>
        (registration->withTopicFilters(topicFilters) :> Internal.onEventRegistration)
      | None => registration
      }
    }),
    onBlockRegistrations: blocks->Array.map((block): Internal.onBlockRegistration => {
      index: block.index,
      name: block.name,
      chainId,
      startBlock: block.startBlock,
      endBlock: block.endBlock,
      interval: block.interval,
      handler: r->callbackOf(block.slot),
      blockFieldMask: block.blockFieldMask,
    }),
    onTransactionRegistrations: transactions->Array.map((
      transaction
    ): Internal.onTransactionRegistration => {
      index: transaction.index,
      name: transaction.name,
      chainId,
      filter: transaction.filter,
      transactionFieldMask: transaction.transactionFieldMask,
      blockFieldMask: transaction.blockFieldMask,
      handler: r->callbackOf(transaction.slot),
    }),
    onRollbackHandlers: r.onRollbackHandlers->Array.copy,
  }
}

// Envio's loader imports the handler files inside `load`. A call made
// meanwhile is the loader's; any other came from a module something else, such
// as a test, imported.
let whileLoading = (load: unit => promise<unit>) =>
  switch getActiveRegistration() {
  | Some(r) =>
    r.loading = true
    load()->Promise.finally(() => r.loading = false)
  | None =>
    JsError.throwWithMessage(
      "The indexer has not started registering handlers, so can't load them.",
    )
  }

let finishRegistration = (~config: Config.t): registrations => {
  switch getActiveRegistration() {
  | Some(r) =>
    r.finished = true
    let compiled = r.registry->Core.compileRegistrations(config.chainMap->ChainMap.keys)
    switch compiled->Core.skippedEventsMessage->Null.toOption {
    | Some(message) => r.logger->Logger.info(message)
    | None => ()
    }
    let deprecatedEffectNames =
      r
      ->effectsOf
      ->Array.filterMap(effect =>
        switch effect.mode {
        | DeprecatedReadWithSpeculativeInput => Some(effect.name)
        | ReadWithSpeculativeInput(_) | DurableDeliveryAfterCommit(_) => None
        }
      )
    if deprecatedEffectNames->Utils.Array.notEmpty {
      let names = deprecatedEffectNames->Array.map(name => `"${name}"`)->Array.joinUnsafe(", ")
      r.logger->Logger.warn(
        `Deprecated: these effects call createEffect without "mode": ${names}. To migrate each: (1) add mode: "readWithSpeculativeInput", "crossChain", "timeout" and "retry"; (2) a throw is then retried without end and blocks indexing, so catch a failure that will not pass and return it through "output" (null, or a tagged union), with context.cache = false unless it should be stored; (3) remove try/catch around context.effect in handlers and branch on the returned value.`,
      )
    }
    let byChainId = Dict.make()
    config.chainMap
    ->ChainMap.values
    ->Array.forEach(chainConfig =>
      byChainId->Dict.set(
        chainConfig.id->ChainId.toString,
        r->chainRegistrationsOf(~compiled, ~chainConfig),
      )
    )
    {compiled, byChainId}
  | None =>
    JsError.throwWithMessage(
      "The indexer has not started registering handlers, so can't finish it.",
    )
  }
}

// A copy a caller can add to without changing `registrations`.
let copy = (registrations: registrations): registrations => {
  compiled: registrations.compiled->Core.copyRegistrations,
  byChainId: registrations.byChainId
  ->Dict.toArray
  ->Array.map(((chainId, chain)) => (
    chainId,
    {
      onEventRegistrations: chain.onEventRegistrations->Array.copy,
      onBlockRegistrations: chain.onBlockRegistrations->Array.copy,
      onTransactionRegistrations: chain.onTransactionRegistrations->Array.copy,
      onRollbackHandlers: chain.onRollbackHandlers->Array.copy,
    },
  ))
  ->Dict.fromArray,
}

let chainOf = (registrations: registrations, ~chainId: ChainId.t): chainRegistrations =>
  switch registrations.byChainId->Utils.Dict.dangerouslyGetNonOption(chainId->ChainId.toString) {
  | Some(chain) => chain
  | None => {
      onEventRegistrations: [],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
      onRollbackHandlers: [],
    }
  }
