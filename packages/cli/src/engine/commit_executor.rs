//! Writes what the commit queue hands out, one commit at a time, to the run's
//! stores: the batches with their rollbacks and prunes, the chains' metadata
//! alone, and the backfill's finalize. Each commit's outcome goes back to the
//! queue, and a committed batch is told to JavaScript, which drops what it
//! kept for it.

use std::collections::BTreeSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context as _, Result, anyhow};
use napi::bindgen_prelude::BigInt;
use serde_json::json;

use super::checkpoints::WrittenOnChain;
use super::commits::{
    self, BatchCommit, Commit, Done, Frontier, Outcome, PendingRollback, Staged, StagedTable,
};
use super::history::{self, HistoryPolicy};
use super::host::{ChainBlock, HostRequest};
use super::prune::{self, PrunableEntity, Pruned, Targets};
use super::state::IndexerState;
use super::tasks::Outcome as TaskOutcome;
use super::{Engine, Step, StepError, UNEXPECTED_ERROR_MESSAGE};
use crate::indexer::storage::{FrontierInput, Staging};
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::storage::batch::{Batch, EffectCacheWrite, RollbackWrite};
use crate::storage::changes::ChangeSet;
use crate::storage::columnar::Arena;
use crate::storage::postgres::error::{is_connection_lost, message_of};
use crate::storage::stores::Stores;
use crate::storage::types::{self, Addresses, Bounds, Checkpoints, DiffCheckpoint, Progress};
use crate::storage::{Failure, Store, WriteError};

const WRITE_FAILED_MESSAGE: &str = "Failed writing batch to the database";

const LANDING_UNKNOWN_MESSAGE: &str = "The connection to the database was lost while a batch was being saved, and the database does not show whether it was. Start the indexer again: it resumes from the last block it saved.";

pub(super) const LOST_CONNECTION_MESSAGE: &str =
    "Lost the connection to the database. Retrying until it answers.";

/// Long enough for a restart, a failover or a pooler blip. Past it the outage
/// is for an operator to look at, and a process that exits is what a
/// supervisor and its alerting notice.
pub(super) const RETRY_DEADLINE_MS: f64 = 60_000.;

pub(super) const UNREACHABLE_MESSAGE: &str = "The database has been unreachable for 60 seconds. The \"Lost the connection to the database\" warnings above show the error behind it. Check that Postgres is running and that ENVIO_PG_HOST and ENVIO_PG_PORT point at it. Once the issue is resolved and the indexer is restarted, it resumes from the last block it saved.";

/// The exponent stops growing once the cap is reached, so an outage of any
/// length never overflows the delay.
pub(super) fn retry_delay_ms(attempt: u32) -> u64 {
    (500u64 << attempt.min(4)).min(5_000)
}

impl Staged for Arena {
    fn rows(&self) -> usize {
        Arena::rows(self)
    }

    fn append(&mut self, later: Self) -> Result<()> {
        Arena::append(self, later)
    }
}

/// A storage call as a test sees it, before it runs and after.
pub(crate) struct StorageCall {
    pub(crate) operation: &'static str,
    /// "start" or "end".
    pub(crate) phase: &'static str,
    /// What the call writes or reads, as a test asserts on it.
    pub(crate) details: serde_json::Value,
    /// At the end of a call that failed.
    pub(crate) error: Option<String>,
}

/// Lets a test hold a storage call or fail it. An error fails the call as the
/// store would, with the error's text.
pub(crate) type StorageHook = Arc<
    dyn Fn(StorageCall) -> Pin<Box<dyn Future<Output = std::result::Result<(), String>> + Send>>
        + Send
        + Sync,
>;

/// What the engine writes to and how.
pub(crate) struct CommitSettings {
    pub(crate) stores: Stores,
    /// Where JavaScript stages a batch's rows, taken from at the batch's end.
    pub(crate) staging: Arc<Staging>,
    pub(crate) history_policy: HistoryPolicy,
    /// Rows and items the queue may hold before processing waits for writes.
    pub(crate) in_memory_objects_target: usize,
    /// Chain metadata goes out on its own at most once per interval.
    pub(crate) chain_meta_interval_ms: u64,
    pub(crate) prune_interval_ms: f64,
    pub(crate) storage_hook: Option<StorageHook>,
}

/// Why a storage call did not do its work.
enum CallError {
    /// The connection went: the call is safe to send again.
    Lost(String),
    Failed(String),
    /// Storage refused the write: what it was doing, and its own error.
    Refused {
        context: String,
        cause: String,
    },
}

