// One row of an entity, looked up in Rust's memory as a handler asks for it.

type found =
  // Only storage can say.
  | Unknown
  | Known(option<Internal.entity>)

// A run ahead asks `wantedUntil` its event's position: memory keeps the row until
// the front got there.
let find = (
  runtime: Runtime.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~wantedUntil=0.,
  entityId,
) =>
  switch runtime->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=entityId->LoadFilter.idTextOrThrow(~table=entityConfig.table),
    ~wantedUntil,
  ) {
  | Undefined => Unknown
  | Null => Known(None)
  | Value(values) => Known(Some((entityConfig.table->EntityBuilder.of_)(values)))
  }
