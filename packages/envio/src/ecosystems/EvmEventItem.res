// The item of a decoded EVM log that matched one of `eventConfig`'s
// registrations, with the callbacks that registration runs. Its
// `block` and `transaction` are left out of the payload: the build that
// delivers it joins them.
let toInternalItem = (
  ~logIndex,
  ~srcAddress: Address.t,
  ~blockNumber,
  ~transactionIndex,
  ~params: Internal.eventParams,
  ~eventConfig: Internal.eventConfig,
  ~handler: option<Internal.handler>,
  ~contractRegister: option<Internal.contractRegister>,
  ~chainId,
): Internal.item => Internal.Event({
  eventConfig,
  ?handler,
  ?contractRegister,
  chainId,
  blockNumber,
  logIndex,
  transactionIndex,
  payload: {
    contractName: eventConfig.contractName,
    eventName: eventConfig.name,
    chainId,
    params,
    srcAddress,
    logIndex,
  }->Evm.fromPayload,
})
