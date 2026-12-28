//! What the engine asks for and what it hears back, and the decisions in
//! between, with no I/O. An outcome goes in through `IndexerState::handle`,
//! which applies it to the state and queues the tasks it calls for;
//! `poll_task` hands them out in the order they were queued, then a wake-up
//! for the next deadline. The driver (`drive` in `mod.rs`) starts each task with
//! the lock released, and each executor reports back with an outcome.
//!
//! Fetching, contractRegister runs, processing, rollbacks, writing and the
//! chain metadata throttle are all decided here.
//!
//! The decisions' modules import no clock, runtime, storage or JavaScript:
//! time comes in as `Lent::now_ms` (`layers.rs` checks the imports).

use std::collections::VecDeque;

use super::batch::{Batch, ChainBeforeBatch};
use super::commits::Commit;
use super::contract_register::ContractRegisterRun;
use super::history::HistoryPolicy;
use super::process::CutOffBy;
use super::process::{BatchRun, RanBatch};
use super::prune::PrunableEntity;
use super::rollback::{LoadRollback, RollbackRead};
use super::state::IndexerState;
use super::write::{CommittedBatch, PruneRun, WriteAttempt, WriteFailure, Written};
use super::{ProcessingSettings, UNEXPECTED_ERROR_MESSAGE};
use crate::fetching::chain::Chain;
use crate::fetching::fetch_state::Query;
use crate::fetching::source_manager::BlockRangeFetchResponse;
use crate::fetching::tick::Action;
use crate::logger::BoundLogger;
use crate::process_resources::ResourceUse;

/// What the engine lends its decisions for one outcome, besides the state.
pub(crate) struct Lent<'a> {
    /// By chain id, like `IndexerState.chains`.
    pub(crate) chains: &'a [Chain],
    pub(crate) settings: &'a ProcessingSettings,
    pub(crate) history_policy: HistoryPolicy,
    /// The schema's entities, by index.
    pub(crate) prunable_entities: &'a [PrunableEntity],
    pub(crate) prune_interval_ms: f64,
    /// Rows and items the commit queue may hold before processing waits for
    /// writes.
    pub(crate) in_memory_objects_target: usize,
    pub(crate) resources: ResourceUse,
    /// Chain metadata goes out on its own at most once per interval.
    pub(crate) chain_meta_interval_ms: f64,
    pub(crate) logger: &'a BoundLogger,
    pub(crate) now_ms: f64,
    /// The date, for what is scheduled across restarts.
    pub(crate) wall_ms: f64,
    /// Spreads a delay over its upper half, from the run's seeded draws.
    pub(crate) jitter: &'a dyn Fn(u64) -> u64,
}

impl Lent<'_> {
    pub(super) fn chain_index(&self, chain_id: u64) -> Option<usize> {
        self.chains
            .binary_search_by_key(&chain_id, |chain| chain.config.chain_id)
            .ok()
    }
}

