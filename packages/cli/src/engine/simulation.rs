//! Drives the engine core with seeded random interleavings of outcomes and
//! time, with no executor: each task is answered by the simulation, in any
//! order and after any delay, with the connection to storage lost at random.
//! The invariants below hold whatever the order.

use std::sync::Arc;

use proptest::prelude::*;

use super::commit_executor::PreparedWrite;
use super::commits::Commit;
use super::commits::Sequence;
use super::history::HistoryPolicy;
use super::state::IndexerState;
use super::tasks::tests::{chain_meta, settings, state};
use super::tasks::{Lent, Outcome, Task};
use super::write::{WriteFailure, WritePayload, Written};
use crate::logger::Logger;

#[derive(Clone, Debug)]
enum Event {
    /// The chain's metadata changes, as a batch or a response would change it.
    Change,
    /// The task at this index, among those not answered, ends: written, or
    /// with the connection lost.
    Answer { task: usize, lost: bool },
    /// Time passes; a wake-up due by then fires.
    Advance { ms: u32 },
}

fn event() -> impl Strategy<Value = Event> {
    prop_oneof![
        2 => Just(Event::Change),
        3 => (any::<usize>(), prop::bool::weighted(0.3))
            .prop_map(|(task, lost)| Event::Answer { task, lost }),
        2 => (0u32..400).prop_map(|ms| Event::Advance { ms }),
    ]
}

/// A write or prune out, and what it carries.
enum Outstanding {
    Write { buffer_block: Option<i64> },
    Prune,
}

struct Simulation {
    state: IndexerState,
    now_ms: f64,
    outstanding: Vec<Outstanding>,
    wake_at_ms: Option<f64>,
    /// The deadline the last wake-up served.
    served_wake_ms: Option<f64>,
    staged_buffer_block: i64,
    /// The last chain metadata storage holds.
    written_buffer_block: Option<i64>,
    /// What a lost attempt carried, for its retry.
    retrying_buffer_block: Option<i64>,
}

impl Simulation {
    fn new() -> Simulation {
        Simulation {
            state: state(),
            now_ms: 0.,
            outstanding: Vec::new(),
            wake_at_ms: None,
            served_wake_ms: None,
            staged_buffer_block: 0,
            written_buffer_block: None,
            retrying_buffer_block: None,
        }
    }

