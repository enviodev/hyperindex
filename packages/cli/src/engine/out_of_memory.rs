//! What follows a handler thread running out of memory. What it ran is cut off
//! (`heap_guard`), so its chains go back to their last finished batch, whose
//! next rows the buffer still holds, and go on on another thread with fewer
//! items at a time. A chain whose block doesn't fit even on its own, twice, is
//! put on hold while others have something left to index, and fails the run
//! otherwise.
//!
//! What can't be cut off in time gets the process killed. The next one finds
//! what ran then (`RunningBatch`), and goes through the same steps from start to
//! start: fewer items at a time, one thread and one block at a time, and the
//! chain on hold.

use std::collections::BTreeMap;

use serde_json::json;

use super::ProcessingSettings;
use super::batch::Batch;
use super::commits::Sequence;
use super::process::{BatchRun, Lifetime, SavedAsRunning};
use super::state::{ChainState, IndexerState, Phase, Reorg};
use super::tasks::{Failure, Lent};
use crate::fetching::chain::Chain;
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::running_batch::RunningBatch;

/// A batch that didn't fit is cut to one of this many parts: each try costs as
/// long as filling the memory takes.
const SMALLER_BY: u32 = 16;
/// After one didn't fit, each that does makes the next larger by one of this
/// many parts: slow enough to stay below what doesn't fit for a while.
const GROWS_BY: u32 = 8;

pub(super) const CANNOT_MOVE_MESSAGE: &str = "The handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again.";

const ROLLBACK_MESSAGE: &str = "The rows a reorg brings back need more memory than there is. Give the indexer more memory, and start it again.";
/// How often loading a rollback again may run out of memory. It can't be done in
/// smaller parts, but the first thread may have been full of something else.
const ROLLBACK_REPEATS: u32 = 2;

/// How many processes have to end on a block, with nothing beside it: something
/// else may have ended one.
const STARTS_ON_ITS_OWN: i32 = 2;

fn block_message(chain_state: &ChainState, block_number: i64) -> String {
    if chain_state.has_ended_the_process() {
        format!(
            "Block {block_number} ended the process each time it ran, even with no other block beside it. Most likely its handlers need more memory than there is: keep less in memory in them, or give the indexer more memory, and start it again."
        )
    } else {
        format!(
            "Block {block_number} needs more memory than there is, even with no other block beside it. Keep less in memory in the handlers that run on it, or give the indexer more memory, and start it again."
        )
    }
}

impl ChainState {
    /// Something among the blocks it is at had the process killed, and it
    /// isn't known yet which one.
    pub(super) fn is_looking_for_a_block(&self) -> bool {
        self.killed_around.is_some() && self.on_hold_at_block.is_none()
    }

