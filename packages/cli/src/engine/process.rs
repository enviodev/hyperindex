//! Processing, decided: when the next batch is built, what follows a batch,
//! and the steps the whole run takes (finalizing the backfill into realtime,
//! and exiting). `batch_executor` builds a batch's items and runs its handlers
//! in JavaScript.

use std::collections::BTreeMap;

use serde_json::json;

use super::batch::{Batch, ChainBeforeBatch};
use super::commits::{
    BatchCommit, ChainProgress, Checkpoint, Commit, DiffCheckpoint, Frontier, PendingRollback,
    RegisteredAddress,
};
use super::history::HistoryPolicy;
use super::state::{ChainState, FetchStall, IndexerState, Phase, QueuedBatch, StagedRows};
use super::tasks::{Failure, Lent, Task};
use super::write::CommittedBatch;
use crate::chain_buffer::HeldItems;
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::running_batch::RunningBatch;
use crate::sources::simulate::undelivered_message;

const NO_EVENTS_MESSAGE: &str =
    "No events found between startBlock and chain head. Cannot auto-detect endBlock.";

/// Batches of one handler thread JavaScript may hold at once: the one whose
/// handlers run, and the next, so they start without a trip to the engine.
const MAX_BATCHES_IN_JAVASCRIPT: usize = 2;

/// One JavaScript thread that runs handlers, and where processing is on it.
/// Its chains' batches are built and run in order, one loop per thread:
/// threads only meet in the commit queue, and in the steps the whole run
/// takes together.
pub(crate) struct HandlerThread {
    /// Indexes of the chains whose handlers it runs, ascending.
    pub(crate) chain_indexes: Vec<usize>,
    pub(crate) next_batch: NextBatch,
    /// Batches handed to JavaScript, which runs them in that order.
    pub(crate) batches_in_javascript: usize,
    /// Processing was asked for while a batch ran, which was built before
    /// whatever asked.
    pub(crate) processing_requested: bool,
    /// Rollbacks of its chains read from storage, and carried by the write of
    /// its next batch.
    pub(crate) pending_rollback: Option<PendingRollback>,
    pub(crate) stalled_on_fetch: FetchStall,
    /// The part of its heap limit its last full garbage collection left in
    /// use.
    pub(crate) heap_use: f64,
    /// Whether it has something to run, and since when that hasn't changed.
    pub(crate) is_busy: bool,
    pub(crate) busy_or_idle_since_ms: f64,
    pub(crate) started_ms: f64,
    /// It took over from another one, or runs beside it.
    pub(crate) started_during_the_run: bool,
    /// It loads what `pending_rollback` restores, as the thread that had it was
    /// cut off.
    pub(crate) is_repeating_rollback: bool,
    /// The first block of what was cut off, by chain index.
    pub(crate) lost_work: BTreeMap<usize, i64>,
    /// Its last batch is saved as running before it is handed over, which one
    /// that isn't would overtake.
    pub(crate) saves_batch_first: bool,
    /// Whether it goes on.
    pub(crate) lifetime: Lifetime,
    /// Its JavaScript is gone.
    pub(crate) has_exited: bool,
}

/// What a handler that threw ran on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ThrownAt {
    pub(crate) chain_id: u64,
    pub(crate) block_number: i64,
}

/// The first reason counts: what else the thread was asked ends with it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum CutOffBy {
    OutOfMemory,
    HandlerThatThrew(ThrownAt),
    /// `onRollback`, for this chain.
    RollbackHandlerThatThrew {
        chain_id: u64,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Lifetime {
    Running,
    /// Its chains move to another thread, and it ends after.
    GivingUpChains,
    /// What it ran was cut off, and its chains go back to their last finished
    /// batch once nothing asked of it is left unanswered.
    TakingBackUnfinishedWork {
        by: CutOffBy,
    },
    /// Its chains are back there, and go on on another thread.
    WaitingForReplacement,
    /// It runs no handlers anymore.
    Ended,
}

/// The batch a handler thread runs after those JavaScript already holds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum NextBatch {
    NotStarted,
    /// Held while the writes owed hold as many rows and items as the run
    /// keeps in memory.
    WaitingForStorageWrites {
        since_ms: f64,
    },
    Building,
}

