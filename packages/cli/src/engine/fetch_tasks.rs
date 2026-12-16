//! Fetching as the engine runs it: a tick planned on the state under the
//! lock, then each chain's queries and new-block waits run as tasks, and
//! their answers applied under the lock, with the engine reacting in place:
//! processing, a contractRegister run, a rollback, a failure.

use std::sync::Arc;

use super::Engine;
use crate::fetching::fetch_state::Query;
use crate::fetching::query::{self, Applied};
use crate::fetching::source_manager::{BlockRangeFetchResponse, Fatal};
use crate::fetching::tick::{Action, TickChain, plan_tick};

impl Engine {
    /// Kicks a fetch tick. Plans nothing while a reorg is resolving: a query
    /// planned then is never sent, and the rollback would find it in flight.
    pub(super) fn schedule_fetch(self: &Arc<Self>) {
        let (planned, fetch_epoch) = {
            let mut state = self.state();
            if state.stopped || state.reorg.is_resolving() {
                return;
            }
            let is_realtime = state.is_realtime();
            let mut tick_chains: Vec<TickChain> = self
                .chains
                .iter()
                .zip(&mut state.chains)
                .map(|(chain, chain_state)| TickChain {
                    chain,
                    facts: chain_state.processing_facts(),
                    fetch_state: &mut chain_state.fetch,
                })
                .collect();
            let planned = plan_tick(
                &mut tick_chains,
                self.config.target_buffer_size,
                is_realtime,
            );
            (planned, state.fetch_epoch)
        };
        let actions = match planned {
            Ok(actions) => actions,
            Err(message) => {
                self.fail(&message, None);
                return;
            }
        };
        for (chain_index, action) in actions {
            let engine = self.clone();
            self.launch(async move {
                engine.fetch_chain(chain_index, action, fetch_epoch).await;
            });
        }
    }

    /// Runs a chain's action against its sources.
    async fn fetch_chain(self: Arc<Self>, chain_index: usize, action: Action, fetch_epoch: u64) {
        let chain = &self.chains[chain_index];
        let (is_realtime, known_height, reorgable_from) = {
            let state = self.state();
            // A reorg or a stop since this was planned moved the epoch on.
            if state.is_fetch_stale(fetch_epoch) {
                return;
            }
            let chain_state = &state.chains[chain_index];
            let is_realtime = state.is_realtime();
            (
                is_realtime,
                chain_state.fetch.known_height,
                chain.reorgable_from(
                    &chain_state.fetch,
                    &chain_state.processing_facts(),
                    is_realtime,
                ),
            )
        };
        match action {
            Action::WaitingForNewBlock => {
                if let Some(known_height) =
                    query::wait_for_new_block(chain, known_height, fetch_epoch, is_realtime).await
                {
                    self.on_new_height(chain_index, known_height, fetch_epoch);
                }
            }
            Action::Ready(queries) => {
                let executions = queries
                    .into_iter()
                    .map(|query| {
                        self.run_query(
                            chain_index,
                            query,
                            known_height,
                            reorgable_from,
                            is_realtime,
                            fetch_epoch,
                        )
                    })
                    .collect();
                chain.source_manager.run_queries(executions).await;
            }
        }
    }

    async fn run_query(
        self: &Arc<Self>,
        chain_index: usize,
        query: Query,
        known_height: i64,
        reorgable_from: Option<i64>,
        is_realtime: bool,
        fetch_epoch: u64,
    ) {
        let result = query::execute_query(
            &self.chains[chain_index],
            &query,
            known_height,
            reorgable_from,
            is_realtime,
            || self.state().chains[chain_index].fetch.is_head_fetching,
            || self.state().is_fetch_stale(fetch_epoch),
        )
        .await;
        match result {
            Ok(Some(response)) => {
                self.on_query_response(chain_index, &response, &query, fetch_epoch);
            }
            Ok(None) => {}
            Err(Fatal { message, cause }) => self.fail(&message, cause),
        }
    }

    fn on_new_height(self: &Arc<Self>, chain_index: usize, known_height: i64, fetch_epoch: u64) {
        let applied = {
            let mut state = self.state();
            if state.is_fetch_stale(fetch_epoch) {
                return;
            }
            query::apply_new_height(
                &self.chains[chain_index],
                &mut state.chains[chain_index].fetch,
                known_height,
            )
        };
        if let Err(message) = applied {
            self.fail(&message, None);
            return;
        }
        self.schedule_fetch();
        self.schedule_processing();
    }

    fn on_query_response(
        self: &Arc<Self>,
        chain_index: usize,
        response: &BlockRangeFetchResponse,
        query: &Query,
        fetch_epoch: u64,
    ) {
        let chain = &self.chains[chain_index];
        let applied = {
            let mut state = self.state();
            if state.is_fetch_stale(fetch_epoch) {
                return;
            }
            let chain_state = &mut state.chains[chain_index];
            let applied = query::apply_query_response(
                chain,
                &mut chain_state.fetch,
                &mut chain_state.counters.fetch,
                response,
                query,
                self.config.exit_after_first_event_block,
            );
            match applied {
                Ok(Applied::Reorg { block_number }) => {
                    chain_state.record_reorg_detected(block_number);
                    // Paused and invalidated in the same step: nothing fetched
                    // for the chain state about to be rolled back can land.
                    let now_ms = self.clock.now_ms();
                    state.detect_reorg(&self.chains, chain.config.chain_id, block_number, now_ms);
                }
                Ok(Applied::Merged {
                    reorg_block_number: Some(block_number),
                    ..
                }) => chain_state.record_reorg_detected(block_number),
                Ok(Applied::Merged { .. }) | Err(_) => {}
            }
            applied
        };
        match applied {
            Err(message) => self.fail(&message, None),
            Ok(Applied::Reorg { .. }) => self.schedule_rollback(),
            Ok(Applied::Merged {
                has_registering_blocks,
                ..
            }) => {
                self.stage_chain_meta();
                self.schedule_fetch();
                if has_registering_blocks {
                    self.schedule_contract_register(chain.config.chain_id);
                }
                self.schedule_processing();
            }
        }
    }
}
