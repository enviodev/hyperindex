//! What had the process killed: memory taken too fast for its thread to be cut
//! off in time. The next process finds what ran then (`RunningBatch`), and looks
//! for the block from start to start: with one thread and one block at a time,
//! and then with its chain stopped at the block that does it. That is three
//! kills at most, as a hosting platform gives up on an indexer after a few.
//! Something else may have ended one of them, but the block gets another try
//! whenever the indexer is started again in order.

use super::ProcessingSettings;
use super::batch::Batch;
use super::cut_off_threads::SMALLER_BY;
use super::indexing_error::Cause;
use super::process::SavedAsRunning;
use super::state::{ChainState, IndexerState};
use super::tasks::Lent;
use crate::fetching::chain::Chain;
use crate::js_number::u64_to_js;
use crate::running_batch::RunningBatch;

impl ChainState {
    /// Something among the blocks it is at had the process killed, and it
    /// isn't known yet which one.
    pub(super) fn is_looking_for_a_block(&self) -> bool {
        self.killed_around.is_some() && self.indexing_error.is_none()
    }

    pub(super) fn has_ended_the_process(&self) -> bool {
        self.killed_around
            .as_ref()
            .is_some_and(|killed| killed.is_on_its_own)
    }
}

impl IndexerState {
    /// The process may have ended on the very blocks a resumed chain goes on
    /// with, so it doesn't meet them all at once again. The usual size is a few
    /// batches away.
    pub(super) fn resume_with_small_batches(
        &mut self,
        chains: &[Chain],
        settings: &ProcessingSettings,
        left_running: Vec<RunningBatch>,
    ) {
        let resumed = self.chains.iter_mut();
        for chain_state in resumed.filter(|chain| chain.num_events_processed > 0.) {
            chain_state.item_limit = Some((settings.batch_size / SMALLER_BY).max(1));
        }
        for killed in left_running {
            let killed_chain = self
                .chains
                .iter_mut()
                .zip(chains)
                .find(|(_, chain)| u64_to_js(chain.config.chain_id) == killed.chain_id);
            if let Some((chain_state, _)) = killed_chain
                // It was written before the process ended.
                && chain_state.committed_progress_block_number < killed.to_block
            {
                // Getting there in steps would take a kill for each.
                chain_state.item_limit = Some(1);
                chain_state.killed_around = Some(killed);
            }
        }
    }

    pub(super) fn stop_at_blocks_that_end_the_process(&mut self, lent: &Lent) {
        for chain_index in 0..self.chains.len() {
            let chain_state = &self.chains[chain_index];
            if let Some(killed) = &chain_state.killed_around
                && chain_state.has_ended_the_process()
            {
                let from_block = killed.from_block;
                self.stop_at_block(lent, chain_index, from_block, Cause::KilledProcess);
            }
        }
    }

    /// The next batch may have the process killed, which loses what isn't
    /// written: the start that stops the chain at the block would leave out
    /// those before it.
    pub(super) fn would_lose_blocks_to_a_kill(&self, lent: &Lent, thread_index: usize) -> bool {
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .any(|&chain_index| {
                self.chains[chain_index].is_looking_for_a_block()
                    && self
                        .commits
                        .ids
                        .has_unwritten(lent.chains[chain_index].config.chain_id)
            })
    }

    /// What the thread is to save before it runs the batch: each chain's first,
    /// and those that may be what has the process killed. The rest go without,
    /// as a save takes a trip to storage.
    pub(super) fn save_as_running(
        &mut self,
        lent: &Lent,
        thread_index: usize,
        batch: &Batch,
    ) -> Option<SavedAsRunning> {
        if !lent.settings.saves_running_batches {
            return None;
        }
        let is_looking_for_a_block = self.chains.iter().any(ChainState::is_looking_for_a_block);
        let is_worth_saving = batch.chains.iter().any(|chain_items| {
            lent.chain_index(chain_items.chain_id)
                .is_some_and(|chain_index| {
                    let chain_state = &self.chains[chain_index];
                    chain_state.item_limit.is_some() || !chain_state.has_saved_running_batch
                })
        });
        if !is_looking_for_a_block && !is_worth_saving {
            return None;
        }
        let mut running = Vec::with_capacity(batch.chains.len());
        for chain_items in &batch.chains {
            let (Some(chain_index), Some(first), Some(last)) = (
                lent.chain_index(chain_items.chain_id),
                chain_items.items.meta.first(),
                chain_items.items.meta.last(),
            ) else {
                continue;
            };
            let chain_state = &mut self.chains[chain_index];
            chain_state.has_saved_running_batch = true;
            let from_block = u64_to_js(first.block_number);
            let to_block = u64_to_js(last.block_number);
            running.push(RunningBatch {
                chain_id: u64_to_js(chain_items.chain_id),
                from_block,
                to_block,
                is_on_its_own: chain_state.is_looking_for_a_block()
                    && chain_state.item_limit == Some(1),
            });
        }
        let ended_chain_ids = self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .filter(|&&chain_index| {
                let chain_state = &self.chains[chain_index];
                chain_state.has_saved_running_batch && !chain_state.has_block_that_does_not_fit()
            })
            .map(|&chain_index| u64_to_js(lent.chains[chain_index].config.chain_id))
            .filter(|&chain_id| running.iter().all(|batch| batch.chain_id != chain_id))
            .collect();
        Some(SavedAsRunning {
            ended_chain_ids,
            running,
        })
    }
}
