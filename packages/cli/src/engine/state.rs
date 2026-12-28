//! All of the run's state, in one value behind the engine's one lock: the
//! phase, a reorg being resolved, where processing is, the epochs that make stale
//! work drop, and each chain's fetch and processing state. Fetching keeps
//! none: it plans, executes and applies on what the engine lends it.

use std::collections::{BTreeMap, VecDeque};

use tokio::sync::oneshot;

use super::batch::{Batch, Prebuilt};
use super::checkpoints::SafeCheckpointTracking;
use super::commits::{CheckpointIds, Commit, CommitQueue, PendingRollback, StagedPart};
use super::entities::{EntityRows, Table};
use super::entity_rows::StagedChanges;
use super::host::{FilterKind, RuntimeActivity};
use super::process::Processing;
use super::prune::PruneSchedule;
use super::rollback::RolledBack;
use super::row_loader::{LEAST_EVENTS_AHEAD, RowLoader};
use super::run_planner::{BatchBlocks, FoundRow, PlannerInput, RowHashers, RowsStored, RunPlanner};
use super::run_planner_executor::NamesHandedOver;
use super::tasks::{Lent, Tasks};
use super::write::Writer;
use crate::entity_filter::Condition;
use crate::fetching::chain::{Chain, FetchCounters, ProcessingFacts};
use crate::fetching::fetch_state::FetchState;
use crate::storage::columnar::Arena;

/// A commit as processing queues it.
pub(crate) type QueuedCommit = Commit<Arena>;

/// One table's rows as JavaScript staged them for a batch.
pub(crate) type StagedRows = StagedPart<Arena>;

/// Where the run is. Only moves forward.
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

/// A reorg being resolved: from its detection until the rows its rollback
/// restores are loaded, fetching plans nothing and processing runs no
/// batch. `rollback.rs` moves it on.
#[derive(Debug, PartialEq)]
pub(crate) enum Reorg {
    None,
    /// The chain's sources are asked for the hashes below the reorg block.
    FindingDepth {
        chain_id: u64,
    },
    /// Waits for the batch in flight to end.
    FoundDepth {
        chain_id: u64,
        target_block_number: i64,
    },
    /// Waits for the writes owed to land. `started_ms` is when the rollback
    /// started, for its duration counter.
    Draining {
        chain_id: u64,
        target_block_number: i64,
        started_ms: f64,
    },
    /// Storage is read for where the rollback lands.
    ReadingRollbackFromStorage {
        chain_id: u64,
        target_block_number: i64,
        started_ms: f64,
    },
    /// The chains are rewound; the rows the rollback restores are read into
    /// Rust, and JavaScript drops what it held of them.
    LoadingRestoredRows {
        started_ms: f64,
        rolled_back: Box<RolledBack>,
    },
}

