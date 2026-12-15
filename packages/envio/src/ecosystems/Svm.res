let attachAccountActivities = (payload: Internal.eventPayload, tx: Internal.eventTransaction) => {
  let instruction = payload->(Utils.magic: Internal.eventPayload => dict<unknown>)
  let transaction = tx->(Utils.magic: Internal.eventTransaction => dict<unknown>)
  switch (instruction->Dict.get("accounts"), transaction->Dict.get("accountActivities")) {
  | (Some(accounts), Some(activities)) if !(accounts->Array.isArray) =>
    let byAddress = Dict.make()
    activities
    ->(Utils.magic: unknown => array<Envio.svmAccountActivity>)
    ->Array.forEach(activity =>
      byAddress->Dict.set(activity.address->SvmTypes.Pubkey.toString, activity)
    )
    accounts
    ->(Utils.magic: unknown => dict<Envio.svmInstructionAccount>)
    ->Dict.valuesToArray
    ->Array.forEach(account =>
      switch byAddress->Dict.get(account.address->SvmTypes.Pubkey.toString) {
      | Some(activity) =>
        account
        ->(Utils.magic: Envio.svmInstructionAccount => dict<unknown>)
        ->Dict.set("activity", activity->(Utils.magic: Envio.svmAccountActivity => unknown))
      | None => ()
      }
    )
  | _ => ()
  }
}

// A line's program and instruction names, and its program id, as JSON object
// members: built once per instruction, since a logger is made per item.
let instructionJson = Utils.WeakMap.memoize((eventConfig: Internal.eventConfig) => {
  let programId =
    (
      eventConfig->(Utils.magic: Internal.eventConfig => Internal.svmInstructionEventConfig)
    ).programId->SvmTypes.Pubkey.toString
  `"program":${JSON.stringify(
      JSON.String(eventConfig.contractName),
    )},"instruction":${JSON.stringify(JSON.String(eventConfig.name))},"programId":${JSON.stringify(
      JSON.String(programId),
    )}`
})

let make = (): Ecosystem.t => {
  name: Svm,
  blockNumberName: "height",
  blockTimestampName: "time",
  onBlockMethodName: "onSlot",
  contractNoun: "program",
  eventNoun: "instruction",
  // SVM filter shape: `{slot: {_gte?, _lte?, _every?}}`.
  // Inner range chunk parsed by `blockRangeSchema` in `HandlerRegister.res`.
  onBlockFilterSchema: S.object(s => s.field("slot", S.option(S.unknown))),
  // SVM has no event handlers, so there is no `onEvent` `where` value to
  // parse. The schema is a no-op object that always surfaces `None`.
  onEventBlockFilterSchema: S.object(_ => None),
  toEvent: eventItem => eventItem.payload->(Utils.magic: Internal.eventPayload => Internal.event),
  withEventFields: (eventItem, ~logger) =>
    logger->Logger.withFieldsJson(
      `{${eventItem.eventConfig->instructionJson},"slot":${eventItem.blockNumber->Int.toString}}`,
    ),
  toRawEvent: _ => JsError.throwWithMessage("Raw events are not supported for SVM"),
}
