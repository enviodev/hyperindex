//! When what processing produced reaches storage: the batches whose handlers
//! ran, each chain's metadata, the diff a rollback leaves, and the prune of
//! history no rollback can reach any more. One write is in flight at a time.
//!
//! A write asks JavaScript to stage the in-memory store's changes into arenas
//! (`HostRequest::StageWrite`), writes them with the batches' checkpoints and
//! progress, and tells JavaScript what storage now holds
//! (`HostRequest::WriteCommitted`), which frees the changes it carried.

use parking_lot::MutexGuard;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context as _, anyhow};
use napi::bindgen_prelude::BigInt;
use serde_json::json;

use super::batch::{ChainAfterBatch, Checkpoints as BatchCheckpoints};
use super::checkpoints::WrittenOnChain;
use super::host::{
    ChainBlock, ChainHistory, DiffCheckpoint as JsDiffCheckpoint, HostAnswer, HostRequest, Stopped,
    StorageCall, StorageCallPhase, StorageFault, StorageOperation,
    WriteCheckpoints as JsWriteCheckpoints, WrittenBlocks as JsWrittenBlocks,
};
use super::indexer::Indexer;
use crate::clock::jitter;
use crate::indexer::metrics::{HistoryPruneMetrics, StorageWriteMetrics};
use crate::indexer::storage::{RegisteredAddresses, StagedWrite};
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::storage::postgres::error::{is_connection_lost, message_of};
use crate::storage::types::{
    Addresses, Bounds, ChainMeta, Checkpoints, DiffCheckpoint, Frontier, Progress, ProgressDiff,
    Sequence,
};
use crate::storage::{Batch, Failure, RollbackWrite, Store, WriteError};

pub(crate) const WRITE_FAILED_MESSAGE: &str = "Failed writing batch to the database";

pub(crate) const LANDING_UNKNOWN_MESSAGE: &str = "The connection to the database was lost while a batch was being saved, and the database does not show whether it was. Start the indexer again: it resumes from the last block it saved.";

pub(crate) const LOST_CONNECTION_MESSAGE: &str =
    "Lost the connection to the database. Retrying until it answers.";

/// Long enough for a restart, a failover or a pooler blip. Past it the outage
/// is for an operator to look at, and a process that exits is what a
/// supervisor and its alerting notice.
const RETRY_DEADLINE_MS: f64 = 60_000.;

pub(crate) const UNREACHABLE_MESSAGE: &str = "The database has been unreachable for 60 seconds. The \"Lost the connection to the database\" warnings above show the error behind it. Check that Postgres is running and that ENVIO_PG_HOST and ENVIO_PG_PORT point at it. Once the issue is resolved and the indexer is restarted, it resumes from the last block it saved.";

/// The exponent stops growing once the cap is reached, so an outage of any
/// length never overflows the delay.
fn retry_delay_ms(attempt: u32) -> u64 {
    (500 * 2_u64.pow(attempt.min(4))).min(5_000)
}

/// Entities pruned beside one write, at most, in each group.
const MAX_ENTITIES_PER_PRUNE: usize = 5;
/// An entity left unpruned this many intervals is pruned after the write,
/// with nothing else writing.
const FORCED_INTERVAL_MULTIPLIER: f64 = 5.;
/// Where the checkpoints' last prune is kept, beside the entities' own: `$`
/// can't occur in an entity's name.
const CHECKPOINTS_PRUNE_KEY: &str = "$checkpoints";

/// What a run's writes are decided from.
pub(crate) struct WriteSettings {
    pub(crate) sequence: Sequence,
    pub(crate) should_save_full_history: bool,
    pub(crate) chain_meta_interval_ms: f64,
    pub(crate) prune_interval_ms: f64,
    /// Every entity Postgres keeps, whose history may be pruned.
    pub(crate) prunable_entities: Vec<PrunableEntity>,
    /// A test sees every storage call first (`HostRequest::StorageCall`).
    pub(crate) intercepts_storage: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PrunableEntity {
    pub(crate) index: u32,
    pub(crate) name: String,
}

/// Whether each chain's rows get history on a write, by chain id. History is
/// only ever kept for what a rollback could reach: under one shared sequence
/// any chain's rollback reaches every chain's rows, so the run decides
/// together; with a counter per chain only the chain's own rollback can.
pub(crate) type History = BTreeMap<i64, bool>;

pub(crate) fn decide_history(settings: &WriteSettings, raw: &[(u64, bool)]) -> History {
    let any_saves = raw.iter().any(|&(_, saves)| saves);
    raw.iter()
        .map(|&(chain_id, saves)| {
            let decided = if settings.should_save_full_history {
                true
            } else {
                match settings.sequence {
                    Sequence::SharedAcrossChains => any_saves,
                    Sequence::PerChain => saves,
                }
            };
            (u64_to_js(chain_id), decided)
        })
        .collect()
}

/// What storage holds: the last block of each chain whose changes are in it,
/// and whether the pending rollback's diff is. A chain it doesn't name has
/// written nothing.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct WrittenBlocks {
    pub(crate) by_chain: BTreeMap<i64, i64>,
    pub(crate) is_rollback_diff_written: bool,
}

impl WrittenBlocks {
    pub(crate) fn merge_max(&self, other: &WrittenBlocks) -> WrittenBlocks {
        let mut by_chain = self.by_chain.clone();
        for (&chain_id, &block) in &other.by_chain {
            by_chain
                .entry(chain_id)
                .and_modify(|held| *held = (*held).max(block))
                .or_insert(block);
        }
        WrittenBlocks {
            by_chain,
            is_rollback_diff_written: self.is_rollback_diff_written
                || other.is_rollback_diff_written,
        }
    }

    /// A rollback moves a chain back to the block it left it on, and its diff
    /// is not written until the write that carries it commits.
    fn rolled_back(&self, to: &[(i64, i64)]) -> WrittenBlocks {
        let mut by_chain = self.by_chain.clone();
        for &(chain_id, block) in to {
            by_chain.insert(chain_id, block);
        }
        WrittenBlocks {
            by_chain,
            is_rollback_diff_written: false,
        }
    }

    fn to_js(&self) -> JsWrittenBlocks {
        JsWrittenBlocks {
            chain_ids: self.by_chain.keys().copied().collect(),
            block_numbers: self.by_chain.values().copied().collect(),
            is_rollback_diff_written: self.is_rollback_diff_written,
        }
    }
}

/// How far back a reorg rollback takes each chain: the last checkpoint each
/// keeps, and for a chain whose own reorg set its floor, the last block that
/// reorg left valid. Superseding an unwritten rollback with a new one is a
/// pointwise minimum, so a merge can neither lose a chain's floor nor raise it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Floors {
    pub(crate) bounds: Frontier,
    /// Progress recomputed from the surviving checkpoints alone can land
    /// above the fork: the blocks between it and the chain's next checkpoint
    /// carried no events on the orphaned chain, but the chain replacing it
    /// can have its own. Absent for a chain dragged along by another chain's
    /// reorg.
    pub(crate) fork_blocks: BTreeMap<i64, i64>,
}

impl Floors {
    /// Under one shared sequence a reorg on any chain can have changed any
    /// chain's rows, so every chain goes back to the same checkpoint; with a
    /// counter per chain the floor names the reorg chain alone and every
    /// sibling is left alone.
    pub(crate) fn new(
        sequence: Sequence,
        chain_ids: &[i64],
        reorg_chain_id: i64,
        floor_checkpoint_id: i64,
        fork_block_number: i64,
    ) -> Floors {
        let bounds = match sequence {
            Sequence::SharedAcrossChains => chain_ids
                .iter()
                .map(|&chain_id| (chain_id, floor_checkpoint_id))
                .collect(),
            Sequence::PerChain => Frontier::from([(reorg_chain_id, floor_checkpoint_id)]),
        };
        Floors {
            bounds,
            fork_blocks: BTreeMap::from([(reorg_chain_id, fork_block_number)]),
        }
    }