impl CallError {
    fn refused(failure: Failure) -> CallError {
        CallError::Refused {
            cause: message_of(&failure.error),
            context: failure.context,
        }
    }

    fn of(error: anyhow::Error) -> CallError {
        if is_connection_lost(&error) {
            CallError::Lost(message_of(&error))
        } else {
            CallError::Failed(message_of(&error))
        }
    }
}

fn describe(failure: &Failure) -> String {
    format!("{}: {}", failure.context, message_of(&failure.error))
}

impl Engine {
    /// Starts the write loop unless one runs.
    pub(super) fn kick_commits(self: &Arc<Self>) {
        let should_start = {
            let mut state = self.state();
            let should_start = !state.stopped && !state.commits.is_writing;
            if should_start {
                state.commits.is_writing = true;
            }
            should_start
        };
        if should_start {
            let engine = self.clone();
            if !self.launch(async move { engine.write_commits().await }) {
                // Stopped since the check: no loop runs, and none is writing.
                self.state().commits.is_writing = false;
            }
        }
    }

    pub(super) fn enqueue_commit(self: &Arc<Self>, commit: Commit<Arena>) {
        self.state().commits.queue.enqueue(commit);
        self.kick_commits();
    }

    /// Resolves once `done` holds of the state, rechecked after every commit.
    /// Stopped once the run is.
    pub(super) async fn wait_for_commits(
        &self,
        mut done: impl FnMut(&IndexerState) -> bool,
    ) -> Step {
        loop {
            let notified = self.commit_progress.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let state = self.state();
                if state.stopped {
                    return Err(StepError::Stopped);
                }
                if done(&state) {
                    return Ok(());
                }
            }
            notified.await;
        }
    }

    /// Everything queued so far is written, and the prune after the last
    /// write has ended: what reads storage next never races its deletes.
    pub(super) async fn drain_commits(self: &Arc<Self>) -> Step {
        self.kick_commits();
        self.wait_for_commits(|state| state.commits.queue.is_empty() && !state.commits.is_writing)
            .await
    }

    async fn write_commits(self: Arc<Self>) {
        loop {
            let next = {
                let mut state = self.state();
                if state.stopped {
                    state.commits.is_writing = false;
                    None
                } else {
                    match state.commits.queue.next_commit() {
                        Ok(Some(commit)) => Some(Ok(commit)),
                        Ok(None) => {
                            // Under the same lock as the check: a commit queued
                            // after it kicks a loop of its own.
                            state.commits.is_writing = false;
                            None
                        }
                        Err(error) => {
                            state.commits.is_writing = false;
                            Some(Err(error))
                        }
                    }
                }
            };
            match next {
                None => break,
                Some(Err(error)) => {
                    self.fail(UNEXPECTED_ERROR_MESSAGE, Some(format!("{error:#}")));
                    break;
                }
                Some(Ok(commit)) => {
                    let written = self.write_commit(commit).await;
                    if written.is_err() {
                        let mut state = self.state();
                        let commits = &mut state.commits;
                        commits.queue.on_outcome(Outcome::Failed, &mut commits.ids);
                        commits.is_writing = false;
                    }
                    self.commit_progress.notify_waiters();
                    if written.is_err() {
                        break;
                    }
                }
            }
        }
        self.commit_progress.notify_waiters();
        self.drive(TaskOutcome::CommitsMoved);
    }

    /// Err once nothing more is written: the failure is reported.
    async fn write_commit(self: &Arc<Self>, commit: Commit<Arena>) -> Step {
        match commit {
            Commit::Batch(batch) => self.write_batch(*batch).await,
            Commit::ChainMeta(chains) => {
                let chains = chains
                    .iter()
                    .map(chain_meta_to_storage)
                    .collect::<Result<Vec<_>>>()
                    .map_err(|error| self.fail_write(format!("{error:#}")))?;
                let stores = self.commit.stores.clone();
                self.retry_until_reachable("chain metadata write", || {
                    let stores = stores.clone();
                    let chains = chains.clone();
                    async move {
                        let details_of = chains.clone();
                        self.storage_call(
                            "setChainMeta",
                            || json!({ "chainMeta": details_of.iter().map(chain_meta_details).collect::<Vec<_>>() }),
                            async move { stores.set_chain_meta(&chains).await },
                        )
                        .await
                        .map_err(CallError::of)
                    }
                })
                .await?;
                self.on_written();
                Ok(())
            }
            Commit::Finalize { chain_ids } => {
                // Dated once everything before it is written, as the restart
                // that reads it back would see it.
                let ready_at = self.clock.wall_ms();
                let chain_ids: Vec<i64> = chain_ids.into_iter().map(u64_to_js).collect();
                let stores = self.commit.stores.clone();
                let details_of = chain_ids.clone();
                let finalized = self
                    .storage_call(
                        "finalizeBackfill",
                        || json!({ "chainIds": details_of }),
                        async move { stores.finalize_backfill(&chain_ids, ready_at).await },
                    )
                    .await;
                if let Err(error) = finalized {
                    self.fail(UNEXPECTED_ERROR_MESSAGE, Some(message_of(&error)));
                    return Err(StepError::Stopped);
                }
                if let Some(Done::Finalize) = self.on_written() {
                    // Only after the commit: readiness never runs ahead of
                    // the `ready_at` a restart reads back.
                    let mut state = self.state();
                    state.mark_ready(&self.chains, ready_at);
                    state.commits.queue.record_written_ready_at(ready_at);
                }
                Ok(())
            }
        }
    }

    /// Reports the commit in flight as committed: what it was.
    fn on_written(&self) -> Option<Done> {
        let mut state = self.state();
        let commits = &mut state.commits;
        commits
            .queue
            .on_outcome(Outcome::Committed, &mut commits.ids)
    }

    fn fail_write(&self, cause: String) -> StepError {
        self.fail(WRITE_FAILED_MESSAGE, Some(cause));
        StepError::Stopped
    }

    async fn write_batch(self: &Arc<Self>, commit: BatchCommit<Arena>) -> Step {
        let schema = self.commit.stores.schema().clone();
        let (targets, committed) = {
            let state = self.state();
            (
                self.select_prune(&state, &commit),
                state.commits.ids.committed.clone(),
            )
        };
        let frontier = commit.frontier();
        // The chains whose frontier the batch moves, with where it moves them.
        let moved: Frontier = frontier
            .iter()
            .filter(|(chain_id, checkpoint_id)| committed.get(chain_id) != Some(checkpoint_id))
            .map(|(&chain_id, &checkpoint_id)| (chain_id, checkpoint_id))
            .collect();
        let batch = to_storage_batch(&schema, commit, self.commit.history_policy)
            .map_err(|error| self.fail_write(format!("{error:#}")))?;
        let batch = Arc::new(batch);

        // The prune runs beside the batch write, but only for entities absent
        // from it, so they never touch the same history table. Both end
        // before the next write starts, or a prune still running could
        // overlap the next batch's history writes and lose an anchor.
        let (written, ()) = futures_util::future::join(
            self.write_batch_until_committed(batch, &moved),
            self.prune_concurrent(targets.as_ref()),
        )
        .await;
        let timings = written?;

        let Some(Done::Batch {
            committed,
            checkpoints,
            written_blocks,
            rollback_floors,
        }) = self.on_written()
        else {
            return Ok(());
        };
        {
            let mut state = self.state();
            state.entities.commit(&committed);
            let mut written_by_chain = vec![WrittenOnChain::default(); self.chains.len()];
            for checkpoint in &checkpoints {
                if let Some(chain_index) = self.chain_index(checkpoint.chain_id) {
                    written_by_chain[chain_index].push(checkpoint.id, checkpoint.block_number);
                }
            }
            for (chain_state, written) in state.chains.iter_mut().zip(&written_by_chain) {
                chain_state.record_written_checkpoints(written);
            }
            for (store, seconds) in timings {
                let store = store_name(store);
                let staging_seconds = state
                    .counters
                    .unwritten_staging_seconds
                    .remove(store)
                    .unwrap_or(0.);
                state
                    .counters
                    .storage_writes
                    .entry(store.to_string())
                    .or_default()
                    .record(seconds + staging_seconds);
            }
        }
        self.host.tell(HostRequest::Committed {
            frontier: frontier_to_js(&committed),
            written_blocks: written_blocks
                .iter()
                .map(|(&chain_id, &block_number)| ChainBlock {
                    chain_id: u64_to_js(chain_id),
                    block_number,
                })
                .collect(),
            rollback_bounds: rollback_floors.map(|floors| frontier_to_js(&floors.checkpoints)),
        });

        // Entities starved of the concurrent prune, eg written in every
        // batch, are pruned here with no other write running.
        self.prune_forced(targets.as_ref()).await;
        Ok(())
    }

    /// The batch's write, once. A COMMIT cut off on its way may have landed:
    /// the next attempt looks for the batch first and writes it only if it is
    /// not there, since written twice it would store its history and
    /// checkpoints twice. The timings of each store, empty when an earlier
    /// attempt's COMMIT is found landed, and how it landed.
    async fn write_batch_until_committed(
        self: &Arc<Self>,
        batch: Arc<Batch>,
        moved: &Frontier,
    ) -> Step<Vec<(Store, f64)>> {
        let may_have_landed = std::sync::atomic::AtomicBool::new(false);
        let may_have_landed = &may_have_landed;
        self.retry_until_reachable("batch write", || {
            let batch = batch.clone();
            async move {
                use std::sync::atomic::Ordering;
                if may_have_landed.load(Ordering::SeqCst) && self.has_batch_landed(moved).await? {
                    return Ok(Vec::new());
                }
                let stores = self.commit.stores.clone();
                let details_of = batch.clone();
                let written = self
                    .intercepted(
                        "writeBatch",
                        || write_details(&details_of),
                        async move { stores.write_batch(&batch).await },
                        |message| {
                            WriteError::Failed(Failure::new(
                                "Failed to write the batch",
                                anyhow!(message),
                            ))
                        },
                        |error| match error {
                            WriteError::Failed(failure)
                            | WriteError::Unwritten(failure)
                            | WriteError::Uncertain(failure) => describe(failure),
                            WriteError::Gated => "gated".to_string(),
                        },
                    )
                    .await;
                match written {
                    Ok(timings) => Ok(timings),
                    Err(WriteError::Uncertain(_)) if moved.is_empty() => {
                        Err(CallError::Failed(LANDING_UNKNOWN_MESSAGE.to_string()))
                    }
                    Err(WriteError::Uncertain(failure)) => {
                        may_have_landed.store(true, Ordering::SeqCst);
                        Err(CallError::Lost(describe(&failure)))
                    }
                    Err(WriteError::Unwritten(failure)) => Err(CallError::Lost(describe(&failure))),
                    // A COMMIT cut off on its way can reach the server after
                    // the batch was looked for. Writing it again then waits on
                    // that transaction's rows and collides with it on the
                    // checkpoint key once it commits, so the batch is looked
                    // for once more.
                    Err(WriteError::Failed(failure)) if may_have_landed.load(Ordering::SeqCst) => {
                        if self.has_batch_landed(moved).await? {
                            Ok(Vec::new())
                        } else {
                            Err(CallError::refused(failure))
                        }
                    }
                    Err(WriteError::Failed(failure)) => Err(CallError::refused(failure)),
                    Err(WriteError::Gated) => Err(CallError::Failed(
                        "Internal error: a store was told not to commit".to_string(),
                    )),
                }
            }
        })
        .await
    }

    /// A batch commits in one transaction, so the chains it moves either all
    /// hold its checkpoint or none does. Anything else means another writer,
    /// and the batch is neither written again nor taken as saved.
    async fn has_batch_landed(&self, moved: &Frontier) -> std::result::Result<bool, CallError> {
        let stores = self.commit.stores.clone();
        let stored = self
            .storage_call("readFrontier", || json!({}), async move {
                stores.read_frontier().await
            })
            .await
            .map_err(CallError::of)?;
        let landed = moved
            .iter()
            .filter(|&(&chain_id, &checkpoint_id)| {
                stored.get(&u64_to_js(chain_id)) == Some(&checkpoint_id)
            })
            .count();
        match landed {
            0 => Ok(false),
            count if count == moved.len() => Ok(true),
            _ => Err(CallError::Failed(LANDING_UNKNOWN_MESSAGE.to_string())),
        }
    }

    /// Runs `work` until it does not lose the connection. The deadline counts
    /// from its first lost connection, and the last attempt is made at it; if
    /// that fails too, the indexer stops. Err once the indexer has stopped,
    /// for that or any other reason: a call failing after another one stopped
    /// it says nothing, as a warning that it is retrying would contradict the
    /// error before it.
    async fn retry_until_reachable<T, F, Fut>(&self, operation: &str, mut work: F) -> Step<T>
    where
        F: FnMut() -> Fut,
        Fut: Future<Output = std::result::Result<T, CallError>>,
    {
        let mut first_failed_at: Option<f64> = None;
        let mut attempt = 0u32;
        loop {
            match work().await {
                Ok(value) => return Ok(value),
                Err(_) if self.state().stopped => return Err(StepError::Stopped),
                Err(CallError::Failed(cause)) => return Err(self.fail_write(cause)),
                Err(CallError::Refused { context, cause }) => {
                    self.fail_with(WRITE_FAILED_MESSAGE, Some(cause), Some(context));
                    return Err(StepError::Stopped);
                }
                Err(CallError::Lost(message)) => {
                    let now = self.clock.now_ms();
                    let failed_at = *first_failed_at.get_or_insert(now);
                    let left_ms = RETRY_DEADLINE_MS - (now - failed_at).trunc();
                    if left_ms <= 0. {
                        self.fail(UNREACHABLE_MESSAGE, Some(message));
                        return Err(StepError::Stopped);
                    }
                    #[expect(
                        clippy::cast_possible_truncation,
                        clippy::cast_sign_loss,
                        reason = "positive and below the deadline"
                    )]
                    let left_ms = left_ms as u64;
                    let delay_ms =
                        crate::clock::jitter(&*self.clock, retry_delay_ms(attempt)).min(left_ms);
                    self.logger.log(
                        Level::WARN,
                        LOST_CONNECTION_MESSAGE,
                        &json!({
                            "operation": operation,
                            "err": message,
                            "attempt": attempt + 1,
                            "retryInMillis": delay_ms,
                            "stopsInSeconds": left_ms.div_ceil(1000),
                        }),
                    );
                    self.clock.sleep("Storage retry", delay_ms).await;
                    if self.state().stopped {
                        return Err(StepError::Stopped);
                    }
                    attempt += 1;
                }
            }
        }
    }

    /// Runs a storage call on the runtime, as a network call a test settling
    /// waits on, between the test's hooks, if it set one.
    pub(super) async fn storage_call<T: Send + 'static>(
        &self,
        operation: &'static str,
        details: impl FnOnce() -> serde_json::Value,
        call: impl Future<Output = Result<T>> + Send + 'static,
    ) -> Result<T> {
        self.intercepted(
            operation,
            details,
            call,
            |message| anyhow!(message),
            |error| format!("{error:#}"),
        )
        .await
    }

    async fn intercepted<T: Send + 'static, E: Send + 'static>(
        &self,
        operation: &'static str,
        details: impl FnOnce() -> serde_json::Value,
        call: impl Future<Output = std::result::Result<T, E>> + Send + 'static,
        refused: impl FnOnce(String) -> E,
        describe: impl FnOnce(&E) -> String,
    ) -> std::result::Result<T, E> {
        let Some(hook) = &self.commit.storage_hook else {
            return self.on_runtime(call).await;
        };
        let details = details();
        let start = StorageCall {
            operation,
            phase: "start",
            details: details.clone(),
            error: None,
        };
        if let Err(message) = hook(start).await {
            return Err(refused(message));
        }
        let result = self.on_runtime(call).await;
        let end = StorageCall {
            operation,
            phase: "end",
            details,
            error: result.as_ref().err().map(describe),
        };
        // What the call did stands, whatever the hook makes of it.
        let _ = hook(end).await;
        result
    }

    /// Storage's work runs on the runtime, off the JavaScript thread.
    pub(super) async fn on_runtime<T: Send + 'static>(
        &self,
        work: impl Future<Output = T> + Send + 'static,
    ) -> T {
        let _network_call = self.clock.network_call();
        let (sender, receiver) = tokio::sync::oneshot::channel();
        self.clock.spawn(Box::pin(async move {
            let _ = sender.send(work.await);
        }));
        // The runtime never drops a task it was given before it ends.
        receiver
            .await
            .expect("a storage call's task ended without an answer")
    }

    fn select_prune(&self, state: &IndexerState, commit: &BatchCommit<Arena>) -> Option<Targets> {
        let policy = self.commit.history_policy;
        let any_chain_saves_history = self
            .chains
            .iter()
            .zip(&state.chains)
            .any(|(chain, chain_state)| chain_state.should_save_history(chain));
        if !policy.may_prune(any_chain_saves_history) {
            return None;
        }
        let ids = &state.commits.ids;
        let safe_by_chain: Vec<(u64, Option<i64>)> = self
            .chains
            .iter()
            .zip(&state.chains)
            .map(|(chain, chain_state)| {
                let chain_id = chain.config.chain_id;
                let safe = match &chain_state.safe_checkpoint_tracking {
                    Some(tracking) => tracking.safe_checkpoint_id(chain_state.fetch.known_height),
                    None => Some(ids.committed_position(chain_id)),
                };
                (chain_id, safe)
            })
            .collect();
        let safe_checkpoints = prune::safe_checkpoints(policy.sequence, &safe_by_chain)?;
        let schema = self.commit.stores.schema();
        let entities: Vec<PrunableEntity> = (0u32..)
            .zip(&schema.entities)
            .map(|(index, entity)| PrunableEntity {
                index,
                postgres: entity.postgres,
            })
            .collect();
        let written: BTreeSet<u32> = commit
            .staged
            .iter()
            .filter_map(|part| match part.table {
                StagedTable::Changes { entity, .. } => Some(entity),
                StagedTable::RawEvents
                | StagedTable::Deliveries
                | StagedTable::EffectCache { .. } => None,
            })
            .collect();
        Some(state.commits.prune.select(
            &entities,
            &written,
            commit.rollback.is_some(),
            crate::indexer::readings::wall_clock_ms(),
            self.commit.prune_interval_ms,
            safe_checkpoints,
        ))
    }

    async fn prune_concurrent(&self, targets: Option<&Targets>) {
        let Some(targets) = targets else { return };
        if targets.checkpoints && !targets.is_rollback {
            self.prune_checkpoints(targets).await;
        }
        self.prune_entities(&targets.concurrent, targets).await;
    }

    async fn prune_forced(&self, targets: Option<&Targets>) {
        let Some(targets) = targets else { return };
        if targets.checkpoints && targets.is_rollback {
            self.prune_checkpoints(targets).await;
        }
        self.prune_entities(&targets.forced, targets).await;
    }

    fn prune_bounds(&self, targets: &Targets) -> Bounds {
        Bounds {
            sequence: storage_sequence(self.commit.history_policy.sequence),
            frontier: frontier_to_storage(&targets.safe_checkpoints),
        }
    }

    /// Pruning is cleanup: a failure is logged and never fails the write.
    async fn prune_entities(&self, entities: &[u32], targets: &Targets) {
        let schema = self.commit.stores.schema().clone();
        for &index in entities {
            if self.state().stopped {
                return;
            }
            let Ok(entity) = schema.entity(index).cloned() else {
                continue;
            };
            let started = Instant::now();
            // Recorded for a failure too, so a failing prune retries on the
            // same interval instead of on every write.
            self.state().commits.prune.mark(
                Pruned::Entity(index),
                crate::indexer::readings::wall_clock_ms(),
            );
            let stores = self.commit.stores.clone();
            let bounds = self.prune_bounds(targets);
            let pruned_entity = entity.clone();
            let pruned = self
                .storage_call(
                    "pruneHistory",
                    || json!({ "entity": entity.name }),
                    async move { stores.prune_history(&pruned_entity, &bounds).await },
                )
                .await;
            match pruned {
                Ok(()) => {
                    self.state()
                        .counters
                        .history_prunes
                        .entry(entity.name.clone())
                        .or_default()
                        .record(started.elapsed().as_secs_f64());
                }
                Err(error) => self.logger.log(
                    Level::ERROR,
                    "Failed to prune stale entity history",
                    &json!({
                        "entityName": entity.name,
                        "safeCheckpoints": safe_checkpoints_param(self.commit.history_policy.sequence, targets),
                        "err": format!("{error:#}"),
                    }),
                ),
            }
        }
    }

    async fn prune_checkpoints(&self, targets: &Targets) {
        if self.state().stopped {
            return;
        }
        self.state().commits.prune.mark(
            Pruned::Checkpoints,
            crate::indexer::readings::wall_clock_ms(),
        );
        let stores = self.commit.stores.clone();
        let bounds = self.prune_bounds(targets);
        let pruned = self
            .storage_call("pruneCheckpoints", || json!({}), async move {
                stores.prune_checkpoints(&bounds).await
            })
            .await;
        if let Err(error) = pruned {
            self.logger.log(
                Level::ERROR,
                "Failed to prune stale checkpoints",
                &json!({
                    "safeCheckpoints": safe_checkpoints_param(self.commit.history_policy.sequence, targets),
                    "err": format!("{error:#}"),
                }),
            );
        }
    }
}

