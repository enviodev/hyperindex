//! What the engine asks for and what it hears back, and the decisions in
//! between, with no I/O. An outcome goes in through `IndexerState::handle`,
//! which applies it to the state and queues the tasks it calls for;
//! `poll_task` hands them out in the order they were queued. The driver
//! (`Engine::drive`) starts each one with the lock released.
//!
//! Fetching is decided here whole. The steps not yet decided here
//! (processing, contractRegister, rollback, the chain metadata throttle) are
//! tasks that start one of today's async steps, each of which reports back
//! through an outcome once it is decided here too.
//!
//! No clock, runtime, storage or JavaScript: time comes in as `now_ms`
//! (`layers.rs` checks the imports).

use std::collections::VecDeque;

use super::ProcessingSettings;
use super::state::IndexerState;
use crate::fetching::chain::Chain;
use crate::fetching::fetch_state::Query;
use crate::fetching::query::{self, Applied};
use crate::fetching::source_manager::BlockRangeFetchResponse;
use crate::fetching::tick::{Action, TickChain, plan_tick};

/// What the engine asks for, started in the order queued.
pub(crate) enum Task {
    /// Run a chain's fetch action against its sources. Its answer comes back
    /// as `NewHeight`, `Fetched` or `FetchFailed`, the first two carrying
    /// `fetch_epoch`.
    Fetch {
        chain_index: usize,
        action: Action,
        fetch_epoch: u64,
    },
    /// The chains' metadata changed: write it now, or once the throttle's
    /// interval is up.
    ThrottleChainMeta,
    /// Run the chain's contractRegister backlog.
    ContractRegister { chain_id: u64 },
    /// Run batches while there is work.
    Process,
    /// Roll back the reorg just detected.
    Rollback,
    /// Stop every loop and report the failure.
    Fail {
        message: String,
        cause: Option<String>,
    },
}

/// What the engine hears about.
pub(crate) enum Outcome {
    /// A step not yet decided here moved what fetching may do: a batch freed
    /// buffer room, a rollback ended, a contractRegister run registered
    /// addresses, the run started or went realtime.
    FetchKicked,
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
    /// A query no source can answer, already logged.
    FetchFailed {
        message: String,
        cause: Option<String>,
    },
}

/// The tasks queued, in order.
#[derive(Default)]
pub(crate) struct Tasks(VecDeque<Task>);

impl Tasks {
    fn push(&mut self, task: Task) {
        self.0.push_back(task);
    }

    fn fail(&mut self, message: String) {
        self.push(Task::Fail {
            message,
            cause: None,
        });
    }
}

impl IndexerState {
    /// Applies what a task finished, and queues what it calls for.
    pub(crate) fn handle(
        &mut self,
        chains: &[Chain],
        settings: &ProcessingSettings,
        outcome: Outcome,
        now_ms: f64,
    ) {
        match outcome {
            Outcome::FetchKicked => self.plan_fetch(chains, settings),
            Outcome::NewHeight {
                chain_index,
                known_height,
                fetch_epoch,
            } => self.apply_new_height(chains, settings, chain_index, known_height, fetch_epoch),
            Outcome::Fetched {
                chain_index,
                query,
                response,
                fetch_epoch,
            } => {
                if !self.is_fetch_stale(fetch_epoch) {
                    self.apply_query_response(
                        chains,
                        settings,
                        chain_index,
                        &query,
                        &response,
                        now_ms,
                    );
                }
            }
            Outcome::FetchFailed { message, cause } => {
                self.tasks.push(Task::Fail { message, cause });
            }
        }
    }

    /// The next task to start, in the order queued.
    pub(crate) fn poll_task(&mut self) -> Option<Task> {
        self.tasks.0.pop_front()
    }

    /// A fetch tick, unless the run stopped or a reorg is resolving: a query
    /// planned then is never sent, and the rollback would find it in flight.
    fn plan_fetch(&mut self, chains: &[Chain], settings: &ProcessingSettings) {
        if self.stopped || self.reorg.is_resolving() {
            return;
        }
        let is_realtime = self.is_realtime();
        let planned = {
            let mut tick_chains: Vec<TickChain> = chains
                .iter()
                .zip(&mut self.chains)
                .map(|(chain, chain_state)| TickChain {
                    chain,
                    facts: chain_state.processing_facts(),
                    fetch_state: &mut chain_state.fetch,
                })
                .collect();
            plan_tick(&mut tick_chains, settings.target_buffer_size, is_realtime)
        };
        match planned {
            Err(message) => self.tasks.fail(message),
            Ok(actions) => {
                for (chain_index, action) in actions {
                    self.tasks.push(Task::Fetch {
                        chain_index,
                        action,
                        fetch_epoch: self.fetch_epoch,
                    });
                }
            }
        }
    }

