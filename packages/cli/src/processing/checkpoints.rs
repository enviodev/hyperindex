//! How checkpoint ids are handed out and where each chain stands in them.
//! `CheckpointSequence`, `Frontier` and `SafeCheckpointTracking`, ported as
//! they were.

use std::collections::BTreeMap;

/// The id a chain that has committed nothing stands at.
pub(crate) const INITIAL_CHECKPOINT_ID: i64 = 0;

/// A schema with a cross-chain entity has rows any chain's reorg can reach, so
/// its checkpoints have to be comparable across chains and come from one
/// shared counter. Without one, each chain gets a counter of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CheckpointSequence {
    SharedAcrossChains,
    PerChain,
}

/// Where each chain stands in its checkpoint sequence. A chain it doesn't
/// name has committed nothing yet.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Frontier(BTreeMap<u64, i64>);

impl Frontier {
    pub(crate) fn from_entries(entries: impl IntoIterator<Item = (u64, i64)>) -> Frontier {
        Frontier(entries.into_iter().collect())
    }

    pub(crate) fn get(&self, chain_id: u64) -> i64 {
        self.0
            .get(&chain_id)
            .copied()
            .unwrap_or(INITIAL_CHECKPOINT_ID)
    }

    pub(crate) fn set(&mut self, chain_id: u64, checkpoint_id: i64) {
        self.0.insert(chain_id, checkpoint_id);
    }

    pub(crate) fn max(&self) -> i64 {
        self.0
            .values()
            .copied()
            .max()
            .unwrap_or(INITIAL_CHECKPOINT_ID)
    }

    pub(crate) fn merge_max(&mut self, other: &Frontier) {
        for (&chain_id, &checkpoint_id) in &other.0 {
            let entry = self.0.entry(chain_id).or_insert(checkpoint_id);
            *entry = (*entry).max(checkpoint_id);
        }
    }
}

impl CheckpointSequence {
    /// Where a chain stands: under one shared counter that is wherever the
    /// counter got to, whichever chain moved it last.
    pub(crate) fn position(self, frontier: &Frontier, chain_id: u64) -> i64 {
        match self {
            CheckpointSequence::SharedAcrossChains => frontier.max(),
            CheckpointSequence::PerChain => frontier.get(chain_id),
        }
    }
}

/// Hands out the ids of one batch, starting from where the frontier left each
/// chain. Under `SharedAcrossChains` the ids come from a single run of the
/// counter, so they interleave across chains in allocation order; under
/// `PerChain` each chain continues its own.
pub(crate) struct CheckpointCursor {
    sequence: CheckpointSequence,
    frontier: Frontier,
}

impl CheckpointCursor {
    pub(crate) fn new(sequence: CheckpointSequence, frontier: &Frontier) -> CheckpointCursor {
        CheckpointCursor {
            sequence,
            frontier: frontier.clone(),
        }
    }

    pub(crate) fn next(&mut self, chain_id: u64) -> i64 {
        let checkpoint_id = self.sequence.position(&self.frontier, chain_id) + 1;
        self.frontier.set(chain_id, checkpoint_id);
        checkpoint_id
    }
}

/// The checkpoints a chain still has inside the reorg window, tracked in
/// memory: cheap here, while a database would have to scan for them. It is
/// what tells a prune how far back it may go.
#[derive(Clone, Debug)]
pub(crate) struct SafeCheckpointTracking {
    checkpoint_ids: Vec<i64>,
    checkpoint_block_numbers: Vec<i64>,
    max_reorg_depth: i64,
}

impl SafeCheckpointTracking {
    /// Tracks nothing for a chain that never rolls back.
    pub(crate) fn new(
        max_reorg_depth: i64,
        should_rollback_on_reorg: bool,
        checkpoint_ids: Vec<i64>,
        checkpoint_block_numbers: Vec<i64>,
    ) -> Option<SafeCheckpointTracking> {
        (max_reorg_depth > 0 && should_rollback_on_reorg).then_some(SafeCheckpointTracking {
            checkpoint_ids,
            checkpoint_block_numbers,
            max_reorg_depth,
        })
    }