/// What the engine asks for, started in the order queued.
pub(crate) enum Task {
    /// Run a chain's fetch action against its sources. Answered with
    /// `NewHeight`, `Fetched` or `Failed`.
    Fetch {
        chain_index: usize,
        action: Action,
        fetch_epoch: u64,
    },
    /// Run contractRegister over the backlog blocks the run took. Answered
    /// with `ContractRegisterRan`.
    RunContractRegister(ContractRegisterRun),
    /// Ask the reorged chain's sources for the hashes of the blocks it may
    /// fork at. Answered with `ReorgDepthFound`.
    FindReorgDepth {
        chain_index: usize,
        /// The blocks inside the reorg threshold below the reorg block.
        scanned: Vec<i64>,
        is_realtime: bool,
    },
    /// Tell JavaScript a rollback began: nothing more of the chains it may
    /// take back is sent until its write commits.
    TellRollbackStarted {
        /// The chain's handler thread.
        thread_index: usize,
        chain_id: u64,
    },
    /// Read from storage where the rollback lands. Answered with
    /// `RollbackRead`.
    ReadRollback(RollbackRead),
    /// Hand JavaScript what the rollback restores. Answered with
    /// `RollbackLoaded`, or `RollbackRepeated` for one loaded before.
    LoadRollback(LoadRollback),
    /// Make one attempt at a commit. Answered with `Wrote`.
    Write(WriteAttempt),
    /// Prune stale history. Answered with `Pruned`.
    Prune(PruneRun),
    /// Tell a handler thread a write committed.
    TellCommitted(CommittedBatch),
    /// Have a handler thread forget the entities it keeps of a chain another
    /// one runs from now on.
    TellChainMoved {
        from_thread_index: usize,
        chain_id: u64,
    },
    /// Load the handlers on another thread, in place of one that ended if there
    /// is any. Answered with
    /// `HandlerThreadStarted` or `HandlerThreadRefused`.
    StartHandlerThread { thread_index: usize },
    /// End a handler thread that has no chain left.
    EndHandlerThread { thread_index: usize },
    /// Build a batch's items from the chains' buffers. Answered with
    /// `BatchBuilt`.
    BuildBatch {
        thread_index: usize,
        chains: Vec<ChainBeforeBatch>,
        /// Items it takes at most, but for the rest of its last block.
        batch_size: u32,
        is_realtime: bool,
    },
    /// Run a batch's handlers in JavaScript. Answered with `BatchRan`.
    RunBatch(Box<BatchRun>),
    /// Tell JavaScript the run is over.
    TellExit,
    /// Answer `Woke` at this time.
    WakeAt { at_ms: f64, label: &'static str },
    /// Report why the run stopped, and stop what still runs of it.
    TellFailed(Failure),
}

/// Why a run failed, as the user reads it.
#[derive(Debug)]
pub(crate) struct Failure {
    pub(crate) message: String,
    pub(crate) cause: Option<String>,
    /// What storage was doing when it refused a write.
    pub(crate) refused_while: Option<String>,
}

impl Failure {
    pub(crate) fn new(message: impl Into<String>, cause: Option<String>) -> Failure {
        Failure {
            message: message.into(),
            cause,
            refused_while: None,
        }
    }

    pub(crate) fn unexpected(cause: String) -> Failure {
        Failure::new(UNEXPECTED_ERROR_MESSAGE, Some(cause))
    }
}

/// What the engine hears about.
pub(crate) enum Outcome {
    /// The run started: fetching and processing begin.
    Started,
    /// Write the chain metadata the throttle holds back now.
    ChainMetaFlushed,
    BatchBuilt {
        thread_index: usize,
        /// `Err(None)`: the run stopped.
        built: Result<Batch, Option<String>>,
    },
    BatchRan {
        thread_index: usize,
        ran: RanBatch,
    },
    /// The thread asked for is ready to run handlers.
    HandlerThreadStarted {
        thread_index: usize,
    },
    /// The handlers didn't load on it.
    HandlerThreadRefused {
        reason: String,
    },
    /// What a handler thread ran was cut off.
    HandlerThreadCutOff {
        thread_index: usize,
        by: CutOffBy,
    },
    /// Its JavaScript is gone, so another may take its place.
    HandlerThreadExited {
        thread_index: usize,
    },
    /// A chain's sources saw a block above its known height.
    NewHeight {
        chain_index: usize,
        known_height: i64,
        fetch_epoch: u64,
    },
    /// A query's page.
    Fetched {
        chain_index: usize,
        query: Query,
        response: Box<BlockRangeFetchResponse>,
        fetch_epoch: u64,
    },
    ContractRegisterRan(Box<super::contract_register::ContractRegisterRan>),
    /// The last block below the reorg whose hash still matches; `None` when
    /// none of the scanned blocks does.
    ReorgDepthFound {
        chain_index: usize,
        target_block_number: Option<i64>,
    },
    RollbackRead {
        /// The reorged chain.
        chain_index: usize,
        done: Box<super::rollback::RollbackReadDone>,
    },
    /// JavaScript loaded what the rollback restores.
    RollbackLoaded {
        /// The reorged chain.
        chain_index: usize,
    },
    /// A thread loaded what a rollback before restores again.
    RollbackRepeated {
        thread_index: usize,
    },
    /// `Err(None)`: the run stopped.
    Wrote(Result<Written, Option<WriteFailure>>),
    /// A prune ended: its timings, by entity name.
    Pruned(Vec<(String, f64)>),
    Woke {
        at_ms: f64,
    },
    /// A task could not do its work, and the run can't go on without it.
    Failed(Failure),
}

pub(super) const BLOCK_RETRY: &str = "block retry";

/// The tasks queued, in order, and the deadline a wake-up is out for.
#[derive(Default)]
pub(crate) struct Tasks {
    queued: VecDeque<Task>,
    wake_at_ms: Option<f64>,
}

impl Tasks {
    pub(super) fn push(&mut self, task: Task) {
        self.queued.push_back(task);
    }
}

impl IndexerState {
    /// Stops the run and reports why, in one decision: nothing is decided on
    /// a run that failed, so it can never go on to say it is done. Only the
    /// first failure is reported.
    pub(super) fn fail(&mut self, lent: &Lent, failure: Failure) {
        if self.stop(lent.now_ms) {
            self.tasks.push(Task::TellFailed(failure));
        }
    }