    pub(crate) fn merge(&self, next: &Floors) -> Floors {
        fn min_of(a: &BTreeMap<i64, i64>, b: &BTreeMap<i64, i64>) -> BTreeMap<i64, i64> {
            let mut merged = a.clone();
            for (&key, &value) in b {
                merged
                    .entry(key)
                    .and_modify(|held| *held = (*held).min(value))
                    .or_insert(value);
            }
            merged
        }
        Floors {
            bounds: min_of(&self.bounds, &next.bounds),
            fork_blocks: min_of(&self.fork_blocks, &next.fork_blocks),
        }
    }
}

/// The rollback diff armed for the next write.
struct PendingRollback {
    /// Where the rollback left each chain its diff moves: the write gives
    /// each a diff checkpoint at that block, ahead of the batch's own, and
    /// the rows a rollback restored take it.
    diff_blocks: Vec<(i64, i64)>,
    floors: Floors,
    /// Where the rollback left every chain it moved, by chain. Written with
    /// the diff rather than waiting for a batch of those chains' own: the
    /// batch that carries the diff can belong to a chain the rollback never
    /// touched, and a chain whose stored progress outlived the checkpoints
    /// backing it would resume past blocks it never re-indexed.
    progress: BTreeMap<i64, Progress>,
    /// The address registrations the rollback dropped, deleted by primary
    /// key in the same transaction.
    removed_addresses: Addresses,
}

/// A batch whose handlers ran, waiting for its write.
pub(crate) struct QueuedBatch {
    pub(crate) progressed_chains: Vec<ChainAfterBatch>,
    pub(crate) checkpoints: BatchCheckpoints,
    pub(crate) history: History,
    /// None when the batch registered no address, as most don't.
    pub(crate) registered_addresses: Option<Addresses>,
}

/// The checkpoints one write creates, numbered once so a retried write
/// carries the same ids: the rollback diff's first, then each block the
/// batches cover in the order their handlers ran, each id following the
/// committed frontier.
#[derive(Debug, PartialEq)]
pub(crate) struct NumberedCheckpoints {
    pub(crate) diff: Vec<DiffCheckpoint>,
    pub(crate) ids: Vec<i64>,
    pub(crate) frontier: Frontier,
    pub(crate) written_blocks: WrittenBlocks,
}

pub(crate) fn number_checkpoints(
    sequence: Sequence,
    committed: &Frontier,
    diff_blocks: &[(i64, i64)],
    chain_ids: &[i64],
    block_numbers: &[i64],
) -> NumberedCheckpoints {
    let mut cursor = committed.clone();
    let mut frontier = Frontier::new();
    let mut next = |chain_id: i64| {
        let position = match sequence {
            Sequence::SharedAcrossChains => cursor.values().max().copied().unwrap_or(0),
            Sequence::PerChain => cursor.get(&chain_id).copied().unwrap_or(0),
        };
        let id = position + 1;
        cursor.insert(chain_id, id);
        frontier.insert(chain_id, id);
        id
    };
    let diff = diff_blocks
        .iter()
        .map(|&(chain_id, block_number)| DiffCheckpoint {
            chain_id,
            checkpoint_id: next(chain_id),
            block_number: stored_block(block_number),
        })
        .collect::<Vec<_>>();
    let mut written_blocks = WrittenBlocks {
        by_chain: BTreeMap::new(),
        is_rollback_diff_written: !diff.is_empty(),
    };
    // No block comes twice: a batch takes whole blocks, and each batch
    // starts past the one before.
    let ids = chain_ids
        .iter()
        .zip(block_numbers)
        .map(|(&chain_id, &block_number)| {
            written_blocks.by_chain.insert(chain_id, block_number);
            next(chain_id)
        })
        .collect();
    NumberedCheckpoints {
        diff,
        ids,
        frontier,
        written_blocks,
    }
}

/// The chains whose frontier a write moves, with where it moves them.
fn moved_frontier(committed: &Frontier, written: &Frontier) -> Frontier {
    written
        .iter()
        .filter(|(chain_id, checkpoint_id)| committed.get(chain_id) != Some(checkpoint_id))
        .map(|(&chain_id, &checkpoint_id)| (chain_id, checkpoint_id))
        .collect()
}

/// Storage keeps blocks in 32-bit columns, and fetching refuses a height past
/// what it keeps.
fn stored_block(block_number: i64) -> i32 {
    i32::try_from(block_number).unwrap_or(i32::MAX)
}

/// Which history prunes go beside a write, and which after it.
///
/// A prune must never run concurrently with a write to the same entity's
/// history table: the prune's anchor deletion relies on "no history after
/// the safe checkpoint", which a concurrently committing batch can falsify,
/// losing the anchor and breaking a later rollback. So the concurrent group
/// only takes entities absent from the write, and is awaited before the next
/// write starts; the forced group runs alone, after the write. A rollback's
/// write touches every history table, so it gets no concurrent prune at all.
#[derive(Debug, PartialEq)]
pub(crate) struct PruneTargets {
    pub(crate) safe: Frontier,
    pub(crate) concurrent: Vec<PrunableEntity>,
    pub(crate) forced: Vec<PrunableEntity>,
    /// The checkpoints are pruned on an interval of their own: with every
    /// entity kept in ClickHouse, Postgres has no entity history to prune
    /// beside them.
    pub(crate) checkpoints: bool,
    /// Beside a rollback's write they wait for the forced group.
    pub(crate) is_rollback: bool,
}

pub(crate) struct PruneSelection<'a> {
    pub(crate) entities: &'a [PrunableEntity],
    pub(crate) last_pruned_at_ms: &'a HashMap<String, f64>,
    pub(crate) written_entities: &'a BTreeSet<u32>,
    pub(crate) is_rollback: bool,
    pub(crate) now_ms: f64,
    pub(crate) interval_ms: f64,
}

pub(crate) fn select_prunes(selection: &PruneSelection, safe: Frontier) -> PruneTargets {
    let last_pruned_at = |key: &str| selection.last_pruned_at_ms.get(key).copied().unwrap_or(0.);
    let is_due =
        |at: f64, intervals: f64| selection.now_ms - at >= selection.interval_ms * intervals;
    let mut concurrent = Vec::new();
    let mut forced = Vec::new();
    for entity in selection.entities {
        let at = last_pruned_at(&entity.name);
        if !selection.is_rollback
            && !selection.written_entities.contains(&entity.index)
            && is_due(at, 1.)
        {
            concurrent.push((at, entity));
        } else if is_due(at, FORCED_INTERVAL_MULTIPLIER) {
            forced.push((at, entity));
        }
    }
    let by_oldest = |a: &(f64, &PrunableEntity), b: &(f64, &PrunableEntity)| a.0.total_cmp(&b.0);
    concurrent.sort_by(by_oldest);
    // Concurrent candidates beyond the cap are not selected, so the starved
    // ones among them still qualify for the forced group.
    let over_cap = concurrent.split_off(concurrent.len().min(MAX_ENTITIES_PER_PRUNE));
    forced.extend(
        over_cap
            .into_iter()
            .filter(|&(at, _)| is_due(at, FORCED_INTERVAL_MULTIPLIER)),
    );
    forced.sort_by(by_oldest);
    forced.truncate(MAX_ENTITIES_PER_PRUNE);
    PruneTargets {
        safe,
        concurrent: concurrent
            .into_iter()
            .map(|(_, entity)| entity.clone())
            .collect(),
        forced: forced
            .into_iter()
            .map(|(_, entity)| entity.clone())
            .collect(),
        checkpoints: is_due(last_pruned_at(CHECKPOINTS_PRUNE_KEY), 1.),
        is_rollback: selection.is_rollback,
    }
}

