//! What follows a handler thread running out of memory. What it ran is cut off
//! (`heap_guard`), so its chains go back to their last finished batch, whose
//! next rows the buffer still holds, and go on on another thread with fewer
//! items at a time. A chain whose block doesn't fit even on its own, twice,
//! stops at that block (`indexing_error`). A thread whose handler threw is cut
//! off the same way, but the error names the block, so its chain stops there at
//! once.
//!
//! What can't be cut off in time gets the process killed. The next one finds
//! what ran then (`RunningBatch`), and goes through the same steps from start to
//! start: one thread and one block at a time, and then the chain stopped at the
//! block that does it. That is three kills at most, as a hosting platform gives
//! up on an indexer after a few: something else may have ended one of them, but
//! the block gets another try whenever the indexer is started again in order.

use std::collections::BTreeMap;

use serde_json::json;

use super::ProcessingSettings;
use super::batch::Batch;
use super::indexing_error::Cause;
use super::process::{BatchRun, CutOffBy, Lifetime, SavedAsRunning};
use super::state::{ChainState, IndexerState, Phase, Reorg};
use super::tasks::{Failure, Lent, Task};
use crate::fetching::chain::Chain;
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::logger::Level;
use crate::running_batch::RunningBatch;

/// A batch that didn't fit is cut to one of this many parts: each try costs as
/// long as filling the memory takes.
const SMALLER_BY: u32 = 16;
/// After one didn't fit, each that does makes the next larger by one of this
/// many parts: slow enough to stay below what doesn't fit for a while.
const GROWS_BY: u32 = 8;

pub(super) const CANNOT_MOVE_MESSAGE: &str = "The handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again.";

const HANDLER_THREW_MESSAGE: &str = "A handler threw the error above, and the handler files load on no other thread to go on on. Fix the handler and start the indexer again.";

