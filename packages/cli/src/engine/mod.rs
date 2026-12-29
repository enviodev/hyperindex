//! The engine: the owner of the run. All run state is one `IndexerState`
//! behind one lock; every chain's handles (buffer, address store, sources)
//! sit beside it, each with its own. It builds batches from the chains'
//! buffers, asks JavaScript to run their handlers and write them, rolls back
//! on a reorg, runs contractRegister handlers, and plans, runs and applies
//! fetches. Every task's I/O runs on the JavaScript thread, one at a time,
//! between JavaScript's own steps (see `js_thread`). Only entry points take
//! the lock: task bodies, the napi methods of `indexer/runtime.rs`, the
//! readings of `indexer/readings.rs`, and the closures a query hands its
//! source manager, which calls them with its own lock released; everything
//! below them is lent the state. Rust leads: JavaScript answers what `host` asks of it. Must not be
//! imported by fetching.
//!
//! Decisions live in `tasks` and the modules it calls (`fetch`, `chain_meta`,
//! `contract_register`, `process`, `rollback`, `write`), which do no I/O: `drive` hands
//! them an outcome and starts the tasks they call for, each through its
//! `*_executor` module.

pub(crate) mod batch;
pub(crate) mod chain;
pub(crate) mod checkpoints;
pub(crate) mod commits;
pub(crate) mod entities;
pub(crate) mod history;
pub(crate) mod host;
pub(crate) mod state;

mod batch_executor;
mod chain_meta;
mod commit_executor;
mod contract_register;
mod contract_register_executor;
mod entity_reads;
mod entity_rows;
mod event_runs;
mod fetch;
mod fetch_executor;
mod phases;
mod process;
mod prune;
mod rollback;
mod rollback_executor;
mod row_loader;
mod run_effects;
mod run_filters;
mod run_planner;
mod run_planner_executor;
#[cfg(test)]
mod simulation;
mod tasks;
mod write;

use parking_lot::{Mutex, MutexGuard};
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Weak};

use futures_util::FutureExt;

pub(crate) use self::commit_executor::{CommitSettings, StorageHook};
use self::commits::CheckpointIds;
use self::entities::EntityRows;
use self::entities::filter::Shape;
use self::host::{Host, HostRequest, RuntimeActivity, Stopped};
use self::prune::PrunableEntity;
use self::state::{ChainState, IndexerState};
use self::tasks::{Failure, Lent, Outcome, Task};
use crate::clock::{self, Clock};
use crate::fetching::chain::Chain;
use crate::js_thread::JsThread;
use crate::logger::BoundLogger;
use crate::storage::schema::Entity;

const UNEXPECTED_ERROR_MESSAGE: &str = "Indexer has failed with an unexpected error";

/// A panic in a task fails the indexer, which JavaScript reports and exits on,
/// instead of unwinding into the JavaScript thread that polls it.
fn failing_on_panic(me: Weak<Engine>, task: clock::Task) -> clock::Task {
    Box::pin(async move {
        if let Err(panic) = AssertUnwindSafe(task).catch_unwind().await {
            let message = panic
                .downcast_ref::<&str>()
                .map(|message| (*message).to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_default();
            if let Some(indexer) = me.upgrade() {
                let cause = format!(
                    "A step panicked: {message}. This is a bug in envio: report it at https://github.com/enviodev/hyperindex/issues with these logs."
                );
                let failed = std::panic::catch_unwind(AssertUnwindSafe(|| {
                    indexer.drive(Outcome::Failed(Failure::unexpected(cause.clone())));
                }));
                // That panicked in turn: still report the failure, through
                // the one path that takes no lock.
                if failed.is_err() {
                    indexer.host.tell(HostRequest::Failed {
                        message: UNEXPECTED_ERROR_MESSAGE.to_string(),
                        cause: Some(cause),
                        refused_while: None,
                    });
                }
            }
        }
    })
}

pub(crate) struct ProcessingSettings {
    pub(crate) batch_size: u32,
    pub(crate) should_rollback_on_reorg: bool,
    /// Development mode and the TUI keep the process up once caught up.
    pub(crate) keep_process_alive: bool,
    pub(crate) exit_after_first_event_block: bool,
    /// Indexer-wide fetch buffer pool (item count), shared across all chains.
    pub(crate) target_buffer_size: f64,
    /// Whether JavaScript is handed the items of batches to come.
    pub(crate) hands_items_ahead: bool,
}

/// How many batches are handed to JavaScript ahead of the running one at least. Their handlers find
/// out what they need while the front waits.
const LEAST_BATCHES_AHEAD: u32 = 3;

/// What an object of the in-memory objects target is taken to weigh, for the
/// entity rows, which are kept by the memory they take: most are far lighter
/// and so many more of them fit.
const IN_MEMORY_OBJECT_BYTES: usize = 5_000;

pub(crate) struct Engine {
    state: Mutex<IndexerState>,
    /// By chain id, ascending, like `IndexerState.chains`.
    pub(crate) chains: Vec<Chain>,
    pub(crate) host: Host,
    config: ProcessingSettings,
    logger: BoundLogger,
    clock: Arc<dyn Clock>,
    js_thread: Arc<JsThread>,
    commit: CommitSettings,
    /// Every entity with how its fields compare, by index.
    entities: Vec<(Arc<Entity>, Shape)>,
    /// The schema's entities, by index, as pruning picks them.
    prunable_entities: Vec<PrunableEntity>,
}

/// Why a task's I/O gave no answer. A task stops quietly once the indexer
/// has, whatever it was waiting on.
enum TaskError {
    Stopped,
    Failed(anyhow::Error),
}

impl TaskError {
    /// What its outcome reports: nothing once the run stopped.
    fn into_cause(self) -> Option<String> {
        match self {
            TaskError::Stopped => None,
            TaskError::Failed(error) => Some(format!("{error:#}")),
        }
    }
}

impl From<Stopped> for TaskError {
    fn from(_: Stopped) -> Self {
        TaskError::Stopped
    }
}

impl From<anyhow::Error> for TaskError {
    fn from(error: anyhow::Error) -> Self {
        TaskError::Failed(error)
    }
}

type TaskResult<T = ()> = std::result::Result<T, TaskError>;

pub(crate) struct EngineParts {
    pub(crate) chains: Vec<(Chain, ChainState)>,
    pub(crate) config: ProcessingSettings,
    pub(crate) hold_realtime: bool,
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) js_thread: Arc<JsThread>,
    pub(crate) host: Host,
    pub(crate) commit: CommitSettings,
    /// Numbered from each chain's committed checkpoint.
    pub(crate) checkpoint_ids: CheckpointIds,
}

