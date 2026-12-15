// Turns the items a chain buffer builds back into the items handlers receive,
// with each source's own item conversion.

// What rebuilding an item needs: the callbacks its row names by slot, and the
// chain's contracts, whose events it names by position.
type context = {
  chainId: ChainId.t,
  ecosystem: Ecosystem.name,
  contracts: array<Config.contract>,
  registrations: HandlerRegister.registrations,
}

// Which source item a row replays to, and so which conversion builds the
// `Internal.item`. Named as `ItemFormat` in `deliver.rs`.
type format =
  | @as(0) EvmLog
  | @as(1) FuelReceipt
  | @as(2) SvmInstruction
  | @as(3) Block
  | @as(4) Decoded
  | @as(5) Transaction

@get_index external numberAt: (array<unknown>, int) => float = ""
@get_index external valueAt: (array<unknown>, int) => 'a = ""

// One arena's rows as objects keyed by its column names. A column of tapes
// takes its values in before the objects are built, which keeps their shape
// stable; a row with no tape there gets `undefined`, as an absent field.
%%private(
  let objectsOf = (shape: ChainBuffer.arenaShape, ~tapes, ~buffers, ~cursor) => {
    let columns = Reading.columns(
      ~buffers,
      ~cursor,
      ~kinds=shape.kinds,
      ~elementKinds=shape.elementKinds,
      ~rows=shape.rows,
    )
    shape.kinds->Array.forEachWithIndex((kind, index) =>
      if kind === Reading.Tape {
        columns->Array.setUnsafe(
          index,
          columns
          ->Array.getUnsafe(index)
          ->Array.map(position =>
            switch position->(Utils.magic: unknown => Null.t<int>) {
            | Value(position) => tapes->Array.getUnsafe(position)
            | Null => %raw(`undefined`)
            }
          ),
        )
      }
    )
    columns->Reading.objects(~names=shape.names, ~rows=shape.rows)
  }
)

%%private(
  let setNested = (objects: array<dict<unknown>>, ~name, values) =>
    switch values {
    | Some(values) =>
      values->Array.forEachWithIndex((value, row) =>
        switch value {
        | Nullable.Value(value) => objects->Array.getUnsafe(row)->Dict.set(name, value)
        | _ => ()
        }
      )
    | None => ()
    }
)

// A build's transactions or blocks as one object each, holding the fields a
// row has a value for.
%%private(
  let fieldObjects = (
    {shape, ?accessList, ?authorizationList, ?accountActivities}: ChainBuffer.fieldRows,
    ~buffers,
    ~cursor,
  ) => {
    let columns = Reading.columns(
      ~buffers,
      ~cursor,
      ~kinds=shape.kinds,
      ~elementKinds=shape.elementKinds,
      ~rows=shape.rows,
    )
    let objects = Array.fromInitializer(~length=shape.rows, _ => Dict.make())
    columns->Array.forEachWithIndex((column, index) => {
      let name = shape.names->Array.getUnsafe(index)
      column->Array.forEachWithIndex((value, row) =>
        if value !== %raw(`null`) {
          objects->Array.getUnsafe(row)->Dict.set(name, value)
        }
      )
    })
    objects->setNested(~name="accessList", accessList)
    objects->setNested(~name="authorizationList", authorizationList)
    objects->setNested(~name="accountActivities", accountActivities)
    objects
  }
)

// Each item's row among a build's transactions and blocks, null where it
// reads none, negative where it gets an empty object of its own.
type links = {
  transactionRows: array<unknown>,
  blockRows: array<unknown>,
}