impl HandlerThread {
    pub(crate) fn new(chain_indexes: Vec<usize>, now_ms: f64) -> HandlerThread {
        HandlerThread {
            chain_indexes,
            next_batch: NextBatch::NotStarted,
            batches_in_javascript: 0,
            processing_requested: false,
            pending_rollback: None,
            stalled_on_fetch: FetchStall::default(),
            heap_use: 0.,
            is_busy: false,
            busy_or_idle_since_ms: now_ms,
            started_ms: now_ms,
            started_during_the_run: false,
            is_repeating_rollback: false,
            lost_work: BTreeMap::new(),
            saves_batch_first: false,
            lifetime: Lifetime::Running,
            has_exited: false,
        }
    }

    /// Not while it gives up its chains, as a full one has no room for more,
    /// but for what leads to the batch that writes a rollback.
    pub(super) fn takes_work(&self) -> bool {
        match self.lifetime {
            Lifetime::Running => true,
            Lifetime::GivingUpChains => self.pending_rollback.is_some(),
            Lifetime::TakingBackUnfinishedWork { .. }
            | Lifetime::WaitingForReplacement
            | Lifetime::Ended => false,
        }
    }

    /// For the write of its next batch, with one it already has.
    pub(super) fn keep_rollback(&mut self, rollback: PendingRollback) {
        match &mut self.pending_rollback {
            Some(pending) => pending.merge(rollback),
            None => self.pending_rollback = Some(rollback),
        }
    }

    pub(crate) fn is_idle(&self) -> bool {
        self.next_batch == NextBatch::NotStarted && self.batches_in_javascript == 0
    }
}

/// A step the whole run takes at once, with every handler thread idle.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum RunStep {
    /// Storage builds every index the schema promises and commits
    /// `ready_at`.
    FinalizingBackfill,
    /// The last metadata is being written before the process exits.
    WritingBeforeExit,
}

/// A built batch, for JavaScript to run, numbered.
pub(crate) struct BatchRun {
    /// The handler thread it runs on.
    pub(crate) thread_index: usize,
    pub(crate) batch: Batch,
    /// The rollback executed before it, which its write carries.
    pub(crate) rollback: Option<PendingRollback>,
    pub(crate) diff_checkpoints: Vec<DiffCheckpoint>,
    pub(crate) checkpoint_ids: Vec<i64>,
    /// Every chain is ready: what `context.chain` says.
    pub(crate) is_realtime: bool,
    /// Saved before its handlers start. None once what runs has proven to fit.
    pub(crate) saved_as_running: Option<SavedAsRunning>,
}

/// What a thread runs from now on, in place of what it ran before.
pub(crate) struct SavedAsRunning {
    pub(crate) ended_chain_ids: Vec<i64>,
    pub(crate) running: Vec<RunningBatch>,
}

impl BatchRun {
    /// Each chain's items, for JavaScript. What applying the batch's progress
    /// reads of them stays.
    pub(crate) fn take_items(&mut self) -> Vec<(u64, HeldItems)> {
        self.batch
            .chains
            .iter_mut()
            .map(|chain_items| {
                let meta = std::mem::take(&mut chain_items.items.meta);
                let kept = HeldItems::meta_only(meta);
                (
                    chain_items.chain_id,
                    std::mem::replace(&mut chain_items.items, kept),
                )
            })
            .collect()
    }

    /// The batch once its handlers ran: its write, with the rows they staged.
    pub(crate) fn ran(self, ran: HandlersRan, history_policy: HistoryPolicy) -> BatchRan {
        let HandlersRan {
            staged,
            staging_seconds,
            heap_use,
        } = ran;
        let BatchRun {
            thread_index: _,
            mut batch,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime: _,
            saved_as_running: _,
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
            addresses: Vec::new(),
            chain_meta: Vec::new(),
            rollback,
            items: batch.total_batch_size as usize,
        };
        BatchRan {
            batch,
            commit: Box::new(commit),
            staging_seconds,
            heap_use,
        }
    }
}

