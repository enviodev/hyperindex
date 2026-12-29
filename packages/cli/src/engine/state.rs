//! All of the run's state, in one value behind the engine's one lock: the
//! phase, where each handler thread is, and each chain's fetch and processing
//! state, a reorg being resolved included. Fetching keeps
//! none: it plans, executes and applies on what the engine lends it.

use std::collections::BTreeMap;
use std::ops::Range;

use super::batch::Batch;
use super::checkpoints::SafeCheckpointTracking;
use super::commits::{
    BatchCommit, CheckpointIds, Commit, CommitQueue, PendingRollback, Sequence, StagedPart,
};
use super::handler_threads::ThreadPlan;
use super::host::RuntimeActivity;
use super::indexing_error::IndexingError;
use super::process::{HandlerThread, RunStep};
use super::prune::PruneSchedule;
use super::tasks::{Lent, Tasks};
use super::write::Writer;
use crate::fetching::chain::{Chain, FetchCounters, ProcessingFacts};
use crate::fetching::fetch_state::FetchState;
use crate::running_batch::RunningBatch;
use crate::storage::columnar::Arena;

/// A commit as processing queues it.
pub(crate) type QueuedCommit = Commit<Arena>;
/// A batch's commit, on its way to the queue.
pub(crate) type QueuedBatch = BatchCommit<Arena>;

/// One table's rows as JavaScript staged them for a batch.
pub(crate) type StagedRows = StagedPart<Arena>;

/// Where the run is. Only moves forward, but for blocks counted in that have to
/// run again (`cut_off_threads`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Phase {
    Backfill,
    /// Every chain has caught up with nothing left to process, before the
    /// deferred indexes and `ready_at` are committed: the FinalizingIndexes
    /// phase.
    CaughtUp,
    /// The indexes the chains owe are committed.
    Realtime,
}

/// A reorg of a chain being resolved: from its detection until JavaScript has
/// loaded what its rollback restores, nothing is fetched and no batch is run
/// of the chains it takes back. Every other chain goes on. `rollback.rs` moves
/// it on.
#[derive(Debug, PartialEq)]
pub(crate) enum Reorg {
    None,
    /// The chain's sources are asked for the hashes below the reorg block.
    FindingDepth,
    /// Waits for the chain's batches built so far to run and be written.
    WaitingForChainWrites {
        target_block_number: i64,
    },
    /// From here on the chain's handler thread starts no batch, and storage
    /// no prune. Waits for those going on, of other chains, to end.
    WaitingForHandlerThread {
        target_block_number: i64,
    },
    /// Storage is read for where the rollback lands. `started_ms` is when the
    /// rollback started, for its duration counter.
    ReadingRollbackFromStorage {
        target_block_number: i64,
        started_ms: f64,
    },
    /// The chains are rewound; JavaScript loads what the rollback restores.
    LoadingRollbackInJavaScript {
        started_ms: f64,
        rollback: Box<PendingRollback>,
    },
}

impl Reorg {
    pub(crate) fn is_resolving(&self) -> bool {
        !matches!(self, Reorg::None)
    }

    /// The rollback has the chain's handler thread to itself, or waits for
    /// that. No prune starts meanwhile either.
    pub(crate) fn holds_handler_thread(&self) -> bool {
        match self {
            Reorg::None | Reorg::FindingDepth | Reorg::WaitingForChainWrites { .. } => false,
            Reorg::WaitingForHandlerThread { .. }
            | Reorg::ReadingRollbackFromStorage { .. }
            | Reorg::LoadingRollbackInJavaScript { .. } => true,
        }
    }
}

/// When chain metadata last went to storage on its own, which it does at most
/// once per interval, and when it goes next if it waits.
#[derive(Default)]
pub(crate) struct ChainMetaThrottle {
    last_run_ms: Option<f64>,
    due_ms: Option<f64>,
}

impl ChainMetaThrottle {
    /// Whether to write now: at most once per interval, the first at once.
    /// The wait counts from the last write, never from the latest call; a
    /// call while one waits leaves it as it is.
    pub(crate) fn should_run(&mut self, now_ms: f64, interval_ms: f64) -> bool {
        if self.due_ms.is_some() {
            return false;
        }
        let since_last_ms = self
            .last_run_ms
            .map_or(f64::INFINITY, |last_run_ms| now_ms - last_run_ms);
        if since_last_ms >= interval_ms {
            self.last_run_ms = Some(now_ms);
            true
        } else {
            // Whole milliseconds, as a timer counts them.
            self.due_ms = Some(now_ms + (interval_ms - since_last_ms).round());
            false
        }
    }

