//! What follows a handler thread that is cut off, as it ran out of memory
//! (`heap_guard`) or a handler threw. Its chains go back to their last finished
//! batch, whose next rows the buffer still holds, and go on on another thread.
//! After an error they do as before, but for the chain of the block it names,
//! which stops there (`indexing_error`). After running out of memory they take
//! fewer items at a time, until a block that doesn't fit even on its own, twice,
//! stops its chain.

use std::collections::BTreeMap;

use serde_json::json;

use super::batch::Batch;
use super::indexing_error::Cause;
use super::process::{BatchRun, CutOffBy, Lifetime};
use super::state::{IndexerState, Phase, Reorg};
use super::tasks::{Failure, Lent, Task};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::logger::Level;

/// A batch that didn't fit is cut to one of this many parts: each try costs as
/// long as filling the memory takes.
pub(super) const SMALLER_BY: u32 = 16;
/// After one didn't fit, each that does makes the next larger by one of this
/// many parts: slow enough to stay below what doesn't fit for a while.
const GROWS_BY: u32 = 8;

const CANNOT_MOVE_MESSAGE: &str = "The handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again.";

const ROLLBACK_MESSAGE: &str = "The rows a reorg brings back need more memory than there is. Give the indexer more memory, and start it again.";
/// How often loading a rollback again may run out of memory. It can't be done in
/// smaller parts, but the first thread may have been full of something else.
const ROLLBACK_REPEATS: u32 = 2;

impl IndexerState {
    /// Asked by whichever of its unanswered requests, or the thread itself,
    /// comes first. What a run that threw changed in the thread's memory goes
    /// with it.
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
            // JavaScript ends the run itself when a handler throws then.
            if !lent.settings.can_move_chains {
                self.fail(lent, Failure::new(CANNOT_MOVE_MESSAGE, None));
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
            thread.lifetime = Lifetime::TakingBackUnfinishedWork { by };
            thread.stalled_on_fetch.settle(lent.now_ms);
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
                let block_number = u64_to_js(first.block_number);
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
        let Lifetime::TakingBackUnfinishedWork { by } = self.handler_threads[thread_index].lifetime
        else {
            return;
        };
        if self.stopped || !self.has_given_up_everything(thread_index) {
            return;
        }
        let thread = &mut self.handler_threads[thread_index];
        thread.lifetime = Lifetime::WaitingForReplacement;
        let lost_work = std::mem::take(&mut thread.lost_work);
        for &chain_index in &thread.chain_indexes {
            self.chains[chain_index].take_back_unfinished_batches();
        }
        // Decided with blocks counted in that have to run again.
        if self.phase == Phase::CaughtUp && self.run_step.is_none() {
            self.phase = Phase::Backfill;
            // The other threads were held for the step that comes with it.
            self.kick_processing(lent);
        }
        match by {
            CutOffBy::HandlerThatThrew(thrown_at) => {
                self.tasks.push(Task::EndHandlerThread { thread_index });
                let chain_index = chain_id_from_js(thrown_at.chain_id)
                    .ok()
                    .and_then(|chain_id| lent.chain_index(chain_id));
                if let Some(chain_index) = chain_index {
                    let block_number = thrown_at.block_number;
                    self.stop_at_block(lent, chain_index, block_number, Cause::HandlerThrew);
                }
            }
            CutOffBy::RollbackHandlerThatThrew { chain_id } => {
                self.tasks.push(Task::EndHandlerThread { thread_index });
                let chain_index = chain_id_from_js(chain_id)
                    .ok()
                    .and_then(|chain_id| lent.chain_index(chain_id));
                if let Some(chain_index) = chain_index {
                    self.stop_with_its_rollback(lent, thread_index, chain_index);
                }
            }
            CutOffBy::OutOfMemory => self.shrink_batches(lent, lost_work),
        }
    }

    /// The chain stops where its rollback put it, and the rollbacks of other
    /// chains go on with them.
    fn stop_with_its_rollback(&mut self, lent: &Lent, thread_index: usize, chain_index: usize) {
        let taken_back: Vec<u64> = lent.chains[self.chains_rolled_back_with(chain_index)]
            .iter()
            .map(|chain| chain.config.chain_id)
            .collect();
        let pending = &mut self.handler_threads[thread_index].pending_rollback;
        let own = pending
            .as_mut()
            .and_then(|pending| pending.split_off(&taken_back));
        pending.take_if(|pending| pending.floors.checkpoints.is_empty());
        let chain_state = &mut self.chains[chain_index];
        chain_state.rollback_to_retry = own;
        let at_block = chain_state.committed_progress_block_number + 1;
        self.stop_at_block(lent, chain_index, at_block, Cause::RollbackHandlerThrew);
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
