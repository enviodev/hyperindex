open Vitest

// The rules a per-chain sequence turns on, pinned where they are decided rather
// than through the storage that reads them.

let chain1 = 1->ChainId.fromInt
let chain137 = 137->ChainId.fromInt

let frontier = Frontier.fromEntries([(chain1, 9n), (chain137, 2n)])

// The ids a write hands its rollback diff and its batch come from this cursor.
// Under a shared sequence that is what makes them distinct across chains and
// above every committed id: a chain behind its sibling would otherwise be handed
// an id the sibling already used.
describe("CheckpointSequence.cursor", () => {
  it("Hands two chains distinct ids above every committed one under a shared sequence", t => {
    let cursor = CheckpointSequence.SharedAcrossChains->CheckpointSequence.cursor(~frontier)
    let ids = [chain1, chain137]->Array.map(chainId => cursor->CheckpointSequence.next(~chainId))
    t.expect((ids, cursor.frontier->Frontier.entries)).toEqual((
      [10n, 11n],
      [(chain1, 10n), (chain137, 11n)],
    ))
  })

  it("Continues each chain's own count under per-chain sequences", t => {
    let cursor = CheckpointSequence.PerChain->CheckpointSequence.cursor(~frontier)
    let ids = [chain1, chain137]->Array.map(chainId => cursor->CheckpointSequence.next(~chainId))
    t.expect(ids).toEqual([10n, 3n])
  })
})
