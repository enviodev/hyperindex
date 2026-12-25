type name = | @as("evm") Evm | @as("fuel") Fuel | @as("svm") Svm

type t = {
  name: name,
  blockNumberName: string,
  /** Method name that the block handler is exposed under on the public
      `indexer` object: `"onBlock"` for chain-based ecosystems, `"onSlot"`
      for SVM. Centralised here so adding a new ecosystem only requires a
      new ecosystem record, not another switch in `Main.res`. */
  onBlockMethodName: string,
  /** Materialise the user-facing event handed to handlers and contract
      registration from an item's opaque payload. `event.transaction` is written
      onto the payload at batch prep (HyperSync) or inline (RPC). */
  toEvent: Internal.eventItem => Internal.event,
  /** Build the per-item child logger for an event item, with
      ecosystem-specific log fields (EVM/Fuel: contract/event/address; SVM:
      program/instruction/programId), on top of the logger it's given. */
  withEventFields: (Internal.eventItem, ~logger: Logger.t) => Logger.t,
  /** Build a raw event row for the `raw_events` table. Unsupported on SVM,
      where the implementation throws. */
  toRawEvent: Internal.eventItem => Internal.rawEvent,
}

// The materialised event and the child logger are both memoised on the item
// object (an item is processed across preload + execution passes, and logged
// from several places). Hidden keys mirror each other.
let getItemEvent = {
  let cacheKey = "_event"
  (item: Internal.item, ~ecosystem: t): Internal.event => {
    let cache = item->(Utils.magic: Internal.item => dict<Internal.event>)
    switch cache->Utils.Dict.dangerouslyGetNonOption(cacheKey) {
    | Some(event) => event
    | None =>
      let event = ecosystem.toEvent(item->Internal.castUnsafeEventItem)
      cache->Dict.set(cacheKey, event)
      event
    }
  }
}

// Made for each line rather than kept on the item: building one costs a few
// hundred nanoseconds, and only a line that passes the level asks for it.
let loggerForItem = (item: Internal.item, ~ecosystem: t, ~logger: Logger.t): Logger.t =>
  switch item {
  | Internal.Event(_) => ecosystem.withEventFields(item->Internal.castUnsafeEventItem, ~logger)
  | Block({blockNumber, name}) =>
    logger->Logger.withFieldsJson(
      `{"onBlock":${JSON.stringify(JSON.String(name))},"block":${blockNumber->Int.toString}}`,
    )
  | Transaction({blockNumber, transactionIndex, name}) =>
    logger->Logger.withFieldsJson(
      `{"onTransaction":${JSON.stringify(
          JSON.String(name),
        )},"block":${blockNumber->Int.toString},"transactionIndex":${transactionIndex->Int.toString}}`,
    )
  }

// `block` is the item's materialised selection, which already carries the key;
// without one the handler selected nothing but the key.
let makeOnBlockArgs = (
  ~blockNumber: int,
  ~block: option<Internal.eventBlock>,
  ~ecosystem: t,
  ~context,
): Internal.onBlockArgs => {
  switch ecosystem.name {
  | Svm => {slot: blockNumber, ?block, context}
  | Evm | Fuel =>
    let block = switch block {
    | Some(block) => block
    | None =>
      let keyOnly = Dict.make()
      keyOnly->Dict.set(ecosystem.blockNumberName, blockNumber->(Utils.magic: int => unknown))
      keyOnly->(Utils.magic: dict<unknown> => Internal.eventBlock)
    }
    {block, context}
  }
}