fn chain_meta_details(meta: &types::ChainMeta) -> serde_json::Value {
    json!({
        "chainId": meta.chain_id,
        "firstEventBlock": meta.first_event_block,
        "bufferBlock": meta.buffer_block,
        "readyAt": meta.ready_at,
        "isHyperSync": meta.is_hyper_sync,
    })
}

/// A batch write as a test reads it.
fn write_details(batch: &Batch) -> serde_json::Value {
    let checkpoints = &batch.checkpoints;
    let mut history = serde_json::Map::new();
    for (chain_id, keeps_history) in checkpoints.chain_ids.iter().zip(&checkpoints.keeps_history) {
        history.insert(chain_id.to_string(), json!(keeps_history));
    }
    json!({
        "checkpointIds": checkpoints.ids,
        "checkpointChainIds": checkpoints.chain_ids,
        "checkpointBlockNumbers": checkpoints.block_numbers,
        "history": history,
        "rollback": batch.rollback.as_ref().map(|rollback| json!({
            "bounds": rollback.bounds.frontier.iter().map(|(chain_id, checkpoint_id)| json!({
                "chainId": chain_id,
                "checkpointId": checkpoint_id,
            })).collect::<Vec<_>>(),
            "diffCheckpoints": rollback.diff_checkpoints.iter().map(|diff| json!({
                "chainId": diff.chain_id,
                "checkpointId": diff.checkpoint_id,
                "blockNumber": diff.block_number,
            })).collect::<Vec<_>>(),
        })),
        "changes": batch.changes.iter().map(|changes| json!({
            "entity": changes.entity.name,
            "chainId": changes.chain_id,
            "keepsHistory": changes.keeps_history,
            "rows": changes.rows.rows(),
        })).collect::<Vec<_>>(),
        "deliveries": batch.deliveries.as_ref().map_or(0, Arena::rows),
        "registeredAddresses": batch.addresses.chain_ids.len(),
        "chainMeta": batch.chain_meta.iter().map(chain_meta_details).collect::<Vec<_>>(),
        "effectCaches": batch.effect_caches.iter().map(|cache| json!({
            "table": cache.table,
            "rows": cache.rows.rows(),
        })).collect::<Vec<_>>(),
    })
}