    pub(crate) fn due_ms(&self) -> Option<f64> {
        self.due_ms
    }

    /// Whether the wait is over at `now_ms`, ending it if so.
    pub(crate) fn take_due(&mut self, now_ms: f64) -> bool {
        let is_due = self.due_ms.is_some_and(|due_ms| due_ms <= now_ms);
        if is_due {
            self.due_ms = None;
        }
        is_due
    }
}

#[cfg(test)]
mod chain_meta_throttle_tests {
    use super::ChainMetaThrottle;

    #[test]
    fn runs_at_once_then_once_per_interval() {
        let mut throttle = ChainMetaThrottle::default();
        let mut steps = Vec::new();
        for now_ms in [1_000., 1_050., 1_060.] {
            steps.push((throttle.should_run(now_ms, 100.), throttle.due_ms()));
        }
        steps.push((throttle.take_due(1_099.), throttle.due_ms()));
        steps.push((throttle.take_due(1_100.), throttle.due_ms()));
        for now_ms in [1_100., 1_130.] {
            steps.push((throttle.should_run(now_ms, 100.), throttle.due_ms()));
        }
        assert_eq!(
            steps,
            vec![
                (true, None),
                (false, Some(1_100.)),
                (false, Some(1_100.)),
                (false, Some(1_100.)),
                (true, None),
                (true, None),
                (false, Some(1_200.)),
            ]
        );
    }
}

/// What the engine owes storage and how it numbers it.
pub(crate) struct Commits {
    pub(crate) queue: CommitQueue<Arena>,
    pub(crate) ids: CheckpointIds,
    pub(crate) prune: PruneSchedule,
    pub(crate) writer: Writer,
    pub(crate) chain_meta_throttle: ChainMetaThrottle,
}

impl Commits {
    pub(crate) fn new(ids: CheckpointIds) -> Commits {
        Commits {
            queue: CommitQueue::default(),
            ids,
            prune: PruneSchedule::default(),
            writer: Writer::Idle,
            chain_meta_throttle: ChainMetaThrottle::default(),
        }
    }
}

/// A store's cumulative write time and count.
#[derive(Default, Clone, Copy)]
pub(crate) struct Timed {
    pub(crate) seconds: f64,
    pub(crate) count: f64,
}

impl Timed {
    pub(crate) fn record(&mut self, seconds: f64) {
        self.seconds += seconds;
        self.count += 1.;
    }
}

/// Time processing sat idle waiting on fetching, for its metric. Settled
/// whenever the reason for the idle changes, so it never spans time another
/// counter owns (a rollback) or runs on past a stop.
#[derive(Default)]
pub(crate) struct FetchStall {
    since_ms: Option<f64>,
    seconds: f64,
}

impl FetchStall {
    /// A mark while one is open keeps the first, or a loop idling across
    /// several fetch kicks would under-report.
    pub(crate) fn mark(&mut self, now_ms: f64) {
        self.since_ms.get_or_insert(now_ms);
    }

    pub(crate) fn settle(&mut self, now_ms: f64) {
        if let Some(since_ms) = self.since_ms.take() {
            self.seconds += (now_ms - since_ms) / 1000.;
        }
    }

    /// With the open interval, so a scrape mid-stall isn't stale.
    pub(crate) fn seconds(&self, now_ms: f64) -> f64 {
        self.seconds
            + self
                .since_ms
                .map_or(0., |since_ms| (now_ms - since_ms) / 1000.)
    }
}

/// The run's counters behind its metrics.
#[derive(Default)]
pub(crate) struct RunCounters {
    pub(crate) stalled_on_storage_write_seconds: f64,
    /// By store name.
    pub(crate) storage_writes: BTreeMap<String, Timed>,
    /// By store name: the staging time of batches not yet written, counted
    /// with the store's next write.
    pub(crate) unwritten_staging_seconds: BTreeMap<String, f64>,
    /// By entity name.
    pub(crate) history_prunes: BTreeMap<String, Timed>,
    pub(crate) rollback_seconds: f64,
    pub(crate) rollback_count: u32,
    pub(crate) rollback_events_count: f64,
    pub(crate) handlers_out_of_memory_count: u32,
}

/// A chain's counters behind its metrics.
#[derive(Default)]
pub(crate) struct ChainCounters {
    pub(crate) fetch: FetchCounters,
    pub(crate) parse_seconds: f64,
    pub(crate) reorg_count: u32,
    pub(crate) progress_latency_ms: Option<i64>,
    pub(crate) reorg_detected_block: Option<i64>,
    pub(crate) rollback_target_block: Option<i64>,
}

