type chainRegistrations = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
}
type registrations = {
  compiled: Core.compiledRegistrations,
  byChainId: dict<chainRegistrations>,
}

let startRegistration: (~config: Config.t, ~logger: Logger.t) => unit
// Throws when one of `files`, the handler files about to be imported, already
// registered handlers outside the loader.
let throwIfEvaluatedBeforeLoad: (~files: array<string>) => unit

type registration
let makeRegistration: (~config: Config.t, ~logger: Logger.t) => registration
let useRegistration: (registration, unit => promise<'a>) => promise<'a>
let resetOnEventRegistrations: unit => unit
let finishRegistration: (~config: Config.t) => registrations
let copy: registrations => registrations
let chainOf: (registrations, ~chainId: ChainId.t) => chainRegistrations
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
