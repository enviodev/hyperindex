// How checkpoint ids are handed out. A schema with a cross-chain entity has
// rows any chain's reorg can reach, so its checkpoints have to be comparable
// across chains and come from one shared counter. Without one, no chain can
// touch another's rows, and each gets a counter of its own, which is what lets
// a rollback, a prune or a resume name one chain without saying anything about
// the others.
type t =
  | SharedAcrossChains
  | PerChain

let fromEntities = (entities: array<Internal.entityConfig>) =>
  entities->Array.some(entityConfig => entityConfig.crossChain) ? SharedAcrossChains : PerChain
