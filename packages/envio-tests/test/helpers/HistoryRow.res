// An entity history row as the database holds it, keyed by the checkpoint the
// write gave it. Handlers stamp a change with its block; the write turns that
// block into this id.
@tag("type")
type t<'entity> =
  | @as("SET") Set({entityId: EntityId.t, entity: 'entity, checkpointId: bigint})
  | @as("DELETE") Delete({entityId: EntityId.t, checkpointId: bigint})

@get external getEntityId: t<'entity> => EntityId.t = "entityId"
@get external getCheckpointId: t<'entity> => bigint = "checkpointId"
