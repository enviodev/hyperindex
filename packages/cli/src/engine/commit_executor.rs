//! Makes the attempts and prunes `write` decides, against the run's stores:
//! the batches with their rollbacks, the chains' metadata alone, and the
//! backfill's finalize. Each answers with an outcome; a committed batch is
//! told to JavaScript, which drops what it kept for it.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context as _, Result, anyhow};
use napi::bindgen_prelude::BigInt;
use serde_json::json;

use super::commits::{self, BatchCommit, Commit, Frontier, PendingRollback, Staged, StagedTable};
use super::history::{self, HistoryPolicy};
use super::host::{ChainBlock, HostRequest};
use super::state::{IndexerState, QueuedCommit};
use super::tasks::Outcome as TaskOutcome;
use super::write::{CommittedBatch, PruneRun, WriteAttempt, WriteFailure, WritePayload, Written};
use super::{Engine, Step, StepError};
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

const LANDING_UNKNOWN_MESSAGE: &str = "The connection to the database was lost while a batch was being saved, and the database does not show whether it was. Start the indexer again: it resumes from the last block it saved.";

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

/// A commit as storage takes it, kept across the attempts at it.
#[derive(Clone)]
pub(crate) enum PreparedWrite {
    Batch(Arc<Batch>),
    ChainMeta(Arc<[types::ChainMeta]>),
    Finalize(Arc<[i64]>),
}

/// Why a storage call did not do its work.
enum CallError {
    /// The connection went: the call is safe to send again. Whether the
    /// COMMIT may have reached storage.
    Lost {
        message: String,
        may_have_landed: bool,
    },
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

    fn lost(message: String) -> CallError {
        CallError::Lost {
            message,
            may_have_landed: false,
        }
    }

    fn of(error: anyhow::Error) -> CallError {
        if is_connection_lost(&error) {
            CallError::lost(message_of(&error))
        } else {
            CallError::Failed(message_of(&error))
        }
    }

    fn into_failure(self, prepared: PreparedWrite) -> WriteFailure {
        match self {
            CallError::Lost {
                message,
                may_have_landed,
            } => WriteFailure::Lost {
                message,
                may_have_landed,
                prepared,
            },
            CallError::Failed(cause) => WriteFailure::Failed(cause),
            CallError::Refused { context, cause } => WriteFailure::Refused { context, cause },
        }
    }
}

fn describe(failure: &Failure) -> String {
    format!("{}: {}", failure.context, message_of(&failure.error))
}

impl Engine {
    /// Hands processing's commit to the writer.
    pub(super) fn enqueue_commit(self: &Arc<Self>, commit: QueuedCommit) {
        self.drive(TaskOutcome::CommitQueued(commit));
    }