/// One chain's state: how far it has fetched, where its batches got to and
/// what it has committed.
pub(crate) struct ChainState {
    pub(crate) fetch: FetchState,
    /// The reorg found on this chain. `IndexerState::is_rolling_back` says
    /// whether another chain's takes this one back too.
    pub(crate) reorg: Reorg,
    /// The chain's in-flight fetches and new-block waits. A reorg moves it on:
    /// a response or a wait carrying an older one is dropped.
    pub(crate) fetch_epoch: u64,
    /// The chain's contractRegister runs. A reorg moves it on: one started on
    /// an older one drops its result, since the rollback changed what it read.
    pub(crate) reorg_epoch: u64,
    /// Where builds read from: the last block a batch has taken.
    pub(crate) processing_block_number: i64,
    /// Chain-wide events/block, smoothed per batch. None until the chain has
    /// processed at least one event.
    pub(crate) chain_density: Option<f64>,
    /// One-way: past it, everything the chain writes can still be rolled back.
    pub(crate) is_in_reorg_threshold: bool,
    pub(crate) committed_progress_block_number: i64,
    /// The time of the committed progress block itself.
    pub(crate) committed_progress_block_time: Option<i64>,
    pub(crate) num_events_processed: f64,
    /// The events processed once the batches in JavaScript are too: what the
    /// next batch counts on from.
    pub(crate) num_events_handed_over: f64,
    pub(crate) safe_checkpoint_tracking: Option<SafeCheckpointTracking>,
    /// Latched once a batch's progress met the head known when it was made.
    pub(crate) is_progress_at_head: bool,
    /// Milliseconds since the epoch of the committed `ready_at`.
    pub(crate) ready_at: Option<f64>,
    /// Items one batch or contractRegister run takes at most: fewer as the run
    /// resumes and once one ran out of memory, and more with each that fits.
    /// None for the usual size.
    pub(crate) item_limit: Option<u32>,
    pub(crate) has_run_out_of_memory: bool,
    /// What an earlier process was killed around, until the chain is past it.
    pub(crate) killed_around: Option<RunningBatch>,
    /// This process saved a first batch of the chain (`RunningBatch`).
    pub(crate) has_saved_running_batch: bool,
    /// The block that ran out of memory with no other beside it. The thread may
    /// have been full of something else, so it gets one more try on another.
    pub(crate) block_lost_on_its_own: Option<i64>,
    pub(crate) indexing_error: Option<IndexingError>,
    /// The rollback `onRollback` threw on, which the chain stopped with. No
    /// thread has it until the retry, or another chain's batch would run
    /// `onRollback` again with it.
    pub(crate) rollback_to_retry: Option<PendingRollback>,
    /// Being finished stays true for the rest of the run, and is said once.
    pub(crate) reported_finished: bool,
    pub(crate) counters: ChainCounters,
}

/// What a chain starts from, besides its fetch state.
pub(crate) struct ChainStart {
    pub(crate) committed_progress_block_time: Option<i64>,
    pub(crate) num_events_processed: f64,
    pub(crate) ready_at: Option<f64>,
    pub(crate) safe_checkpoint_tracking: Option<SafeCheckpointTracking>,
}

impl ChainState {
    pub(crate) fn new(fetch: FetchState, facts: ProcessingFacts, start: ChainStart) -> ChainState {
        ChainState {
            fetch,
            reorg: Reorg::None,
            fetch_epoch: 0,
            reorg_epoch: 0,
            processing_block_number: facts.processing_block_number,
            chain_density: facts.chain_density,
            is_in_reorg_threshold: facts.is_in_reorg_threshold,
            committed_progress_block_number: facts.processing_block_number,
            committed_progress_block_time: start.committed_progress_block_time,
            num_events_processed: start.num_events_processed,
            num_events_handed_over: start.num_events_processed,
            safe_checkpoint_tracking: start.safe_checkpoint_tracking,
            is_progress_at_head: false,
            ready_at: start.ready_at,
            item_limit: None,
            has_run_out_of_memory: false,
            killed_around: None,
            has_saved_running_batch: false,
            block_lost_on_its_own: None,
            indexing_error: None,
            rollback_to_retry: None,
            reported_finished: false,
            counters: ChainCounters::default(),
        }
    }