// Gives each item the transaction and block its links point at. Items of one
// transaction or block share its object; where the batch selects no field of
// either, each item gets an empty object of its own. An EVM transaction also
// carries its block, as an event's and a transaction handler's alike.
%%private(
  let attach = (
    items: array<Internal.item>,
    toRead: links,
    ~transactions,
    ~blocks,
    ~ecosystem: Ecosystem.name,
  ) =>
    items->Array.forEachWithIndex((item, row) => {
      let transaction = switch toRead.transactionRows
      ->valueAt(row)
      ->(Utils.magic: unknown => Null.t<float>) {
      | Value(link) =>
        let transaction =
          link < 0.
            ? %raw(`{}`)
            : transactions
              ->Array.getUnsafe(link->Float.toInt)
              ->(Utils.magic: dict<unknown> => Internal.eventTransaction)
        switch item {
        | Transaction(_) => item->Internal.setItemTransaction(transaction)
        | Event({payload}) =>
          payload->Internal.setPayloadTransaction(transaction)
          if (
            transaction
            ->(Utils.magic: Internal.eventTransaction => dict<unknown>)
            ->Dict.has("accountActivities")
          ) {
            Svm.attachAccountActivities(payload, transaction)
          }
        | Block(_) => ()
        }
        Some(transaction)
      | Null => None
      }
      let block = switch toRead.blockRows
      ->valueAt(row)
      ->(Utils.magic: unknown => Null.t<float>) {
      | Value(link) =>
        let block =
          link < 0.
            ? %raw(`{}`)
            : blocks
              ->Array.getUnsafe(link->Float.toInt)
              ->(Utils.magic: dict<unknown> => Internal.eventBlock)
        switch item {
        | Event({payload}) => payload->Internal.payloadBlockHolder->Internal.setHolderBlock(block)
        | Block(_) => item->Internal.itemBlockHolder->Internal.setHolderBlock(block)
        | Transaction(_) => ()
        }
        Some(block)
      | Null => None
      }
      // An event's transaction and block may also be its own, inline.
      let (transaction, block) = switch item {
      | Event({payload}) => (
          payload->Internal.getPayloadTransaction->Nullable.toOption,
          payload->Internal.getPayloadBlock->Nullable.toOption,
        )
      | Transaction(_) | Block(_) => (transaction, block)
      }
      switch (ecosystem, transaction, block) {
      | (Evm, Some(transaction), Some(block)) =>
        transaction
        ->(Utils.magic: Internal.eventTransaction => Internal.blockHolder)
        ->Internal.setHolderBlock(block)
      | _ => ()
      }
    })
)

