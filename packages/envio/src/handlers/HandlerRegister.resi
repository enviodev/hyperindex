type registrations = {
  compiled: Core.compiledRegistrations,
  callbacks: array<unknown>,
  handlerNames: array<string>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
  readsIsPreload: bool,
  mayPlanRunsInRust: bool,
}

let startRegistration: (~config: Config.t, ~logger: Logger.t) => unit

type registration
let makeRegistration: (~config: Config.t, ~logger: Logger.t) => registration
let useRegistration: (registration, unit => promise<'a>) => promise<'a>
let resetRegistration: unit => unit
// Every effect a registration's handler files created.
let effectsOf: registration => array<Internal.effect>
// The effects of the registration `startRegistration` installed.
let activeEffects: unit => array<Internal.effect>
let whileLoading: (unit => promise<unit>) => promise<unit>
let finishRegistration: (
  ~config: Config.t,
  ~readsIsPreload: bool,
  ~mayPlanRunsInRust: bool=?,
) => registrations
let callbackAt: (registrations, int) => 'callback
let handlerNameAt: (registrations, int) => string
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