    /// What fetching reads of the chain's processing.
    pub(crate) fn processing_facts(&self) -> ProcessingFacts {
        ProcessingFacts {
            processing_block_number: self.processing_block_number,
            chain_density: self.chain_density,
            is_in_reorg_threshold: self.is_in_reorg_threshold,
        }
    }

    /// Drops in-flight fetches and waiters, and the pending queries with
    /// them: a response carrying the old epoch is discarded before it can
    /// retire its query, and a partition that still holds one never asks for
    /// another range. The contractRegister run in flight registers nothing.
    pub(crate) fn invalidate_work_in_flight(&mut self) {
        self.fetch_epoch += 1;
        self.reorg_epoch += 1;
        self.fetch.reset_pending_queries();
    }
}

pub(crate) struct IndexerState {
    pub(crate) phase: Phase,
    pub(crate) commits: Commits,
    /// At least one, each running different chains.
    pub(crate) handler_threads: Vec<HandlerThread>,
    pub(crate) thread_plan: ThreadPlan,
    /// What the whole run does now, with every handler thread idle.
    pub(crate) run_step: Option<RunStep>,
    /// Set once on a fatal error or a stop: every loop stops at it.
    pub(crate) stopped: bool,
    pub(crate) processed_batches_count: u64,
    /// The run has told the host it is over, which it does once: a batch
    /// still in flight, or a step while the host waits for its deliveries to
    /// be sent, can find every chain done again.
    pub(crate) has_exited: bool,
    /// Once for each indexing error (`tell_once_others_wait`).
    pub(crate) has_told_others_wait: bool,
    pub(crate) counters: RunCounters,
    /// Same order as `Engine.chains`: by chain id.
    pub(crate) chains: Vec<ChainState>,
    /// Queued by `handle`, handed out by `poll_task`.
    pub(super) tasks: Tasks,
}

impl IndexerState {
    /// `ready_at` is durable: a run whose every chain once caught up resumes
    /// realtime, and the deferred indexes committed alongside that stamp are
    /// not owed again.
    pub(crate) fn new(
        chains: Vec<ChainState>,
        handler_threads: Vec<HandlerThread>,
        checkpoint_ids: CheckpointIds,
    ) -> IndexerState {
        let is_realtime = !chains.is_empty() && chains.iter().all(ChainState::is_ready);
        IndexerState {
            phase: if is_realtime {
                Phase::Realtime
            } else {
                Phase::Backfill
            },
            commits: Commits::new(checkpoint_ids),
            handler_threads,
            thread_plan: ThreadPlan::default(),
            run_step: None,
            stopped: false,
            processed_batches_count: 0,
            has_exited: false,
            has_told_others_wait: false,
            counters: RunCounters::default(),
            chains,
            tasks: Tasks::default(),
        }
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.phase == Phase::Realtime
    }

    /// A fetch response or new-block wait is stale once the run stopped or a
    /// reorg took its chain back.
    pub(crate) fn is_fetch_stale(&self, chain_index: usize, fetch_epoch: u64) -> bool {
        self.stopped || fetch_epoch != self.chains[chain_index].fetch_epoch
    }

    /// A contractRegister run is stale once the run stopped or a reorg took
    /// its chain back since it started.
    pub(crate) fn is_reorg_stale(&self, chain_index: usize, reorg_epoch: u64) -> bool {
        self.stopped || reorg_epoch != self.chains[chain_index].reorg_epoch
    }

    /// The chains a reorg of this one takes back: itself, or every chain when
    /// one's rows can be made from another's.
    pub(crate) fn chains_rolled_back_with(&self, chain_index: usize) -> Range<usize> {
        match self.commits.ids.sequence {
            Sequence::PerChain => chain_index..chain_index + 1,
            Sequence::SharedAcrossChains => 0..self.chains.len(),
        }
    }

    /// Whether a reorg being resolved takes the chain back.
    pub(crate) fn is_rolling_back(&self, chain_index: usize) -> bool {
        self.chains[self.chains_rolled_back_with(chain_index)]
            .iter()
            .any(|chain| chain.reorg.is_resolving())
    }

    /// Whether nothing is fetched or built of the chain for now.
    pub(crate) fn is_paused(&self, chain_index: usize) -> bool {
        self.is_stopped_by_indexing_error(chain_index) || self.is_rolling_back(chain_index)
    }

    /// Whether any chain has a reorg being resolved. The steps the whole run
    /// takes together wait for it.
    pub(crate) fn is_resolving_reorg(&self) -> bool {
        self.chains.iter().any(|chain| chain.reorg.is_resolving())
    }

