// One row of an entity, looked up in Rust's memory as a handler asks for it.

type found =
  // Only storage can say.
  | Unknown
  | Known(option<Internal.entity>)

let find = (
  runtime: Runtime.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  entityId,
) =>
  switch runtime->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=entityId->LoadFilter.idTextOrThrow(~table=entityConfig.table),
  ) {
  | Undefined => Unknown
  | Null => Known(None)
  | Value(values) => Known(Some((entityConfig.table->EntityBuilder.of_)(values)))
  }
