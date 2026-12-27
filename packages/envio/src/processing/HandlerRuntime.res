// What user code of one indexer runs against: the handler context every run
// shares and the contract register context, each built once. Created when the
// indexer starts and handed to the code that runs handlers and contract
// registers.

type t = {
  params: UserContext.params,
  handlerContext: Internal.handlerContext,
  contractRegisterContext: Internal.contractRegisterContext,
  mutable isRealtime: bool,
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
    rows: HandlerRows.make(~hostState),
    readsIsPreload: hostState->HostState.readsIsPreload,
    chains: hostState->HostState.chains->makeChains(~isRealtime),
  }
  {
    params,
    handlerContext: UserContext.makeHandlerContext(params),
    contractRegisterContext: ContractRegisterContext.make(~config),
    isRealtime,
  }
}

let ecosystem = (runtime: t) => runtime.params.config.ecosystem

// An event registered only for its contract register has no handler to run.
let hasHandler = (item: Internal.item) =>
  switch item {
  | Block(_) | Transaction(_) => true
  | Event(_) => (item->Internal.castUnsafeEventItem).handler !== None
  }

let invokeHandler = (runtime: t, ~context, item: Internal.item) => {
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

let invoke = (runtime: t, subject: HandlerRun.subject) =>
  switch subject {
  | Item(item) => runtime->invokeHandler(~context=runtime.handlerContext, item)
  | Rollback({handler, rollback}) => handler({rollback, context: runtime.handlerContext})
  }

// `context.chain` as of the batch about to run. Only the realtime flag, shared
// by every chain, can change, so the chain objects are rebuilt only when it
// flips, and one a handler kept stays a consistent snapshot. Returns whether it did.
let refreshChains = (runtime: t, ~isRealtime) => {
  let isChanged = isRealtime !== runtime.isRealtime
  if isChanged {
    runtime.isRealtime = isRealtime
    runtime.params.chains = runtime.params.hostState->HostState.chains->makeChains(~isRealtime)
  }
  isChanged
}