fn safe_checkpoints_param(sequence: commits::Sequence, targets: &Targets) -> serde_json::Value {
    let by_chain: serde_json::Map<String, serde_json::Value> = targets
        .safe_checkpoints
        .iter()
        .map(|(chain_id, checkpoint_id)| (chain_id.to_string(), json!(checkpoint_id)))
        .collect();
    let sequence = match sequence {
        commits::Sequence::PerChain => "PerChain",
        commits::Sequence::SharedAcrossChains => "SharedAcrossChains",
    };
    json!({ "sequence": sequence, "byChain": by_chain })
}

fn store_name(store: Store) -> &'static str {
    match store {
        Store::Postgres => "postgres",
        Store::ClickHouse => "clickhouse",
    }
}

pub(super) fn storage_sequence(sequence: commits::Sequence) -> types::Sequence {
    match sequence {
        commits::Sequence::PerChain => types::Sequence::PerChain,
        commits::Sequence::SharedAcrossChains => types::Sequence::SharedAcrossChains,
    }
}

pub(super) fn frontier_to_storage(frontier: &Frontier) -> types::Frontier {
    frontier
        .iter()
        .map(|(&chain_id, &checkpoint_id)| (u64_to_js(chain_id), checkpoint_id))
        .collect()
}

pub(super) fn frontier_to_js(frontier: &Frontier) -> FrontierInput {
    FrontierInput {
        chain_ids: frontier
            .keys()
            .map(|&chain_id| u64_to_js(chain_id))
            .collect(),
        checkpoint_ids: frontier.values().map(|&id| BigInt::from(id)).collect(),
    }
}

