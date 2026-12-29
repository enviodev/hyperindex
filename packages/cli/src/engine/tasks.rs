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

use super::batch::{Batch, ChainBeforeBatch, Prebuilding};
use super::commits::Commit;
use super::contract_register::ContractRegisterRun;
use super::history::HistoryPolicy;
use super::process::{BatchRan, BatchRun};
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
    TellRollbackStarted { chain_id: u64 },
    /// Read from storage where the rollback lands. Answered with
    /// `RollbackRead`.
    ReadRollback(RollbackRead),
    /// Load the rows the rollback restores and tell JavaScript which changed.
    /// Answered with `RollbackLoaded`.
    LoadRollback(LoadRollback),
    /// Make one attempt at a commit. Answered with `Wrote`.
    Write(WriteAttempt),
    /// Prune stale history. Answered with `Pruned`.
    Prune(PruneRun),
    /// Tell JavaScript a batch committed.
    TellCommitted(CommittedBatch),
    /// Let JavaScript's event loop turn once. Answered with
    /// `EventLoopTurned`.
    TurnEventLoop,
    /// Build a batch's items from the chains' buffers. Answered with
    /// `BatchBuilt`.
    BuildBatch {
        chains: Vec<ChainBeforeBatch>,
        is_realtime: bool,
    },
    /// Run a batch's handlers in JavaScript. Answered with `BatchRan`.
    RunBatch(Box<BatchRun>),
    /// Build the next batch's first items while this one's handlers run.
    /// Builds a batch's items ahead, to be handed to JavaScript ahead.
    /// Answered `ItemsAheadWanted`.
    Prebuild(Prebuilding),
    /// Tell the supervisor this process arrived at the head.
    TellArrivedAtHead,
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
    /// A process holding realtime back may go on.
    RealtimeReleased,
    /// Write the chain metadata the throttle holds back now.
    ChainMetaFlushed,
    EventLoopTurned,
    /// `Err(None)`: the run stopped.
    BatchBuilt(Result<Batch, Option<String>>),
    /// Items of a batch to come are built, or runs ahead of the front are to go further.
    ItemsAheadWanted,
    /// `Err(None)`: the run stopped.
    BatchRan(Result<Box<BatchRan>, Option<String>>),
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
    RollbackRead(Box<super::rollback::RollbackReadDone>),
    /// The rows the rollback restores are loaded and JavaScript knows which
    /// changed, at this wall time.
    RollbackLoaded {
        cancelled_at: f64,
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
                self.plan_fetch(lent);
                self.kick_processing(lent);
            }
            Outcome::RealtimeReleased => {
                self.hold_realtime = false;
                // Every chain is parked at the head with no batch coming:
                // only a pass through processing notices the hold is gone.
                self.kick_processing(lent);
            }
            Outcome::ChainMetaFlushed => {
                if !self.stopped && self.commits.queue.has_staged_chain_meta() {
                    self.write_commit(lent, Commit::ChainMeta(Vec::new()));
                }
            }
            Outcome::EventLoopTurned => self.turned_event_loop(lent),
            Outcome::BatchBuilt(built) => self.built_batch(lent, built),
            Outcome::ItemsAheadWanted => self.prebuild(lent),
            Outcome::BatchRan(ran) => self.ran_batch(lent, ran),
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
            } => {
                self.apply_query_response(lent, chain_index, &query, &response, fetch_epoch);
                self.hand_over_arrived(lent);
            }
            Outcome::ContractRegisterRan(ran) => {
                self.apply_contract_register(lent, *ran);
                self.hand_over_arrived(lent);
            }
            Outcome::ReorgDepthFound {
                chain_index,
                target_block_number,
            } => self.found_reorg_depth(lent, chain_index, target_block_number),
            Outcome::RollbackRead(read) => self.apply_rollback_read(lent, *read),
            Outcome::RollbackLoaded { cancelled_at } => self.end_rollback(lent, cancelled_at),
            Outcome::Failed(failure) => self.fail(lent, failure),
            Outcome::Woke { at_ms } => {
                if self.tasks.wake_at_ms == Some(at_ms) {
                    self.tasks.wake_at_ms = None;
                }
                self.retry_write_if_due(lent);
                self.fire_chain_meta_timer(lent);
            }
        }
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
        [retry, throttle]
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
    use crate::engine::commits::Commit;
    use crate::engine::commits::{CheckpointIds, Frontier, Sequence};
    use crate::engine::entities::EntityRows;
    use crate::engine::history::HistoryPolicy;
    use crate::engine::process::Processing;
    use crate::engine::state::{IndexerState, Reorg};
    use crate::engine::write::WritePayload;
    use crate::engine::write::Written;
    use crate::logger::Logger;

    pub(in crate::engine) fn settings() -> ProcessingSettings {
        ProcessingSettings {
            batch_size: 5_000,
            should_rollback_on_reorg: true,
            keep_process_alive: false,
            exit_after_first_event_block: false,
            target_buffer_size: 300_000.,
            hands_items_ahead: false,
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
                Task::TellRollbackStarted { chain_id } => format!("TellRollbackStarted {chain_id}"),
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
                Task::TurnEventLoop => "TurnEventLoop".to_string(),
                Task::BuildBatch { .. } => "BuildBatch".to_string(),
                Task::RunBatch(_) => "RunBatch".to_string(),
                Task::Prebuild(_) => "Prebuild".to_string(),
                Task::TellArrivedAtHead => "TellArrivedAtHead".to_string(),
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
        }
    }

    pub(in crate::engine) fn state() -> IndexerState {
        IndexerState::new(
            Vec::new(),
            false,
            CheckpointIds::new(Sequence::PerChain, Frontier::new()),
            EntityRows::new(0, false, false),
            1,
        )
    }

    #[test]
    fn stale_answers_start_nothing_and_a_failure_fails() {
        let mut state = state();
        state.invalidate_inflight_fetches();
        let stale_height = tasks_after(
            &mut state,
            Outcome::NewHeight {
                chain_index: 0,
                known_height: 100,
                fetch_epoch: 0,
            },
            0.,
        );
        let failed = tasks_after(
            &mut state,
            Outcome::Failed(Failure::new(
                "No source answers".to_string(),
                Some("timeout".to_string()),
            )),
            0.,
        );
        assert_eq!(
            (stale_height, failed),
            (
                Vec::<String>::new(),
                vec!["TellFailed No source answers Some(\"timeout\")".to_string()],
            )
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

    // Auto-exit sets its end block while queries past it are in flight, and
    // one of those can still show a reorg.
    #[test]
    fn the_run_ends_once_its_last_write_lands_unless_a_reorg_was_found_meanwhile() {
        let after_the_last_write = |reorg: Reorg| {
            let mut state = state();
            state.processing = Processing::WritingBeforeExit { progressed: false };
            state.commits.queue.stage_chain_meta(vec![chain_meta(10)]);
            let writing = tasks_after_doing(&mut state, 0., |state, lent| {
                state.write_commit(lent, Commit::ChainMeta(Vec::new()));
            });
            state.reorg = reorg;
            let written = tasks_after(
                &mut state,
                Outcome::Wrote(Ok(Written {
                    timings: Vec::new(),
                    ready_at: None,
                })),
                0.,
            );
            (writing, written)
        };
        let writing = vec!["Write queued".to_string()];
        assert_eq!(
            (
                after_the_last_write(Reorg::None),
                after_the_last_write(Reorg::FindingDepth { chain_id: 1 }),
            ),
            (
                (writing.clone(), vec!["TellExit".to_string()]),
                (writing, Vec::new()),
            )
        );
    }

    #[test]
    fn a_rollback_waits_for_the_batch_then_for_the_writes_owed_then_reads_storage() {
        let mut state = state();
        state.processing = Processing::RunningHandlers {
            is_realtime_before: false,
        };
        state.reorg = Reorg::FoundDepth {
            chain_id: 1,
            target_block_number: 10,
        };
        state.commits.queue.stage_chain_meta(vec![chain_meta(10)]);
        let mut steps = vec![tasks_after_doing(&mut state, 0., |state, lent| {
            state.write_commit(lent, Commit::ChainMeta(Vec::new()));
            state.advance_rollback(lent);
        })];
        steps.push(tasks_after_doing(&mut state, 0., |state, lent| {
            state.processing = Processing::Idle;
            state.advance_rollback(lent);
        }));
        // Nothing moves while the write is in flight.
        steps.push(tasks_after(&mut state, Outcome::Woke { at_ms: 0. }, 0.));
        for _ in 0..2 {
            steps.push(tasks_after(
                &mut state,
                Outcome::Wrote(Ok(Written {
                    timings: Vec::new(),
                    ready_at: None,
                })),
                0.,
            ));
        }
        assert_eq!(
            steps,
            vec![
                vec!["Write queued".to_string()],
                vec!["TellRollbackStarted 1".to_string()],
                Vec::new(),
                vec!["ReadRollback".to_string()],
                Vec::new(),
            ]
        );
    }
}