/// Time spent staging rows, by the store they are for.
pub(crate) type StagingSeconds = Vec<(&'static str, f64)>;

/// What JavaScript answered for a batch.
pub(crate) struct HandlersRan {
    pub(crate) staged: Vec<StagedRows>,
    pub(crate) staging_seconds: StagingSeconds,
    /// `HandlerThread.heap_use` after it.
    pub(crate) heap_use: f64,
}

pub(crate) enum RanBatch {
    Finished(Box<BatchRan>),
    /// Its thread ran out of memory or a handler threw: what it was given is
    /// taken back.
    CutOff(Box<BatchRun>, CutOffBy),
    /// The run stopped meanwhile.
    Stopped,
    Failed(String),
}

/// What JavaScript ran: what Rust keeps of the batch, and its write.
pub(crate) struct BatchRan {
    pub(crate) batch: Batch,
    pub(crate) commit: Box<QueuedBatch>,
    pub(crate) staging_seconds: StagingSeconds,
    /// `HandlerThread.heap_use` after it.
    pub(crate) heap_use: f64,
}

impl IndexerState {
    /// Every handler thread is idle, and the run is taking no step of its own.
    pub(crate) fn is_processing_idle(&self) -> bool {
        self.run_step.is_none() && self.every_handler_thread_is_idle()
    }

    fn every_handler_thread_is_idle(&self) -> bool {
        self.handler_threads.iter().all(HandlerThread::is_idle)
    }

    /// The index of the thread that runs the chain's handlers.
    pub(crate) fn handler_thread_of(&self, chain_index: usize) -> usize {
        self.handler_threads
            .iter()
            .position(|thread| thread.chain_indexes.contains(&chain_index))
            .unwrap_or_default()
    }

    /// The step the run owes once no batch is in flight. None while a reorg
    /// resolves: its chain is about to have blocks to process again.
    fn owed_run_step(&self, lent: &Lent) -> Option<RunStep> {
        if self.is_resolving_reorg() {
            None
        } else if self.phase == Phase::CaughtUp {
            Some(RunStep::FinalizingBackfill)
        } else if self.all_processed_to_end_block()
            && !lent.settings.keep_process_alive
            && !self.has_exited
        {
            Some(RunStep::WritingBeforeExit)
        } else {
            None
        }
    }

    pub(super) fn kick_processing(&mut self, lent: &Lent) {
        for thread_index in 0..self.handler_threads.len() {
            self.kick_handler_thread(lent, thread_index);
        }
    }

    /// Runs the thread's batches while there is work. Asked while one runs,
    /// it goes on after it: that batch was built before whatever asked.
    pub(super) fn kick_handler_thread(&mut self, lent: &Lent, thread_index: usize) {
        if self.stopped {
            return;
        }
        self.handler_threads[thread_index].processing_requested = true;
        // The first batch always runs: it takes the steps a resumed run owes
        // even with nothing to process.
        if self.is_processing_idle() || self.owed_run_step(lent).is_none() {
            self.continue_handler_thread(lent, thread_index);
        }
    }

    /// Starts the thread's next batch if there is one to build. With a batch
    /// in JavaScript already, the next is built ahead only once enough items
    /// wait to fill it: at the head it takes what lands meanwhile instead.
    fn continue_handler_thread(&mut self, lent: &Lent, thread_index: usize) {
        if self.stopped
            || self.run_step.is_some()
            || self.handler_threads[thread_index].next_batch != NextBatch::NotStarted
            || !self.may_build(thread_index)
            || (self.runs_one_thing_at_a_time(thread_index)
                && self.is_registering_contracts(thread_index))
        {
            return;
        }
        self.offer_chain(lent, thread_index);
        let thread = &self.handler_threads[thread_index];
        let has_work = match thread.batches_in_javascript {
            0 => thread.processing_requested,
            // While what fits is being found out: which one didn't shows with
            // one at a time.
            _ if thread.saves_batch_first
                || self.runs_one_thing_at_a_time(thread_index)
                || self.batch_size(lent, thread_index) < lent.settings.batch_size =>
            {
                false
            }
            running if running < MAX_BATCHES_IN_JAVASCRIPT => {
                self.is_full_batch_ready(lent, thread_index)
            }
            _ => false,
        };
        if has_work {
            self.build_if_room(lent, thread_index);
        }
    }

    /// Items the thread's next batch takes: what fits for every chain in it.
    fn batch_size(&self, lent: &Lent, thread_index: usize) -> u32 {
        self.chains_to_build_from(thread_index)
            .filter(|&chain_index| {
                self.chains[chain_index].has_ready_item(&lent.chains[chain_index])
            })
            .filter_map(|chain_index| self.chains[chain_index].item_limit)
            .fold(lent.settings.batch_size, u32::min)
    }

    fn is_full_batch_ready(&self, lent: &Lent, thread_index: usize) -> bool {
        let ready_items = self
            .chains_to_build_from(thread_index)
            .map(|chain_index| self.ready_item_count(lent, chain_index))
            .fold(0, u32::saturating_add);
        ready_items >= lent.settings.batch_size
    }

    pub(super) fn ready_item_count(&self, lent: &Lent, chain_index: usize) -> u32 {
        let chain_state = &self.chains[chain_index];
        lent.chains[chain_index]
            .chain_buffer
            .count_items_in_block_range(
                chain_state.processing_block_number + 1,
                chain_state.last_block_to_build(),
            )
    }

    /// Not while a rollback has the thread to itself, or takes back every
    /// chain of it.
    fn may_build(&self, thread_index: usize) -> bool {
        !self.is_held_by_rollback(thread_index)
            && !self.is_to_take_over_a_rollback(thread_index)
            && self.chains_to_build_from(thread_index).next().is_some()
    }

    pub(super) fn is_held_by_rollback(&self, thread_index: usize) -> bool {
        let thread = &self.handler_threads[thread_index];
        thread.is_repeating_rollback
            || thread.chain_indexes.iter().any(|&chain_index| {
                let chain_state = &self.chains[chain_index];
                chain_state.reorg.holds_handler_thread()
                    || chain_state.waits_for_idle_handler_thread()
            })
    }

    /// The thread's chains but one that is leaving it, those a reorg takes back
    /// and those stopped by an indexing error.
    fn chains_to_build_from(&self, thread_index: usize) -> impl Iterator<Item = usize> {
        let thread = &self.handler_threads[thread_index];
        let takes_work = thread.takes_work();
        thread
            .chain_indexes
            .iter()
            .copied()
            .filter(move |&chain_index| {
                takes_work && !self.is_leaving(chain_index) && !self.is_paused(chain_index)
            })
    }

    /// Tells each handler thread what a write left of its own chains, and
    /// nothing when it moved none of them.
    pub(super) fn tell_handler_threads_committed(
        &mut self,
        lent: &Lent,
        committed: &Frontier,
        written_blocks: &BTreeMap<u64, i64>,
        rollback_bounds: Option<&Frontier>,
    ) {
        let is_only_thread = self.handler_threads.len() == 1;
        for thread_index in 0..self.handler_threads.len() {
            let own = |by_chain: &BTreeMap<u64, i64>| -> BTreeMap<u64, i64> {
                let mut own = by_chain.clone();
                own.retain(|&chain_id, _| {
                    lent.chain_index(chain_id).is_none_or(|chain_index| {
                        self.handler_thread_of(chain_index) == thread_index
                    })
                });
                own
            };
            let written_blocks = own(written_blocks);
            let rollback_bounds = rollback_bounds.map(own).filter(|bounds| !bounds.is_empty());
            if is_only_thread || !written_blocks.is_empty() || rollback_bounds.is_some() {
                self.tasks.push(Task::TellCommitted(CommittedBatch {
                    thread_index,
                    committed: own(committed),
                    written_blocks,
                    rollback_bounds,
                }));
            }
        }
    }

    /// Only a write can free the room the next batch needs, and with no batch
    /// queued the next batch is what the next write takes.
    fn build_if_room(&mut self, lent: &Lent, thread_index: usize) {
        if !self.may_build(thread_index) {
            self.end_storage_wait(thread_index, lent.now_ms);
            return;
        }
        let queue = &self.commits.queue;
        let has_room = (!queue.has_queued_batch()
            || queue.staged_rows() < self.in_memory_objects_target(lent))
            && !self.would_lose_blocks_to_a_kill(lent, thread_index);
        let thread = &mut self.handler_threads[thread_index];
        thread.stalled_on_fetch.settle(lent.now_ms);
        if !has_room {
            if thread.next_batch == NextBatch::NotStarted {
                thread.next_batch = NextBatch::WaitingForStorageWrites {
                    since_ms: lent.now_ms,
                };
            }
            return;
        }
        thread.processing_requested = false;
        self.end_storage_wait(thread_index, lent.now_ms);
        self.handler_threads[thread_index].next_batch = NextBatch::Building;
        // The transitions that follow advance the chains for the next round;
        // this batch is made and processed against them as they are now.
        let chains: Vec<ChainBeforeBatch> = self
            .chains_to_build_from(thread_index)
            .map(|chain_index| self.chains[chain_index].before_batch(&lent.chains[chain_index]))
            .collect();
        self.tasks.push(Task::BuildBatch {
            thread_index,
            chains,
            batch_size: self.batch_size(lent, thread_index),
            is_realtime: self.is_realtime(),
        });
    }

    pub(super) fn end_storage_wait(&mut self, thread_index: usize, now_ms: f64) {
        let next_batch = &mut self.handler_threads[thread_index].next_batch;
        if let NextBatch::WaitingForStorageWrites { since_ms } = *next_batch {
            *next_batch = NextBatch::NotStarted;
            self.counters.stalled_on_storage_write_seconds += (now_ms - since_ms) / 1000.;
        }
    }

    /// `Err(None)`: the run stopped while it was built.
    pub(super) fn built_batch(
        &mut self,
        lent: &Lent,
        thread_index: usize,
        built: Result<Batch, Option<String>>,
    ) {
        if self.handler_threads[thread_index].next_batch != NextBatch::Building {
            return;
        }
        self.handler_threads[thread_index].next_batch = NextBatch::NotStarted;
        let mut batch = match built {
            Ok(batch) => batch,
            Err(cause) => {
                if let Some(cause) = cause {
                    self.fail(lent, Failure::unexpected(cause));
                }
                return;
            }
        };
        if self.handler_threads[thread_index].has_been_cut_off() {
            self.take_back_unfinished_work(lent, thread_index);
            return;
        }
        for chain_items in &batch.chains {
            if let Some(chain_index) = lent.chain_index(chain_items.chain_id) {
                self.chains[chain_index].counters.parse_seconds += chain_items.parse_seconds;
            }
        }
        if self.stopped {
            return;
        }
        // A reorg found while it was built takes back blocks of it: built
        // again from the thread's other chains. The rollback waits for the
        // thread, so the reorg is still resolving.
        let has_rolled_back_chain = batch.progressed_chains.iter().any(|after| {
            lent.chain_index(after.chain_id)
                .is_some_and(|chain_index| self.is_rolling_back(chain_index))
        });
        if has_rolled_back_chain {
            self.handler_threads[thread_index].processing_requested = true;
            self.batch_ended(lent, thread_index, false);
            return;
        }
        let should_enter_reorg_threshold = !self.is_in_reorg_threshold()
            && lent.settings.should_rollback_on_reorg
            && self.is_ready_to_enter_reorg_threshold(lent.chains, &batch);
        if should_enter_reorg_threshold {
            self.enter_reorg_threshold(lent.chains);
            // Every chain may go further now, and one with only block handlers
            // fetches nothing that would say so.
            self.handler_threads[thread_index].processing_requested = true;
            for other in (0..self.handler_threads.len()).filter(|&other| other != thread_index) {
                self.kick_handler_thread(lent, other);
            }
        }

        if batch.progressed_chains.is_empty() {
            if should_enter_reorg_threshold {
                self.plan_fetch(lent);
            }
            // A backfill that reached the head and died before finalizing
            // resumes here, still owing the schema its deferred indexes.
            self.mark_caught_up_if_settled(lent.chains);
            self.batch_ended(lent, thread_index, false);
            return;
        }

        for after in &batch.progressed_chains {
            if let Some(chain_index) = lent.chain_index(after.chain_id) {
                self.chains[chain_index].advance_after_batch(after);
            }
        }
        // A response landing mid-batch commits only fetch-frontier fields,
        // and the batch's progress only progress fields.
        self.plan_fetch(lent);

        // Numbered when it is handed over: a batch carries the rollback
        // executed before it, whose diff takes the first ids, and a reorg
        // found later drains it before it reads storage.
        let rollback = self.handler_threads[thread_index].pending_rollback.take();
        if let Some(rollback) = &rollback {
            // Rows it restored are written with the batch, of a chain that has
            // no part in it too.
            for &chain_id in rollback.floors.checkpoints.keys() {
                if batch
                    .history
                    .iter()
                    .all(|&(decided, _)| decided != chain_id)
                    && let Some(chain_index) = lent.chain_index(chain_id)
                {
                    let saves =
                        self.chains[chain_index].should_save_history(&lent.chains[chain_index]);
                    batch.history.push((chain_id, saves));
                }
            }
        }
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
        let is_realtime = self.is_realtime();
        let saved_as_running = self.save_as_running(lent, thread_index, &batch);
        let thread = &mut self.handler_threads[thread_index];
        thread.saves_batch_first = saved_as_running.is_some();
        thread.batches_in_javascript += 1;
        self.tasks.push(Task::RunBatch(Box::new(BatchRun {
            thread_index,
            batch,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime,
            saved_as_running,
        })));
        self.continue_handler_thread(lent, thread_index);
    }

    pub(super) fn ran_batch(&mut self, lent: &Lent, thread_index: usize, ran: RanBatch) {
        self.handler_threads[thread_index].batches_in_javascript -= 1;
        let BatchRan {
            batch,
            mut commit,
            staging_seconds,
            heap_use,
        } = match ran {
            RanBatch::Finished(ran) => *ran,
            RanBatch::CutOff(run, by) => {
                self.take_back_batch(lent, *run, by);
                return;
            }
            RanBatch::Failed(cause) => {
                self.fail(lent, Failure::unexpected(cause));
                return;
            }
            RanBatch::Stopped => return,
        };
        // Those up to its last block: contractRegister runs are ahead of
        // batches.
        commit.addresses = match drain_registered_addresses(lent, &batch) {
            Ok(addresses) => addresses,
            Err(cause) => {
                self.fail(lent, Failure::unexpected(cause));
                return;
            }
        };
        self.handler_threads[thread_index].heap_use = heap_use;
        for (store, seconds) in staging_seconds {
            *self
                .counters
                .unwritten_staging_seconds
                .entry(store.to_string())
                .or_default() += seconds;
        }
        self.write_commit(lent, Commit::Batch(commit));
        self.processed_batches_count += 1;
        // Progress applied to a chain a reorg takes back too, so the rollback
        // diff is computed against it. A stopped run writes nothing more, so
        // it has nothing to finalize or exit after.
        self.apply_batch_progress(lent, &batch);
        self.grow_item_limits(lent, &batch);
        self.take_back_unfinished_work(lent, thread_index);
        self.batch_ended(lent, thread_index, true);
    }

    /// What follows a batch, or the build of one with nothing in it: the
    /// step the run owes once every thread is idle, or the thread's next
    /// batch. Another follows while the last one moved chains or the thread
    /// was asked for again; otherwise it idles until a producer kicks it.
    fn batch_ended(&mut self, lent: &Lent, thread_index: usize, progressed: bool) {
        self.handler_threads[thread_index].processing_requested |= progressed;
        if self.stopped {
            return;
        }
        // Either may wait for this thread to end its batches.
        self.advance_rollbacks(lent);
        self.start_contract_registers(thread_index);
        // Resumed from storage, everything may already be processed.
        self.report_finished(lent.chains);
        match self.owed_run_step(lent) {
            Some(step) => {
                if self.is_processing_idle() {
                    self.start_run_step(lent, step);
                }
            }
            None => {
                if self.has_found_no_events(lent) {
                    self.fail(lent, Failure::new(NO_EVENTS_MESSAGE, None));
                    return;
                }
                if progressed {
                    self.stage_chain_meta(lent);
                }
                self.continue_handler_thread(lent, thread_index);
                self.mark_stalled_on_fetch(lent, thread_index);
            }
        }
    }

    /// Auto-exit reached the head with no event to set its end block at.
    fn has_found_no_events(&self, lent: &Lent) -> bool {
        lent.settings.exit_after_first_event_block
            && !self.is_resolving_reorg()
            && self
                .chains
                .iter()
                .all(ChainState::is_at_head_without_end_block)
    }

    /// Only a stall on fetching while some chain of the thread still has
    /// blocks to bring in: otherwise it idles at the tip, or waits for a
    /// rollback.
    fn mark_stalled_on_fetch(&mut self, lent: &Lent, thread_index: usize) {
        let is_fetching = self
            .chains_to_build_from(thread_index)
            .any(|chain_index| !self.chains[chain_index].fetch.is_fetching_at_head());
        let thread = &mut self.handler_threads[thread_index];
        if thread.is_idle() && is_fetching {
            thread.stalled_on_fetch.mark(lent.now_ms);
        }
    }

    /// A write or a prune ended: a wait on writes may be over.
    pub(super) fn commits_moved(&mut self, lent: &Lent) {
        match self.run_step {
            Some(RunStep::FinalizingBackfill) if self.commits_idle() => {
                self.run_step = None;
                // Takes over the waits for a new block, which watch the
                // backfill's sources.
                self.plan_fetch(lent);
                self.run_step_ended(lent);
            }
            Some(RunStep::WritingBeforeExit) if self.commits_idle() => {
                self.run_step = None;
                // A reorg found while it drained parks a rollback to recover
                // instead.
                if self.is_resolving_reorg() {
                    self.advance_rollbacks(lent);
                } else {
                    self.has_exited = true;
                    self.tasks.push(Task::TellExit);
                }
            }
            Some(RunStep::FinalizingBackfill | RunStep::WritingBeforeExit) => {}
            None => {
                for thread_index in 0..self.handler_threads.len() {
                    if matches!(
                        self.handler_threads[thread_index].next_batch,
                        NextBatch::WaitingForStorageWrites { .. }
                    ) {
                        self.build_if_room(lent, thread_index);
                    }
                }
            }
        }
    }

    /// Every thread goes on with what was held for the step, or with the next
    /// step owed.
    fn run_step_ended(&mut self, lent: &Lent) {
        for thread_index in 0..self.handler_threads.len() {
            if self.stopped || self.run_step.is_some() {
                break;
            }
            self.batch_ended(lent, thread_index, true);
        }
    }

    fn start_run_step(&mut self, lent: &Lent, step: RunStep) {
        match step {
            RunStep::FinalizingBackfill => self.start_finalize(lent),
            RunStep::WritingBeforeExit => self.start_exit(lent),
        }
    }

    /// The FinalizingIndexes phase: processing is paused while storage builds
    /// every index the schema promises these chains and commits their
    /// `ready_at`, once everything before it is written.
    fn start_finalize(&mut self, lent: &Lent) {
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
        self.run_step = Some(RunStep::FinalizingBackfill);
        self.write_commit(lent, Commit::Finalize { chain_ids });
    }

    fn start_exit(&mut self, lent: &Lent) {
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
            return;
        }
        // The last metadata goes out now, not after the throttle's interval.
        self.stage_chain_meta_rows(lent.chains);
        self.run_step = Some(RunStep::WritingBeforeExit);
        self.write_commit(lent, Commit::ChainMeta(Vec::new()));
        // With no metadata changed there is nothing to wait for.
        self.commits_moved(lent);
    }

    /// The run stopped: a wait on writes is never answered.
    pub(super) fn stop_processing(&mut self, now_ms: f64) {
        for thread_index in 0..self.handler_threads.len() {
            self.end_storage_wait(thread_index, now_ms);
        }
        self.run_step = None;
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