    fn apply_new_height(
        &mut self,
        chains: &[Chain],
        settings: &ProcessingSettings,
        chain_index: usize,
        known_height: i64,
        fetch_epoch: u64,
    ) {
        if self.is_fetch_stale(fetch_epoch) {
            return;
        }
        let applied = query::apply_new_height(
            &chains[chain_index],
            &mut self.chains[chain_index].fetch,
            known_height,
        );
        if let Err(message) = applied {
            self.tasks.fail(message);
            return;
        }
        self.plan_fetch(chains, settings);
        self.tasks.push(Task::Process);
    }

    fn apply_query_response(
        &mut self,
        chains: &[Chain],
        settings: &ProcessingSettings,
        chain_index: usize,
        query: &Query,
        response: &BlockRangeFetchResponse,
        now_ms: f64,
    ) {
        let chain = &chains[chain_index];
        let chain_state = &mut self.chains[chain_index];
        let applied = query::apply_query_response(
            chain,
            &mut chain_state.fetch,
            &mut chain_state.counters.fetch,
            response,
            query,
            settings.exit_after_first_event_block,
        );
        match applied {
            Err(message) => self.tasks.fail(message),
            Ok(Applied::Reorg { block_number }) => {
                chain_state.record_reorg_detected(block_number);
                // Paused and invalidated in the same step: nothing fetched
                // for the chain state about to be rolled back can land.
                self.detect_reorg(chains, chain.config.chain_id, block_number, now_ms);
                self.tasks.push(Task::Rollback);
            }
            Ok(Applied::Merged {
                reorg_block_number,
                has_registering_blocks,
            }) => {
                if let Some(block_number) = reorg_block_number {
                    chain_state.record_reorg_detected(block_number);
                }
                if self.stage_chain_meta(chains) {
                    self.tasks.push(Task::ThrottleChainMeta);
                }
                self.plan_fetch(chains, settings);
                if has_registering_blocks {
                    self.tasks.push(Task::ContractRegister {
                        chain_id: chain.config.chain_id,
                    });
                }
                self.tasks.push(Task::Process);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Outcome, Task};
    use crate::engine::ProcessingSettings;
    use crate::engine::commits::{CheckpointIds, Frontier, Sequence};
    use crate::engine::state::{IndexerState, Reorg};

    fn settings() -> ProcessingSettings {
        ProcessingSettings {
            batch_size: 5_000,
            should_rollback_on_reorg: true,
            keep_process_alive: false,
            exit_after_first_event_block: false,
            target_buffer_size: 300_000.,
        }
    }

    /// The tasks an outcome queues, named.
    fn tasks_after(state: &mut IndexerState, outcome: Outcome) -> Vec<String> {
        state.handle(&[], &settings(), outcome, 0.);
        std::iter::from_fn(|| state.poll_task())
            .map(|task| match task {
                Task::Fetch { chain_index, .. } => format!("Fetch {chain_index}"),
                Task::ThrottleChainMeta => "ThrottleChainMeta".to_string(),
                Task::ContractRegister { chain_id } => format!("ContractRegister {chain_id}"),
                Task::Process => "Process".to_string(),
                Task::Rollback => "Rollback".to_string(),
                Task::Fail { message, cause } => format!("Fail {message} {cause:?}"),
            })
            .collect()
    }

    #[test]
    fn stale_answers_and_kicks_during_a_reorg_start_nothing_and_a_failure_fails() {
        let mut state = IndexerState::new(
            Vec::new(),
            false,
            CheckpointIds::new(Sequence::PerChain, Frontier::new()),
        );
        state.invalidate_inflight_fetches();
        let stale_height = tasks_after(
            &mut state,
            Outcome::NewHeight {
                chain_index: 0,
                known_height: 100,
                fetch_epoch: 0,
            },
        );
        state.reorg = Reorg::FindingDepth;
        let kicked_during_reorg = tasks_after(&mut state, Outcome::FetchKicked);
        let failed = tasks_after(
            &mut state,
            Outcome::FetchFailed {
                message: "No source answers".to_string(),
                cause: Some("timeout".to_string()),
            },
        );
        assert_eq!(
            (stale_height, kicked_during_reorg, failed),
            (
                Vec::<String>::new(),
                Vec::<String>::new(),
                vec!["Fail No source answers Some(\"timeout\")".to_string()],
            )
        );
    }
}