    /// Applies what a task finished, and queues what it calls for.
    pub(crate) fn handle(&mut self, lent: &Lent, outcome: Outcome) {
        match outcome {
            Outcome::Started => {
                self.stop_at_blocks_that_end_the_process(lent);
                self.plan_fetch(lent);
                self.kick_processing(lent);
            }
            Outcome::ChainMetaFlushed => {
                if !self.stopped && self.commits.queue.has_staged_chain_meta() {
                    self.write_commit(lent, Commit::ChainMeta(Vec::new()));
                }
            }
            Outcome::BatchBuilt {
                thread_index,
                built,
            } => self.built_batch(lent, thread_index, built),
            Outcome::BatchRan { thread_index, ran } => self.ran_batch(lent, thread_index, ran),
            Outcome::HandlerThreadStarted { thread_index } => {
                self.handler_thread_started(lent, thread_index);
            }
            Outcome::HandlerThreadRefused { reason } => self.handler_thread_refused(lent, &reason),
            Outcome::HandlerThreadCutOff { thread_index, by } => {
                self.cut_off_handler_thread(lent, thread_index, by);
            }
            Outcome::HandlerThreadExited { thread_index } => {
                self.handler_threads[thread_index].has_exited = true;
            }
            Outcome::Wrote(result) => self.apply_write(lent, result),
            Outcome::Pruned(timings) => self.apply_prune(lent, timings),
            Outcome::NewHeight {
                chain_index,
                known_height,
                fetch_epoch,
            } => self.apply_new_height(lent, chain_index, known_height, fetch_epoch),
            Outcome::Fetched {
                chain_index,
                query,
                response,
                fetch_epoch,
            } => self.apply_query_response(lent, chain_index, &query, &response, fetch_epoch),
            Outcome::ContractRegisterRan(ran) => self.apply_contract_register(lent, *ran),
            Outcome::ReorgDepthFound {
                chain_index,
                target_block_number,
            } => self.found_reorg_depth(lent, chain_index, target_block_number),
            Outcome::RollbackRead { chain_index, done } => {
                self.apply_rollback_read(lent, chain_index, *done);
            }
            Outcome::RollbackLoaded { chain_index } => self.end_rollback(lent, chain_index),
            Outcome::RollbackRepeated { thread_index } => {
                self.repeated_rollback(lent, thread_index);
            }
            Outcome::Failed(failure) => self.fail(lent, failure),
            Outcome::Woke { at_ms } => {
                if self.tasks.wake_at_ms == Some(at_ms) {
                    self.tasks.wake_at_ms = None;
                }
                self.retry_write_if_due(lent);
                self.fire_chain_meta_timer(lent);
            }
        }
        self.review_handler_threads(lent);
    }

