//! The engine: the owner of the run. All run state is one `IndexerState`
//! behind one lock; every chain's handles (buffer, address store, sources)
//! sit beside it, each with its own. It builds batches from the chains'
//! buffers, asks JavaScript to run their handlers and write them, rolls back
//! on a reorg, runs contractRegister handlers, and plans, runs and applies
//! fetches. Its tasks run on a thread of their own, one at a time (see
//! `task_thread`), and handlers on one JavaScript thread or several, each with
//! chains of its own (see `process::HandlerThread`). Only entry points take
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
pub(crate) mod history;
pub(crate) mod host;
pub(crate) mod state;

mod batch_executor;
mod chain_meta;
mod commit_executor;
mod contract_register;
mod contract_register_executor;
mod cut_off_threads;
mod fetch;
mod fetch_executor;
pub(crate) mod handler_threads;
mod indexing_error;
mod killed_process;
mod phases;
mod process;
mod prune;
mod rollback;
mod rollback_executor;
#[cfg(test)]
mod simulation;
mod tasks;
mod write;

use parking_lot::{Mutex, MutexGuard, RwLock};
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Weak};

use futures_util::FutureExt;

pub(crate) use self::commit_executor::{CommitSettings, StorageHook};
use self::commits::CheckpointIds;
use self::host::{Host, HostRequest, RuntimeActivity, Stopped};
use self::process::{CutOffBy, HandlerThread};
use self::prune::PrunableEntity;
use self::state::{ChainState, IndexerState};
use self::tasks::{Failure, Lent, Outcome, Task};
use crate::clock::{self, Clock};
use crate::fetching::chain::Chain;
use crate::indexer::metrics::{HostCounters, merge_host_counters};
use crate::js_number::u64_to_js;
use crate::logger::BoundLogger;
use crate::process_resources::ProcessResources;
use crate::running_batch::RunningBatch;
use crate::task_thread::TaskThread;

const END_RUNNING_BATCHES_WITHIN_MS: u64 = 1_000;

const UNEXPECTED_ERROR_MESSAGE: &str = "Indexer has failed with an unexpected error";

