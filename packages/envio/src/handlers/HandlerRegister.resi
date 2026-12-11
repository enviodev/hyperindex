type chainRegistrations = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
}
type registrationsByChainId = dict<chainRegistrations>

let startRegistration: (~config: Config.t, ~logger: Logger.t) => unit

type registration
let makeRegistration: (~config: Config.t, ~logger: Logger.t) => registration
let useRegistration: (registration, unit => promise<'a>) => promise<'a>
let resetOnEventRegistrations: unit => unit
// Every effect a registration's handler files created.
let effectsOf: registration => array<Internal.effect>
// The effects of the registration `startRegistration` installed.
let activeEffects: unit => array<Internal.effect>
let finishRegistration: (~config: Config.t) => registrationsByChainId
let throwIfFinishedRegistration: (~methodName: string) => unit

let setHandler: (
  ~contractName: string,
  ~eventName: string,
  Internal.genericHandler<Internal.genericHandlerArgs<'event, Internal.handlerContext>>,
  ~eventOptions: option<Internal.eventOptions<'where>>,
) => unit
let setContractRegister: (
  ~contractName: string,
  ~eventName: string,
  Internal.genericContractRegister<Internal.genericContractRegisterArgs<'event, 'context>>,
  ~eventOptions: option<Internal.eventOptions<'where>>,
) => unit
let isWildcard: (~contractName: string, ~eventName: string) => bool
let isDroppedByWhere: (~config: Config.t, Internal.onEventRegistration) => bool
let getSimulateOnEventRegistrations: (
  ~config: Config.t,
  ~chainId: ChainId.t,
  ~eventConfig: Internal.eventConfig,
) => array<Internal.onEventRegistration>

type blockRange = {
  _gte: option<int>,
  _lte: option<int>,
  _every: int,
}
let blockRangeSchema: S.t<blockRange>
let defaultBlockRange: blockRange

let registerOnBlock: (
  ~name: string,
  ~where: unknown,
  ~fields: unknown,
  ~handler: Internal.onBlockArgs => promise<unit>,
  ~getChainsObject: Config.t => dict<unknown>,
) => unit

let registerOnTransaction: (
  ~name: string,
  ~where: unknown,
  ~fields: unknown,
  ~handler: Internal.onTransactionArgs => promise<unit>,
  ~getChainsObject: Config.t => dict<unknown>,
) => unit

let registerOnRollback: Internal.onRollbackHandler => unit
