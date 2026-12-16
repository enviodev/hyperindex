// Binding to the Rust `ChainBuffer` napi class: one chain's fetched rows,
// from the moment a source returns them until the chain removes them. It keeps
// no processing state; the chain says which range a build reads and when
// processed rows go.
type t = BufferPage.buffer

module Page = BufferPage

// The columns of one arena, as `Reading` builds its views from them.
type arenaShape = {
  names: array<string>,
  kinds: array<Reading.kind>,
  elementKinds: array<Null.t<Reading.kind>>,
  rows: int,
}

// An EVM log's params, grouped by `paramsGroup`.
type paramsShape = {group: int, shape: arenaShape}

// A build's transactions or blocks: an arena with a row each and a column per
// selected field, the nested fields beside it.
type fieldRows = {
  shape: arenaShape,
  accessList?: array<Nullable.t<unknown>>,
  authorizationList?: array<Nullable.t<unknown>>,
  accountActivities?: array<Nullable.t<unknown>>,
}

// Items built from the buffer: the arenas behind `handle` hold `items`, each
// registration's `params`, `fuel`, `svm`, `links`, then `transactions` and
// `blocks` when present.
type builtItems = {
  handle: int,
  items: arenaShape,
  params: array<paramsShape>,
  fuel: arenaShape,
  svm: arenaShape,
  links: arenaShape,
  transactions: option<fieldRows>,
  blocks: option<fieldRows>,
  tapes: array<unknown>,
  // The last block the items cover whole.
  lastBlock: option<int>,
}

@send external lendRowsRaw: (Core.chainBufferCtor, int) => array<ArrayBuffer.t> = "lendRows"
@send
external releaseRowsRaw: (Core.chainBufferCtor, int, array<ArrayBuffer.t>) => unit = "releaseRows"

// Reads the arenas Rust holds under `handle` with `f`, then hands their
// buffers back, whether or not `f` throws. Nothing may keep a view into them.
let readHandle = (handle, f: array<ArrayBuffer.t> => 'a): 'a => {
  let ctor = Core.getAddon().chainBuffer
  let buffers = ctor->lendRowsRaw(handle)
  let result = try f(buffers) catch {
  | exn =>
    ctor->releaseRowsRaw(handle, buffers)
    throw(exn)
  }
  ctor->releaseRowsRaw(handle, buffers)
  result
}
