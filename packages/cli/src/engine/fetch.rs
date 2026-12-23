//! Fetching's decisions: when to plan a tick, and what a new height or a page
//! changes. Its executor is `fetch_executor.rs`.

use super::state::IndexerState;
use super::tasks::{Failure, Lent, Task};
use crate::fetching::fetch_state::Query;
use crate::fetching::query::{self, Applied};
use crate::fetching::source_manager::BlockRangeFetchResponse;
use crate::fetching::tick::{TickChain, plan_tick};

impl IndexerState {
    /// A fetch tick, unless the run stopped. A chain a reorg takes back is
    /// left out: a query planned for it is never sent, and the rollback would
    /// find it in flight.
    pub(super) fn plan_fetch(&mut self, lent: &Lent) {
        if self.stopped {
            return;
        }
        let is_realtime = self.is_realtime();
        let is_planned: Vec<bool> = (0..self.chains.len())
            .map(|chain_index| !self.is_rolling_back(chain_index))
            .collect();
        let planned_indexes: Vec<usize> = (0..self.chains.len())
            .filter(|&chain_index| is_planned[chain_index])
            .collect();
        let planned = {
            let mut tick_chains: Vec<TickChain> = lent
                .chains
                .iter()
                .zip(&mut self.chains)
                .zip(is_planned)
                .filter(|(_, is_planned)| *is_planned)
                .map(|((chain, chain_state), _)| TickChain {
                    chain,
                    facts: chain_state.processing_facts(),
                    fetch_state: &mut chain_state.fetch,
                })
                .collect();
            plan_tick(
                &mut tick_chains,
                lent.settings.target_buffer_size,
                is_realtime,
            )
        };
        match planned {
            Err(message) => self.fail(lent, Failure::new(message, None)),
            Ok(actions) => {
                for (planned_index, action) in actions {
                    let chain_index = planned_indexes[planned_index];
                    self.tasks.push(Task::Fetch {
                        chain_index,
                        action,
                        fetch_epoch: self.chains[chain_index].fetch_epoch,
                    });
                }
            }
        }
    }

    pub(super) fn apply_new_height(
        &mut self,
        lent: &Lent,
        chain_index: usize,
        known_height: i64,
        fetch_epoch: u64,
    ) {
        if self.is_fetch_stale(chain_index, fetch_epoch) {
            return;
        }
        let applied = query::apply_new_height(
            &lent.chains[chain_index],
            &mut self.chains[chain_index].fetch,
            known_height,
        );
        if let Err(message) = applied {
            self.fail(lent, Failure::new(message, None));
            return;
        }
        self.plan_fetch(lent);
        self.kick_handler_thread(lent, self.handler_thread_of(chain_index));
    }

    pub(super) fn apply_query_response(
        &mut self,
        lent: &Lent,
        chain_index: usize,
        query: &Query,
        response: &BlockRangeFetchResponse,
        fetch_epoch: u64,
    ) {
        if self.is_fetch_stale(chain_index, fetch_epoch) {
            return;
        }
        let chain = &lent.chains[chain_index];
        let chain_state = &mut self.chains[chain_index];
        let applied = query::apply_query_response(
            chain,
            &mut chain_state.fetch,
            &mut chain_state.counters.fetch,
            response,
            query,
            lent.settings.exit_after_first_event_block,
        );
        match applied {
            Err(message) => self.fail(lent, Failure::new(message, None)),
            Ok(Applied::Reorg { block_number }) => {
                // Paused and invalidated in the same step: nothing fetched
                // for the chain state about to be rolled back can land.
                self.detect_reorg(lent, chain_index, block_number);
            }
            Ok(Applied::Merged {
                reorg_block_number,
                has_registering_blocks,
            }) => {
                if let Some(block_number) = reorg_block_number {
                    chain_state.record_reorg_detected(block_number);
                }
                self.stage_chain_meta(lent);
                self.plan_fetch(lent);
                if has_registering_blocks {
                    self.start_contract_register(chain_index);
                }
                self.kick_handler_thread(lent, self.handler_thread_of(chain_index));
            }
        }
    }
}
