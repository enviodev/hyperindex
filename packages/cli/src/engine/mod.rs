//! The engine: the owner of the run. All run state is one `IndexerState`
//! behind one lock; every chain's handles (buffer, address store, sources)
//! sit beside it, each with its own. It builds batches from the chains'
//! buffers, asks JavaScript to run their handlers and write them, rolls back
//! on a reorg, runs contractRegister handlers, and plans, runs and applies
//! fetches. Every step runs as a task on the JavaScript thread, one at a time,
//! between JavaScript's own steps (see `js_thread`). Only entry points take
//! the lock: task bodies, the napi methods of `indexer/runtime.rs`, the
//! readings of `indexer/readings.rs`, and the closures a query hands its
//! source manager, which calls them with its own lock released; everything
//! below them is lent the state. Rust leads: JavaScript answers what `host` asks of it. Must not be
//! imported by fetching.
//!
//! Decisions move into `tasks`, which does no I/O: `drive` hands it an
//! outcome and starts the tasks it calls for. Fetching is decided there; the
//! other steps still decide inside their own async bodies.

pub(crate) mod batch;
pub(crate) mod chain;
pub(crate) mod checkpoints;
pub(crate) mod commits;
pub(crate) mod history;
pub(crate) mod host;
pub(crate) mod state;

mod batches;
mod commit_executor;
mod contract_register;
mod fetch_tasks;
mod phases;
mod prune;
mod rollback;
mod tasks;

use parking_lot::{Mutex, MutexGuard};
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Weak};

use futures_util::FutureExt;

pub(crate) use self::commit_executor::{CommitSettings, StorageHook};
use self::commits::CheckpointIds;
use self::host::{Host, HostRequest, RuntimeActivity, Stopped};
use self::state::{ChainState, IndexerState};
use self::tasks::{Outcome, Task};
use crate::clock::{self, Clock};
use crate::fetching::chain::Chain;
use crate::js_thread::JsThread;
use crate::logger::BoundLogger;

const UNEXPECTED_ERROR_MESSAGE: &str = "Indexer has failed with an unexpected error";

/// A panic in a step fails the indexer, which JavaScript reports and exits on,
/// instead of unwinding into the JavaScript thread that polls it.
fn failing_on_panic(me: Weak<Engine>, step: clock::Task) -> clock::Task {
    Box::pin(async move {
        if let Err(panic) = AssertUnwindSafe(step).catch_unwind().await {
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
                    indexer.fail(UNEXPECTED_ERROR_MESSAGE, Some(cause.clone()))
                }));
                // `fail` panicked in turn: still report the failure, through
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
}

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
    /// Woken after every commit, and when the run stops.
    commit_progress: tokio::sync::Notify,
}

/// A step stops quietly once the indexer has, whatever it was waiting on.
enum StepError {
    Stopped,
    Failed(anyhow::Error),
}

impl From<Stopped> for StepError {
    fn from(_: Stopped) -> Self {
        StepError::Stopped
    }
}

impl From<anyhow::Error> for StepError {
    fn from(error: anyhow::Error) -> Self {
        StepError::Failed(error)
    }
}

type Step<T = ()> = std::result::Result<T, StepError>;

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
    pub(crate) fn new(parts: EngineParts) -> Arc<Engine> {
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
        let mut state = IndexerState::new(chain_states, hold_realtime, checkpoint_ids);
        if state.is_realtime() {
            for chain in &chains {
                chain.source_manager.start_in_realtime();
            }
        }
        state.mark_caught_up_on_resume(&chains);
        Arc::new(Engine {
            state: Mutex::new(state),
            chains,
            host,
            config,
            logger,
            clock,
            js_thread,
            commit,
            commit_progress: tokio::sync::Notify::new(),
        })
    }

    /// The run's state. Taken only at entry points: the lock is not
    /// reentrant, and a step can't hold it across an await.
    pub(crate) fn state(&self) -> MutexGuard<'_, IndexerState> {
        self.state.lock()
    }

    /// `chains` is sorted by id.
    pub(crate) fn chain_index(&self, chain_id: u64) -> Option<usize> {
        self.chains
            .binary_search_by_key(&chain_id, |chain| chain.config.chain_id)
            .ok()
    }

    /// False when the run has stopped, and the step never runs.
    fn launch(self: &Arc<Self>, step: impl Future<Output = ()> + Send + 'static) -> bool {
        let is_running = !self.state().stopped;
        if is_running {
            self.js_thread.spawn(
                self.clock.clone(),
                failing_on_panic(Arc::downgrade(self), Box::pin(step)),
            );
        }
        is_running
    }

    pub(crate) fn start(self: &Arc<Self>) {
        self.schedule_fetch();
        self.schedule_processing();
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

    /// Stops the run and the chains' sources with it: their height streams
    /// close, and nothing more is asked of them. Whether this call stopped
    /// it, so only the first failure is reported.
    fn stop_run(&self) -> bool {
        let was_running = self.state().stop(self.clock.now_ms());
        if was_running {
            for chain in &self.chains {
                chain.source_manager.stop();
            }
        }
        self.commit_progress.notify_waiters();
        was_running
    }

    /// Stops every loop without reporting anything.
    pub(crate) fn stop(&self) {
        self.stop_run();
        self.host.stop();
    }

    /// The single fatal path: stops every loop before reporting, and only the
    /// first failure is reported.
    fn fail(&self, message: &str, cause: Option<String>) {
        self.fail_with(message, cause, None);
    }

    fn fail_with(&self, message: &str, cause: Option<String>, refused_while: Option<String>) {
        if self.stop_run() {
            self.host.tell(HostRequest::Failed {
                message: message.to_string(),
                cause,
                refused_while,
            });
            // A step already past its last check asks nothing after the
            // failure: JavaScript would run it against a stopped indexer.
            self.host.stop();
        }
    }

    fn fail_step(&self, message: &str, error: StepError) {
        if let StepError::Failed(error) = error {
            self.fail(message, Some(format!("{error:#}")));
        }
    }

    /// Applies an outcome under the lock, then starts the tasks it calls for
    /// in the order queued, with the lock released.
    fn drive(self: &Arc<Self>, outcome: Outcome) {
        let tasks: Vec<Task> = {
            let mut state = self.state();
            state.handle(&self.chains, &self.config, outcome, self.clock.now_ms());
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
            Task::ThrottleChainMeta => self.throttle_chain_meta(),
            Task::ContractRegister { chain_id } => self.schedule_contract_register(chain_id),
            Task::Process => self.schedule_processing(),
            Task::Rollback => self.schedule_rollback(),
            Task::Fail { message, cause } => self.fail(&message, cause),
        }
    }

    pub(crate) fn release_realtime(self: &Arc<Self>) {
        self.state().hold_realtime = false;
        // Every chain is parked at the head with no batch coming: only a pass
        // through processing notices the hold is gone.
        self.schedule_processing();
    }
}