    pub(crate) fn safe_checkpoint_id(&self, source_block_number: i64) -> Option<i64> {
        // The first block reorg detection compares is itself reorgable, so the
        // safe block is the one below it.
        let safe_block_number = source_block_number - self.max_reorg_depth - 1;
        let first_block = *self.checkpoint_block_numbers.first()?;
        if first_block > safe_block_number {
            return None;
        }
        let above = self
            .checkpoint_block_numbers
            .iter()
            .skip(1)
            .position(|block_number| *block_number > safe_block_number);
        match above {
            Some(offset) => Some(self.checkpoint_ids[offset]),
            None => self.checkpoint_ids.last().copied(),
        }
    }

    pub(crate) fn update_on_new_batch(
        &mut self,
        source_block_number: i64,
        chain_id: u64,
        batch_checkpoint_ids: &[i64],
        batch_checkpoint_block_numbers: &[i64],
        batch_checkpoint_chain_ids: &[u64],
    ) {
        let safe_checkpoint_id = self.safe_checkpoint_id(source_block_number).unwrap_or(0);
        let mut checkpoint_ids = Vec::new();
        let mut checkpoint_block_numbers = Vec::new();
        for (checkpoint_id, block_number) in self
            .checkpoint_ids
            .iter()
            .zip(&self.checkpoint_block_numbers)
        {
            if *checkpoint_id >= safe_checkpoint_id {
                checkpoint_ids.push(*checkpoint_id);
                checkpoint_block_numbers.push(*block_number);
            }
        }
        for index in 0..batch_checkpoint_ids.len() {
            if batch_checkpoint_chain_ids[index] == chain_id {
                checkpoint_ids.push(batch_checkpoint_ids[index]);
                checkpoint_block_numbers.push(batch_checkpoint_block_numbers[index]);
            }
        }
        self.checkpoint_ids = checkpoint_ids;
        self.checkpoint_block_numbers = checkpoint_block_numbers;
    }

    pub(crate) fn rollback(&mut self, target_block_number: i64) {
        let kept: Vec<(i64, i64)> = self
            .checkpoint_ids
            .iter()
            .zip(&self.checkpoint_block_numbers)
            .filter(|(_, block_number)| **block_number <= target_block_number)
            .map(|(checkpoint_id, block_number)| (*checkpoint_id, *block_number))
            .collect();
        self.checkpoint_ids = kept.iter().map(|(id, _)| *id).collect();
        self.checkpoint_block_numbers = kept.iter().map(|(_, block)| *block).collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shared_cursor_interleaves_ids_across_chains() {
        let mut cursor = CheckpointCursor::new(
            CheckpointSequence::SharedAcrossChains,
            &Frontier::from_entries([(1, 5), (2, 3)]),
        );
        assert_eq!([cursor.next(2), cursor.next(1), cursor.next(2)], [6, 7, 8]);
    }

    #[test]
    fn a_per_chain_cursor_continues_each_chain() {
        let mut cursor = CheckpointCursor::new(
            CheckpointSequence::PerChain,
            &Frontier::from_entries([(1, 5)]),
        );
        assert_eq!([cursor.next(2), cursor.next(1), cursor.next(2)], [1, 6, 2]);
    }

    #[test]
    fn the_safe_checkpoint_is_the_last_one_at_or_below_the_safe_block() {
        let tracking =
            SafeCheckpointTracking::new(10, true, vec![1, 2, 3], vec![100, 105, 110]).unwrap();
        assert_eq!(
            [
                tracking.safe_checkpoint_id(105),
                tracking.safe_checkpoint_id(116),
                tracking.safe_checkpoint_id(200),
            ],
            [None, Some(2), Some(3)]
        );
    }
}
