// How checkpoint ids are handed out. A schema with a cross-chain entity has
// rows any chain's reorg can reach, so its checkpoints have to be comparable
// across chains and come from one shared counter. Without one, no chain can
// touch another's rows, and each gets a counter of its own — which is what lets
// a rollback, a prune or a resume name one chain without saying anything about
// the others.
type t =
  | SharedAcrossChains
  | PerChain

let fromEntities = (entities: array<Internal.entityConfig>) =>
  entities->Array.some(entityConfig => entityConfig.crossChain) ? SharedAcrossChains : PerChain

// Where a chain stands: under one shared counter that is wherever the counter
// got to, whichever chain moved it last.
let position = (sequence: t, frontier: Frontier.t, ~chainId) =>
  switch sequence {
  | SharedAcrossChains => frontier->Frontier.max
  | PerChain => frontier->Frontier.get(chainId)
  }

// Hands out the ids of one write, starting from where the frontier left each
// chain. Under `SharedAcrossChains` the ids come from a single run of the counter, so they
// interleave across chains in allocation order; under `PerChain` each chain
// continues its own.
type cursor = {sequence: t, frontier: Frontier.t}

let cursor = (sequence: t, ~frontier: Frontier.t) => {sequence, frontier: frontier->Frontier.copy}

let next = (cursor, ~chainId): Internal.checkpointId => {
  let checkpointId = cursor.sequence->position(cursor.frontier, ~chainId)->BigInt.add(1n)
  cursor.frontier->Frontier.set(chainId, checkpointId)
  checkpointId
}

// The checkpoint id each chain's rows are compared against in a query,
// together with the sequence that decides how the comparison is rendered.
type checkpointBoundsByChain = {sequence: t, byChain: Frontier.t}
