// What a source returns: raw rows per table, the blocks among them holding an
// event a contractRegister runs on, and what validating the response needs.
type t

// The chain buffer pages merge into, as the source bindings name it: those
// take the buffer to read what it already holds.
type buffer

// A block a source saw: its hash, and maybe its time.
type observedBlock = {blockNumber: int, blockHash?: string, blockTimestamp?: int}

// An item built in JS (the mock source), by the index of the registration it
// matched.
type decodedEvent = {
  kind: int,
  blockNumber: int,
  logIndex: int,
  orderPath?: array<int>,
  registrationIndex: int,
  item: dict<unknown>,
  // Its transaction's key in the buffer, when the item doesn't carry the
  // transaction itself.
  transactionIndex?: int,
  blockFromStore: bool,
}

@send external emptyRaw: (Core.pageCtor, string) => t = "empty"
@send
external fromJsRaw: (
  Core.pageCtor,
  string,
  array<observedBlock>,
  Null.t<array<decodedEvent>>,
) => t = "fromJs"

let empty = (~ecosystem: Ecosystem.name) => Core.getAddon().page->emptyRaw((ecosystem :> string))

let fromBlocks = (blocks, ~ecosystem: Ecosystem.name) =>
  Core.getAddon().page->fromJsRaw((ecosystem :> string), blocks, Null.Null)

// An item a JavaScript source built, with the index of the registration it
// matched among the query's selection. It is stored as plain data: a build puts
// back the callbacks that registration runs, and an event's config.
type sourceItem =
  | SourceEvent({registrationIndex: int, item: Internal.item})
  | SourceBlock({
      registrationIndex: int,
      blockNumber: int,
      block?: Internal.eventBlock,
      skipped?: bool,
    })

// A page of items built in JS, each stored as plain data.
let fromItems = (items: array<sourceItem>, ~blocks, ~ecosystem: Ecosystem.name) =>
  Core.getAddon().page->fromJsRaw(
    (ecosystem :> string),
    blocks,
    Null.Value(
      items->Array.map(sourceItem =>
        switch sourceItem {
        | SourceEvent({registrationIndex, item}) =>
          switch item {
          | Event({blockNumber, logIndex, ?orderPath, transactionIndex, payload}) =>
            let data = item->(Utils.magic: Internal.item => dict<unknown>)->Dict.copy
            data->Dict.delete("eventConfig")
            data->Dict.delete("handler")
            data->Dict.delete("contractRegister")
            {
              kind: 0,
              blockNumber,
              logIndex,
              ?orderPath,
              registrationIndex,
              item: data,
              transactionIndex: ?switch payload->Internal.getPayloadTransaction->Nullable.toOption {
              | Some(_) => None
              | None => Some(transactionIndex)
              },
              blockFromStore: payload->Internal.getPayloadBlock->Nullable.toOption->Option.isNone,
            }
          // A block or transaction item goes as `SourceBlock`, or is only ever
          // built from the buffer's rows.
          | Block(_) | Transaction(_) =>
            JsError.throwWithMessage("A source's event item must be an event.")
          }
        | SourceBlock({registrationIndex, blockNumber, ?block, ?skipped}) =>
          let data = Dict.make()
          data->Dict.set("kind", 1->(Utils.magic: int => unknown))
          data->Dict.set("blockNumber", blockNumber->(Utils.magic: int => unknown))
          switch block {
          | Some(block) =>
            data->Dict.set("block", block->(Utils.magic: Internal.eventBlock => unknown))
          | None => ()
          }
          if skipped === Some(true) {
            data->Dict.set("skipped", true->(Utils.magic: bool => unknown))
          }
          {
            kind: 1,
            blockNumber,
            logIndex: 0,
            registrationIndex,
            item: data,
            blockFromStore: block->Option.isNone && skipped !== Some(true),
          }
        }
      ),
    ),
  )

// Moves another page's rows into this one.
@send external append: (t, t) => unit = "append"

@send
external fromEvmJsRaw: (Core.pageCtor, array<dict<JSON.t>>, array<dict<JSON.t>>) => t = "fromEvmJs"

// A page of simulated EVM transactions and their blocks, as a JSON-RPC node
// spells them, which a build matches and joins as fetched ones.
let fromEvmJs = (~transactions, ~blocks) => Core.getAddon().page->fromEvmJsRaw(transactions, blocks)
