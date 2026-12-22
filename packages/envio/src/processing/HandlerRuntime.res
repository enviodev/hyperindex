// What user code of one indexer runs against: the handler context both passes
// share and the contract register context, each built once. Created when the
// indexer starts and handed to the code that runs handlers and contract
// registers.

type t = {
  params: UserContext.params,
  handlerContext: Internal.handlerContext,
  contractRegisterContext: Internal.contractRegisterContext,
  mutable isRealtime: bool,
  // By what an item runs: its event config, or an onBlock or onTransaction
  // handler.
  profiles: Map.t<unknown, HandlerProfile.t>,
  // Counts the batches run, from 1.
  mutable batch: int,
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
    profiles: Map.make(),
    batch: 0,
  }
}

let profileOf = (runtime: t, item: Internal.item) => {
  let key = switch item {
  | Event({eventConfig}) => eventConfig->(Utils.magic: Internal.eventConfig => unknown)
  | Block({handler}) => handler->Obj.magic
  | Transaction({handler}) => handler->Obj.magic
  }
  let profile = switch runtime.profiles->Map.get(key) {
  | Some(profile) => profile
  | None =>
    let profile = HandlerProfile.make(
      ~stat=switch item {
      | Event({eventConfig}) =>
        Some(runtime.params.hostState->HostState.handlerStatFor(eventConfig))
      | Block(_) | Transaction(_) => None
      },
    )
    runtime.profiles->Map.set(key, profile)
    profile
  }
  profile->HandlerProfile.startBatch(~batch=runtime.batch)
  profile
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