    /// The next task to start: those queued, in order, then a wake-up for
    /// the next deadline unless one is out for it already.
    pub(crate) fn poll_task(&mut self) -> Option<Task> {
        if let Some(task) = self.tasks.queued.pop_front() {
            return Some(task);
        }
        let (at_ms, label) = self.next_deadline()?;
        if self.stopped || self.tasks.wake_at_ms.is_some_and(|out| out <= at_ms) {
            return None;
        }
        self.tasks.wake_at_ms = Some(at_ms);
        Some(Task::WakeAt { at_ms, label })
    }

    /// When to wake if no outcome comes first, and what for.
    pub(crate) fn next_deadline(&self) -> Option<(f64, &'static str)> {
        let retry = self
            .write_retry_due_ms()
            .map(|at_ms| (at_ms, "Storage retry"));
        let throttle = self
            .commits
            .chain_meta_throttle
            .due_ms()
            .map(|at_ms| (at_ms, "throttled write"));
        let block_retry = self.next_block_retry_ms().map(|at_ms| (at_ms, BLOCK_RETRY));
        let replacement = self
            .next_replacement_ms()
            .map(|at_ms| (at_ms, "handler thread retry"));
        [retry, throttle, block_retry, replacement]
            .into_iter()
            .flatten()
            .min_by(|(left, _), (right, _)| left.total_cmp(right))
    }