    /// Runs one decision, then takes every task it queued.
    fn decide(&mut self, decide: impl FnOnce(&mut IndexerState, &Lent)) {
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
            now_ms: self.now_ms,
            wall_ms: self.now_ms,
            jitter: &|delay_ms| delay_ms,
        };
        decide(&mut self.state, &lent);
        while let Some(task) = self.state.poll_task() {
            match task {
                Task::Write(attempt) => {
                    let buffer_block = match attempt.commit {
                        WritePayload::Queued(Commit::ChainMeta(rows)) => {
                            rows.iter().map(|row| row.buffer_block).max()
                        }
                        WritePayload::Queued(_) => None,
                        WritePayload::Prepared(_) => self.retrying_buffer_block,
                    };
                    let writes_out = self
                        .outstanding
                        .iter()
                        .filter(|task| matches!(task, Outstanding::Write { .. }))
                        .count();
                    assert_eq!(writes_out, 0, "a second write started beside one");
                    self.outstanding.push(Outstanding::Write { buffer_block });
                }
                Task::Prune(_) => self.outstanding.push(Outstanding::Prune),
                Task::WakeAt { at_ms, .. } => {
                    // A wake-up never repeats a deadline the last one served.
                    assert_ne!(self.served_wake_ms, Some(at_ms), "woke for {at_ms} again");
                    self.wake_at_ms = Some(at_ms);
                }
                Task::Fail { message, .. } => panic!("the run failed: {message}"),
                // With no chains and no batches, nothing else is asked for.
                task @ (Task::Fetch { .. }
                | Task::RunContractRegister(_)
                | Task::FindReorgDepth { .. }
                | Task::TellRollbackStarted { .. }
                | Task::ReadRollback(_)
                | Task::LoadRollback(_)
                | Task::TellCommitted(_)
                | Task::TurnEventLoop
                | Task::BuildBatch { .. }
                | Task::RunBatch(_)
                | Task::Prebuild(_)
                | Task::TellArrivedAtHead
                | Task::TellExit) => panic!("the simulation does not answer {}", task_name(&task)),
            }
        }
    }

    fn run(&mut self, event: Event) {
        match event {
            Event::Change => {
                self.staged_buffer_block += 1;
                let buffer_block = self.staged_buffer_block;
                self.decide(|state, lent| {
                    if state
                        .commits
                        .queue
                        .stage_chain_meta(vec![chain_meta(buffer_block)])
                    {
                        state.stage_chain_meta(lent);
                    }
                });
            }
            Event::Answer { task, lost } => {
                if self.outstanding.is_empty() {
                    return;
                }
                let task = self.outstanding.remove(task % self.outstanding.len());
                match task {
                    Outstanding::Write { buffer_block } if lost => {
                        self.retrying_buffer_block = buffer_block;
                        self.decide(|state, lent| {
                            state.handle(
                                lent,
                                Outcome::Wrote(Err(WriteFailure::Lost {
                                    message: "connection reset".to_string(),
                                    may_have_landed: false,
                                    prepared: PreparedWrite::Finalize(Arc::from([])),
                                })),
                            );
                        });
                    }
                    Outstanding::Write { buffer_block } => {
                        if buffer_block.is_some() {
                            self.written_buffer_block = buffer_block;
                        }
                        self.decide(|state, lent| {
                            state.handle(
                                lent,
                                Outcome::Wrote(Ok(Written {
                                    timings: Vec::new(),
                                    ready_at: None,
                                })),
                            );
                        });
                    }
                    Outstanding::Prune => {
                        self.decide(|state, lent| state.handle(lent, Outcome::Pruned(Vec::new())));
                    }
                }
            }
            Event::Advance { ms } => {
                self.now_ms += f64::from(ms);
                if let Some(at_ms) = self.wake_at_ms.filter(|&at_ms| at_ms <= self.now_ms) {
                    self.wake_at_ms = None;
                    self.served_wake_ms = Some(at_ms);
                    self.decide(|state, lent| state.handle(lent, Outcome::Woke { at_ms }));
                }
            }
        }
    }

    /// Storage answers everything from now on, and time moves until nothing
    /// is left to do.
    fn settle(&mut self) {
        for _ in 0..1_000 {
            if !self.outstanding.is_empty() {
                self.run(Event::Answer {
                    task: 0,
                    lost: false,
                });
            } else if let Some(at_ms) = self.wake_at_ms {
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "a short wait in whole milliseconds"
                )]
                let ms = (at_ms - self.now_ms).max(0.).ceil() as u32;
                self.run(Event::Advance { ms });
            } else {
                return;
            }
        }
        panic!("the engine never settled");
    }
}

fn task_name(task: &Task) -> &'static str {
    match task {
        Task::Fetch { .. } => "Fetch",
        Task::RunContractRegister(_) => "RunContractRegister",
        Task::FindReorgDepth { .. } => "FindReorgDepth",
        Task::TellRollbackStarted { .. } => "TellRollbackStarted",
        Task::ReadRollback(_) => "ReadRollback",
        Task::LoadRollback(_) => "LoadRollback",
        Task::Write(_) => "Write",
        Task::Prune(_) => "Prune",
        Task::TellCommitted(_) => "TellCommitted",
        Task::TurnEventLoop => "TurnEventLoop",
        Task::BuildBatch { .. } => "BuildBatch",
        Task::RunBatch(_) => "RunBatch",
        Task::Prebuild(_) => "Prebuild",
        Task::TellArrivedAtHead => "TellArrivedAtHead",
        Task::TellExit => "TellExit",
        Task::WakeAt { .. } => "WakeAt",
        Task::Fail { .. } => "Fail",
    }
}

proptest! {
    #[test]
    fn chain_metadata_is_written_one_write_at_a_time_and_ends_up_current(
        events in prop::collection::vec(event(), 0..120),
    ) {
        let mut simulation = Simulation::new();
        for event in events {
            simulation.run(event);
            prop_assert_eq!(
                simulation.state.commits.writer.is_idle(),
                simulation.outstanding.is_empty()
                    && simulation.state.write_retry_due_ms().is_none(),
            );
        }
        simulation.settle();
        let staged = (simulation.staged_buffer_block > 0).then_some(simulation.staged_buffer_block);
        prop_assert_eq!(
            (
                simulation.written_buffer_block,
                simulation.state.commits.queue.has_staged_chain_meta(),
                simulation.state.commits_idle(),
            ),
            (staged, false, true),
        );
    }
}
