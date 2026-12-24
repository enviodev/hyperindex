// The rows the runs ahead of the front work with: what they changed themselves,
// and what they have read into Rust's memory, for the front to find there. None
// of it ever reaches a run at the front.

type read = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  // Of the nearest event that asks for it.
  mutable position: float,
  keys: array<string>,
  ids: array<EntityId.t>,
  // Settled once it is over, with whether storage answered. Never rejects.
  landed: promise<bool>,
  resolve: bool => unit,
}

// A change of a run ahead, with its event's position.
type change = {position: float, entity: option<Internal.entity>}

type t = {
  hostState: HostState.t,
  // By entity, then by `keyOf`: the read bringing the row, collected or sent.
  inFlight: Map.t<Internal.entityConfig, Map.t<string, read>>,
  // Not sent yet, at most one per entity and scope.
  mutable collected: array<read>,
  mutable isSendAsked: bool,
  // By entity, then by `keyOf`.
  changes: Map.t<Internal.entityConfig, Map.t<string, change>>,
}

// More are split, for their queries to run beside each other.
let maxIdsPerRead = 1000

let make = (~hostState): t => {
  hostState,
  inFlight: Map.make(),
  collected: [],
  isSendAsked: false,
  changes: Map.make(),
}

let keyOf = (~scope: Internal.chainScope, ~entityKey) =>
  switch scope {
  | CrossChain => entityKey
  | Chain(chainId) => `${chainId->ChainId.toString}:${entityKey}`
  }

let ofEntity = (byEntity, entityConfig: Internal.entityConfig) =>
  switch byEntity->Map.get(entityConfig) {
  | Some(byKey) => byKey
  | None =>
    let byKey = Map.make()
    byEntity->Map.set(entityConfig, byKey)
    byKey
  }

let change = (rows: t, ~entityConfig, ~scope, ~entityKey, ~position, entity) => {
  let changes = rows.changes->ofEntity(entityConfig)
  let key = keyOf(~scope, ~entityKey)
  switch changes->Map.get(key) {
  | Some({position: latest}) if latest > position => ()
  | _ => changes->Map.set(key, {position, entity})
  }
}

// What an event before the one at `position` changed the row to.
let changed = (rows: t, ~entityConfig, ~scope, ~entityKey, ~position) =>
  switch rows.changes->Map.get(entityConfig) {
  | Some(changes) if changes->Map.size > 0 =>
    switch changes->Map.get(keyOf(~scope, ~entityKey)) {
    | Some(change) if change.position < position => Some(change)
    | _ => None
    }
  | _ => None
  }

// The front passed the event that made the change, or it is not to run.
let forgetChange = (rows: t, ~entityConfig, ~scope, ~entityKey, ~position) =>
  switch rows.changes->Map.get(entityConfig) {
  | Some(changes) =>
    let key = keyOf(~scope, ~entityKey)
    switch changes->Map.get(key) {
    | Some({position: latest}) if latest === position => changes->Map.delete(key)->ignore
    | _ => ()
    }
  | None => ()
  }

let send = async (rows: t, read: read) => {
  let {hostState} = rows
  let {entityConfig, scope, ids} = read
  let {table} = entityConfig
  let brought = try await hostState->HostState.bringRows(
    ~position=read.position,
    {
      entity: entityConfig.index,
      chainId: ?(scope->Internal.chainScopeChainId),
      conditions: LoadFilter.make(
        ~filter=EntityFilter.byIds(
          ids->(Utils.magic: array<EntityId.t> => array<string>),
        )->EntityFilter.scoped(~table, ~scope),
        ~table,
        ~column=field => field.pgDbFieldName,
      ),
    },
  ) catch {
  // A run at the front that asks for the same is told why.
  | _ => false
  }
  let reads = rows.inFlight->ofEntity(entityConfig)
  read.keys->Array.forEach(key => reads->Map.delete(key)->ignore)
  read.resolve(brought)
}

let sendCollected = (rows: t) =>
  if rows.collected->Utils.Array.notEmpty {
    let reads = rows.collected
    rows.collected = []
    reads->Array.forEach(read => rows->send(read)->Promise.ignore)
  }

let collectedRead = (rows: t, ~entityConfig, ~scope, ~position) =>
  switch rows.collected->Array.find(read =>
    read.entityConfig === entityConfig && read.scope === scope
  ) {
  | Some(read) =>
    read.position = Math.min(read.position, position)
    read
  | None =>
    let resolveRef = ref(_ => ())
    let landed = Promise.make((resolve, _) => resolveRef := resolve)
    let read = {
      entityConfig,
      scope,
      position,
      keys: [],
      ids: [],
      landed,
      resolve: resolveRef.contents,
    }
    rows.collected->Array.push(read)->ignore
    read
  }

// The front asks for the row: settled once the read that brings it is over, which
// waits for no other from here on. None when there is no such read.
let hurry = (rows: t, ~entityConfig, ~scope, ~entityKey) =>
  switch rows.inFlight->Map.get(entityConfig) {
  | Some(reads) if reads->Map.size > 0 =>
    switch reads->Map.get(keyOf(~scope, ~entityKey)) {
    | Some({position, landed}) =>
      rows->sendCollected
      rows.hostState->HostState.hurryRows(~position)
      Some(landed)
    | None => None
    }
  | _ => None
  }

// Has the row read into Rust's memory. Settled once that is over, with whether
// storage answered. The row may still be unknown then: Rust keeps no row a
// batch may have changed meanwhile.
let bring = (rows: t, ~entityConfig, ~scope, ~entityKey, ~position, entityId) => {
  let reads = rows.inFlight->ofEntity(entityConfig)
  let key = keyOf(~scope, ~entityKey)
  switch reads->Map.get(key) {
  | Some({landed}) => landed
  | None =>
    let read = rows->collectedRead(~entityConfig, ~scope, ~position)
    read.keys->Array.push(key)->ignore
    read.ids->Array.push(entityId)->ignore
    reads->Map.set(key, read)
    if read.ids->Array.length >= maxIdsPerRead {
      rows.collected = rows.collected->Array.filter(other => other !== read)
      rows->send(read)->Promise.ignore
    } else if !rows.isSendAsked {
      rows.isSendAsked = true
      NodeJs.setImmediate(() => {
        rows.isSendAsked = false
        rows->sendCollected
      })
    }
    read.landed
  }
}