/// A panic in a task fails the indexer, which JavaScript reports and exits on,
/// instead of ending the thread that polls it.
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
                    indexer.main_host.tell(HostRequest::Failed {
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
    /// How many threads may run handlers at once.
    pub(crate) max_handler_threads: usize,
    /// Whether chains can go on on another thread than the one they are on.
    pub(crate) can_move_chains: bool,
    /// Whether a handler thread's full heap may get a higher limit.
    pub(crate) max_heap_growth: f64,
    /// Whether what runs is saved, for a start after the process was killed.
    pub(crate) saves_running_batches: bool,
}

struct Hosts {
    by_thread_index: Vec<Arc<Host>>,
    /// What the threads counted whose place another one took.
    replaced_threads_counters: HostCounters,
}

pub(crate) struct Engine {
    state: Mutex<IndexerState>,
    /// By chain id, ascending, like `IndexerState.chains`.
    pub(crate) chains: Vec<Chain>,
    /// The main thread's, which starts handler threads and hears how the run
    /// ends. It runs no handlers, but for a test: then it is the one of `hosts`
    /// too.
    main_host: Arc<Host>,
    /// One per handler thread, like `IndexerState.handler_threads`.
    hosts: RwLock<Hosts>,
    config: ProcessingSettings,
    logger: BoundLogger,
    clock: Arc<dyn Clock>,
    /// Polls the engine's tasks.
    task_thread: TaskThread,
    commit: CommitSettings,
    resources: ProcessResources,
    /// The schema's entities, by index, as pruning picks them.
    prunable_entities: Vec<PrunableEntity>,
}

/// Why a task's I/O gave no answer. A task stops quietly once the indexer
/// has, whatever it was waiting on.
pub(crate) enum TaskError {
    Stopped,
    /// The thread it asked runs no more handlers, as it ran out of memory or
    /// one of them threw.
    HandlersCutOff(CutOffBy),
    Failed(anyhow::Error),
}

impl TaskError {
    /// What its outcome reports: nothing once the run stopped.
    fn into_cause(self) -> Option<String> {
        match self {
            TaskError::Stopped | TaskError::HandlersCutOff(_) => None,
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
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) main_host: Arc<Host>,
    pub(crate) hosts: Vec<Arc<Host>>,
    pub(crate) commit: CommitSettings,
    pub(crate) resources: ProcessResources,
    /// What an earlier process was killed around.
    pub(crate) left_running: Vec<RunningBatch>,
    /// Numbered from each chain's committed checkpoint.
    pub(crate) checkpoint_ids: CheckpointIds,
}

impl Engine {
    pub(crate) fn new(parts: EngineParts) -> std::io::Result<Arc<Engine>> {
        let task_thread = TaskThread::start("envio-engine")?;
        let EngineParts {
            mut chains,
            config,
            logger,
            clock,
            main_host,
            hosts,
            commit,
            resources,
            left_running,
            checkpoint_ids,
        } = parts;
        chains.sort_by_key(|(chain, _)| chain.config.chain_id);
        let (chains, chain_states): (Vec<Chain>, Vec<ChainState>) = chains.into_iter().unzip();
        let now_ms = clock.now_ms();
        // One unless a test has more from the start.
        let handler_threads = (0..hosts.len())
            .map(|thread_index| {
                let chain_indexes = (thread_index..chains.len()).step_by(hosts.len()).collect();
                HandlerThread::new(chain_indexes, now_ms)
            })
            .collect();
        let mut state = IndexerState::new(chain_states, handler_threads, checkpoint_ids);
        if state.is_realtime() {
            for chain in &chains {
                chain.source_manager.start_in_realtime();
            }
        }
        state.mark_caught_up_on_resume(&chains);
        if config.saves_running_batches {
            state.resume_with_small_batches(&chains, &config, left_running);
        }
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
            main_host,
            hosts: RwLock::new(Hosts {
                by_thread_index: hosts,
                replaced_threads_counters: HostCounters::default(),
            }),
            config,
            logger,
            clock,
            task_thread,
            commit,
            resources,
            prunable_entities,
        }))
    }

    pub(crate) fn main_host(&self) -> &Host {
        &self.main_host
    }

    pub(crate) fn host(&self, thread_index: usize) -> Arc<Host> {
        self.hosts.read().by_thread_index[thread_index].clone()
    }

    pub(crate) fn hosts(&self) -> Vec<Arc<Host>> {
        self.hosts.read().by_thread_index.clone()
    }

    /// The threads, and what those counted whose place another one took. Read
    /// together, or one replaced in between would count twice.
    pub(crate) fn hosts_and_replaced_threads_counters(&self) -> (Vec<Arc<Host>>, HostCounters) {
        let hosts = self.hosts.read();
        (
            hosts.by_thread_index.clone(),
            hosts.replaced_threads_counters.clone(),
        )
    }

    /// In the order the chains are listed everywhere.
    pub(crate) fn chain_ids_by_handler_thread(&self) -> Vec<Vec<u64>> {
        self.state()
            .handler_threads
            .iter()
            .map(|thread| {
                self.chains
                    .iter()
                    .enumerate()
                    .filter(|(chain_index, _)| thread.chain_indexes.contains(chain_index))
                    .map(|(_, chain)| chain.config.chain_id)
                    .collect()
            })
            .collect()
    }

    /// The thread `Task::StartHandlerThread` asked for.
    pub(crate) fn add_handler_thread(self: &Arc<Self>, thread_index: usize, host: Arc<Host>) {
        {
            let Hosts {
                by_thread_index,
                replaced_threads_counters,
            } = &mut *self.hosts.write();
            match by_thread_index.get_mut(thread_index) {
                Some(place) => {
                    let ended = std::mem::replace(place, host.clone());
                    *replaced_threads_counters = merge_host_counters(vec![
                        std::mem::take(replaced_threads_counters),
                        ended.last_counters(),
                    ]);
                }
                None => by_thread_index.push(host.clone()),
            }
        }
        self.drive(Outcome::HandlerThreadStarted { thread_index });
        // A stop before it was listed missed it.
        if self.state().stopped {
            host.stop();
        }
    }

    pub(crate) fn refuse_handler_thread(self: &Arc<Self>, reason: String) {
        self.drive(Outcome::HandlerThreadRefused { reason });
    }

    /// Its JavaScript is gone, and whether the run knew that it would be.
    pub(crate) fn handler_thread_exited(self: &Arc<Self>, thread_index: usize) -> bool {
        let is_expected = self.host(thread_index).has_been_cut_off();
        // After the engine took what the thread did hand over. Its place is
        // taken only later.
        let staging = self.commit.staging.clone();
        self.task_thread.spawn(
            self.clock.clone(),
            Box::pin(async move { staging.release_staged_by(thread_index) }),
        );
        self.drive(Outcome::HandlerThreadExited { thread_index });
        is_expected
    }

    /// The thread's handlers take all the memory they may, so it ends after
    /// this. Called on it in the middle of an allocation, so what follows is
    /// decided on the engine's own thread.
    pub(crate) fn run_out_of_memory(self: &Arc<Self>, thread_index: usize) {
        self.host(thread_index).run_out_of_memory();
        let engine = self.clone();
        let decide = async move {
            engine.host(thread_index).stop();
            engine.drive(Outcome::HandlerThreadCutOff {
                thread_index,
                by: CutOffBy::OutOfMemory,
            });
        };
        self.task_thread.spawn(
            self.clock.clone(),
            failing_on_panic(Arc::downgrade(self), Box::pin(decide)),
        );
    }

    /// The process ends, and not because of what the handlers ran. Waits for
    /// storage to know, for a moment at most.
    pub(crate) fn end_running_batches(&self) {
        if !self.config.saves_running_batches {
            return;
        }
        let (mut with_indexing_error, mut ended) = (Vec::new(), Vec::new());
        for (chain, chain_state) in self.chains.iter().zip(&self.state().chains) {
            let chain_ids = if chain_state.has_block_that_does_not_fit() {
                &mut with_indexing_error
            } else {
                &mut ended
            };
            chain_ids.push(u64_to_js(chain.config.chain_id));
        }
        // What isn't deleted only makes the next start more careful.
        crate::addon_runtime::handle().block_on(async {
            let ended = std::pin::pin!(
                self.commit
                    .stores
                    .end_running_batches(&ended, &with_indexing_error)
            );
            let is_late = self
                .clock
                .sleep("endRunningBatches", END_RUNNING_BATCHES_WITHIN_MS);
            futures_util::future::select(ended, is_late).await;
        });
    }

    /// Runs no task from here on: the process is exiting.
    pub(crate) fn abandon_tasks(&self) {
        self.task_thread.abandon();
    }

    fn stop_hosts(&self) {
        // First: a run that stops while it waits for the others has not finished.
        self.main_host.stop();
        for host in self.hosts() {
            host.stop();
        }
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
            self.task_thread.spawn(
                self.clock.clone(),
                failing_on_panic(Arc::downgrade(self), Box::pin(task)),
            );
        }
        is_running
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

    /// Changes each handler thread may keep in memory before it drops those
    /// written.
    pub(crate) fn in_memory_objects_per_thread(&self) -> usize {
        self.state()
            .in_memory_objects_per_thread(self.commit.in_memory_objects_target)
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.state().is_realtime()
    }

    pub(crate) fn is_resolving_reorg(&self) -> bool {
        self.state().is_resolving_reorg()
    }

    /// Stops every loop without reporting anything.
    pub(crate) fn stop(&self) {
        if self.state().stop(self.clock.now_ms()) {
            self.stop_sources();
        }
        self.stop_hosts();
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
        self.main_host.tell(HostRequest::Failed {
            message: failure.message,
            cause: failure.cause,
            refused_while: failure.refused_while,
        });
        // A task already past its last check asks nothing after the
        // failure: JavaScript would run it against a stopped indexer.
        self.stop_hosts();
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
            let now_ms = self.clock.now_ms();
            let lent = Lent {
                chains: &self.chains,
                settings: &self.config,
                history_policy: self.commit.history_policy,
                prunable_entities: &self.prunable_entities,
                prune_interval_ms: self.commit.prune_interval_ms,
                in_memory_objects_target: self.commit.in_memory_objects_target,
                resources: self.resources.read(now_ms),
                chain_meta_interval_ms,
                logger: &self.logger,
                now_ms,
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
            Task::TellRollbackStarted {
                thread_index,
                chain_id,
            } => self.tell_rollback_started(thread_index, chain_id),
            Task::ReadRollback(read) => self.read_rollback(read),
            Task::LoadRollback(load) => self.load_rollback(load),
            Task::Write(attempt) => self.write(attempt),
            Task::Prune(run) => self.prune(run),
            Task::TellCommitted(committed) => self.tell_committed(committed),
            Task::TellChainMoved {
                from_thread_index,
                chain_id,
            } => self.host(from_thread_index).tell(HostRequest::ForgetChain {
                chain_id: u64_to_js(chain_id),
            }),
            Task::StartHandlerThread { thread_index } => {
                self.main_host.tell(HostRequest::StartHandlerThread {
                    thread_index: u32::try_from(thread_index).unwrap_or(u32::MAX),
                });
            }
            Task::EndHandlerThread { thread_index } => {
                let host = self.host(thread_index);
                self.launch(async move { host.end().await });
            }
            Task::BuildBatch {
                thread_index,
                chains,
                batch_size,
                is_realtime,
            } => self.build_batch(thread_index, chains, batch_size, is_realtime),
            Task::RunBatch(run) => self.run_batch(run),
            Task::TellExit => self.tell_exit(),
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

    /// The main thread ends the process, once the handler threads have nothing
    /// left to do.
    fn tell_exit(self: &Arc<Self>) {
        let engine = self.clone();
        self.launch(async move {
            let hosts = engine.hosts();
            let running = hosts
                .iter()
                .filter(|host| !host.has_stopped())
                .map(|host| host.ask(|request| HostRequest::FinishBeforeExit { request }));
            // One that ends meanwhile answers nothing, and wrote its lines.
            let _ = futures_util::future::join_all(running).await;
            // Not heard when a delivery couldn't be sent: the run has failed.
            engine.main_host.tell(HostRequest::Exit);
        });
    }

    /// Queues the chain metadata the throttle holds back for the next write
    /// now: what a test stopping its run writes before the stop.
    pub(crate) fn flush_chain_meta(self: &Arc<Self>) {
        self.drive(Outcome::ChainMetaFlushed);
    }
}
