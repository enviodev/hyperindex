// What user code of one indexer runs against: the handler context both passes
// share and the contract register context, each built once. Created when the
// indexer starts and handed to the code that runs handlers and contract
// registers.

type t = {
  params: UserContext.params,
  handlerContext: Internal.handlerContext,
  contractRegisterContext: Internal.contractRegisterContext,
  mutable isRealtime: bool,
  // Keyed by the user's handler function, which every chain's registration of
  // it shares.
  speculationPolicyByHandler: Utils.Map.t<unknown, Speculation.Policy.t>,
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
    loadManager: hostState->HostState.loadManager,
    config,
    chains: hostState->HostState.chains->makeChains(~isRealtime),
  }
  {
    params,
    handlerContext: UserContext.makeHandlerContext(params),
    contractRegisterContext: ContractRegisterContext.make(~config),
    isRealtime,
    speculationPolicyByHandler: Utils.Map.make(),
  }
}

let speculationPolicyFor = (runtime: t, item: Internal.item) => {
  let handler = switch item {
  | Block({onBlockRegistration: {handler}}) =>
    handler->(Utils.magic: (Internal.onBlockArgs => promise<unit>) => unknown)
  | Transaction({onTransactionRegistration: {handler}}) =>
    handler->(Utils.magic: (Internal.onTransactionArgs => promise<unit>) => unknown)
  | Event(_) =>
    (item->Internal.castUnsafeEventItem).onEventRegistration.handler->(
      Utils.magic: option<Internal.handler> => unknown
    )
  }
  switch runtime.speculationPolicyByHandler->Utils.Map.get(handler) {
  | Some(policy) => policy
  | None =>
    let policy = Speculation.Policy.make()
    runtime.speculationPolicyByHandler->Utils.Map.set(handler, policy)->ignore
    policy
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

let ecosystem = (runtime: t) => runtime.params.config.ecosystem

let chainLoggerFor = (runtime: t, item: Internal.item) =>
  (runtime.params.hostState->HostState.getChain(~chainId=item->Internal.getItemChainId)).logger
