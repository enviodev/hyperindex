//! Processing, decided: when the next batch is built, what follows a batch,
//! and the phases a batch leads the run to (finalizing the backfill into
//! realtime, and exiting). `batch_executor` turns the event loop, builds a
//! batch's items and runs its handlers in JavaScript.

use serde_json::json;

use super::LEAST_BATCHES_AHEAD;
use super::batch::{self, Batch, ChainBeforeBatch, Prebuild};
use super::commits::{
    BatchCommit, ChainProgress, Checkpoint, Commit, DiffCheckpoint, PendingRollback,
    RegisteredAddress,
};
use super::history::HistoryPolicy;
use super::state::{ChainState, IndexerState, QueuedCommit, StagedRows};
use super::tasks::{Failure, Lent, Task};
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::sources::simulate::undelivered_message;

const NO_EVENTS_MESSAGE: &str =
    "No events found between startBlock and chain head. Cannot auto-detect endBlock.";

/// Where the one processing loop is.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub(crate) enum Processing {
    #[default]
    Idle,
    /// An event loop turn before every batch: responses that landed join the
    /// batch, and the previous batch's write commits, in an I/O callback,
    /// before it runs. Without it, batches built ahead ran back to back with
    /// no I/O callback between them, writes waited behind all of them and the
    /// in-memory store held every change meanwhile.
    WaitingForEventLoopTurn,
    /// Holding the next batch while the writes owed hold as many rows and
    /// items as the run keeps in memory.
    WaitingForStorageWrites { since_ms: f64 },
    BuildingBatch {
        reorg_epoch: u64,
        is_in_reorg_threshold_before: bool,
        is_realtime_before: bool,
    },
    /// The batch's handlers run in JavaScript.
    RunningHandlers { is_realtime_before: bool },
    /// Paused while storage builds every index the schema promises and
    /// commits `ready_at`.
    FinalizingBackfill(AfterFinalize),
    /// The last metadata is being written before the process exits.
    WritingBeforeExit { progressed: bool },
}

impl Processing {
    pub(crate) fn is_idle(self) -> bool {
        self == Processing::Idle
    }
}

/// What a batch that led to finalizing goes on with once it is written.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum AfterFinalize {
    EmptyBatch { is_realtime_before: bool },
    BatchWithHandlers { is_realtime_before: bool },
}

/// A built batch, for JavaScript to run, numbered.
pub(crate) struct BatchRun {
    pub(crate) batch: Batch,
    pub(crate) addresses: Vec<RegisteredAddress>,
    /// The rollback executed before it, which its write carries.
    pub(crate) rollback: Option<PendingRollback>,
    pub(crate) diff_checkpoints: Vec<DiffCheckpoint>,
    pub(crate) checkpoint_ids: Vec<i64>,
    /// Every chain is ready: what `context.chain` says.
    pub(crate) is_realtime: bool,
}

impl BatchRun {
    /// The batch once its handlers ran: its write, with the rows they staged.
    pub(crate) fn ran(
        self,
        staged: Vec<StagedRows>,
        staging_seconds: StagingSeconds,
        history_policy: HistoryPolicy,
    ) -> BatchRan {
        let BatchRun {
            mut batch,
            addresses,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime: _,
        } = self;
        let checkpoints = &mut batch.checkpoints;
        let commit = BatchCommit {
            checkpoints: checkpoint_ids
                .into_iter()
                .enumerate()
                .map(|(index, id)| Checkpoint {
                    id,
                    chain_id: checkpoints.chain_ids[index],
                    block_number: checkpoints.block_numbers[index],
                    block_hash: checkpoints.block_hashes[index].take(),
                    events_processed: checkpoints.events_processed[index],
                })
                .collect(),
            diff_checkpoints,
            staged,
            history: history_policy.decide(&batch.history),
            progress: batch
                .progressed_chains
                .iter()
                .map(|after| ChainProgress {
                    chain_id: after.chain_id,
                    progress_block: after.progress_block_number,
                    progress_block_time: after.progress_block_time,
                    source_block: after.source_block_number,
                    events_processed: after.total_events_processed,
                })
                .collect(),
            addresses,
            chain_meta: Vec::new(),
            rollback,
            items: batch.total_batch_size as usize,
        };
        BatchRan {
            batch,
            commit: Commit::Batch(Box::new(commit)),
            staging_seconds,
        }
    }
}

