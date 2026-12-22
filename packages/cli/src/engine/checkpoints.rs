//! Where each chain's written checkpoints stand inside the reorg window. The
//! write hands checkpoint ids out; processing only tracks the ones it
//! committed, to tell a prune how far back it may go and a rollback where the
//! chain stops.

/// One chain's share of the checkpoints a write committed, as columns of the
/// same length.
#[derive(Clone, Debug, Default)]
pub(crate) struct WrittenOnChain {
    ids: Vec<i64>,
    block_numbers: Vec<i64>,
}

impl WrittenOnChain {
    pub(crate) fn push(&mut self, id: i64, block_number: i64) {
        self.ids.push(id);
        self.block_numbers.push(block_number);
    }
}

/// The checkpoints a chain still has inside the reorg window, tracked in
/// memory: cheap here, while a database would have to scan for them.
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

    pub(crate) fn last_block(&self) -> Option<i64> {
        self.checkpoint_block_numbers.last().copied()
    }

    /// Takes in the checkpoints a write committed for this chain, in id order,
    /// and drops the ones below the safe checkpoint.
    pub(crate) fn update_on_write(&mut self, source_block_number: i64, written: &WrittenOnChain) {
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
        checkpoint_ids.extend_from_slice(&written.ids);
        checkpoint_block_numbers.extend_from_slice(&written.block_numbers);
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

    #[test]
    fn a_write_keeps_the_checkpoints_from_the_safe_one_on_and_appends_its_own() {
        let mut tracking =
            SafeCheckpointTracking::new(10, true, vec![1, 2, 3], vec![100, 105, 110]).unwrap();
        let mut written = WrittenOnChain::default();
        written.push(7, 120);
        written.push(9, 121);
        tracking.update_on_write(116, &written);
        assert_eq!(
            (tracking.checkpoint_ids, tracking.checkpoint_block_numbers),
            (vec![2, 3, 7, 9], vec![105, 110, 120, 121])
        );
    }
}