    /// Chains enter the threshold together: the run-wide reading.
    pub(crate) fn is_in_reorg_threshold(&self) -> bool {
        !self.chains.is_empty() && self.chains.iter().all(|chain| chain.is_in_reorg_threshold)
    }

    pub(crate) fn next_item_is_none(&self, chains: &[Chain]) -> bool {
        !chains
            .iter()
            .zip(&self.chains)
            .any(|(chain, state)| state.has_ready_item(chain))
    }

    /// Every chain buffered up to its head with nothing processable left.
    pub(crate) fn is_settled_at_head(&self, chains: &[Chain]) -> bool {
        self.next_item_is_none(chains)
            && self
                .chains
                .iter()
                .all(|state| state.fetch.is_fetching_at_head())
    }

    pub(crate) fn all_processed_to_end_block(&self) -> bool {
        self.chains
            .iter()
            .all(ChainState::has_processed_to_end_block)
    }

    /// What a caught-up chain waits on before its process can finalize.
    pub(crate) fn is_waiting_on_others(&self, chains: &[Chain], chain_index: usize) -> bool {
        chains
            .iter()
            .zip(&self.chains)
            .enumerate()
            .any(|(index, (chain, state))| index != chain_index && !state.has_caught_up(chain))
    }

    pub(crate) fn activity(&self) -> RuntimeActivity {
        #[expect(clippy::cast_precision_loss, reason = "a batch count, far below 2^53")]
        RuntimeActivity {
            is_processing: !self.is_processing_idle(),
            is_registering_contracts: self
                .chains
                .iter()
                .any(|state| state.fetch.is_registering_contracts()),
            should_finalize_indexes: self.phase == Phase::CaughtUp,
            processed_batches_count: self.processed_batches_count as f64,
            is_committing: !self.commits_idle(),
        }
    }

    /// Commits each progressed chain's batch progress, then whether the whole
    /// indexer caught up. Being caught up doesn't make it ready: the deferred
    /// indexes still have to be committed (`enter_realtime`).
    pub(crate) fn apply_batch_progress(&mut self, lent: &Lent, batch: &Batch) {
        let chains = lent.chains;
        let mut every_chain_caught_up = true;
        for (chain, state) in chains.iter().zip(&mut self.chains) {
            state.apply_batch_progress(chain, batch, lent.wall_ms);
            if !state.has_caught_up(chain) {
                every_chain_caught_up = false;
            }
        }
        if every_chain_caught_up && self.next_item_is_none(chains) {
            self.catch_up();
        }
    }

    // --- Transitions. ---

    /// Every chain caught up: the deferred indexes are owed. Not while blocks
    /// are to be indexed again, after a reorg or an error: finalizing then would
    /// enter realtime before them. The batch that indexes them asks again.
    pub(crate) fn catch_up(&mut self) {
        let has_blocks_to_index_again = self.is_resolving_reorg()
            || self
                .handler_threads
                .iter()
                .any(|thread| thread.pending_rollback.is_some())
            || self
                .chains
                .iter()
                .any(|chain| chain.indexing_error.is_some());
        if !has_blocks_to_index_again {
            self.phase = self.phase.max(Phase::CaughtUp);
        }
    }

    /// The deferred indexes and `ready_at` are committed.
    pub(crate) fn enter_realtime(&mut self) {
        self.phase = Phase::Realtime;
    }

    /// Processing stops waiting on fetching.
    pub(crate) fn settle_fetch_stalls(&mut self, now_ms: f64) {
        for thread in &mut self.handler_threads {
            thread.stalled_on_fetch.settle(now_ms);
        }
    }

    /// Whether this call stopped the run, so only the first failure is
    /// reported.
    pub(crate) fn stop(&mut self, now_ms: f64) -> bool {
        self.settle_fetch_stalls(now_ms);
        self.abandon_write_retry();
        self.stop_processing(now_ms);
        !std::mem::replace(&mut self.stopped, true)
    }
}

#[cfg(test)]
mod tests {
    use super::FetchStall;

    #[test]
    fn fetch_stall_counts_from_the_first_mark_and_stops_at_a_settle() {
        let mut stall = FetchStall::default();
        stall.mark(1_000.);
        stall.mark(1_040.);
        let open = stall.seconds(1_050.);
        // A reorg settles it: the rollback that follows isn't a stall.
        stall.settle(1_050.);
        assert_eq!(
            (open, stall.seconds(1_100.), stall.since_ms),
            (0.05, 0.05, None)
        );
    }
}
