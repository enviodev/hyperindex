// What user code of one indexer runs against: the handler context every run
// shares and the contract register context, each built once. Created when the
// indexer starts and handed to the code that runs handlers and contract
// registers.

type t = {
  params: UserContext.params,
  handlerContext: Internal.handlerContext,
  contractRegisterContext: Internal.contractRegisterContext,
  mutable isRealtime: bool,
  // By what an item runs: its event config, or an onBlock or onTransaction
  // handler.
  depths: Map.t<unknown, RunDepth.t>,
  risen: RunDepth.risen,
}

let makeChains = (hostChains: dict<HostState.chain>, ~isRealtime): Internal.chains => {
  let chainInfos = Dict.make()
  hostChains->Utils.Dict.forEach(chain => {
    let id = chain.itemContext.chainId
    chainInfos->Dict.set(id->ChainId.toString, ({id, isRealtime}: Internal.chainInfo))
  })
  chainInfos
}

let make = (hostState: HostState.t, ~isRealtime) => {
  let config = hostState->HostState.config
  let params: UserContext.params = {
    hostState,
    config,
    chains: hostState->HostState.chains->makeChains(~isRealtime),
  }
  {
    params,
    handlerContext: UserContext.makeHandlerContext(params),
    contractRegisterContext: ContractRegisterContext.make(~config),
    isRealtime,
    depths: Map.make(),
    risen: {isRisen: false},
  }
}

let ecosystem = (runtime: t) => runtime.params.config.ecosystem

// An event registered only for its contract register has no handler to run.
let hasHandler = (item: Internal.item) =>
  switch item {
  | Block(_) | Transaction(_) => true
  | Event(_) => (item->Internal.castUnsafeEventItem).handler !== None
  }

let invokeHandler = (runtime: t, item: Internal.item) => {
  let context = runtime.handlerContext
  let ecosystem = runtime->ecosystem
  switch item {
  | Block({handler, blockNumber, ?block}) =>
    handler(Ecosystem.makeOnBlockArgs(~blockNumber, ~block, ~ecosystem, ~context))
  | Transaction({handler, ?transaction}) =>
    handler({transaction: transaction->Option.getUnsafe, context})
  | Event(_) =>
    let handler = (item->Internal.castUnsafeEventItem).handler->Option.getUnsafe
    handler({event: item->Ecosystem.getItemEvent(~ecosystem), context})
  }
}

let invoke = (runtime: t, subject: RunScope.handlerSubject) =>
  switch subject {
  | Item(item) => runtime->invokeHandler(item)
  | Rollback({handler, rollback}) => handler({rollback, context: runtime.handlerContext})
  }

let depthOf = (runtime: t, item: Internal.item) => {
  let key = switch item {
  | Event({eventConfig}) => eventConfig->(Utils.magic: Internal.eventConfig => unknown)
  | Block({handler}) => handler->Obj.magic
  | Transaction({handler}) => handler->Obj.magic
  }
  switch runtime.depths->Map.get(key) {
  | Some(depth) => depth
  | None =>
    let depth = RunDepth.make(
      ~risen=runtime.risen,
      ~stat=switch item {
      | Event({eventConfig}) =>
        Some(runtime.params.hostState->HostState.handlerStatFor(eventConfig))
      | Block(_) | Transaction(_) => None
      },
    )
    runtime.depths->Map.set(key, depth)
    depth
  }
}

// `context.chain` as of the batch about to run. Only the realtime flag, shared
// by every chain, can change, so the chain objects are rebuilt only when it
// flips, and one a handler kept stays a consistent snapshot.
let refreshChains = (runtime: t, ~isRealtime) =>
  if isRealtime !== runtime.isRealtime {
    runtime.isRealtime = isRealtime
    runtime.params.chains = runtime.params.hostState->HostState.chains->makeChains(~isRealtime)
  }

let makeRun = (runtime: t, attempt: HandlerAttempt.t): RunScope.handlerRun => {
  subject: attempt.event.subject,
  attempt,
  isResolved: false,
  hostState: runtime.params.hostState,
}
