//! Whether each chain's rows get history on a write. History is only kept for
//! what a rollback could reach: under one shared sequence any chain's
//! rollback reaches every chain's rows, so the run decides together; with a
//! counter per chain only the chain's own rollback reaches its rows.

use std::collections::BTreeMap;

use anyhow::{Result, anyhow};

use super::commits::Sequence;

#[derive(Clone, Copy, Debug)]
pub(crate) struct HistoryPolicy {
    pub(crate) save_full_history: bool,
    pub(crate) sequence: Sequence,
}

/// Each chain's decision, keyed by chain id.
pub(crate) type History = BTreeMap<u64, bool>;

impl HistoryPolicy {
    /// From whether each chain is inside its reorg window.
    pub(crate) fn decide(self, should_save_history: &[(u64, bool)]) -> History {
        let any_chain_saves = should_save_history.iter().any(|&(_, saves)| saves);
        should_save_history
            .iter()
            .map(|&(chain_id, saves)| {
                let keeps = if self.save_full_history {
                    true
                } else {
                    match self.sequence {
                        Sequence::SharedAcrossChains => any_chain_saves,
                        Sequence::PerChain => saves,
                    }
                };
                (chain_id, keeps)
            })
            .collect()
    }

    /// Whether a run has stale history to prune at all: history it keeps but
    /// doesn't keep forever.
    pub(crate) fn may_prune(self, any_chain_saves_history: bool) -> bool {
        !self.save_full_history && any_chain_saves_history
    }
}

/// Every chain the run indexes was decided for, so an absent one is a bug:
/// answering `false` for it would leave the chain with nothing to roll back
/// to.
pub(crate) fn for_chain(history: &History, chain_id: u64) -> Result<bool> {
    history.get(&chain_id).copied().ok_or_else(|| {
        anyhow!(
            "Internal error: no history decision for chain {chain_id}. The policy is decided for \
             every chain the run indexes."
        )
    })
}

/// A cross-chain scope's rows are reachable by any chain's rollback.
pub(crate) fn for_scope(history: &History, chain_id: Option<u64>) -> Result<bool> {
    match chain_id {
        Some(chain_id) => for_chain(history, chain_id),
        None => Ok(history.values().any(|&keeps| keeps)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAVES: [(u64, bool); 2] = [(1, true), (137, false)];

    #[test]
    fn a_shared_sequence_keeps_every_chain_s_history_once_any_chain_saves() {
        let policy = |save_full_history, sequence| HistoryPolicy {
            save_full_history,
            sequence,
        };
        assert_eq!(
            [
                policy(false, Sequence::SharedAcrossChains).decide(&SAVES),
                policy(false, Sequence::PerChain).decide(&SAVES),
                policy(true, Sequence::PerChain).decide(&[(1, false)]),
                policy(false, Sequence::SharedAcrossChains).decide(&[(1, false), (137, false)]),
            ],
            [
                History::from([(1, true), (137, true)]),
                History::from([(1, true), (137, false)]),
                History::from([(1, true)]),
                History::from([(1, false), (137, false)]),
            ]
        );
    }

    #[test]
    fn a_cross_chain_scope_keeps_history_when_any_chain_does() {
        let history = History::from(SAVES);
        assert_eq!(
            (
                for_scope(&history, None).unwrap(),
                for_scope(&history, Some(137)).unwrap(),
                for_scope(&history, Some(10)).unwrap_err().to_string(),
            ),
            (
                true,
                false,
                "Internal error: no history decision for chain 10. The policy is decided for \
                 every chain the run indexes."
                    .to_string()
            )
        );
    }

    #[test]
    fn only_history_kept_but_not_forever_is_pruned() {
        let policy = |save_full_history| HistoryPolicy {
            save_full_history,
            sequence: Sequence::PerChain,
        };
        assert_eq!(
            [
                policy(false).may_prune(true),
                policy(false).may_prune(false),
                policy(true).may_prune(true),
            ],
            [true, false, false]
        );
    }
}