/// Folds chain metadata into what a write would store, changed only on a real
/// change so a restage is a no-op. Returns whether anything changed.
pub(crate) fn stage_chain_meta(
    staged: &mut BTreeMap<i64, ChainMeta>,
    chains: Vec<ChainMeta>,
) -> bool {
    let mut changed = false;
    for chain in chains {
        if staged.get(&chain.chain_id) != Some(&chain) {
            staged.insert(chain.chain_id, chain);
            changed = true;
        }
    }
    changed
}

/// The run's write state.
pub(crate) struct Writes {
    queue: VecDeque<QueuedBatch>,
    rollback: Option<PendingRollback>,
    /// Last checkpoint each chain has persisted. The next write numbers its
    /// checkpoints from here.
    committed_frontier: Frontier,
    written_blocks: WrittenBlocks,
    /// Latest metadata staged per chain.
    chain_meta: BTreeMap<i64, ChainMeta>,
    /// Set on a real change. Folded into a batch write, else written on the
    /// throttle.
    is_chain_meta_dirty: bool,
    chain_meta_last_write_ms: f64,
    is_chain_meta_write_scheduled: bool,
    is_writing: bool,
    /// Set once a write fails or is abandoned, to stop writing.
    has_failed: bool,
    /// When each entity's history was last pruned. No key is never pruned
    /// yet, which counts as overdue.
    last_pruned_at_ms: HashMap<String, f64>,
    waiting_on_database: u32,
    storage_calls: u32,
    database_calls: u32,
    write_seconds: BTreeMap<&'static str, (f64, f64)>,
    prune_seconds: BTreeMap<String, (f64, f64)>,
}

impl Writes {
    pub(crate) fn new(
        committed_frontier: Frontier,
        written_blocks: WrittenBlocks,
        chain_meta_interval_ms: f64,
    ) -> Writes {
        Writes {
            queue: VecDeque::new(),
            rollback: None,
            committed_frontier,
            written_blocks,
            chain_meta: BTreeMap::new(),
            is_chain_meta_dirty: false,
            // A clock reads from its own origin, which the first write must
            // not wait on.
            chain_meta_last_write_ms: -chain_meta_interval_ms,
            is_chain_meta_write_scheduled: false,
            is_writing: false,
            has_failed: false,
            last_pruned_at_ms: HashMap::new(),
            waiting_on_database: 0,
            storage_calls: 0,
            database_calls: 0,
            write_seconds: BTreeMap::new(),
            prune_seconds: BTreeMap::new(),
        }
    }

    fn has_pending(&self) -> bool {
        !self.queue.is_empty() || self.is_chain_meta_dirty
    }

    /// The staged metadata to write, clearing the dirty flag. A restage
    /// during the write re-dirties it and is written next time.
    fn take_chain_meta(&mut self) -> Option<Vec<ChainMeta>> {
        if !self.is_chain_meta_dirty {
            return None;
        }
        self.is_chain_meta_dirty = false;
        Some(self.chain_meta.values().cloned().collect())
    }

    /// The leading run of queued batches sharing a history decision, so a
    /// write never mixes them. The rest stay queued for the next write.
    fn take_history_run(&mut self) -> Vec<QueuedBatch> {
        let Some(history) = self.queue.front().map(|batch| batch.history.clone()) else {
            return Vec::new();
        };
        let mut run = Vec::new();
        while self
            .queue
            .front()
            .is_some_and(|batch| batch.history == history)
        {
            run.extend(self.queue.pop_front());
        }
        run
    }

    fn count_write(&mut self, store: Store, seconds: f64) {
        let label = match store {
            Store::Postgres => "postgres",
            Store::ClickHouse => "clickhouse",
        };
        let entry = self.write_seconds.entry(label).or_default();
        entry.0 += seconds;
        entry.1 += 1.;
    }
}

/// How one write attempt ended short of committing.
enum Attempt {
    /// The connection went before anything of it committed, so it is safe
    /// to make again.
    Lost(String),
    Failed(anyhow::Error),
}

/// A store refused what it was asked: what it was doing, and why.
#[derive(Debug)]
pub(crate) struct StoreFailure {
    pub(crate) context: String,
    pub(crate) reason: String,
}

impl std::fmt::Display for StoreFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.context, self.reason)
    }
}

impl std::error::Error for StoreFailure {}

fn store_failure(failure: &Failure) -> anyhow::Error {
    StoreFailure {
        context: failure.context.clone(),
        reason: message_of(&failure.error),
    }
    .into()
}

fn describe(failure: &Failure) -> String {
    format!("{}: {}", failure.context, message_of(&failure.error))
}

/// Where a write attempt ended.
enum Written {
    Committed,
    /// The indexer stopped first. Nothing claims progress past it.
    Abandoned,
}

/// Counts a storage call in flight while it lives.
struct InFlight<'a> {
    indexer: &'a Indexer,
    reached_database: bool,
}

impl<'a> InFlight<'a> {
    fn start(indexer: &'a Indexer) -> InFlight<'a> {
        indexer.writes().storage_calls += 1;
        InFlight {
            indexer,
            reached_database: false,
        }
    }

    fn reach_database(&mut self) {
        if !self.reached_database {
            self.reached_database = true;
            self.indexer.writes().database_calls += 1;
        }
    }
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        let mut writes = self.indexer.writes();
        writes.storage_calls -= 1;
        if self.reached_database {
            writes.database_calls -= 1;
        }
    }
}

/// A connection-lost retry's place against its deadline, which counts from
/// the operation's own first failure.
struct Retry {
    operation: &'static str,
    attempt: u32,
    first_failed_at_ms: Option<f64>,
}

impl Retry {
    fn new(operation: &'static str) -> Retry {
        Retry {
            operation,
            attempt: 0,
            first_failed_at_ms: None,
        }
    }
}