fn stored_block(block: i64) -> Result<i32> {
    i32::try_from(block).with_context(|| format!("Block {block} is past what storage keeps"))
}

fn progress_to_storage(progress: &commits::ChainProgress) -> Result<Progress> {
    #[expect(
        clippy::cast_precision_loss,
        reason = "a block time in seconds is far below 2^53"
    )]
    Ok(Progress {
        chain_id: u64_to_js(progress.chain_id),
        progress_block: stored_block(progress.progress_block)?,
        progress_block_time: progress.progress_block_time.map(|time| time as f64),
        events_processed: progress.events_processed,
        source_block: stored_block(progress.source_block)?,
    })
}

fn chain_meta_to_storage(meta: &commits::ChainMeta) -> Result<types::ChainMeta> {
    Ok(types::ChainMeta {
        chain_id: u64_to_js(meta.chain_id),
        first_event_block: meta.first_event_block.map(stored_block).transpose()?,
        buffer_block: stored_block(meta.buffer_block)?,
        ready_at: meta.ready_at,
        is_hyper_sync: meta.is_hyper_sync,
    })
}

fn rollback_to_storage(
    rollback: PendingRollback,
    diff_checkpoints: &[commits::DiffCheckpoint],
    sequence: commits::Sequence,
) -> Result<RollbackWrite> {
    let mut removed_addresses = Addresses::default();
    for key in rollback.removed_addresses {
        removed_addresses.chain_ids.push(u64_to_js(key.chain_id));
        removed_addresses.addresses.push(key.address);
        removed_addresses.contract_ids.push(key.contract_id);
    }
    Ok(RollbackWrite {
        bounds: Bounds {
            sequence: storage_sequence(sequence),
            frontier: frontier_to_storage(&rollback.floors.checkpoints),
        },
        progress: rollback
            .progress
            .iter()
            .map(progress_to_storage)
            .collect::<Result<_>>()?,
        removed_addresses,
        diff_checkpoints: diff_checkpoints
            .iter()
            .map(|diff| {
                Ok(DiffCheckpoint {
                    chain_id: u64_to_js(diff.chain_id),
                    checkpoint_id: diff.checkpoint_id,
                    block_number: stored_block(diff.block_number)?,
                })
            })
            .collect::<Result<_>>()?,
        cancelled_at: rollback.cancelled_at,
    })
}