const ROLLBACK_MESSAGE: &str = "The rows a reorg brings back need more memory than there is. Give the indexer more memory, and start it again.";
/// How often loading a rollback again may run out of memory. It can't be done in
/// smaller parts, but the first thread may have been full of something else.
const ROLLBACK_REPEATS: u32 = 2;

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
                is_on_its_own: chain_state.item_limit == Some(1),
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

    /// Asked by whichever of its unanswered requests, or the thread itself,
    /// comes first. A thread whose handler threw goes the same way as one out of
    /// memory: what the failed run changed in its memory goes with it.
    pub(super) fn cut_off_handler_thread(
        &mut self,
        lent: &Lent,
        thread_index: usize,
        by: CutOffBy,
    ) {
        if self.stopped {
            return;
        }
        if matches!(
            self.handler_threads[thread_index].lifetime,
            Lifetime::Running | Lifetime::GivingUpChains
        ) {
            if !self.can_go_on_without(lent, thread_index) {
                let message = match by {
                    CutOffBy::OutOfMemory => CANNOT_MOVE_MESSAGE,
                    CutOffBy::HandlerThatThrew(_) => HANDLER_THREW_MESSAGE,
                };
                self.fail(lent, Failure::new(message, None));
                return;
            }
            let thread = &mut self.handler_threads[thread_index];
            if thread.is_repeating_rollback
                && let Some(rollback) = &mut thread.pending_rollback
            {
                rollback.repeats_out_of_memory += 1;
                if rollback.repeats_out_of_memory == ROLLBACK_REPEATS {
                    self.fail(lent, Failure::new(ROLLBACK_MESSAGE, None));
                    return;
                }
            }
            self.end_storage_wait(thread_index, lent.now_ms);
            let thread = &mut self.handler_threads[thread_index];
            thread.lifetime = Lifetime::TakingBackUnfinishedWork;
            thread.stalled_on_fetch.settle(lent.now_ms);
            thread.cut_off_by = Some(by);
            if by == CutOffBy::OutOfMemory {
                self.counters.handlers_out_of_memory_count += 1;
                self.start_no_more_threads_for_now(lent);
            }
        }
        self.take_back_unfinished_work(lent, thread_index);
    }

    /// A batch cut off: nothing of it was staged.
    pub(super) fn take_back_batch(&mut self, lent: &Lent, run: BatchRun, by: CutOffBy) {
        let thread = &mut self.handler_threads[run.thread_index];
        for chain_items in &run.batch.chains {
            if let (Some(chain_index), Some(first)) = (
                lent.chain_index(chain_items.chain_id),
                chain_items.items.meta.first(),
            ) {
                let block_number = crate::js_number::u64_to_js(first.block_number);
                let lost = thread.lost_work.entry(chain_index).or_insert(block_number);
                *lost = block_number.min(*lost);
            }
        }
        // The rollback goes with the chains, to a batch that finishes.
        if let Some(rollback) = run.rollback {
            thread.keep_rollback(rollback);
        }
        let diff_ids = run
            .diff_checkpoints
            .iter()
            .map(|diff| (diff.chain_id, diff.checkpoint_id));
        let own_ids = run
            .batch
            .checkpoints
            .chain_ids
            .iter()
            .copied()
            .zip(run.checkpoint_ids.iter().copied());
        self.commits.ids.take_back(diff_ids.chain(own_ids));
        self.cut_off_handler_thread(lent, run.thread_index, by);
    }

    /// With a chain down to its last try, what doesn't fit has nothing beside
    /// it that could be blamed instead.
    pub(super) fn runs_one_thing_at_a_time(&self, thread_index: usize) -> bool {
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .any(|&chain_index| {
                let chain_state = &self.chains[chain_index];
                // The last batch before the block it stopped at may still run.
                let has_batch = chain_state.processing_block_number
                    != chain_state.committed_progress_block_number;
                chain_state.item_limit == Some(1)
                    && (has_batch || !self.is_stopped_by_indexing_error(chain_index))
            })
    }

    /// Whether everything the thread was asked is answered or given up.
    fn has_given_up_everything(&self, thread_index: usize) -> bool {
        let thread = &self.handler_threads[thread_index];
        thread.is_idle()
            && !thread.is_repeating_rollback
            && !self.is_registering_contracts(thread_index)
            && !thread.chain_indexes.iter().any(|&chain_index| {
                matches!(
                    self.chains[chain_index].reorg,
                    Reorg::ReadingRollbackFromStorage { .. }
                        | Reorg::LoadingRollbackInJavaScript { .. }
                )
            })
    }

    /// Once nothing asked of a thread cut off is left unanswered, its
    /// chains go back to where they can start again.
    pub(super) fn take_back_unfinished_work(&mut self, lent: &Lent, thread_index: usize) {
        if self.stopped
            || self.handler_threads[thread_index].lifetime != Lifetime::TakingBackUnfinishedWork
            || !self.has_given_up_everything(thread_index)
        {
            return;
        }
        let thread = &mut self.handler_threads[thread_index];
        thread.lifetime = Lifetime::WaitingForReplacement;
        let lost_work = std::mem::take(&mut thread.lost_work);
        let cut_off_by = thread.cut_off_by;
        for &chain_index in &thread.chain_indexes {
            self.chains[chain_index].take_back_unfinished_batches();
        }
        // Decided with blocks counted in that have to run again.
        if self.phase == Phase::CaughtUp && self.run_step.is_none() {
            self.phase = Phase::Backfill;
            // The other threads were held for the step that comes with it.
            self.kick_processing(lent);
        }
        match cut_off_by {
            Some(CutOffBy::HandlerThatThrew(thrown_at)) => {
                self.tasks.push(Task::EndHandlerThread { thread_index });
                let chain_index = chain_id_from_js(thrown_at.chain_id)
                    .ok()
                    .and_then(|chain_id| lent.chain_index(chain_id));
                if let Some(chain_index) = chain_index {
                    let block_number = thrown_at.block_number;
                    self.stop_at_block(lent, chain_index, block_number, Cause::HandlerThrew);
                }
            }
            Some(CutOffBy::OutOfMemory) | None => self.shrink_batches(lent, lost_work),
        }
    }

    /// Runs what didn't fit again in smaller parts, up to the block it is on its
    /// own.
    fn shrink_batches(&mut self, lent: &Lent, lost_work: BTreeMap<usize, i64>) {
        let from_blocks: BTreeMap<String, i64> = lost_work
            .iter()
            .map(|(&chain_index, &block_number)| {
                (
                    lent.chains[chain_index].config.chain_id.to_string(),
                    block_number,
                )
            })
            .collect();
        // A block tried again tells of itself.
        let is_only_a_retry = !lost_work.is_empty()
            && lost_work
                .keys()
                .all(|&chain_index| self.is_retrying(chain_index));
        if !is_only_a_retry {
            lent.logger.log(
            Level::WARN,
            "The handlers ran out of memory, so what they were on runs again on another thread, fewer events at a time. If this repeats, keep less in memory in the handlers, or give the indexer more memory.",
            &json!({ "fromBlockByChain": from_blocks }),
        );
        }
        for (chain_index, block_number) in lost_work {
            let chain_state = &mut self.chains[chain_index];
            chain_state.has_run_out_of_memory = true;
            let item_limit = &mut chain_state.item_limit;
            if *item_limit == Some(1) {
                let lost_before = chain_state.block_lost_on_its_own.replace(block_number);
                if lost_before == Some(block_number) {
                    self.stop_at_block(lent, chain_index, block_number, Cause::OutOfMemory);
                }
            } else {
                let size = item_limit.unwrap_or(lent.settings.batch_size);
                *item_limit = Some((size / SMALLER_BY).max(1));
            }
        }
    }

    pub(super) fn grow_item_limits(&mut self, lent: &Lent, batch: &Batch) {
        for after in &batch.progressed_chains {
            let Some(chain_index) = lent.chain_index(after.chain_id) else {
                continue;
            };
            self.end_indexing_error_before(lent, chain_index, after.progress_block_number);
            let chain_state = &mut self.chains[chain_index];
            let is_cautious = chain_state.has_run_out_of_memory;
            chain_state.block_lost_on_its_own = None;
            if let Some(killed) = &chain_state.killed_around {
                if after.progress_block_number < killed.to_block {
                    continue;
                }
                chain_state.killed_around = None;
            }
            chain_state.item_limit = chain_state
                .item_limit
                .map(|size| {
                    size.saturating_add(if is_cautious {
                        size / GROWS_BY + 1
                    } else {
                        size
                    })
                })
                .filter(|&size| size < lent.settings.batch_size);
        }
    }
}