impl Indexer {
    pub(crate) fn writes(&self) -> MutexGuard<'_, Writes> {
        self.writes.lock()
    }

    pub(crate) fn notify_writes(&self) {
        self.writes_changed.send_modify(|generation| {
            *generation = generation.wrapping_add(1);
        });
    }

    /// Queues a batch whose handlers ran, and starts its write off the
    /// processing path.
    pub(crate) fn queue_write(self: &Arc<Self>, batch: QueuedBatch) {
        self.writes().queue.push_back(batch);
        self.schedule_write();
    }

    /// Stages each chain's metadata for the next write, and writes it on its
    /// own once the throttle allows when no batch comes to carry it.
    pub(crate) fn stage_chain_meta(self: &Arc<Self>) {
        let chains = self.chain_meta();
        let is_dirty = {
            let mut writes = self.writes();
            if stage_chain_meta(&mut writes.chain_meta, chains) {
                writes.is_chain_meta_dirty = true;
            }
            writes.is_chain_meta_dirty
        };
        if is_dirty {
            self.schedule_chain_meta_write();
        }
    }

    fn schedule_chain_meta_write(self: &Arc<Self>) {
        let wait_ms = {
            let mut writes = self.writes();
            if writes.is_chain_meta_write_scheduled {
                return;
            }
            let since_ms = self.clock.now_ms() - writes.chain_meta_last_write_ms;
            if since_ms >= self.write_settings.chain_meta_interval_ms {
                writes.chain_meta_last_write_ms = self.clock.now_ms();
                None
            } else {
                writes.is_chain_meta_write_scheduled = true;
                Some(self.write_settings.chain_meta_interval_ms - since_ms)
            }
        };
        let indexer = self.clone();
        match wait_ms {
            // Off the staging call, so work queued before it (a batch) runs
            // first and carries the metadata.
            None => self.launch(async move { indexer.schedule_write() }),
            Some(wait_ms) => {
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "a wait below the interval, which is a u32 of milliseconds"
                )]
                let sleep = self.clock.sleep("throttled write", wait_ms.ceil() as u64);
                self.launch(async move {
                    sleep.await;
                    indexer.writes().is_chain_meta_write_scheduled = false;
                    if indexer.writes().is_chain_meta_dirty {
                        indexer.schedule_chain_meta_write();
                    }
                });
            }
        }
    }

    /// Starts the single write loop if there's pending work and none runs. A
    /// stopped indexer hands its storage over (a resumed indexer, or a
    /// dropped test schema), so nothing starts after the stop.
    pub(crate) fn schedule_write(self: &Arc<Self>) {
        {
            let mut writes = self.writes();
            if self.fetcher.is_stopped()
                || writes.is_writing
                || writes.has_failed
                || !writes.has_pending()
            {
                return;
            }
            writes.is_writing = true;
        }
        let indexer = self.clone();
        self.launch(async move { indexer.write_loop().await });
        // `launch` refuses once stopped, which can land between the check
        // and here.
        if self.fetcher.is_stopped() {
            self.writes().is_writing = false;
            self.notify_writes();
        }
    }

    async fn write_loop(self: Arc<Self>) {
        loop {
            let has_work = {
                let writes = self.writes();
                !self.fetcher.is_stopped() && !writes.has_failed && writes.has_pending()
            };
            if !has_work {
                break;
            }
            match self.write_next().await {
                Ok(Written::Committed) => self.notify_writes(),
                Ok(Written::Abandoned) => {
                    self.writes().has_failed = true;
                    break;
                }
                Err(error) => {
                    self.writes().has_failed = true;
                    self.fail_write(error);
                    break;
                }
            }
        }
        self.writes().is_writing = false;
        self.notify_writes();
    }

    /// Stops the indexer: nothing written after a failed write could claim
    /// progress past it. Only the first failure is reported.
    fn fail_write(&self, error: anyhow::Error) {
        match error.downcast_ref::<StoreFailure>() {
            Some(failure) => self.fail_with_context(
                WRITE_FAILED_MESSAGE,
                Some(failure.reason.clone()),
                Some(failure.context.clone()),
            ),
            None => self.fail(WRITE_FAILED_MESSAGE, Some(format!("{error:#}"))),
        }
    }

    async fn write_next(self: &Arc<Self>) -> anyhow::Result<Written> {
        if self.writes().queue.is_empty() {
            self.write_chain_meta().await
        } else {
            self.write_batches().await
        }
    }

    /// Metadata alone: a cheap upsert, still serialized by the write loop.
    async fn write_chain_meta(&self) -> anyhow::Result<Written> {
        let Some(chains) = self.writes().take_chain_meta() else {
            return Ok(Written::Committed);
        };
        let Some(storage) = self.storage.clone() else {
            return Ok(Written::Committed);
        };
        let mut retry = Retry::new("chain metadata write");
        loop {
            let mut in_flight = InFlight::start(self);
            let fault = match self
                .intercept(StorageOperation::SetChainMeta, |call| {
                    call.chain_meta.clone_from(&chains);
                })
                .await
            {
                Ok(fault) => fault,
                Err(Stopped) => return Ok(Written::Abandoned),
            };
            let attempt = match fault {
                Some((StorageFault::Fail, message)) => Err(Attempt::Failed(anyhow!(message))),
                Some((StorageFault::ConnectionLost | StorageFault::CommitUncertain, message)) => {
                    Err(Attempt::Lost(message))
                }
                None => {
                    in_flight.reach_database();
                    storage
                        .inner
                        .set_chain_meta(&chains)
                        .await
                        .map_err(|error| lost_or_failed(error, "Failed writing chain metadata"))
                }
            };
            drop(in_flight);
            self.intercept_after(StorageOperation::SetChainMeta, attempt.as_ref().err())
                .await;
            match attempt {
                Ok(()) => return Ok(Written::Committed),
                Err(Attempt::Failed(error)) => return Err(error),
                Err(Attempt::Lost(message)) => {
                    if !self.wait_to_retry(&mut retry, &message).await {
                        return Ok(Written::Abandoned);
                    }
                }
            }
        }
    }

    async fn write_batches(self: &Arc<Self>) -> anyhow::Result<Written> {
        let sequence = self.write_settings.sequence;
        // Taken before anything awaits: a restage meanwhile is written next.
        let (chain_meta, batches, rollback, numbered, written_before, up_to_blocks, moved) = {
            let mut writes = self.writes();
            let chain_meta = writes.take_chain_meta();
            let batches = writes.take_history_run();
            let rollback = writes.rollback.take();
            let (chain_ids, block_numbers): (Vec<i64>, Vec<i64>) = batches
                .iter()
                .flat_map(|batch| {
                    batch
                        .checkpoints
                        .chain_ids
                        .iter()
                        .map(|&chain_id| u64_to_js(chain_id))
                        .zip(batch.checkpoints.block_numbers.iter().copied())
                })
                .unzip();
            let numbered = number_checkpoints(
                sequence,
                &writes.committed_frontier,
                rollback
                    .as_ref()
                    .map_or(&[][..], |rollback| &rollback.diff_blocks),
                &chain_ids,
                &block_numbers,
            );
            // Changes of later blocks stay in memory for the next write.
            let up_to_blocks = writes.written_blocks.merge_max(&numbered.written_blocks);
            let moved = moved_frontier(&writes.committed_frontier, &numbered.frontier);
            (
                chain_meta,
                batches,
                rollback,
                numbered,
                writes.written_blocks.clone(),
                up_to_blocks,
                moved,
            )
        };
        let history = batches
            .first()
            .map(|batch| batch.history.clone())
            .unwrap_or_default();
        let mut addresses = Addresses::default();
        let mut registering_batches = 0;
        for registered in batches
            .iter()
            .filter_map(|batch| batch.registered_addresses.as_ref())
        {
            addresses.extend_from(registered);
            registering_batches += 1;
        }
        let addresses = Arc::new(addresses);
        let checkpoint_chain_ids: Vec<i64> = batches
            .iter()
            .flat_map(|batch| batch.checkpoints.chain_ids.iter().map(|&id| u64_to_js(id)))
            .collect();
        let checkpoint_block_numbers: Vec<i64> = batches
            .iter()
            .flat_map(|batch| batch.checkpoints.block_numbers.iter().copied())
            .collect();
        let checkpoint_events_processed: Vec<u32> = batches
            .iter()
            .flat_map(|batch| batch.checkpoints.events_processed.iter().copied())
            .collect();
        let batch_count = u32::try_from(batches.len()).unwrap_or(u32::MAX);

        let staging = self
            .host
            .ask(|request| HostRequest::StageWrite {
                request,
                batches: batch_count,
                checkpoints: JsWriteCheckpoints {
                    ids: numbered.ids.iter().map(|&id| BigInt::from(id)).collect(),
                    chain_ids: checkpoint_chain_ids.clone(),
                    block_numbers: checkpoint_block_numbers.clone(),
                    events_processed: checkpoint_events_processed.clone(),
                },
                diff_checkpoints: numbered.diff.iter().map(diff_to_js).collect(),
                written_blocks: written_before.to_js(),
                up_to_blocks: up_to_blocks.to_js(),
                history: history_to_js(&history),
                registered_addresses: (!addresses.chain_ids.is_empty())
                    .then(|| RegisteredAddresses::new(addresses.clone())),
            })
            .await;
        let Ok(HostAnswer::Staged {
            changes,
            raw_events,
            effect_caches,
            postgres_staging_seconds,
            clickhouse_staging_seconds,
        }) = staging
        else {
            return match staging {
                Err(Stopped) => Ok(Written::Abandoned),
                Ok(_) => Err(anyhow!("Internal error: expected the write's staged rows")),
            };
        };

        let is_rollback = rollback.is_some();
        let rolled_back_chains: Vec<ChainBlock> = rollback
            .as_ref()
            .map(|rollback| {
                rollback
                    .progress
                    .values()
                    .map(|progress| ChainBlock {
                        chain_id: progress.chain_id,
                        block_number: i64::from(progress.progress_block),
                    })
                    .collect()
            })
            .unwrap_or_default();

        if let Some(storage) = self.storage.clone() {
            let StagedWrite {
                raw_events,
                changes,
                effect_caches,
            } = storage
                .take_staged(raw_events, changes, effect_caches)
                .map_err(|error| anyhow!("{}", error.reason))?;
            let written_entities: BTreeSet<u32> = changes
                .iter()
                .filter_map(|changes| u32::try_from(changes.entity.index).ok())
                .collect();
            let mut progress: BTreeMap<i64, Progress> = BTreeMap::new();
            for after in batches.iter().flat_map(|batch| &batch.progressed_chains) {
                progress.insert(u64_to_js(after.chain_id), progress_of(after));
            }
            let batch = Batch {
                rollback: rollback.map(|rollback| RollbackWrite {
                    bounds: Bounds {
                        sequence,
                        frontier: rollback.floors.bounds,
                    },
                    progress: rollback.progress.into_values().collect(),
                    removed_addresses: rollback.removed_addresses,
                    diff_checkpoints: numbered.diff.clone(),
                }),
                progress: progress.into_values().collect(),
                raw_events,
                changes,
                chain_meta: chain_meta.unwrap_or_default(),
                addresses: (*addresses).clone(),
                frontier: numbered.frontier.clone(),
                // A checkpoint anchors the history its chain keeps, which the
                // write decides chain by chain. The rollback diff's
                // checkpoints go with the rollback.
                checkpoints: Checkpoints {
                    ids: numbered.ids.clone(),
                    keeps_history: checkpoint_chain_ids
                        .iter()
                        .map(|chain_id| history.get(chain_id).copied().unwrap_or(false))
                        .collect(),
                    chain_ids: checkpoint_chain_ids.clone(),
                    block_numbers: checkpoint_block_numbers
                        .iter()
                        .map(|&block| stored_block(block))
                        .collect(),
                    block_hashes: batches
                        .iter()
                        .flat_map(|batch| batch.checkpoints.block_hashes.iter().cloned())
                        .collect(),
                    events_processed: checkpoint_events_processed
                        .iter()
                        .map(|&count| i64::from(count))
                        .collect(),
                },
                effect_caches,
            };
            let prunes = self.select_prunes(&written_entities, is_rollback);
            let call = |call: &mut StorageCall| {
                call.history = history_to_js(&history);
                call.change_set_entities = batch
                    .changes
                    .iter()
                    .map(|changes| u32::try_from(changes.entity.index).unwrap_or(u32::MAX))
                    .collect();
                call.change_set_keeps_history = batch
                    .changes
                    .iter()
                    .map(|changes| changes.keeps_history)
                    .collect();
                call.registering_batches = registering_batches;
                call.diff_checkpoints = numbered.diff.iter().map(diff_to_js).collect();
                call.chain_meta.clone_from(&batch.chain_meta);
            };
            let (written, ()) = futures_util::join!(
                self.write_until_committed(&storage, &batch, &moved, &call),
                self.prune_concurrent(&storage, prunes.as_ref()),
            );
            let timings = match written? {
                Some(timings) => timings,
                None => return Ok(Written::Abandoned),
            };
            {
                let mut writes = self.writes();
                for (store, seconds) in timings {
                    let staging = match store {
                        Store::Postgres => postgres_staging_seconds,
                        Store::ClickHouse => clickhouse_staging_seconds,
                    };
                    writes.count_write(store, seconds + staging);
                }
            }
            self.commit_write(
                &numbered,
                &checkpoint_chain_ids,
                &checkpoint_block_numbers,
                rolled_back_chains,
            )
            .await?;
            // Entities starved of the concurrent prune (eg written in every
            // batch) are pruned here with no other writer running.
            self.prune_forced(&storage, prunes.as_ref()).await;
            Ok(Written::Committed)
        } else {
            // The test indexer's: JavaScript wrote it while staging.
            self.commit_write(
                &numbered,
                &checkpoint_chain_ids,
                &checkpoint_block_numbers,
                rolled_back_chains,
            )
            .await?;
            Ok(Written::Committed)
        }
    }

    /// Advances the committed frontier and written blocks, and tells
    /// JavaScript. Written changes leave memory only once the transaction
    /// holding them has committed; changes staged while the write was in
    /// flight belong to later blocks, so this can't drop one unwritten.
    async fn commit_write(
        &self,
        numbered: &NumberedCheckpoints,
        chain_ids: &[i64],
        block_numbers: &[i64],
        rolled_back_chains: Vec<ChainBlock>,
    ) -> anyhow::Result<()> {
        let written_blocks = {
            let mut writes = self.writes();
            for (&chain_id, &checkpoint_id) in &numbered.frontier {
                writes
                    .committed_frontier
                    .entry(chain_id)
                    .and_modify(|held| *held = (*held).max(checkpoint_id))
                    .or_insert(checkpoint_id);
            }
            writes.written_blocks = writes.written_blocks.merge_max(&numbered.written_blocks);
            writes.written_blocks.clone()
        };
        // Chains are sorted by id, so a checkpoint finds its chain by search.
        let mut written_by_chain = vec![WrittenOnChain::default(); self.chains.len()];
        for ((&id, &chain_id), &block_number) in
            numbered.ids.iter().zip(chain_ids).zip(block_numbers)
        {
            let chain_index = self
                .chains
                .binary_search_by_key(&chain_id, |chain| u64_to_js(chain.id))
                .map_err(|_| {
                    anyhow!("A written checkpoint names chain {chain_id}, which is not indexed")
                })?;
            written_by_chain[chain_index].push(id, block_number);
        }
        for (chain, written) in self.chains.iter().zip(&written_by_chain) {
            chain.record_written_checkpoints(written);
        }
        // Stopped: the committed write stands, and nothing is left to tell.
        let _ = self
            .host
            .ask(|request| HostRequest::WriteCommitted {
                request,
                written_blocks: written_blocks.to_js(),
                rolled_back_chains,
            })
            .await;
        Ok(())
    }

    /// The batch, written once. A COMMIT cut off on its way may have landed:
    /// the next attempt looks for the batch first and writes it only if it
    /// is not there, since written twice it would store its history and
    /// checkpoints twice. None when the indexer stopped while the database
    /// was away.
    async fn write_until_committed(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        batch: &Batch,
        moved: &Frontier,
        describe_call: &(dyn Fn(&mut StorageCall) + Sync),
    ) -> anyhow::Result<Option<Vec<(Store, f64)>>> {
        let mut retry = Retry::new("batch write");
        let mut may_have_landed = false;
        loop {
            let attempt = self
                .write_once(storage, batch, moved, describe_call, &mut may_have_landed)
                .await;
            match attempt {
                Ok(Some(timings)) => return Ok(Some(timings)),
                Ok(None) => return Ok(None),
                Err(Attempt::Failed(error)) => return Err(error),
                Err(Attempt::Lost(message)) => {
                    if !self.wait_to_retry(&mut retry, &message).await {
                        return Ok(None);
                    }
                }
            }
        }
    }

    async fn write_once(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        batch: &Batch,
        moved: &Frontier,
        describe_call: &(dyn Fn(&mut StorageCall) + Sync),
        may_have_landed: &mut bool,
    ) -> std::result::Result<Option<Vec<(Store, f64)>>, Attempt> {
        if *may_have_landed && self.has_batch_landed(storage, moved).await? {
            return Ok(Some(Vec::new()));
        }
        let mut in_flight = InFlight::start(self);
        let fault = match self
            .intercept(StorageOperation::WriteBatch, describe_call)
            .await
        {
            Ok(fault) => fault,
            Err(Stopped) => return Ok(None),
        };
        let outcome = match fault {
            Some((StorageFault::Fail, message)) => Err(WriteError::Failed(Failure::new(
                message,
                anyhow!("refused"),
            ))),
            Some((StorageFault::ConnectionLost, message)) => Err(WriteError::Unwritten(
                Failure::new(message, anyhow!("lost")),
            )),
            Some((StorageFault::CommitUncertain, message)) => {
                in_flight.reach_database();
                match storage.inner.write_batch(batch).await {
                    Ok(_) => Err(WriteError::Uncertain(Failure::new(
                        message,
                        anyhow!("lost"),
                    ))),
                    Err(error) => Err(error),
                }
            }
            None => {
                in_flight.reach_database();
                storage.inner.write_batch(batch).await
            }
        };
        drop(in_flight);
        let attempt = match outcome {
            Ok(timings) => Ok(Some(timings)),
            Err(WriteError::Uncertain(_)) if moved.is_empty() => {
                Err(Attempt::Failed(anyhow!(LANDING_UNKNOWN_MESSAGE)))
            }
            Err(WriteError::Uncertain(failure)) => {
                *may_have_landed = true;
                Err(Attempt::Lost(describe(&failure)))
            }
            // Not looked for over the connection that just went: the retry
            // looks for it first only if an earlier attempt's COMMIT may
            // have landed; otherwise it writes again.
            Err(WriteError::Unwritten(failure)) => Err(Attempt::Lost(describe(&failure))),
            // A COMMIT cut off on its way can reach the server after the
            // batch was looked for. Writing it again then waits on that
            // transaction's rows and collides with it on the checkpoint key
            // once it commits, so the batch is looked for once more.
            Err(WriteError::Failed(failure)) if *may_have_landed => {
                if self.has_batch_landed(storage, moved).await? {
                    Ok(Some(Vec::new()))
                } else {
                    Err(Attempt::Failed(store_failure(&failure)))
                }
            }
            Err(WriteError::Failed(failure)) => Err(Attempt::Failed(store_failure(&failure))),
            Err(WriteError::Gated) => Err(Attempt::Failed(anyhow!(
                "Internal error: a store was told not to commit a write it made alone"
            ))),
        };
        let error = match &attempt {
            Err(Attempt::Lost(message)) => Some(message.clone()),
            Err(Attempt::Failed(error)) => Some(format!("{error:#}")),
            Ok(_) => None,
        };
        self.intercept_after_message(StorageOperation::WriteBatch, error)
            .await;
        attempt
    }

    /// A batch commits in one transaction, so the chains it moves either all
    /// hold its checkpoint or none does. Anything else means another writer,
    /// and the batch is neither written again nor taken as saved.
    async fn has_batch_landed(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        moved: &Frontier,
    ) -> std::result::Result<bool, Attempt> {
        let mut in_flight = InFlight::start(self);
        in_flight.reach_database();
        let stored = storage
            .inner
            .read_frontier()
            .await
            .map_err(|error| lost_or_failed(error, "Failed reading the committed frontier"))?;
        drop(in_flight);
        let landed = moved
            .iter()
            .filter(|(chain_id, checkpoint_id)| stored.get(chain_id) == Some(checkpoint_id))
            .count();
        match landed {
            0 => Ok(false),
            count if count == moved.len() => Ok(true),
            _ => Err(Attempt::Failed(anyhow!(LANDING_UNKNOWN_MESSAGE))),
        }
    }

    /// Waits out a lost connection's retry delay. False once the deadline
    /// passed, which stops the indexer, or once anything else stopped it: a
    /// call that fails after another one stopped the indexer says nothing,
    /// as a warning that it is retrying would contradict the error before
    /// it.
    async fn wait_to_retry(&self, retry: &mut Retry, message: &str) -> bool {
        if self.fetcher.is_stopped() {
            return false;
        }
        let now_ms = self.clock.now_ms();
        let first_failed_at_ms = *retry.first_failed_at_ms.get_or_insert(now_ms);
        let left_ms = (RETRY_DEADLINE_MS - (now_ms - first_failed_at_ms).trunc()).max(0.);
        if left_ms <= 0. {
            self.fail(UNREACHABLE_MESSAGE, Some(message.to_string()));
            return false;
        }
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "milliseconds left of a 60 second deadline"
        )]
        let left_ms = left_ms as u64;
        let delay_ms = jitter(&*self.clock, retry_delay_ms(retry.attempt)).min(left_ms);
        self.logger.log(
            Level::WARN,
            LOST_CONNECTION_MESSAGE,
            &json!({
                "operation": retry.operation,
                "err": message,
                "attempt": retry.attempt + 1,
                "retryInMillis": delay_ms,
                "stopsInSeconds": left_ms.div_ceil(1000),
            }),
        );
        retry.attempt += 1;
        self.writes().waiting_on_database += 1;
        self.clock.sleep("Storage retry", delay_ms).await;
        self.writes().waiting_on_database -= 1;
        !self.fetcher.is_stopped()
    }

    /// Asks a test intercepting storage what to make of a call. None, and
    /// nothing asked, without one.
    async fn intercept(
        &self,
        operation: StorageOperation,
        describe_call: impl FnOnce(&mut StorageCall),
    ) -> std::result::Result<Option<(StorageFault, String)>, Stopped> {
        if !self.write_settings.intercepts_storage {
            return Ok(None);
        }
        let mut call = empty_call(operation, StorageCallPhase::Before);
        describe_call(&mut call);
        let HostAnswer::StorageCallAnswered { fault, message } = self
            .host
            .ask(|request| HostRequest::StorageCall { request, call })
            .await?
        else {
            return Ok(None);
        };
        Ok(fault.map(|fault| {
            (
                fault,
                message.unwrap_or_else(|| "A test failed the storage call".to_string()),
            )
        }))
    }

    async fn intercept_after(&self, operation: StorageOperation, error: Option<&Attempt>) {
        let error = error.map(|attempt| match attempt {
            Attempt::Lost(message) => message.clone(),
            Attempt::Failed(error) => format!("{error:#}"),
        });
        self.intercept_after_message(operation, error).await;
    }

    async fn intercept_after_message(&self, operation: StorageOperation, error: Option<String>) {
        if !self.write_settings.intercepts_storage {
            return;
        }
        let mut call = empty_call(operation, StorageCallPhase::After);
        call.error = error;
        let _ = self
            .host
            .ask(|request| HostRequest::StorageCall { request, call })
            .await;
    }

    /// Waits until everything processed and every staged metadata change is
    /// written. False once a write failed, or the indexer stopped and its
    /// write in flight settled: what made it so has already been reported.
    pub(crate) async fn flush_writes(self: &Arc<Self>) -> bool {
        let mut changed = self.writes_changed.subscribe();
        loop {
            let is_stopped = self.fetcher.is_stopped();
            {
                let writes = self.writes();
                if writes.has_failed {
                    return false;
                }
                // A stopped indexer starts no write, but the one in flight
                // still settles before this resolves.
                if !writes.is_writing && (is_stopped || !writes.has_pending()) {
                    return !is_stopped;
                }
            }
            if !is_stopped {
                self.schedule_write();
            }
            if changed.changed().await.is_err() {
                return false;
            }
        }
    }

    /// Where each chain's history may be pruned back to, or None while
    /// nowhere can.
    ///
    /// A rollback only ever deletes a chain's rows down to that chain's own
    /// floor, which is set by its own reorg and so never reaches below its
    /// own safe checkpoint. Each chain can therefore prune to its own, and a
    /// chain with nothing safe yet holds only itself back. Unless the schema
    /// has a cross-chain entity: a reorg on any chain then rolls every chain
    /// back to one checkpoint, which can sit below another chain's safe
    /// point, so the lowest is the only bound every chain agrees on.
    fn safe_prune_bounds(&self) -> Option<Frontier> {
        let sequence = self.write_settings.sequence;
        let committed = self.writes().committed_frontier.clone();
        let mut safe = Frontier::new();
        for chain in &self.chains {
            let chain_id = u64_to_js(chain.id);
            let known_height = chain.known_height();
            let state = chain.state();
            let checkpoint_id = match &state.safe_checkpoint_tracking {
                Some(tracking) => tracking.safe_checkpoint_id(known_height),
                // A chain that can't roll back tracks no safe checkpoint:
                // everything it committed is safe.
                None => Some(match sequence {
                    Sequence::SharedAcrossChains => committed.values().max().copied().unwrap_or(0),
                    Sequence::PerChain => committed.get(&chain_id).copied().unwrap_or(0),
                }),
            };
            if let Some(checkpoint_id) = checkpoint_id {
                safe.insert(chain_id, checkpoint_id);
            }
        }
        let has_bound = match sequence {
            Sequence::PerChain => !safe.is_empty(),
            Sequence::SharedAcrossChains => safe.len() == self.chains.len(),
        };
        has_bound.then_some(safe)
    }

    fn select_prunes(
        &self,
        written_entities: &BTreeSet<u32>,
        is_rollback: bool,
    ) -> Option<PruneTargets> {
        // Only history that is kept, and not kept forever, goes stale.
        let may_prune = !self.write_settings.should_save_full_history
            && self.chains.iter().any(|chain| chain.should_save_history());
        if !may_prune {
            return None;
        }
        let safe = self.safe_prune_bounds()?;
        let writes = self.writes();
        Some(select_prunes(
            &PruneSelection {
                entities: &self.write_settings.prunable_entities,
                last_pruned_at_ms: &writes.last_pruned_at_ms,
                written_entities,
                is_rollback,
                now_ms: crate::indexer::readings::wall_clock_ms(),
                interval_ms: self.write_settings.prune_interval_ms,
            },
            safe,
        ))
    }

    async fn prune_concurrent(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        targets: Option<&PruneTargets>,
    ) {
        let Some(targets) = targets else { return };
        if targets.checkpoints && !targets.is_rollback {
            self.prune_checkpoints(storage, &targets.safe).await;
        }
        for entity in &targets.concurrent {
            self.prune_entity(storage, entity, &targets.safe).await;
        }
    }

    async fn prune_forced(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        targets: Option<&PruneTargets>,
    ) {
        let Some(targets) = targets else { return };
        if targets.checkpoints && targets.is_rollback {
            self.prune_checkpoints(storage, &targets.safe).await;
        }
        for entity in &targets.forced {
            self.prune_entity(storage, entity, &targets.safe).await;
        }
    }

    /// Pruning is cleanup: a failure is logged, and fails no write.
    async fn prune_entity(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        entity: &PrunableEntity,
        safe: &Frontier,
    ) {
        // Recorded for failures too, so a failing prune retries on the same
        // interval instead of on every write.
        self.writes().last_pruned_at_ms.insert(
            entity.name.clone(),
            crate::indexer::readings::wall_clock_ms(),
        );
        let Ok(schema_entity) = storage.inner.schema.entity(entity.index).cloned() else {
            return;
        };
        let started = Instant::now();
        let mut in_flight = InFlight::start(self);
        in_flight.reach_database();
        let pruned = storage
            .inner
            .prune_history(&schema_entity, &self.bounds(safe))
            .await;
        drop(in_flight);
        match pruned {
            Ok(()) => {
                let mut writes = self.writes();
                let entry = writes.prune_seconds.entry(entity.name.clone()).or_default();
                entry.0 += started.elapsed().as_secs_f64();
                entry.1 += 1.;
            }
            Err(error) => self.logger.log(
                Level::ERROR,
                "Failed to prune stale entity history",
                &json!({
                    "entityName": entity.name,
                    "safeCheckpoints": safe,
                    "err": message_of(&error),
                }),
            ),
        }
    }

    async fn prune_checkpoints(
        &self,
        storage: &crate::indexer::storage::StorageHandle,
        safe: &Frontier,
    ) {
        self.writes().last_pruned_at_ms.insert(
            CHECKPOINTS_PRUNE_KEY.to_string(),
            crate::indexer::readings::wall_clock_ms(),
        );
        let mut in_flight = InFlight::start(self);
        in_flight.reach_database();
        let pruned = storage.inner.prune_checkpoints(&self.bounds(safe)).await;
        drop(in_flight);
        if let Err(error) = pruned {
            self.logger.log(
                Level::ERROR,
                "Failed to prune stale checkpoints",
                &json!({"safeCheckpoints": safe, "err": message_of(&error)}),
            );
        }
    }

    fn bounds(&self, frontier: &Frontier) -> Bounds {
        Bounds {
            sequence: self.write_settings.sequence,
            frontier: frontier.clone(),
        }
    }

    /// Reads where a rollback to `target_block_number` on the reorg chain
    /// takes each chain, once everything processed is written: the target
    /// checkpoint, the progress diff and the rollback diff must all be
    /// computed from the same stored state. Otherwise a write in flight lands
    /// after the progress reads and its entity changes get reverted without
    /// the chain progress being rolled back, so the events are never
    /// reprocessed.
    pub(crate) async fn read_rollback(
        self: &Arc<Self>,
        reorg_chain_id: i64,
        target_block_number: i64,
    ) -> std::result::Result<(Floors, Vec<ProgressDiff>), StorageStepError> {
        if !self.flush_writes().await {
            return Err(StorageStepError::Stopped);
        }
        let storage = self.storage.clone().ok_or_else(|| {
            StorageStepError::Failed(anyhow!(
                "Rollback is not supported by an indexer that keeps its entities in memory."
            ))
        })?;
        let floor_checkpoint_id = {
            let mut in_flight = InFlight::start(self);
            in_flight.reach_database();
            storage
                .inner
                .rollback_target_checkpoint(reorg_chain_id, stored_block(target_block_number))
                .await
                .map_err(StorageStepError::from_storage)?
                .unwrap_or(0)
        };
        // The diff computed here replaces a pending one rather than merging
        // with it, so its deletes have to cover everything that one would
        // have deleted. The flush above leaves a diff pending only when no
        // batch has come along to carry it.
        let floors = {
            let chain_ids: Vec<i64> = self
                .chains
                .iter()
                .map(|chain| u64_to_js(chain.id))
                .collect();
            let next = Floors::new(
                self.write_settings.sequence,
                &chain_ids,
                reorg_chain_id,
                floor_checkpoint_id,
                target_block_number,
            );
            match &self.writes().rollback {
                Some(pending) => pending.floors.merge(&next),
                None => next,
            }
        };
        let mut in_flight = InFlight::start(self);
        match self
            .intercept(StorageOperation::RollbackProgressDiff, |_| {})
            .await
        {
            Ok(Some((_, message))) => return Err(StorageStepError::Failed(anyhow!(message))),
            Ok(None) => {}
            Err(Stopped) => return Err(StorageStepError::Stopped),
        }
        in_flight.reach_database();
        let diffs = storage
            .inner
            .rollback_progress_diff(&self.bounds(&floors.bounds))
            .await
            .context("Failed reading the rollback's progress diff");
        drop(in_flight);
        self.intercept_after_message(
            StorageOperation::RollbackProgressDiff,
            diffs.as_ref().err().map(|error| format!("{error:#}")),
        )
        .await;
        Ok((floors, diffs.map_err(StorageStepError::from_storage)?))
    }

    /// Arms the rollback diff the next write commits, at the block the
    /// rollback left each chain it moved on. The write numbers the diff's
    /// checkpoints from the committed frontier, so a rollback that supersedes
    /// an unwritten one takes over its ids along with its rows.
    pub(crate) fn arm_rollback(
        &self,
        floors: Floors,
        diff_blocks: Vec<(i64, i64)>,
        progress: Vec<Progress>,
        removed_addresses: Addresses,
    ) {
        let mut writes = self.writes();
        writes.written_blocks = writes.written_blocks.rolled_back(&diff_blocks);
        let pending = writes.rollback.take();
        // The address store reports only what each rollback killed, and
        // never re-reports a registration it already tombstoned. A rollback
        // that lands before the previous one has been written must therefore
        // carry the earlier keys too, or their rows outlive every rollback
        // that could delete them. Same for the chains: this rollback
        // recomputes progress from the checkpoints, so a chain the pending
        // diff already moved can land on exactly the block it is now at and
        // go unreported here. Its stored progress still needs correcting, so
        // the pending rows carry over, this rollback's row for a chain
        // winning as the later reading of the same chain state.
        let (mut all_progress, mut all_removed) = match pending {
            Some(pending) => (pending.progress, pending.removed_addresses),
            None => (BTreeMap::new(), Addresses::default()),
        };
        for chain in progress {
            all_progress.insert(chain.chain_id, chain);
        }
        all_removed.extend_from(&removed_addresses);
        writes.rollback = Some(PendingRollback {
            diff_blocks,
            floors,
            progress: all_progress,
            removed_addresses: all_removed,
        });
    }

    /// The FinalizingIndexes phase's storage half: once everything processed
    /// is written, builds every index the schema promises these chains and
    /// commits their `ready_at`. None when a failed write kept it from being
    /// committed: that would claim progress that isn't durable, and the
    /// failure already stopped the indexer.
    pub(crate) async fn commit_ready_at(
        self: &Arc<Self>,
        chain_ids: &[i64],
    ) -> std::result::Result<f64, StorageStepError> {
        if !self.flush_writes().await {
            return Err(StorageStepError::Stopped);
        }
        let ready_at = crate::indexer::readings::wall_clock_ms();
        let Some(storage) = self.storage.clone() else {
            return Ok(ready_at);
        };
        let mut in_flight = InFlight::start(self);
        match self
            .intercept(StorageOperation::FinalizeBackfill, |_| {})
            .await
        {
            Ok(Some((_, message))) => return Err(StorageStepError::Failed(anyhow!(message))),
            Ok(None) => {}
            Err(Stopped) => return Err(StorageStepError::Stopped),
        }
        in_flight.reach_database();
        let finalized = storage.inner.finalize_backfill(chain_ids, ready_at).await;
        drop(in_flight);
        self.intercept_after_message(
            StorageOperation::FinalizeBackfill,
            finalized.as_ref().err().map(|error| format!("{error:#}")),
        )
        .await;
        finalized.map_err(StorageStepError::from_storage)?;
        Ok(ready_at)
    }

    /// An indexer resumed already ready never finalizes, so nothing else
    /// would notice an index the schema promises being dropped or
    /// invalidated while it was down. Best-effort and not awaited: indexing
    /// is already live and correct without the index, just slower.
    pub(crate) fn repair_schema_indexes(&self) {
        let Some(storage) = self.storage.clone() else {
            return;
        };
        let chain_ids: Vec<i64> = self
            .chains
            .iter()
            .map(|chain| u64_to_js(chain.id))
            .collect();
        self.clock.spawn(Box::pin(async move {
            storage.inner.ensure_schema_indexes(&chain_ids).await;
        }));
    }

    /// What the write loop is doing, for `activity`.
    pub(crate) fn write_activity(&self) -> (bool, bool, u32, u32, u32) {
        let writes = self.writes();
        (
            writes.is_writing,
            !writes.queue.is_empty(),
            writes.waiting_on_database,
            writes.storage_calls,
            writes.database_calls,
        )
    }

    /// The write and prune counters, cumulative since the run started.
    pub(crate) fn write_metrics(&self) -> (Vec<StorageWriteMetrics>, Vec<HistoryPruneMetrics>) {
        let writes = self.writes();
        (
            writes
                .write_seconds
                .iter()
                .map(|(&storage, &(seconds, count))| StorageWriteMetrics {
                    storage: storage.to_string(),
                    seconds,
                    count,
                })
                .collect(),
            writes
                .prune_seconds
                .iter()
                .map(|(entity, &(seconds, count))| HistoryPruneMetrics {
                    entity: entity.clone(),
                    seconds,
                    count,
                })
                .collect(),
        )
    }
}

