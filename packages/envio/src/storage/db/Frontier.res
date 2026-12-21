// Where each chain stands in its checkpoint sequence.
type t = dict<Internal.checkpointId>

let empty = (): t => Dict.make()

let fromEntries = (entries: array<(ChainId.t, Internal.checkpointId)>): t => {
  let frontier = Dict.make()
  entries->Array.forEach(((chainId, checkpointId)) =>
    frontier->ChainId.Dict.set(chainId, checkpointId)
  )
  frontier
}

// Whether the frontier names the chain at all. A rollback frontier names only
// the chains it moved, and "no id" is not the same answer as "id zero" there.
let find = (frontier: t, chainId): option<Internal.checkpointId> =>
  frontier->ChainId.Dict.dangerouslyGetNonOption(chainId)

let mergeMax = (a: t, b: t): t => Utils.Dict.mergeWith(a, b, Pervasives.max)
