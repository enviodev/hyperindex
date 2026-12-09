// What user code of one indexer runs against: the handler context both passes
// share and the contract register context, each built once. Created when the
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

let make = (indexerState: HostState.t, ~isRealtime) => {
  let config = indexerState->HostState.config
  let params: UserContext.params = {
    indexerState,
    loadManager: indexerState->HostState.loadManager,
    config,
    chains: indexerState->HostState.chains->makeChains(~isRealtime),
  }
  {
    params,
    handlerContext: UserContext.makeHandlerContext(params),
    contractRegisterContext: ContractRegisterContext.make(~config),
    isRealtime,
  }
}

// `context.chain` as of the batch about to run. Only the realtime flag, shared
// by every chain, can change, so the chain objects are rebuilt only when it
// flips, and one a handler kept stays a consistent snapshot.
let refreshChains = (runtime: t, ~isRealtime) =>
  if isRealtime !== runtime.isRealtime {
    runtime.isRealtime = isRealtime
    runtime.params.chains = runtime.params.indexerState->HostState.chains->makeChains(~isRealtime)
  }

let ecosystem = (runtime: t) => runtime.params.config.ecosystem

let chainLoggerFor = (runtime: t, item: Internal.item) =>
  (runtime.params.indexerState->HostState.getChain(~chainId=item->Internal.getItemChainId)).logger
