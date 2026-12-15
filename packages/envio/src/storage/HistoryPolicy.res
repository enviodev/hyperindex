// Whether each chain's rows get history on a write, keyed by chain id, as Rust
// decided it for the write (`processing/writing.rs`).
type t = dict<bool>

let fromRuntime = (history: array<Runtime.chainHistory>): t => {
  let decided = Dict.make()
  history->Array.forEach(({chainId, shouldSaveHistory}) =>
    decided->ChainId.Dict.set(chainId, shouldSaveHistory)
  )
  decided
}

// Every chain the run indexes was decided for, so an absent one is a bug:
// answering `false` for it would silently leave the chain with nothing to roll
// back to.
let forChain = (t: t, chainId: ChainId.t): bool =>
  switch t->ChainId.Dict.dangerouslyGetNonOption(chainId) {
  | Some(saves) => saves
  | None =>
    JsError.throwWithMessage(
      `Internal error: no history decision for chain ${chainId->ChainId.toString}. The policy is decided for every chain the run indexes.`,
    )
  }

// A cross-chain group's rows are reachable by any chain's rollback, and only
// exist under one shared sequence, where every chain is decided alike.
let forScope = (t: t, ~scope: Internal.chainScope): bool =>
  switch scope {
  | Chain(chainId) => t->forChain(chainId)
  | CrossChain => t->Dict.valuesToArray->Array.some(saves => saves)
  }