    /// Nothing is being written, and so nothing is queued: `write_commit`
    /// starts a commit unless one is being written, and the end of that one
    /// starts it. What reads storage next sees everything queued so far, and
    /// no prune racing it.
    pub(super) fn commits_idle(&self) -> bool {
        self.commits.writer.is_idle()
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::{Failure, Lent, Outcome, Task};
    use crate::engine::ProcessingSettings;
    use crate::engine::commits::ChainMeta;
    use crate::engine::commits::{CheckpointIds, Frontier, Sequence};
    use crate::engine::history::HistoryPolicy;
    use crate::engine::process::HandlerThread;
    use crate::engine::state::IndexerState;
    use crate::engine::write::WritePayload;
    use crate::engine::write::Written;
    use crate::logger::Logger;

    pub(in crate::engine) fn settings() -> ProcessingSettings {
        ProcessingSettings {
            max_handler_threads: 1,
            can_move_chains: false,
            can_heaps_grow: true,
            saves_running_batches: false,
            batch_size: 5_000,
            should_rollback_on_reorg: true,
            keep_process_alive: false,
            exit_after_first_event_block: false,
            target_buffer_size: 300_000.,
        }
    }

    /// The tasks an outcome queues at `now_ms`, named. Delays are not
    /// jittered.
    pub(in crate::engine) fn tasks_after(
        state: &mut IndexerState,
        outcome: Outcome,
        now_ms: f64,
    ) -> Vec<String> {
        tasks_after_doing(state, now_ms, |state, lent| state.handle(lent, outcome))
    }

    /// The tasks a decision queues at `now_ms`, named.
    pub(in crate::engine) fn tasks_after_doing(
        state: &mut IndexerState,
        now_ms: f64,
        decide: impl FnOnce(&mut IndexerState, &Lent),
    ) -> Vec<String> {
        let settings = settings();
        let logger = Logger::make_in_memory().bind(Vec::new());
        let lent = Lent {
            chains: &[],
            settings: &settings,
            history_policy: HistoryPolicy {
                save_full_history: false,
                sequence: Sequence::PerChain,
            },
            prunable_entities: &[],
            prune_interval_ms: 30_000.,
            in_memory_objects_target: 1_000,
            resources: crate::process_resources::ResourceUse::default(),
            chain_meta_interval_ms: 500.,
            logger: &logger,
            now_ms,
            wall_ms: now_ms,
            jitter: &|delay_ms| delay_ms,
        };
        decide(state, &lent);
        std::iter::from_fn(|| state.poll_task())
            .map(|task| match task {
                Task::Fetch { chain_index, .. } => format!("Fetch {chain_index}"),
                Task::RunContractRegister(run) => {
                    format!("RunContractRegister {}", run.chain_index)
                }
                Task::FindReorgDepth { chain_index, .. } => format!("FindReorgDepth {chain_index}"),
                Task::TellRollbackStarted { chain_id, .. } => {
                    format!("TellRollbackStarted {chain_id}")
                }
                Task::ReadRollback(_) => "ReadRollback".to_string(),
                Task::LoadRollback(_) => "LoadRollback".to_string(),
                Task::Write(attempt) => format!(
                    "Write {}",
                    match attempt.commit {
                        WritePayload::Queued(_) => "queued",
                        WritePayload::Prepared(_) => "prepared",
                    }
                ),
                Task::Prune(run) => format!("Prune {:?}", run.entities),
                Task::TellCommitted(_) => "TellCommitted".to_string(),
                Task::TellChainMoved { chain_id, .. } => format!("TellChainMoved {chain_id}"),
                Task::StartHandlerThread { thread_index } => {
                    format!("StartHandlerThread {thread_index}")
                }
                Task::EndHandlerThread { thread_index } => {
                    format!("EndHandlerThread {thread_index}")
                }
                Task::BuildBatch { .. } => "BuildBatch".to_string(),
                Task::RunBatch(_) => "RunBatch".to_string(),
                Task::TellExit => "TellExit".to_string(),
                Task::WakeAt { at_ms, label } => format!("WakeAt {at_ms} {label}"),
                Task::TellFailed(failure) => {
                    format!("TellFailed {} {:?}", failure.message, failure.cause)
                }
            })
            .collect()
    }

    /// What a chain would stage: the tests have no chains of their own.
    pub(in crate::engine) fn chain_meta(buffer_block: i64) -> ChainMeta {
        ChainMeta {
            chain_id: 1,
            first_event_block: None,
            buffer_block,
            ready_at: None,
            is_hyper_sync: true,
            indexing_error_block: None,
        }
    }

    pub(in crate::engine) fn state() -> IndexerState {
        IndexerState::new(
            Vec::new(),
            vec![HandlerThread::new(Vec::new(), 0.)],
            CheckpointIds::new(Sequence::PerChain, Frontier::new()),
        )
    }

    #[test]
    fn a_failed_task_fails_the_run() {
        let mut state = state();
        let failed = tasks_after(
            &mut state,
            Outcome::Failed(Failure::new(
                "No source answers".to_string(),
                Some("timeout".to_string()),
            )),
            0.,
        );
        assert_eq!(
            failed,
            vec!["TellFailed No source answers Some(\"timeout\")".to_string()]
        );
    }

    #[test]
    fn chain_metadata_writes_at_once_then_wakes_once_per_interval() {
        let mut state = state();
        let mut steps = Vec::new();
        let changed = || {
            Box::new(|state: &mut IndexerState, lent: &Lent| state.stage_chain_meta(lent))
                as Box<dyn FnOnce(&mut IndexerState, &Lent)>
        };
        let answer = |outcome: Outcome| {
            Box::new(move |state: &mut IndexerState, lent: &Lent| state.handle(lent, outcome))
                as Box<dyn FnOnce(&mut IndexerState, &Lent)>
        };
        for (buffer_block, now_ms, decide) in [
            (10, 1_000., changed()),
            (
                10,
                1_050.,
                answer(Outcome::Wrote(Ok(Written {
                    timings: Vec::new(),
                    ready_at: None,
                }))),
            ),
            (20, 1_100., changed()),
            (30, 1_200., changed()),
            (30, 1_500., answer(Outcome::Woke { at_ms: 1_500. })),
        ] {
            state
                .commits
                .queue
                .stage_chain_meta(vec![chain_meta(buffer_block)]);
            steps.push(tasks_after_doing(&mut state, now_ms, decide));
        }
        assert_eq!(
            steps,
            vec![
                vec!["Write queued".to_string()],
                Vec::new(),
                vec!["WakeAt 1500 throttled write".to_string()],
                Vec::new(),
                vec!["Write queued".to_string()],
            ]
        );
    }
}