impl Engine {
    pub(crate) fn new(parts: EngineParts) -> anyhow::Result<Arc<Engine>> {
        let EngineParts {
            mut chains,
            config,
            hold_realtime,
            logger,
            clock,
            js_thread,
            host,
            commit,
            checkpoint_ids,
        } = parts;
        chains.sort_by_key(|(chain, _)| chain.config.chain_id);
        let (chains, chain_states): (Vec<Chain>, Vec<ChainState>) = chains.into_iter().unzip();
        let shaped_entities = entity_reads::shaped_entities(commit.stores.schema())?;
        let entities = EntityRows::new(
            commit
                .in_memory_objects_target
                .saturating_mul(IN_MEMORY_OBJECT_BYTES),
            matches!(commit.stores, crate::storage::stores::Stores::Memory(_)),
            // No chain committed a checkpoint: no batch wrote to storage.
            checkpoint_ids
                .committed
                .values()
                .all(|&checkpoint_id| checkpoint_id == 0),
        );
        let mut state = IndexerState::new(
            chain_states,
            hold_realtime,
            checkpoint_ids,
            entities,
            commit.stores.connections(),
        );
        if state.is_realtime() {
            for chain in &chains {
                chain.source_manager.start_in_realtime();
            }
        }
        state.mark_caught_up_on_resume(&chains);
        let prunable_entities = (0u32..)
            .zip(&commit.stores.schema().entities)
            .map(|(index, entity)| PrunableEntity {
                index,
                postgres: entity.postgres,
            })
            .collect();
        Ok(Arc::new(Engine {
            state: Mutex::new(state),
            chains,
            host,
            config,
            logger,
            clock,
            js_thread,
            commit,
            entities: shaped_entities,
            prunable_entities,
        }))
    }

