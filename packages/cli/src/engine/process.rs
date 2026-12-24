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
use super::state::{ChainState, FetchStall, IndexerState, Phase, QueuedCommit, StagedRows};
use super::tasks::{Failure, Lent, Task};
use super::write::CommittedBatch;
use crate::chain_buffer::HeldItems;
use crate::fetching::chain::fetch_ceiling;
use crate::js_number::u64_to_js;
use crate::logger::Level;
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
    /// The main thread runs every chain from then on.
    pub(crate) has_ended: bool,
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
    pub(crate) fn new(chain_indexes: Vec<usize>) -> HandlerThread {
        HandlerThread {
            chain_indexes,
            next_batch: NextBatch::NotStarted,
            batches_in_javascript: 0,
            processing_requested: false,
            pending_rollback: None,
            stalled_on_fetch: FetchStall::default(),
            has_ended: false,
        }
    }

    pub(crate) fn is_idle(&self) -> bool {
        self.next_batch == NextBatch::NotStarted && self.batches_in_javascript == 0
    }
}

/// Full batches a chain needs waiting for another thread to take it over: less
/// is done sooner than the move.
const BATCHES_WORTH_A_MOVE: u32 = 2;

/// Between two moves of which the second evens nothing out: the entities a
/// thread keeps of a chain are read from storage again on the next one.
const UNEVEN_MOVE_INTERVAL_MS: f64 = 10_000.;