impl Reorg {
    pub(crate) fn is_resolving(&self) -> bool {
        !matches!(self, Reorg::None)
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
    /// Read from storage, and carried by the next batch's write.
    pub(crate) pending_rollback: Option<PendingRollback>,
    pub(crate) prune: PruneSchedule,
    pub(crate) writer: Writer,
    pub(crate) chain_meta_throttle: ChainMetaThrottle,
}

impl Commits {
    pub(crate) fn new(ids: CheckpointIds) -> Commits {
        Commits {
            queue: CommitQueue::default(),
            ids,
            pending_rollback: None,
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
    pub(crate) stalled_on_fetch: FetchStall,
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
    pub(crate) safe_checkpoint_tracking: Option<SafeCheckpointTracking>,
    /// Latched once a batch's progress met the head known when it was made.
    pub(crate) is_progress_at_head: bool,
    /// Milliseconds since the epoch of the committed `ready_at`.
    pub(crate) ready_at: Option<f64>,
    /// Being finished stays true for the rest of the run, and is said once.
    pub(crate) reported_finished: bool,
    /// Items built ahead for the chain's next batches, each after the one
    /// before.
    pub(crate) prebuilt: VecDeque<Prebuilt>,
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
            processing_block_number: facts.processing_block_number,
            chain_density: facts.chain_density,
            is_in_reorg_threshold: facts.is_in_reorg_threshold,
            committed_progress_block_number: facts.processing_block_number,
            committed_progress_block_time: start.committed_progress_block_time,
            num_events_processed: start.num_events_processed,
            safe_checkpoint_tracking: start.safe_checkpoint_tracking,
            is_progress_at_head: false,
            ready_at: start.ready_at,
            reported_finished: false,
            prebuilt: VecDeque::new(),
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
}

/// The runs of handlers that Rust plans, where it does.
#[derive(Default)]
pub(super) struct Planning {
    /// Lent to the one task that works through `inputs`.
    pub(super) planner: Option<Box<RunPlanner>>,
    /// JavaScript hands its runs over.
    pub(super) is_used: bool,
    pub(super) is_working: bool,
    /// The next time it goes on without any input.
    pub(super) wakes_at_ms: Option<u64>,
    pub(super) inputs: Vec<(PlannerInput, Option<NamesHandedOver>)>,
    /// Those JavaScript numbered.
    pub(super) tables: Vec<Table>,
    pub(super) filter_kinds: Vec<FilterKind>,
    /// What the events of the running batch left, or of the last one: memory has it once
    /// the next batch starts.
    pub(super) rows_stored: RowsStored,
    /// Those JavaScript found by itself since it last handed over.
    pub(super) rows_found: VecDeque<FoundRow>,
    pub(super) hashers: RowHashers,
    /// Of the batch that runs.
    pub(super) blocks: BatchBlocks,
    /// The rows the batch changed, once its events are stored and until its write is made.
    pub(super) batch: Vec<StagedRows>,
}

pub(crate) struct IndexerState {
    pub(crate) phase: Phase,
    pub(crate) reorg: Reorg,
    pub(crate) commits: Commits,
    pub(crate) processing: Processing,
    /// Processing was asked for while a batch ran, which was built before
    /// whatever asked.
    pub(crate) processing_requested: bool,
    /// Set once on a fatal error or a stop: every loop stops at it.
    pub(crate) stopped: bool,
    /// Set on a process driving part of a split run, until its supervisor
    /// says every chain of the run has arrived.
    pub(crate) hold_realtime: bool,
    /// In-flight fetches and new-block waits. Moves on a reorg and on the
    /// switch to the realtime source: a response or a wait carrying an older
    /// one is dropped.
    pub(crate) fetch_epoch: u64,
    /// Batches and contractRegister runs. Moves on a reorg only: one started
    /// on an older one drops its result, since the rollback changed what it
    /// read.
    pub(crate) reorg_epoch: u64,
    pub(crate) processed_batches_count: u64,
    pub(crate) reported_arrival_at_head: bool,
    /// The run has told the host it is over, which it does once: a batch
    /// still in flight, or a step while the host waits for its deliveries to
    /// be sent, can find every chain done again.
    pub(crate) has_exited: bool,
    pub(crate) counters: RunCounters,
    /// Same order as `Engine.chains`: by chain id.
    pub(crate) chains: Vec<ChainState>,
    /// The entity rows handlers read, kept between batches.
    pub(crate) entities: EntityRows<StagedChanges>,
    /// The rows runs ahead of the front ask for.
    pub(super) row_loader: RowLoader<oneshot::Sender<()>>,
    /// About how much memory the rows take that the last batch changed.
    pub(super) changed_bytes: usize,
    /// What JavaScript was last told: how many events past the front to run ahead.
    pub(super) events_ahead: u64,
    /// How a read by id of each table those are of is written.
    pub(super) row_templates: BTreeMap<Table, Vec<Condition>>,
    pub(super) planning: Planning,
    /// Numbers the chunks of items handed to JavaScript ahead of their batch.
    pub(super) next_chunk: u32,
    /// Queued by `handle`, handed out by `poll_task`.
    pub(super) tasks: Tasks,
}

impl IndexerState {
    /// `ready_at` is durable: a run whose every chain once caught up resumes
    /// realtime, and the deferred indexes committed alongside that stamp are
    /// not owed again.
    pub(crate) fn new(
        chains: Vec<ChainState>,
        hold_realtime: bool,
        checkpoint_ids: CheckpointIds,
        entities: EntityRows<StagedChanges>,
        connections: usize,
    ) -> IndexerState {
        let is_realtime = !chains.is_empty() && chains.iter().all(ChainState::is_ready);
        IndexerState {
            phase: if is_realtime {
                Phase::Realtime
            } else {
                Phase::Backfill
            },
            reorg: Reorg::None,
            commits: Commits::new(checkpoint_ids),
            processing: Processing::Idle,
            processing_requested: false,
            stopped: false,
            hold_realtime,
            fetch_epoch: 0,
            reorg_epoch: 0,
            processed_batches_count: 0,
            reported_arrival_at_head: false,
            has_exited: false,
            counters: RunCounters::default(),
            chains,
            entities,
            row_loader: RowLoader::new(connections),
            changed_bytes: 0,
            events_ahead: LEAST_EVENTS_AHEAD,
            row_templates: BTreeMap::new(),
            planning: Planning::default(),
            next_chunk: 0,
            tasks: Tasks::default(),
        }
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.phase == Phase::Realtime
    }

    /// A fetch response or new-block wait is stale once the run stopped or a
    /// reorg or the realtime switch moved the fetch epoch on.
    pub(crate) fn is_fetch_stale(&self, fetch_epoch: u64) -> bool {
        self.stopped || fetch_epoch != self.fetch_epoch
    }

    /// A batch or contractRegister run is stale once the run stopped or a
    /// reorg began since it started.
    pub(crate) fn is_reorg_stale(&self, reorg_epoch: u64) -> bool {
        self.stopped || reorg_epoch != self.reorg_epoch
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

    /// Whether this process got as far as it can without the run's leave:
    /// caught up, resumed realtime, or every chain waiting to enter the reorg
    /// threshold, which is as far as one fetches while the pre-threshold lag
    /// holds it.
    pub(crate) fn has_arrived_at_head(&self, chains: &[Chain]) -> bool {
        if self.phase >= Phase::CaughtUp {
            return true;
        }
        !self.chains.is_empty()
            && chains.iter().zip(&self.chains).all(|(chain, state)| {
                state.is_ready_to_enter_reorg_threshold(chain, state.processing_block_number)
            })
    }

    /// The FinalizingIndexes phase, unless the run holds this process back.
    pub(crate) fn should_finalize_indexes(&self) -> bool {
        self.phase == Phase::CaughtUp && !self.hold_realtime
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

    pub(crate) fn may_stay_up(&self, keep_process_alive: bool) -> bool {
        keep_process_alive || self.hold_realtime
    }

    /// What a caught-up chain waits on before its process can finalize.
    pub(crate) fn is_waiting_on_others(&self, chains: &[Chain], chain_index: usize) -> bool {
        self.hold_realtime
            || chains
                .iter()
                .zip(&self.chains)
                .enumerate()
                .any(|(index, (chain, state))| index != chain_index && !state.has_caught_up(chain))
    }

    pub(crate) fn activity(&self) -> RuntimeActivity {
        #[expect(clippy::cast_precision_loss, reason = "a batch count, far below 2^53")]
        RuntimeActivity {
            is_processing: !self.processing.is_idle(),
            is_registering_contracts: self
                .chains
                .iter()
                .any(|state| state.fetch.is_registering_contracts()),
            should_finalize_indexes: self.should_finalize_indexes(),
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
        // A batch applied while a reorg resolves catches nothing up: the
        // rollback rewinds it, and finalizing then would enter realtime
        // before the rolled back blocks are indexed again.
        if every_chain_caught_up
            && self.next_item_is_none(chains)
            && !self.reorg.is_resolving()
            && !self.hold_realtime
        {
            self.catch_up();
        }
    }

    // --- Transitions. ---

    /// Every chain caught up: the deferred indexes are owed.
    pub(crate) fn catch_up(&mut self) {
        self.phase = self.phase.max(Phase::CaughtUp);
    }

    /// The deferred indexes and `ready_at` are committed.
    pub(crate) fn enter_realtime(&mut self) {
        self.phase = Phase::Realtime;
    }

    /// Drops in-flight fetches and waiters, and the pending queries with
    /// them: a response carrying the old epoch is discarded before it can
    /// retire its query, and a partition that still holds one never asks for
    /// another range.
    pub(crate) fn invalidate_inflight_fetches(&mut self) {
        self.fetch_epoch += 1;
        for state in &mut self.chains {
            state.fetch.reset_pending_queries();
        }
    }

    /// The next batch's write carries the rollback, merged into one still
    /// pending.
    pub(crate) fn keep_pending_rollback(&mut self, rollback: PendingRollback) {
        match &mut self.commits.pending_rollback {
            Some(pending) => pending.merge(rollback),
            None => self.commits.pending_rollback = Some(rollback),
        }
    }

    /// Whether this call stopped the run, so only the first failure is
    /// reported.
    pub(crate) fn stop(&mut self, now_ms: f64) -> bool {
        self.counters.stalled_on_fetch.settle(now_ms);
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