/// Why a storage call a step waits on gave nothing.
pub(crate) enum StorageStepError {
    Stopped,
    Failed(anyhow::Error),
}

impl StorageStepError {
    /// What the store said, with the context it gave on a line of its own:
    /// the form every storage failure reaches the user in.
    fn from_storage(error: anyhow::Error) -> Self {
        StorageStepError::Failed(anyhow!(message_of(&error)))
    }
}

fn lost_or_failed(error: anyhow::Error, context: &str) -> Attempt {
    if is_connection_lost(&error) {
        Attempt::Lost(format!("{context}: {}", message_of(&error)))
    } else {
        Attempt::Failed(
            StoreFailure {
                context: context.to_string(),
                reason: message_of(&error),
            }
            .into(),
        )
    }
}

fn progress_of(after: &ChainAfterBatch) -> Progress {
    Progress {
        chain_id: u64_to_js(after.chain_id),
        progress_block: stored_block(after.progress_block_number),
        #[expect(clippy::cast_precision_loss, reason = "unix seconds, far below 2^53")]
        progress_block_time: after.progress_block_time.map(|time| time as f64),
        events_processed: after.total_events_processed,
        source_block: stored_block(after.source_block_number),
    }
}

fn diff_to_js(diff: &DiffCheckpoint) -> JsDiffCheckpoint {
    JsDiffCheckpoint {
        chain_id: diff.chain_id,
        checkpoint_id: BigInt::from(diff.checkpoint_id),
        block_number: i64::from(diff.block_number),
    }
}

fn history_to_js(history: &History) -> Vec<ChainHistory> {
    history
        .iter()
        .map(|(&chain_id, &should_save_history)| ChainHistory {
            chain_id,
            should_save_history,
        })
        .collect()
}

fn empty_call(operation: StorageOperation, phase: StorageCallPhase) -> StorageCall {
    StorageCall {
        operation,
        phase,
        history: Vec::new(),
        change_set_entities: Vec::new(),
        change_set_keeps_history: Vec::new(),
        registering_batches: 0,
        diff_checkpoints: Vec::new(),
        chain_meta: Vec::new(),
        error: None,
    }
}

#[cfg(test)]
mod tests;