// Every built item as the item its handler receives, with its transaction and
// block.
let read = (rows: ChainBuffer.builtItems, ~context: context): array<Internal.item> =>
  ChainBuffer.readHandle(rows.handle, buffers => {
    let cursor = ref(0)
    let columns = Reading.columns(
      ~buffers,
      ~cursor,
      ~kinds=rows.items.kinds,
      ~elementKinds=rows.items.elementKinds,
      ~rows=rows.items.rows,
    )
    // Named as `ITEM_COLUMNS` in `chain_buffer/deliver.rs`.
    let column = name => columns->Array.getUnsafe(rows.items.names->Array.indexOf(name))
    let details = column("detail")
    let blockNumbers = column("blockNumber")
    let logIndexes = column("logIndex")
    let transactionIndexes = column("transactionIndex")
    let registrationIndexes = column("registrationIndex")
    let handlerSlots = column("handlerSlot")
    let contractRegisterSlots = column("contractRegisterSlot")
    let contractIndexes = column("contractIndex")
    let eventIndexes = column("eventIndex")
    let srcAddresses = column("srcAddress")
    let skipped = column("skipped")
    let tapePositions = column("tape")
    let params = []
    rows.params->Array.forEach(({registrationIndex, shape}) =>
      params->Array.setUnsafe(
        registrationIndex,
        shape->objectsOf(~tapes=rows.tapes, ~buffers, ~cursor),
      )
    )
    let fuel = rows.fuel->objectsOf(~tapes=rows.tapes, ~buffers, ~cursor)
    let svm = rows.svm->objectsOf(~tapes=rows.tapes, ~buffers, ~cursor)
    // `FORMAT_BITS` in `deliver.rs`: the format below, the row above.
    let detailRow = row => details->numberAt(row)->Float.toInt->Int.shiftRightUnsigned(3)
    let tapeAt = row => rows.tapes->Array.getUnsafe(tapePositions->numberAt(row)->Float.toInt)
    // A slot or a position, absent where the row's column is null.
    let optionalAt = (column, row) =>
      switch column->valueAt(row)->(Utils.magic: unknown => Null.t<float>) {
      | Value(value) => Some(value->Float.toInt)
      | Null => None
      }
    let callbackAt = (column, row) =>
      column
      ->optionalAt(row)
      ->Option.map(slot => context.registrations->HandlerRegister.callbackAt(slot))
    let eventConfigAt = row =>
      switch (contractIndexes->optionalAt(row), eventIndexes->optionalAt(row)) {
      | (Some(contractIndex), Some(eventIndex)) =>
        Some(
          (context.contracts->Array.getUnsafe(contractIndex)).events->Array.getUnsafe(eventIndex),
        )
      | _ => None
      }
    let blockHandlerSlotAt = row => handlerSlots->numberAt(row)->Float.toInt
    let items = Array.fromInitializer(~length=rows.items.rows, row => {
      let registrationIndex = registrationIndexes->numberAt(row)->Float.toInt
      switch details
      ->numberAt(row)
      ->Float.toInt
      ->Int.bitwiseAnd(7)
      ->(Utils.magic: int => format) {
      | EvmLog =>
        EvmEventItem.toInternalItem(
          // Not Float.toInt: its `| 0` wraps a log index above 2^31 - 1,
          // which some providers emit, into a negative one.
          ~logIndex=logIndexes->numberAt(row)->(Utils.magic: float => int),
          ~srcAddress=srcAddresses->valueAt(row),
          ~blockNumber=blockNumbers->numberAt(row)->Float.toInt,
          ~transactionIndex=transactionIndexes->numberAt(row)->Float.toInt,
          ~params=params
          ->Array.getUnsafe(registrationIndex)
          ->Array.getUnsafe(row->detailRow)
          ->(Utils.magic: dict<unknown> => Internal.eventParams),
          ~eventConfig=row->eventConfigAt->Option.getUnsafe,
          ~handler=handlerSlots->callbackAt(row),
          ~contractRegister=contractRegisterSlots->callbackAt(row),
          ~chainId=context.chainId,
        )
      | Transaction =>
        let slot = row->blockHandlerSlotAt
        Internal.Transaction({
          name: context.registrations->HandlerRegister.handlerNameAt(slot),
          handler: context.registrations->HandlerRegister.callbackAt(slot),
          chainId: context.chainId,
          blockNumber: blockNumbers->numberAt(row)->Float.toInt,
          transactionIndex: transactionIndexes->numberAt(row)->Float.toInt,
        })
      | Block =>
        let skipped: bool = skipped->valueAt(row)
        let slot = row->blockHandlerSlotAt
        Internal.Block({
          name: context.registrations->HandlerRegister.handlerNameAt(slot),
          handler: context.registrations->HandlerRegister.callbackAt(slot),
          chainId: context.chainId,
          blockNumber: blockNumbers->numberAt(row)->Float.toInt,
          skipped: ?(skipped ? Some(true) : None),
        })
      | FuelReceipt =>
        let item =
          fuel
          ->Array.getUnsafe(row->detailRow)
          ->(Utils.magic: dict<unknown> => FuelEventItem.item)
        item->FuelEventItem.toInternalItem(
          ~eventConfig=row->eventConfigAt->Option.getUnsafe,
          ~handler=handlerSlots->callbackAt(row),
          ~contractRegister=contractRegisterSlots->callbackAt(row),
          ~chainId=context.chainId,
        )
      | SvmInstruction =>
        let item =
          svm
          ->Array.getUnsafe(row->detailRow)
          ->(Utils.magic: dict<unknown> => SvmEventItem.item)
        item->SvmEventItem.toInternalItem(
          ~eventConfig=row->eventConfigAt->Option.getUnsafe,
          ~handler=handlerSlots->callbackAt(row),
          ~contractRegister=contractRegisterSlots->callbackAt(row),
          ~chainId=context.chainId,
        )
      | Decoded =>
        let item = tapeAt(row)->(Utils.magic: unknown => dict<unknown>)
        let set = (name, value: unknown) => item->Dict.set(name, value)
        switch item->Dict.getUnsafe("kind")->(Utils.magic: unknown => int) {
        | 0 =>
          set(
            "eventConfig",
            row->eventConfigAt->Option.getUnsafe->(Utils.magic: Internal.eventConfig => unknown),
          )
          switch handlerSlots->callbackAt(row) {
          | Some(handler: unknown) => set("handler", handler)
          | None => ()
          }
          switch contractRegisterSlots->callbackAt(row) {
          | Some(contractRegister: unknown) => set("contractRegister", contractRegister)
          | None => ()
          }
        | _ =>
          let slot = row->blockHandlerSlotAt
          set(
            "name",
            context.registrations
            ->HandlerRegister.handlerNameAt(slot)
            ->(Utils.magic: string => unknown),
          )
          set("handler", context.registrations->HandlerRegister.callbackAt(slot))
          set("chainId", context.chainId->(Utils.magic: ChainId.t => unknown))
        }
        item->(Utils.magic: dict<unknown> => Internal.item)
      }
    })
    let links = rows.links
    let linkColumns = Reading.columns(
      ~buffers,
      ~cursor,
      ~kinds=links.kinds,
      ~elementKinds=links.elementKinds,
      ~rows=links.rows,
    )
    // Named as `link_columns` in `deliver.rs`.
    let linkColumn = name => linkColumns->Array.getUnsafe(links.names->Array.indexOf(name))
    let transactions = switch rows.transactions {
    | Some(fieldRows) => fieldRows->fieldObjects(~buffers, ~cursor)
    | None => []
    }
    let blocks = switch rows.blocks {
    | Some(fieldRows) => fieldRows->fieldObjects(~buffers, ~cursor)
    | None => []
    }
    items->attach(
      {transactionRows: linkColumn("transactionRow"), blockRows: linkColumn("blockRow")},
      ~transactions,
      ~blocks,
      ~ecosystem=context.ecosystem,
    )
    items
  })