/// A chain on its way to a handler thread that ran out of work, or to the main
/// one for good. The thread it
/// leaves builds nothing more of it, and the move ends once what that thread
/// ran of it is written: the other one reads the chain's entities from
/// storage.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ChainMove {
    pub(crate) chain_index: usize,
    pub(crate) to_thread_index: usize,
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
    pub(crate) addresses: Vec<RegisteredAddress>,
    /// The rollback executed before it, which its write carries.
    pub(crate) rollback: Option<PendingRollback>,
    pub(crate) diff_checkpoints: Vec<DiffCheckpoint>,
    pub(crate) checkpoint_ids: Vec<i64>,
    /// Every chain is ready: what `context.chain` says.
    pub(crate) is_realtime: bool,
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
    pub(crate) fn ran(
        self,
        staged: Vec<StagedRows>,
        staging_seconds: StagingSeconds,
        history_policy: HistoryPolicy,
    ) -> BatchRan {
        let BatchRun {
            thread_index,
            mut batch,
            addresses,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime: _,
        } = self;
        let checkpoints = &mut batch.checkpoints;
        let commit = BatchCommit {
            thread_index,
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
        {
            return;
        }
        self.offer_chain(lent, thread_index);
        let thread = &self.handler_threads[thread_index];
        let has_work = match thread.batches_in_javascript {
            0 => thread.processing_requested,
            running if running < MAX_BATCHES_IN_JAVASCRIPT => {
                self.is_full_batch_ready(lent, thread_index)
            }
            _ => false,
        };
        if has_work {
            self.build_if_room(lent, thread_index);
        }
    }

    fn is_full_batch_ready(&self, lent: &Lent, thread_index: usize) -> bool {
        let ready_items = self
            .chains_to_build_from(thread_index)
            .map(|chain_index| self.ready_item_count(lent, chain_index))
            .fold(0, u32::saturating_add);
        ready_items >= lent.settings.batch_size
    }

    fn ready_item_count(&self, lent: &Lent, chain_index: usize) -> u32 {
        let chain_state = &self.chains[chain_index];
        lent.chains[chain_index]
            .chain_buffer
            .count_items_in_block_range(
                chain_state.processing_block_number + 1,
                chain_state.fetch.buffer_block_number(),
            )
    }

    /// Not while a rollback has the thread to itself, or takes back every
    /// chain of it.
    fn may_build(&self, thread_index: usize) -> bool {
        !self.is_held_by_rollback(thread_index)
            && self.chains_to_build_from(thread_index).next().is_some()
    }

    pub(super) fn is_held_by_rollback(&self, thread_index: usize) -> bool {
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .any(|&chain_index| self.chains[chain_index].reorg.holds_handler_thread())
    }

    /// The thread's chains but one that is leaving it and those a reorg takes
    /// back.
    fn chains_to_build_from(&self, thread_index: usize) -> impl Iterator<Item = usize> {
        let leaving = self.chain_move.map(|chain_move| chain_move.chain_index);
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .copied()
            .filter(move |&chain_index| {
                Some(chain_index) != leaving && !self.is_rolling_back(chain_index)
            })
    }

    /// The events the chain still has to index, as its density so far says.
    fn events_left(&self, lent: &Lent, chain_index: usize) -> f64 {
        let chain_state = &self.chains[chain_index];
        let last_block = fetch_ceiling(&chain_state.fetch);
        #[expect(clippy::cast_precision_loss, reason = "an estimate")]
        let blocks_left = 0.max(last_block - chain_state.processing_block_number) as f64;
        (blocks_left * chain_state.chain_density.unwrap_or(0.))
            .max(f64::from(self.ready_item_count(lent, chain_index)))
    }

    /// Starts moving one of the thread's chains to a thread with nothing to
    /// run, when several of them have batches waiting: chains are dealt before
    /// anyone knows which are busy, and end at different times. Takes the one
    /// that leaves both threads with about as much to do. A thread can also run
    /// dry because its chains' sources are slow: then a move that evens nothing
    /// out keeps both busy, once in a while.
    fn offer_chain(&mut self, lent: &Lent, from_thread_index: usize) {
        let from = &self.handler_threads[from_thread_index];
        if !lent.settings.can_move_chains
            || self.wants_one_handler_thread()
            || self.chain_move.is_some()
            || from.chain_indexes.len() < 2
            // Its next batch restores rows of the chains it runs now.
            || from.pending_rollback.is_some()
        {
            return;
        }
        let Some(to_thread_index) = (0..self.handler_threads.len())
            .position(|thread_index| self.has_nothing_to_run(lent, thread_index))
        else {
            return;
        };
        let batch_size = lent.settings.batch_size;
        let busy_chains: Vec<(usize, u32)> = from
            .chain_indexes
            .iter()
            .map(|&chain_index| (chain_index, self.ready_item_count(lent, chain_index)))
            .filter(|&(chain_index, ready_items)| {
                ready_items >= batch_size && !self.is_rolling_back(chain_index)
            })
            .collect();
        if busy_chains.len() < 2 {
            return;
        }
        let events_left_on = |thread_index: usize| -> f64 {
            self.handler_threads[thread_index]
                .chain_indexes
                .iter()
                .map(|&chain_index| self.events_left(lent, chain_index))
                .sum()
        };
        let difference = events_left_on(from_thread_index) - events_left_on(to_thread_index);
        let Some((chain_index, difference_after)) = busy_chains
            .into_iter()
            .filter(|&(_, ready_items)| {
                ready_items >= batch_size.saturating_mul(BATCHES_WORTH_A_MOVE)
            })
            .map(|(chain_index, _)| {
                let moved = self.events_left(lent, chain_index);
                (chain_index, (difference - 2. * moved).abs())
            })
            .min_by(|(_, one), (_, other)| one.total_cmp(other))
        else {
            return;
        };
        let evens_out = difference_after < difference;
        if !evens_out && lent.now_ms < self.last_chain_move_ms + UNEVEN_MOVE_INTERVAL_MS {
            return;
        }
        self.last_chain_move_ms = lent.now_ms;
        self.chain_move = Some(ChainMove {
            chain_index,
            to_thread_index,
        });
        self.finish_chain_move(lent);
    }

    /// A caught-up run handles a few events a second, which one thread does
    /// for a fraction of the memory.
    fn wants_one_handler_thread(&self) -> bool {
        self.is_realtime() || self.is_short_on_memory
    }

    pub(super) fn has_further_handler_threads(&self) -> bool {
        self.handler_threads[1..]
            .iter()
            .any(|thread| !thread.has_ended)
    }

    /// Moves every chain to the main thread, and ends each thread that has
    /// none left, once one thread is enough or all there is memory for. Asked
    /// after every outcome, as each may free what one of them waits for.
    pub(super) fn move_chains_to_main_thread(&mut self, lent: &Lent) {
        if !self.has_further_handler_threads()
            || !self.wants_one_handler_thread()
            || !lent.settings.can_move_chains
            || self.stopped
            || self.run_step.is_some()
            // Whatever a rollback holds waits for its write.
            || self.is_held_by_rollback(0)
            || self.handler_threads[0].pending_rollback.is_some()
        {
            return;
        }
        for chain_index in 0..self.chains.len() {
            let thread_index = self.handler_thread_of(chain_index);
            if thread_index == 0
                || self.is_rolling_back(chain_index)
                || self.handler_threads[thread_index]
                    .pending_rollback
                    .is_some()
            {
                continue;
            }
            self.chain_move = Some(ChainMove {
                chain_index,
                to_thread_index: 0,
            });
            self.finish_chain_move(lent);
            if self.chain_move.is_some() {
                return;
            }
        }
        for thread_index in 1..self.handler_threads.len() {
            let thread = &mut self.handler_threads[thread_index];
            if thread.chain_indexes.is_empty() && thread.is_idle() && !thread.has_ended {
                thread.has_ended = true;
                self.tasks.push(Task::EndHandlerThread { thread_index });
            }
        }
        if !self.has_further_handler_threads() && !self.is_short_on_memory {
            lent.logger.log(
                Level::INFO,
                "Every chain has caught up. Handlers run on one thread from now on.",
                &json!({}),
            );
        }
    }

    fn has_nothing_to_run(&self, lent: &Lent, thread_index: usize) -> bool {
        let thread = &self.handler_threads[thread_index];
        thread.is_idle()
            && !self.is_held_by_rollback(thread_index)
            && !thread.chain_indexes.iter().any(|&chain_index| {
                self.chains[chain_index].has_ready_item(&lent.chains[chain_index])
            })
    }

    /// Hands the leaving chain over once storage holds everything run of it.
    /// Asked after every outcome too.
    pub(super) fn finish_chain_move(&mut self, lent: &Lent) {
        if self.stopped || self.run_step.is_some() {
            return;
        }
        let Some(ChainMove {
            chain_index,
            to_thread_index,
        }) = self.chain_move
        else {
            return;
        };
        let chain_id = lent.chains[chain_index].config.chain_id;
        let from_thread_index = self.handler_thread_of(chain_index);
        // A batch being built has no checkpoints yet, and may hold the chain.
        if self.handler_threads[from_thread_index].next_batch == NextBatch::Building
            || self.commits.ids.has_unwritten(chain_id)
        {
            return;
        }
        self.chain_move = None;
        self.handler_threads[from_thread_index]
            .chain_indexes
            .retain(|&own| own != chain_index);
        let to = &mut self.handler_threads[to_thread_index].chain_indexes;
        to.push(chain_index);
        to.sort_unstable();
        self.tasks.push(Task::TellChainMoved {
            from_thread_index,
            chain_id,
        });
        lent.chains[chain_index].logger.log(
            Level::DEBUG,
            "Its handlers run on another thread from now on.",
            &json!({}),
        );
        self.kick_handler_thread(lent, to_thread_index);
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
        let has_room =
            !queue.has_queued_batch() || queue.staged_rows() < self.in_memory_objects_target(lent);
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
        let batch = match built {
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
        let rollback = self.handler_threads[thread_index].pending_rollback.take();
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
        self.handler_threads[thread_index].batches_in_javascript += 1;
        self.tasks.push(Task::RunBatch(Box::new(BatchRun {
            thread_index,
            batch,
            addresses,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime,
        })));
        self.continue_handler_thread(lent, thread_index);
    }

    /// `Err(None)`: the run stopped while JavaScript ran it.
    pub(super) fn ran_batch(
        &mut self,
        lent: &Lent,
        thread_index: usize,
        ran: Result<Box<BatchRan>, Option<String>>,
    ) {
        self.handler_threads[thread_index].batches_in_javascript -= 1;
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
        // Progress applied to a chain a reorg takes back too, so the rollback
        // diff is computed against it. A stopped run writes nothing more, so
        // it has nothing to finalize or exit after.
        self.apply_batch_progress(lent, &batch);
        self.batch_ended(lent, thread_index, true);
    }

    fn batch_failed(&mut self, lent: &Lent, cause: Option<String>) {
        if let Some(cause) = cause {
            self.fail(lent, Failure::unexpected(cause));
        }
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
        // One may wait for this thread to end its batches.
        self.advance_rollbacks(lent);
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