/// Time spent staging rows, by the store they are for.
pub(crate) type StagingSeconds = Vec<(&'static str, f64)>;

/// What JavaScript ran: what Rust keeps of the batch, and its write.
pub(crate) struct BatchRan {
    pub(crate) batch: Batch,
    pub(crate) commit: QueuedCommit,
    pub(crate) staging_seconds: StagingSeconds,
}

impl IndexerState {
    /// Runs batches while there is work. Asked while one runs, the loop goes
    /// on after it: that batch was built before whatever asked.
    pub(super) fn kick_processing(&mut self, lent: &Lent) {
        if self.stopped {
            return;
        }
        if !self.processing.is_idle() {
            self.processing_requested = true;
            return;
        }
        self.counters.stalled_on_fetch.settle(lent.now_ms);
        // The first batch always runs: it handles the caught-up exit even
        // with nothing to process.
        self.wait_for_event_loop_turn();
    }

    fn wait_for_event_loop_turn(&mut self) {
        self.processing = Processing::WaitingForEventLoopTurn;
        self.tasks.push(Task::TurnEventLoop);
    }

    fn is_processing_paused(&self) -> bool {
        self.stopped || self.reorg.is_resolving()
    }

    pub(super) fn turned_event_loop(&mut self, lent: &Lent) {
        if self.processing == Processing::WaitingForEventLoopTurn {
            self.build_if_room(lent);
        }
    }

    /// Only a write can free the room the next batch needs, and with no batch
    /// queued the next batch is what the next write takes. A reorg stops the
    /// wait: its rollback drains the queue.
    fn build_if_room(&mut self, lent: &Lent) {
        if self.is_processing_paused() {
            self.go_idle(lent);
            return;
        }
        let queue = &self.commits.queue;
        if queue.has_queued_batch() && queue.staged_rows() >= lent.in_memory_objects_target {
            if !matches!(self.processing, Processing::WaitingForStorageWrites { .. }) {
                self.processing = Processing::WaitingForStorageWrites {
                    since_ms: lent.now_ms,
                };
            }
            return;
        }
        self.end_storage_wait(lent.now_ms);
        self.processing_requested = false;
        let is_in_reorg_threshold_before = self.is_in_reorg_threshold();
        let is_realtime_before = self.is_realtime();
        // The transitions below advance the chains for the next round; this
        // batch is made and processed against them as they are now.
        let chains: Vec<ChainBeforeBatch> = lent
            .chains
            .iter()
            .zip(&mut self.chains)
            .map(|(chain, chain_state)| chain_state.before_batch(chain))
            .collect();
        self.processing = Processing::BuildingBatch {
            reorg_epoch: self.reorg_epoch,
            is_in_reorg_threshold_before,
            is_realtime_before,
        };
        self.tasks.push(Task::BuildBatch {
            chains,
            is_realtime: is_realtime_before,
        });
    }

    fn end_storage_wait(&mut self, now_ms: f64) {
        if let Processing::WaitingForStorageWrites { since_ms } = self.processing {
            self.counters.stalled_on_storage_write_seconds += (now_ms - since_ms) / 1000.;
        }
    }

    /// `Err(None)`: the run stopped while it was built.
    pub(super) fn built_batch(&mut self, lent: &Lent, built: Result<Batch, Option<String>>) {
        let Processing::BuildingBatch {
            reorg_epoch,
            is_in_reorg_threshold_before,
            is_realtime_before,
        } = self.processing
        else {
            return;
        };
        let mut batch = match built {
            Ok(batch) => batch,
            Err(cause) => {
                self.batch_failed(lent, cause);
                return;
            }
        };
        for chain_items in &batch.chains {
            if let Some(chain_index) = lent.chain_index(chain_items.chain_id) {
                self.chains[chain_index].counters.parse_seconds += chain_items.parse_seconds;
            }
        }
        // A reorg that began, or a stop, while the items were built removed
        // or replaced what they were built from.
        if self.is_reorg_stale(reorg_epoch) {
            self.batch_ended(lent, false);
            return;
        }
        for (chain_id, prebuilt) in std::mem::take(&mut batch.unused_prebuilt) {
            if let Some(chain_index) = lent.chain_index(chain_id) {
                self.chains[chain_index].prebuilt = prebuilt;
            }
        }
        let should_enter_reorg_threshold = !is_in_reorg_threshold_before
            && lent.settings.should_rollback_on_reorg
            && self.is_ready_to_enter_reorg_threshold(lent.chains, &batch);
        if should_enter_reorg_threshold {
            self.enter_reorg_threshold(lent.chains);
        }

        if batch.progressed_chains.is_empty() {
            if should_enter_reorg_threshold {
                self.plan_fetch(lent);
            }
            // A backfill that reached the head and died before finalizing
            // resumes here, still owing the schema its deferred indexes.
            self.mark_caught_up_if_settled(lent.chains);
            if self.should_finalize_indexes() {
                self.start_finalize(lent, AfterFinalize::EmptyBatch { is_realtime_before });
            } else {
                self.after_empty_batch(lent, is_realtime_before);
            }
            return;
        }

        for (chain, chain_state) in lent.chains.iter().zip(&mut self.chains) {
            chain_state.advance_after_batch(chain, &batch);
        }
        // A response landing mid-batch commits only fetch-frontier fields,
        // and the batch's progress only progress fields.
        self.plan_fetch(lent);

        let addresses = match drain_registered_addresses(lent, &batch) {
            Ok(addresses) => addresses,
            Err(cause) => {
                self.batch_failed(lent, Some(cause));
                return;
            }
        };
        // Numbered when it is handed over: a batch carries the rollback
        // executed before it, whose diff takes the first ids, and a reorg
        // found later drains it before it reads storage.
        let rollback = self.commits.pending_rollback.take();
        let diff_blocks = rollback
            .as_ref()
            .map_or(&[][..], |rollback| rollback.diff_blocks.as_slice());
        let (diff_checkpoints, checkpoint_ids) = self
            .commits
            .ids
            .allocate(diff_blocks, &batch.checkpoints.chain_ids);
        for chain_items in &batch.chains {
            if let Some(delivery) = lent
                .chain_index(chain_items.chain_id)
                .and_then(|chain_index| lent.chains[chain_index].simulate_delivery.as_ref())
            {
                delivery.mark_delivered(&chain_items.items.meta);
            }
        }
        let is_realtime = self.chains.iter().all(ChainState::is_ready);
        self.processing = Processing::RunningHandlers { is_realtime_before };
        self.tasks.push(Task::RunBatch(Box::new(BatchRun {
            batch,
            addresses,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime,
        })));
        // The next batch's items build while this one's handlers run. Asked for
        // after it, so JavaScript is handed them after it: they may take the place
        // of the items this batch names.
        self.drop_outdated_prebuilt(lent);
        self.prebuild(lent);
    }

    /// `Err(None)`: the run stopped while JavaScript ran it.
    pub(super) fn ran_batch(&mut self, lent: &Lent, ran: Result<Box<BatchRan>, Option<String>>) {
        let Processing::RunningHandlers { is_realtime_before } = self.processing else {
            return;
        };
        let ran = match ran {
            Ok(ran) => *ran,
            Err(cause) => {
                self.batch_failed(lent, cause);
                return;
            }
        };
        let BatchRan {
            batch,
            commit,
            staging_seconds,
        } = ran;
        for (store, seconds) in staging_seconds {
            *self
                .counters
                .unwritten_staging_seconds
                .entry(store.to_string())
                .or_default() += seconds;
        }
        self.write_commit(lent, commit);
        self.processed_batches_count += 1;
        // Progress applied during a reorg too, so the rollback diff is
        // computed against it; the loop then hands off to the rollback. A
        // stopped run writes nothing more, so it has nothing to finalize or
        // exit after.
        self.apply_batch_progress(lent, &batch);
        if self.is_processing_paused() {
            self.batch_ended(lent, true);
            return;
        }
        drop(batch);
        self.report_finished(lent.chains);
        if self.should_finalize_indexes() {
            self.start_finalize(
                lent,
                AfterFinalize::BatchWithHandlers { is_realtime_before },
            );
        } else {
            self.after_ran_batch(lent, is_realtime_before);
        }
    }

    fn batch_failed(&mut self, lent: &Lent, cause: Option<String>) {
        if let Some(cause) = cause {
            self.fail(lent, Failure::unexpected(cause));
        }
        self.processing = Processing::Idle;
    }

    fn after_empty_batch(&mut self, lent: &Lent, is_realtime_before: bool) {
        self.switch_to_realtime_source(lent, is_realtime_before);
        // Resumed from storage, everything may already be processed.
        self.report_finished(lent.chains);
        if self.all_processed_to_end_block() && !self.may_stay_up(lent.settings.keep_process_alive)
        {
            self.start_exit(lent, false);
        } else {
            self.batch_ended(lent, false);
        }
    }

    fn after_ran_batch(&mut self, lent: &Lent, is_realtime_before: bool) {
        self.switch_to_realtime_source(lent, is_realtime_before);
        let all_caught_up = self.all_processed_to_end_block();
        if all_caught_up && !self.may_stay_up(lent.settings.keep_process_alive) {
            self.start_exit(lent, true);
            return;
        }
        if !all_caught_up
            && lent.settings.exit_after_first_event_block
            && self
                .chains
                .iter()
                .all(ChainState::is_at_head_without_end_block)
        {
            self.fail(lent, Failure::new(NO_EVENTS_MESSAGE, None));
        } else {
            self.stage_chain_meta(lent);
        }
        self.batch_ended(lent, true);
    }

    /// Catching up switches the active source (sync to live): the waiter
    /// parked during backfill is bound to the old one.
    fn switch_to_realtime_source(&mut self, lent: &Lent, is_realtime_before: bool) {
        if !is_realtime_before && self.is_realtime() {
            self.invalidate_inflight_fetches();
            self.plan_fetch(lent);
        }
    }

    /// Another batch follows while the last one moved chains or the loop was
    /// asked for again; otherwise the loop idles until a producer kicks it.
    fn batch_ended(&mut self, lent: &Lent, progressed: bool) {
        if self.is_processing_paused() {
            self.go_idle(lent);
        } else if progressed || self.processing_requested {
            self.wait_for_event_loop_turn();
        } else {
            self.go_idle(lent);
        }
    }

    fn go_idle(&mut self, lent: &Lent) {
        self.end_storage_wait(lent.now_ms);
        self.processing = Processing::Idle;
        if !self.reported_arrival_at_head
            && self.hold_realtime
            && self.has_arrived_at_head(lent.chains)
        {
            self.reported_arrival_at_head = true;
            self.tasks.push(Task::TellArrivedAtHead);
        }
        let is_resolving_reorg = self.reorg.is_resolving();
        // Only a stall on fetching while some chain still has blocks to
        // bring in: otherwise it idles at the tip.
        if !is_resolving_reorg
            && !self.stopped
            && !self
                .chains
                .iter()
                .all(|chain_state| chain_state.fetch.is_fetching_at_head())
        {
            self.counters.stalled_on_fetch.mark(lent.now_ms);
        }
        // A reorg detected mid-batch parks its rollback until the loop idles.
        if is_resolving_reorg {
            self.advance_rollback(lent);
        }
    }

    /// A write or a prune ended: a wait on writes may be over.
    pub(super) fn commits_moved(&mut self, lent: &Lent) {
        match self.processing {
            Processing::WaitingForStorageWrites { .. } => self.build_if_room(lent),
            Processing::FinalizingBackfill(after) if self.commits_idle() => match after {
                AfterFinalize::EmptyBatch { is_realtime_before } => {
                    self.after_empty_batch(lent, is_realtime_before);
                }
                AfterFinalize::BatchWithHandlers { is_realtime_before } => {
                    self.after_ran_batch(lent, is_realtime_before);
                }
            },
            Processing::WritingBeforeExit { progressed } if self.commits_idle() => {
                // A reorg found while it drained parks a rollback to recover
                // instead.
                if !self.reorg.is_resolving() {
                    self.has_exited = true;
                    self.tasks.push(Task::TellExit);
                }
                self.batch_ended(lent, progressed);
            }
            Processing::Idle
            | Processing::WaitingForEventLoopTurn
            | Processing::BuildingBatch { .. }
            | Processing::RunningHandlers { .. }
            | Processing::FinalizingBackfill(_)
            | Processing::WritingBeforeExit { .. } => {}
        }
    }

    /// The FinalizingIndexes phase: processing is paused while storage builds
    /// every index the schema promises these chains and commits their
    /// `ready_at`, once everything before it is written.
    fn start_finalize(&mut self, lent: &Lent, after: AfterFinalize) {
        // Whatever brought the process here, its chains say where they
        // finished before it says what it does about that.
        self.report_finished(lent.chains);
        let chain_ids: Vec<u64> = lent
            .chains
            .iter()
            .map(|chain| chain.config.chain_id)
            .collect();
        let params = match chain_ids.as_slice() {
            [chain_id] => json!({"chainId": u64_to_js(*chain_id)}),
            chain_ids => {
                json!({"chainIds": chain_ids.iter().copied().map(u64_to_js).collect::<Vec<_>>()})
            }
        };
        lent.logger.log(
            Level::INFO,
            "Building database indexes. Indexing is paused until they are ready, which can take a while on a large database.",
            &params,
        );
        self.processing = Processing::FinalizingBackfill(after);
        self.write_commit(lent, Commit::Finalize { chain_ids });
    }

    fn start_exit(&mut self, lent: &Lent, progressed: bool) {
        if self.has_exited {
            self.batch_ended(lent, progressed);
            return;
        }
        // A test indexer run fails rather than succeed when an item it
        // simulated never reached a handler: dead test input.
        let undelivered: Vec<(u64, Vec<usize>)> = lent
            .chains
            .iter()
            .filter_map(|chain| {
                let delivery = chain.simulate_delivery.as_ref()?;
                Some((chain.config.chain_id, delivery.undelivered()))
            })
            .collect();
        if let Some(message) = undelivered_message(&undelivered) {
            self.fail(lent, Failure::new(message, None));
            self.batch_ended(lent, progressed);
            return;
        }
        // The last metadata goes out now, not after the throttle's interval.
        self.stage_chain_meta_rows(lent.chains);
        self.processing = Processing::WritingBeforeExit { progressed };
        self.write_commit(lent, Commit::ChainMeta(Vec::new()));
        // With no metadata changed there is nothing to wait for.
        self.commits_moved(lent);
    }

    /// The run stopped: a wait on writes is never answered.
    pub(super) fn stop_processing(&mut self, now_ms: f64) {
        if matches!(
            self.processing,
            Processing::WaitingForStorageWrites { .. }
                | Processing::FinalizingBackfill(_)
                | Processing::WritingBeforeExit { .. }
        ) {
            self.end_storage_wait(now_ms);
            self.processing = Processing::Idle;
        }
    }

    /// Drops the items built ahead if they are for one batch only, fewer than it can take, and
    /// more have come since. Otherwise batches would stay small.
    fn drop_outdated_prebuilt(&mut self, lent: &Lent) {
        let mut all = self.chains.iter().enumerate().flat_map(|(index, chain)| {
            chain.prebuilt.iter().map(move |prebuilt| (index, prebuilt))
        });
        let (Some((index, prebuilt)), None) = (all.next(), all.next()) else {
            return;
        };
        let chain_state = &self.chains[index];
        let input = batch::ChainOrderInput {
            progress_block_number: chain_state.processing_block_number,
            ..chain_state.after_prebuilt(&lent.chains[index])
        };
        if !prebuilt.is_up_to_date(&input, lent.settings.batch_size) {
            self.chains[index].prebuilt.clear();
        }
    }

    /// Builds items ahead when some arrive while handlers run, so the handlers of the next batch
    /// can start early.
    pub(super) fn hand_over_arrived(&mut self, lent: &Lent) {
        if lent.settings.hands_items_ahead
            && matches!(self.processing, Processing::RunningHandlers { .. })
        {
            self.prebuild(lent);
        }
    }

    /// Builds the items of the next batch, then full ones for the batches after
    /// it, one after another while there is room for more.
    pub(super) fn prebuild(&mut self, lent: &Lent) {
        // A batch that is being built has taken the items built ahead.
        if self.is_processing_paused()
            || matches!(self.processing, Processing::BuildingBatch { .. })
        {
            return;
        }
        let mut items_ahead: u32 = 0;
        for prebuilt in self.chains.iter().flat_map(|chain| &chain.prebuilt) {
            let Some(built) = prebuilt.built() else {
                return;
            };
            items_ahead = items_ahead.saturating_add(built.count);
        }
        let target_items = lent.settings.batch_size;
        // More than the runs ahead of the front get to, so that they never wait for items.
        let most_items_ahead = if lent.settings.hands_items_ahead {
            target_items.saturating_mul(LEAST_BATCHES_AHEAD).max(
                u32::try_from(self.row_loader.events_ahead())
                    .unwrap_or(u32::MAX)
                    .saturating_add(target_items),
            )
        } else {
            1
        };
        if items_ahead >= most_items_ahead {
            return;
        }
        let inputs: Vec<_> = lent
            .chains
            .iter()
            .zip(&self.chains)
            .map(|(chain, chain_state)| chain_state.after_prebuilt(chain))
            .collect();
        let Some(&first) = batch::sort_for_batch(&inputs, target_items).first() else {
            return;
        };
        let input = &inputs[first];
        let from_block = input.progress_block_number + 1;
        let max_block = input.buffer_block_number;
        let has_items = if items_ahead == 0 {
            input
                .buffer
                .count_items_in_block_range(from_block, max_block)
                > 0
        } else {
            batch::has_full_batch(input, target_items)
        };
        if !has_items {
            return;
        }
        let chunk = self.next_chunk;
        self.next_chunk = chunk.wrapping_add(1);
        let (prebuilt, prebuilding) = Prebuild {
            chunk,
            follows: self.chains[first].prebuilt.back().map(|last| last.chunk),
            chain_id: lent.chains[first].config.chain_id,
            buffer: input.buffer.clone(),
            from_block,
            max_block,
            target_items,
        }
        .start();
        self.chains[first].prebuilt.push_back(prebuilt);
        self.tasks.push(Task::Prebuild(prebuilding));
    }
}

/// The registrations each progressed chain's batch commits.
fn drain_registered_addresses(
    lent: &Lent,
    batch: &Batch,
) -> Result<Vec<RegisteredAddress>, String> {
    let mut registered = Vec::new();
    for after in &batch.progressed_chains {
        let Some(chain_index) = lent.chain_index(after.chain_id) else {
            continue;
        };
        let address_store = &lent.chains[chain_index].address_store;
        // Most batches register nothing.
        if address_store.pending_count() == 0 {
            continue;
        }
        for address in address_store.drain_for_write(after.progress_block_number) {
            registered.push(RegisteredAddress {
                chain_id: after.chain_id,
                address: address.address,
                contract_id: address.contract_id,
                // Fetching refuses a height past what storage keeps, and an
                // address registers at a fetched block.
                registration_block: i32::try_from(address.registration_block).map_err(|_| {
                    "Internal error: a registration block passed the known height".to_string()
                })?,
            });
        }
    }
    Ok(registered)
}
