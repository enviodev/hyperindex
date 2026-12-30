// The block a change belongs to, as a plain number. Two markers stand for
// changes that no block made. A real block is never negative, so a marker can't
// be mistaken for one.
@unboxed
type t =
  // A row read from storage: always written, never history.
  | @as(-1) LoadedFromDb
  // What an onRollback handler sent: the write gives it the checkpoint of the
  // rollback's diff.
  | @as(-2) RollbackDiff
  | Block(int)
