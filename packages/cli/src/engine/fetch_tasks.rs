//! Fetching's executor: runs the fetch tasks `tasks.rs` decides on against
//! each chain's sources, and hands back what they answered as outcomes.

use std::sync::Arc;

use super::Engine;
use super::tasks::Outcome;
use crate::fetching::fetch_state::Query;
use crate::fetching::query;
use crate::fetching::source_manager::Fatal;
use crate::fetching::tick::Action;

impl Engine {
    /// Kicks a fetch tick, for a step not yet decided in `tasks.rs`.
    pub(super) fn schedule_fetch(self: &Arc<Self>) {
        self.drive(Outcome::FetchKicked);
    }

    /// Runs a chain's action against its sources.
    pub(super) async fn fetch_chain(
        self: Arc<Self>,
        chain_index: usize,
        action: Action,
        fetch_epoch: u64,
    ) {
        let chain = &self.chains[chain_index];
        // Read when the task starts rather than when it was planned: a step
        // queued between the two can move them.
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
                    self.drive(Outcome::NewHeight {
                        chain_index,
                        known_height,
                        fetch_epoch,
                    });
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
            Ok(Some(response)) => self.drive(Outcome::Fetched {
                chain_index,
                query,
                response: Box::new(response),
                fetch_epoch,
            }),
            Ok(None) => {}
            Err(Fatal { message, cause }) => self.drive(Outcome::FetchFailed { message, cause }),
        }
    }
}
