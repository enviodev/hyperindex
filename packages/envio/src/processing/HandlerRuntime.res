// What the handlers and contract registers of one indexer run with, except for the `context` of
// handlers, which `HandlerContext` makes.

type t = {
  hostState: HostState.t,
  contractRegisterContext: Internal.contractRegisterContext,
  // Some handler reads `context.isPreload`, by its source or because a run did. The test indexer
  // runs all handlers as if they did, because then no run that counts is aborted.
  mutable readsIsPreload: bool,
  mutable isRealtime: bool,
  // Made anew when a batch flips `isRealtime`.
  mutable chains: Internal.chains,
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
  hostState,
  contractRegisterContext: ContractRegisterContext.make(~config=hostState->HostState.config),
  readsIsPreload: hostState->HostState.readsIsPreload || !(hostState->HostState.abortsRuns),
  isRealtime,
  chains: hostState->HostState.chains->makeChains(~isRealtime),
}

let ecosystem = ({hostState}: t) => (hostState->HostState.config).ecosystem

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

// `context.chain` as of the batch about to run. Only the realtime flag, shared
// by every chain, can change, so the chain objects are rebuilt only when it
// flips, and one a handler kept stays a consistent snapshot. Returns whether it did.
let refreshChains = (runtime: t, ~isRealtime) => {
  let isChanged = isRealtime !== runtime.isRealtime
  if isChanged {
    runtime.isRealtime = isRealtime
    runtime.chains = runtime.hostState->HostState.chains->makeChains(~isRealtime)
  }
  isChanged
}