    fn has_ended_the_process(&self) -> bool {
        self.killed_around
            .as_ref()
            .is_some_and(|killed| killed.starts_on_its_own >= STARTS_ON_ITS_OWN)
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
                let size = u32::try_from(killed.item_limit).unwrap_or(settings.batch_size);
                chain_state.item_limit = Some((size.min(settings.batch_size) / SMALLER_BY).max(1));
                chain_state.killed_around = Some(killed);
            }
        }
    }

    pub(super) fn put_blocks_that_end_the_process_on_hold(&mut self, lent: &Lent) {
        for chain_index in 0..self.chains.len() {
            let chain_state = &self.chains[chain_index];
            if let Some(killed) = &chain_state.killed_around
                && chain_state.has_ended_the_process()
            {
                self.give_up_block(lent, chain_index, killed.from_block);
            }
        }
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
            let starts_before = chain_state
                .killed_around
                .as_ref()
                .filter(|killed| (killed.from_block, killed.to_block) == (from_block, to_block))
                .map_or(0, |killed| killed.starts_on_its_own);
            let item_limit = chain_state.item_limit.unwrap_or(lent.settings.batch_size);
            running.push(RunningBatch {
                chain_id: u64_to_js(chain_items.chain_id),
                from_block,
                to_block,
                item_limit: item_limit.into(),
                starts_on_its_own: if item_limit == 1 {
                    starts_before + 1
                } else {
                    0
                },
            });
        }
        let ended_chain_ids = self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .filter(|&&chain_index| {
                let chain_state = &self.chains[chain_index];
                chain_state.has_saved_running_batch && chain_state.on_hold_at_block.is_none()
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
    /// comes first.
    pub(super) fn handler_thread_out_of_memory(&mut self, lent: &Lent, thread_index: usize) {
        if self.stopped {
            return;
        }
        if matches!(
            self.handler_threads[thread_index].lifetime,
            Lifetime::Running | Lifetime::GivingUpChains
        ) {
            if !self.can_go_on_without(lent, thread_index) {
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
            thread.lifetime = Lifetime::OutOfMemory;
            thread.stalled_on_fetch.settle(lent.now_ms);
            self.start_no_more_threads_for_now(lent);
        }
        self.take_back_lost_work(lent, thread_index);
    }

    /// A batch cut off: nothing of it was staged.
    pub(super) fn take_back_batch(&mut self, lent: &Lent, run: BatchRun) {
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
        self.handler_thread_out_of_memory(lent, run.thread_index);
    }

    /// With a chain down to its last try, what doesn't fit has nothing beside
    /// it that could be blamed instead.
    pub(super) fn runs_one_thing_at_a_time(&self, thread_index: usize) -> bool {
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .any(|&chain_index| {
                let chain_state = &self.chains[chain_index];
                chain_state.item_limit == Some(1) && chain_state.on_hold_at_block.is_none()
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

    /// Once nothing asked of a thread out of memory is left unanswered, its
    /// chains go back to where they can start again.
    pub(super) fn take_back_lost_work(&mut self, lent: &Lent, thread_index: usize) {
        if self.stopped
            || self.handler_threads[thread_index].lifetime != Lifetime::OutOfMemory
            || !self.has_given_up_everything(thread_index)
        {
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
        let from_blocks: BTreeMap<String, i64> = lost_work
            .iter()
            .map(|(&chain_index, &block_number)| {
                (
                    lent.chains[chain_index].config.chain_id.to_string(),
                    block_number,
                )
            })
            .collect();
        lent.logger.log(
            Level::WARN,
            "The handlers ran out of memory, so what they were on runs again on another thread, fewer events at a time. If this repeats, keep less in memory in the handlers, or give the indexer more memory.",
            &json!({ "fromBlockByChain": from_blocks }),
        );
        for (chain_index, block_number) in lost_work {
            let chain_state = &mut self.chains[chain_index];
            chain_state.has_run_out_of_memory = true;
            let item_limit = &mut chain_state.item_limit;
            if *item_limit == Some(1) {
                let lost_before = chain_state.block_lost_on_its_own.replace(block_number);
                if lost_before == Some(block_number) {
                    self.give_up_block(lent, chain_index, block_number);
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

    /// The block fit neither thread that ran it on its own.
    fn give_up_block(&mut self, lent: &Lent, chain_index: usize, block_number: i64) {
        // No chain goes on without one whose entities it may read.
        let can_others_go_on = self.commits.ids.sequence == Sequence::PerChain
            && (0..self.chains.len()).any(|other| {
                other != chain_index
                    && self.chains[other].on_hold_at_block.is_none()
                    && !self.has_nothing_left_without_others(lent, other)
            });
        // Also when the run ends with it, so that the next start knows the block.
        self.chains[chain_index].on_hold_at_block = Some(block_number);
        if !can_others_go_on {
            self.fail_on_block(lent, chain_index, block_number);
            return;
        }
        lent.chains[chain_index].logger.log(
            Level::ERROR,
            &format!(
                "{} This chain is on hold, and the other chains go on without it.",
                block_message(&self.chains[chain_index], block_number)
            ),
            &json!({}),
        );
        // What was fetched of it may have left the others no room.
        self.plan_fetch(lent);
    }

    fn fail_on_block(&mut self, lent: &Lent, chain_index: usize, block_number: i64) {
        self.fail(
            lent,
            Failure::new(
                format!(
                    "Chain {}: {}",
                    lent.chains[chain_index].config.chain_id,
                    block_message(&self.chains[chain_index], block_number)
                ),
                None,
            ),
        );
    }

    /// The chain is at its end block. In a backfill it can also be at its head,
    /// or have only blocks left inside its reorg window, which the chains enter
    /// together.
    fn has_nothing_left_without_others(&self, lent: &Lent, chain_index: usize) -> bool {
        let chain = &lent.chains[chain_index];
        let state = &self.chains[chain_index];
        if self.is_realtime() {
            return state.has_processed_to_end_block();
        }
        state.has_caught_up(chain)
            || state.is_ready_to_enter_reorg_threshold(chain, state.committed_progress_block_number)
    }

    /// A run is never over with a chain on hold. Once the others have
    /// nothing left to index, and it is written, the run says so.
    pub(super) fn fail_if_only_held_chains_are_left(&mut self, lent: &Lent) {
        if !self.is_processing_idle() || !self.commits_idle() {
            return;
        }
        let mut held = None;
        for (chain_index, state) in self.chains.iter().enumerate() {
            match state.on_hold_at_block {
                Some(block_number) => held = Some((chain_index, block_number)),
                None if self.has_nothing_left_without_others(lent, chain_index) => {}
                None => return,
            }
        }
        if let Some((chain_index, block_number)) = held {
            self.fail_on_block(lent, chain_index, block_number);
        }
    }
}