    /// The run's state. Taken only at entry points: the lock is not
    /// reentrant, and a task can't hold it across an await.
    pub(crate) fn state(&self) -> MutexGuard<'_, IndexerState> {
        self.state.lock()
    }

    /// False when the run has stopped, and the task never runs.
    fn launch(self: &Arc<Self>, task: impl Future<Output = ()> + Send + 'static) -> bool {
        let is_running = !self.state().stopped;
        if is_running {
            self.js_thread.spawn(
                self.clock.clone(),
                failing_on_panic(Arc::downgrade(self), Box::pin(task)),
            );
        }
        is_running
    }

    /// Runs the task off the JavaScript thread, which goes on running handlers.
    fn spawn_beside_handlers(self: &Arc<Self>, task: impl Future<Output = ()> + Send + 'static) {
        let task = failing_on_panic(Arc::downgrade(self), Box::pin(task));
        self.clock.spawn(task);
    }

    /// Runs a task and hands back its outcome, or `if_stopped` when the run
    /// has stopped and the task never runs: what waits for it still settles.
    fn launch_answered(
        self: &Arc<Self>,
        if_stopped: Outcome,
        task: impl Future<Output = Outcome> + Send + 'static,
    ) {
        let engine = self.clone();
        let launched = self.launch(async move {
            let outcome = task.await;
            engine.drive(outcome);
        });
        if !launched {
            self.drive(if_stopped);
        }
    }

    pub(crate) fn start(self: &Arc<Self>) {
        self.drive(Outcome::Started);
        // Resuming already ready means the FinalizingIndexes phase is behind
        // us and won't run again, so this is the only pass that can restore
        // an index the database lost while the indexer was down. Not awaited:
        // indexing is live and correct without it, only slower.
        if self.is_realtime() {
            let stores = self.commit.stores.clone();
            let chain_ids: Vec<i64> = self
                .chains
                .iter()
                .map(|chain| crate::js_number::u64_to_js(chain.config.chain_id))
                .collect();
            let network_call = self.clock.network_call();
            self.clock.spawn(Box::pin(async move {
                stores.ensure_schema_indexes(&chain_ids).await;
                drop(network_call);
            }));
        }
    }

    /// What the loops are doing now, for a caller waiting on them to settle.
    pub(crate) fn activity(&self) -> RuntimeActivity {
        self.state().activity()
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.state().is_realtime()
    }

    pub(crate) fn is_resolving_reorg(&self) -> bool {
        self.state().reorg.is_resolving()
    }

    pub(crate) fn has_arrived_at_head(&self) -> bool {
        self.state().has_arrived_at_head(&self.chains)
    }

    /// Stops every loop without reporting anything.
    pub(crate) fn stop(&self) {
        if self.state().stop(self.clock.now_ms()) {
            self.stop_sources();
        }
        self.host.stop();
    }

    /// The chains' height streams close, and nothing more is asked of their
    /// sources.
    fn stop_sources(&self) {
        for chain in &self.chains {
            chain.source_manager.stop();
        }
    }

    /// Reports the failure that stopped the run.
    fn tell_failed(&self, failure: Failure) {
        self.stop_sources();
        self.host.tell(HostRequest::Failed {
            message: failure.message,
            cause: failure.cause,
            refused_while: failure.refused_while,
        });
        // A task already past its last check asks nothing after the
        // failure: JavaScript would run it against a stopped indexer.
        self.host.stop();
    }

    /// Applies an outcome under the lock, then starts the tasks it calls for
    /// in the order queued, with the lock released.
    fn drive(self: &Arc<Self>, outcome: Outcome) {
        #[expect(
            clippy::cast_precision_loss,
            reason = "an interval in milliseconds is far below 2^53"
        )]
        let chain_meta_interval_ms = self.commit.chain_meta_interval_ms as f64;
        let jitter = |delay_ms| clock::jitter(&*self.clock, delay_ms);
        let tasks: Vec<Task> = {
            let mut state = self.state();
            let lent = Lent {
                chains: &self.chains,
                settings: &self.config,
                history_policy: self.commit.history_policy,
                prunable_entities: &self.prunable_entities,
                prune_interval_ms: self.commit.prune_interval_ms,
                in_memory_objects_target: self.commit.in_memory_objects_target,
                chain_meta_interval_ms,
                logger: &self.logger,
                now_ms: self.clock.now_ms(),
                wall_ms: crate::indexer::readings::wall_clock_ms(),
                jitter: &jitter,
            };
            state.handle(&lent, outcome);
            std::iter::from_fn(|| state.poll_task()).collect()
        };
        for task in tasks {
            self.start_task(task);
        }
    }

    fn start_task(self: &Arc<Self>, task: Task) {
        match task {
            Task::Fetch {
                chain_index,
                action,
                fetch_epoch,
            } => {
                self.launch(self.clone().fetch_chain(chain_index, action, fetch_epoch));
            }
            Task::RunContractRegister(run) => self.run_contract_register(run),
            Task::FindReorgDepth {
                chain_index,
                scanned,
                is_realtime,
            } => self.find_reorg_depth(chain_index, scanned, is_realtime),
            Task::TellRollbackStarted { chain_id } => self.tell_rollback_started(chain_id),
            Task::ReadRollback(read) => self.read_rollback(read),
            Task::LoadRollback(load) => self.load_rollback(load),
            Task::Write(attempt) => self.write(attempt),
            Task::Prune(run) => self.prune(run),
            Task::TellCommitted(committed) => self.tell_committed(committed),
            Task::TurnEventLoop => self.turn_event_loop(),
            Task::BuildBatch {
                chains,
                is_realtime,
            } => self.build_batch(chains, is_realtime),
            Task::RunBatch(run) => self.run_batch(*run),
            Task::Prebuild(prebuild) => self.prebuild(prebuild),
            Task::TellArrivedAtHead => self.host.tell(HostRequest::ArrivedAtHead),
            Task::TellExit => self.host.tell(HostRequest::Exit),
            Task::WakeAt { at_ms, label } => {
                let engine = self.clone();
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "whole, positive and below the deadline's interval"
                )]
                let delay_ms = (at_ms - self.clock.now_ms()).max(0.).ceil() as u64;
                self.launch(async move {
                    engine.clock.sleep(label, delay_ms).await;
                    engine.drive(Outcome::Woke { at_ms });
                });
            }
            Task::TellFailed(failure) => self.tell_failed(failure),
        }
    }

    pub(crate) fn release_realtime(self: &Arc<Self>) {
        self.drive(Outcome::RealtimeReleased);
    }

    /// Queues the chain metadata the throttle holds back for the next write
    /// now: what a test stopping its run writes before the stop.
    pub(crate) fn flush_chain_meta(self: &Arc<Self>) {
        self.drive(Outcome::ChainMetaFlushed);
    }
}