fn to_storage_batch(
    schema: &crate::storage::schema::Schema,
    commit: BatchCommit<Arena>,
    policy: HistoryPolicy,
) -> Result<Batch> {
    let frontier = commit.frontier();
    let BatchCommit {
        checkpoints,
        diff_checkpoints,
        staged,
        history,
        progress,
        addresses,
        chain_meta,
        rollback,
        items: _,
    } = commit;
    let mut batch = Batch {
        rollback: rollback
            .map(|rollback| rollback_to_storage(rollback, &diff_checkpoints, policy.sequence))
            .transpose()?,
        progress: progress
            .iter()
            .map(progress_to_storage)
            .collect::<Result<_>>()?,
        chain_meta: chain_meta
            .iter()
            .map(chain_meta_to_storage)
            .collect::<Result<_>>()?,
        frontier: frontier_to_storage(&frontier),
        ..Batch::default()
    };
    for address in addresses {
        batch.addresses.chain_ids.push(u64_to_js(address.chain_id));
        batch.addresses.addresses.push(address.address);
        batch.addresses.contract_ids.push(address.contract_id);
        batch
            .addresses
            .registration_blocks
            .push(address.registration_block);
    }
    let mut columns = Checkpoints::default();
    for checkpoint in checkpoints {
        columns.ids.push(checkpoint.id);
        columns.chain_ids.push(u64_to_js(checkpoint.chain_id));
        columns
            .block_numbers
            .push(stored_block(checkpoint.block_number)?);
        columns.block_hashes.push(checkpoint.block_hash);
        columns
            .events_processed
            .push(i64::from(checkpoint.events_processed));
        // A checkpoint anchors the history its chain keeps.
        columns
            .keeps_history
            .push(history::for_chain(&history, checkpoint.chain_id)?);
    }
    batch.checkpoints = columns;
    for part in staged {
        match part.table {
            StagedTable::RawEvents => batch.raw_events = Some(part.rows),
            StagedTable::Deliveries => batch.deliveries = Some(part.rows),
            StagedTable::Changes { entity, chain_id } => {
                let keeps_history = history::for_scope(&history, chain_id)?;
                batch.changes.push(Arc::new(ChangeSet::new(
                    schema.entity(entity)?.clone(),
                    chain_id.map(u64_to_js),
                    keeps_history,
                    part.rows,
                )?));
            }
            StagedTable::EffectCache { table } => batch.effect_caches.push(EffectCacheWrite {
                table,
                create: part.creates,
                rows: part.rows,
            }),
        }
    }
    Ok(batch)
}