    /// Resolves once `done` holds of the state, rechecked after every write
    /// and prune. Stopped once the run is.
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
        self.wait_for_commits(IndexerState::commits_idle).await
    }

    /// Applies a write's or a prune's answer, and wakes what waits on writes.
    fn answer_write(self: &Arc<Self>, outcome: TaskOutcome) {
        self.drive(outcome);
        self.commit_progress.notify_waiters();
    }

    pub(super) fn write(self: &Arc<Self>, attempt: WriteAttempt) {
        let engine = self.clone();
        let launched = self.launch(async move {
            let result = engine.make_attempt(attempt).await;
            engine.answer_write(TaskOutcome::Wrote(result));
        });
        if !launched {
            self.answer_write(TaskOutcome::Wrote(Err(WriteFailure::Stopped)));
        }
    }

    pub(super) fn prune(self: &Arc<Self>, run: PruneRun) {
        let engine = self.clone();
        let launched = self.launch(async move {
            let timings = engine.run_prune(run).await;
            engine.answer_write(TaskOutcome::Pruned(timings));
        });
        if !launched {
            self.answer_write(TaskOutcome::Pruned(Vec::new()));
        }
    }

    pub(super) fn tell_committed(&self, committed: CommittedBatch) {
        self.host.tell(HostRequest::Committed {
            frontier: frontier_to_js(&committed.committed),
            written_blocks: committed
                .written_blocks
                .iter()
                .map(|(&chain_id, &block_number)| ChainBlock {
                    chain_id: u64_to_js(chain_id),
                    block_number,
                })
                .collect(),
            rollback_bounds: committed.rollback_bounds.as_ref().map(frontier_to_js),
        });
    }

    fn prepare(&self, commit: QueuedCommit) -> Result<PreparedWrite> {
        Ok(match commit {
            Commit::Batch(batch) => PreparedWrite::Batch(Arc::new(to_storage_batch(
                self.commit.stores.schema(),
                *batch,
                self.commit.history_policy,
            )?)),
            Commit::ChainMeta(chains) => PreparedWrite::ChainMeta(
                chains
                    .iter()
                    .map(chain_meta_to_storage)
                    .collect::<Result<_>>()?,
            ),
            Commit::Finalize { chain_ids } => {
                PreparedWrite::Finalize(chain_ids.into_iter().map(u64_to_js).collect())
            }
        })
    }

    async fn make_attempt(
        &self,
        attempt: WriteAttempt,
    ) -> std::result::Result<Written, WriteFailure> {
        let prepared = match attempt.commit {
            WritePayload::Queued(commit) => self
                .prepare(commit)
                .map_err(|error| WriteFailure::Failed(format!("{error:#}")))?,
            WritePayload::Prepared(prepared) => prepared,
        };
        match &prepared {
            PreparedWrite::Batch(batch) => {
                match self
                    .write_batch(batch.clone(), &attempt.moved, attempt.may_have_landed)
                    .await
                {
                    Ok(timings) => Ok(Written {
                        timings: timings
                            .into_iter()
                            .map(|(store, seconds)| (store_name(store), seconds))
                            .collect(),
                        ready_at: None,
                    }),
                    Err(error) => Err(error.into_failure(prepared)),
                }
            }
            PreparedWrite::ChainMeta(chains) => {
                let stores = self.commit.stores.clone();
                let written = chains.clone();
                let details_of = chains.clone();
                let result = self
                    .storage_call(
                        "setChainMeta",
                        || json!({ "chainMeta": details_of.iter().map(chain_meta_details).collect::<Vec<_>>() }),
                        async move { stores.set_chain_meta(&written).await },
                    )
                    .await;
                match result {
                    Ok(()) => Ok(Written {
                        timings: Vec::new(),
                        ready_at: None,
                    }),
                    Err(error) => Err(CallError::of(error).into_failure(prepared)),
                }
            }
            PreparedWrite::Finalize(chain_ids) => {
                // Dated once everything before it is written, as the restart
                // that reads it back would see it.
                let ready_at = self.clock.wall_ms();
                let stores = self.commit.stores.clone();
                let finalized = chain_ids.clone();
                let details_of = chain_ids.clone();
                self.storage_call(
                    "finalizeBackfill",
                    || json!({ "chainIds": &*details_of }),
                    async move { stores.finalize_backfill(&finalized, ready_at).await },
                )
                .await
                .map_err(|error| WriteFailure::Unexpected(message_of(&error)))?;
                Ok(Written {
                    timings: Vec::new(),
                    ready_at: Some(ready_at),
                })
            }
        }
    }

    /// One attempt at the batch's write. A COMMIT cut off on its way may have
    /// landed: the next attempt looks for the batch first and writes it only
    /// if it is not there. The timings of each store, empty when an earlier
    /// attempt's COMMIT is found landed.
    async fn write_batch(
        &self,
        batch: Arc<Batch>,
        moved: &Frontier,
        may_have_landed: bool,
    ) -> std::result::Result<Vec<(Store, f64)>, CallError> {
        if may_have_landed && self.has_batch_landed(moved).await? {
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
                    WriteError::Failed(Failure::new("Failed to write the batch", anyhow!(message)))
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
            Err(WriteError::Uncertain(failure)) => Err(CallError::Lost {
                message: describe(&failure),
                may_have_landed: true,
            }),
            Err(WriteError::Unwritten(failure)) => Err(CallError::lost(describe(&failure))),
            // A COMMIT cut off on its way can reach the server after the
            // batch was looked for. Writing it again then waits on that
            // transaction's rows and collides with it on the checkpoint key
            // once it commits, so the batch is looked for once more.
            Err(WriteError::Failed(failure)) if may_have_landed => {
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

    /// Pruning is cleanup: a failure is logged and never fails the write.
    /// The timings of the entities pruned, by name.
    async fn run_prune(&self, run: PruneRun) -> Vec<(String, f64)> {
        let sequence = self.commit.history_policy.sequence;
        let bounds = Bounds {
            sequence: storage_sequence(sequence),
            frontier: frontier_to_storage(&run.safe_checkpoints),
        };
        if run.checkpoints && !self.state().stopped {
            let stores = self.commit.stores.clone();
            let pruned_bounds = bounds.clone();
            let pruned = self
                .storage_call("pruneCheckpoints", || json!({}), async move {
                    stores.prune_checkpoints(&pruned_bounds).await
                })
                .await;
            if let Err(error) = pruned {
                self.logger.log(
                    Level::ERROR,
                    "Failed to prune stale checkpoints",
                    &json!({
                        "safeCheckpoints": safe_checkpoints_param(sequence, &run.safe_checkpoints),
                        "err": format!("{error:#}"),
                    }),
                );
            }
        }
        let schema = self.commit.stores.schema().clone();
        let mut timings = Vec::new();
        for index in run.entities {
            if self.state().stopped {
                break;
            }
            let Ok(entity) = schema.entity(index).cloned() else {
                continue;
            };
            let started = Instant::now();
            let stores = self.commit.stores.clone();
            let pruned_bounds = bounds.clone();
            let pruned_entity = entity.clone();
            let pruned = self
                .storage_call(
                    "pruneHistory",
                    || json!({ "entity": entity.name }),
                    async move { stores.prune_history(&pruned_entity, &pruned_bounds).await },
                )
                .await;
            match pruned {
                Ok(()) => timings.push((entity.name.clone(), started.elapsed().as_secs_f64())),
                Err(error) => self.logger.log(
                    Level::ERROR,
                    "Failed to prune stale entity history",
                    &json!({
                        "entityName": entity.name,
                        "safeCheckpoints": safe_checkpoints_param(sequence, &run.safe_checkpoints),
                        "err": format!("{error:#}"),
                    }),
                ),
            }
        }
        timings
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

fn safe_checkpoints_param(sequence: commits::Sequence, safe: &Frontier) -> serde_json::Value {
    let by_chain: serde_json::Map<String, serde_json::Value> = safe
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
