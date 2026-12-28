// Runs a chain's contractRegister handlers over items the runtime built from
// the blocks of its backlog, in their own pass over the buffer, apart from the
// response that fetched them. The runtime decides which blocks and registers
// what the handlers add.

let invokeContractRegister = (runtime: HandlerRuntime.t, item: Internal.item) => {
  let eventItem = item->Internal.castUnsafeEventItem
  let contractRegister = switch eventItem.contractRegister {
  | Some(contractRegister) => contractRegister
  | None =>
    JsError.throwWithMessage(
      "Contract register is not set for event " ++ eventItem.eventConfig.name,
    )
  }
  contractRegister({
    event: item->Ecosystem.getItemEvent(~ecosystem=runtime->HandlerRuntime.ecosystem),
    context: runtime.contractRegisterContext,
  })
}

exception Threw({error: ErrorHandling.t, item: Internal.item})

// Runs every item's contractRegister concurrently, collecting what they add.
let runOrThrow = async (items: array<Internal.item>, ~runtime, ~chainLogger) => {
  let registrations: array<AddressStore.registration> = []
  let ecosystem = runtime->HandlerRuntime.ecosystem
  let failures = await items
  ->Array.map(async item => {
    let run: RunScope.contractRegisterRun = {
      item,
      isResolved: false,
      chainLogger,
      ecosystem,
      registrations,
    }
    let scope = RunScope.ContractRegister(run)
    switch await RunScope.enter(scope, invokeContractRegister, runtime, item) {
    | exception exn =>
      scope->RunScope.resolve
      Some(
        Threw({
          error: exn->ErrorHandling.make(
            ~msg="Event contractRegister failed, please fix the error to keep the indexer running smoothly",
            ~logger=run->RunScope.contractRegisterLogger,
          ),
          item,
        }),
      )
    | () =>
      scope->RunScope.resolve
      None
    }
  })
  ->Promise.all
  // The first in block order.
  switch failures->Array.findMap(failure => failure) {
  | Some(failure) => throw(failure)
  | None => registrations
  }
}
