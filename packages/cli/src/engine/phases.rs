//! The run's phases and what moves it across them: entering the reorg
//! threshold, catching up, finalizing the backfill into realtime, and exiting.

use std::sync::Arc;

use serde_json::json;

use super::batch::Batch;
use super::chain::{Finished, REORG_THRESHOLD_ENTRY_MESSAGE};
use super::host::{ChainMeta, HostAnswer, HostRequest};
use super::state::{IndexerState, Phase};
use super::{Engine, Step};
use crate::fetching::chain::Chain;
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::sources::simulate::undelivered_message;

impl IndexerState {
    pub(super) fn is_ready_to_enter_reorg_threshold(
        &self,
        chains: &[Chain],
        batch: &Batch,
    ) -> bool {
        !self.hold_realtime
            && chains.iter().zip(&self.chains).all(|(chain, state)| {
                state.is_ready_to_enter_reorg_threshold(
                    chain,
                    batch
                        .progressed(chain.config.chain_id)
                        .map_or(state.processing_block_number, |after| {
                            after.progress_block_number
                        }),
                )
            })
    }

    /// Said by each chain: what crossing changes is a chain's own.
    pub(super) fn enter_reorg_threshold(&mut self, chains: &[Chain]) {
        for (chain, state) in chains.iter().zip(&mut self.chains) {
            let lifts_ceiling = state.reorg_threshold_lifts_ceiling(chain);
            state.enter_reorg_threshold(chain);
            if lifts_ceiling {
                chain
                    .logger
                    .log(Level::INFO, REORG_THRESHOLD_ENTRY_MESSAGE, &json!({}));
            }
        }
    }

    /// Not while the run holds this process back: the hold keeps the
    /// pre-threshold lag, and a chain that fetched to a lagged head reads as
    /// settled without having indexed anything.
    pub(super) fn mark_caught_up_if_settled(&mut self, chains: &[Chain]) {
        if !self.hold_realtime && self.is_settled_at_head(chains) {
            self.catch_up();
        }
    }

    /// The same resume, decided from persisted values before any source
    /// request, so the indexes a run owes stay tied to what it committed.
    pub(super) fn mark_caught_up_on_resume(&mut self, chains: &[Chain]) {
        let every_chain_caught_up = !self.chains.is_empty()
            && chains
                .iter()
                .zip(&self.chains)
                .all(|(chain, state)| state.has_caught_up(chain));
        if every_chain_caught_up && self.phase == Phase::Backfill && self.next_item_is_none(chains)
        {
            self.catch_up();
        }
    }

    /// Ends the FinalizingIndexes phase with the committed `ready_at`.
    fn mark_ready(&mut self, chains: &[Chain], ready_at: f64) {
        for (chain, state) in chains.iter().zip(&mut self.chains) {
            let was_ready = state.ready_at.is_some();
            state.ready_at.get_or_insert(ready_at);
            // One line per chain: `ready_at` is one column per chain.
            if !was_ready {
                chain
                    .logger
                    .log(Level::INFO, "Ready. Fully indexed for queries.", &json!({}));
            }
        }
        self.enter_realtime();
    }

    /// Each chain that has just finished indexing says so, once.
    pub(super) fn report_finished(&mut self, chains: &[Chain]) {
        for chain_index in 0..chains.len() {
            let chain = &chains[chain_index];
            match self.chains[chain_index].take_finished(chain) {
                Some(Finished::EndBlock(block)) => chain.logger.log(
                    Level::INFO,
                    "Indexed to the end block. This chain is done.",
                    &json!({"block": block}),
                ),
                Some(Finished::Backfill(block)) => chain.logger.log(
                    Level::INFO,
                    if self.is_waiting_on_others(chains, chain_index) {
                        "Finished backfill. Waiting for the other chains."
                    } else {
                        "Finished backfill."
                    },
                    &json!({"block": block}),
                ),
                None => {}
            }
        }
    }

    fn chain_meta(&self, chains: &[Chain]) -> Vec<ChainMeta> {
        chains
            .iter()
            .zip(&self.chains)
            .map(|(chain, state)| ChainMeta {
                chain_id: u64_to_js(chain.config.chain_id),
                first_event_block_number: state.fetch.first_event_block,
                is_hyper_sync: chain.source_manager.active_source().powered_by_hyper_sync(),
                latest_fetched_block_number: state.fetch.buffer_block_number(),
                ready_at: state.ready_at,
            })
            .collect()
    }
}

impl Engine {
    /// Catching up switches the active source (sync to live): the waiter
    /// parked during backfill is bound to the old one.
    pub(super) fn switch_to_realtime_source(self: &Arc<Self>, is_realtime_before: bool) {
        let switched = {
            let mut state = self.state();
            let switched = !is_realtime_before && state.is_realtime();
            if switched {
                state.invalidate_inflight_fetches();
            }
            switched
        };
        if switched {
            self.schedule_fetch();
        }
    }

    pub(super) fn report_arrival_at_head(&self) {
        let arrived = {
            let mut state = self.state();
            let arrived = !state.reported_arrival_at_head
                && state.hold_realtime
                && state.has_arrived_at_head(&self.chains);
            if arrived {
                state.reported_arrival_at_head = true;
            }
            arrived
        };
        if arrived {
            self.host.tell(HostRequest::ArrivedAtHead);
        }
    }

    pub(super) fn stage_chain_meta(&self) {
        let chains = self.state().chain_meta(&self.chains);
        self.host.tell(HostRequest::StageChainMeta { chains });
    }

    /// The FinalizingIndexes phase: processing is paused while JavaScript
    /// builds every index the schema promises these chains and commits their
    /// `ready_at`.
    pub(super) async fn finalize_backfill(&self) -> Step {
        // Whatever brought the process here, its chains say where they
        // finished before it says what it does about that.
        self.state().report_finished(&self.chains);
        let chain_ids: Vec<i64> = self
            .chains
            .iter()
            .map(|chain| u64_to_js(chain.config.chain_id))
            .collect();
        let message = "Building database indexes. Indexing is paused until they are ready, which can take a while on a large database.";
        let params = match chain_ids.as_slice() {
            [chain_id] => json!({"chainId": chain_id}),
            chain_ids => json!({"chainIds": chain_ids}),
        };
        self.logger.log(Level::INFO, message, &params);
        let HostAnswer::Finalized { ready_at } = self
            .host
            .ask(|request| HostRequest::FinalizeBackfill { request, chain_ids })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the committed ready_at").into());
        };
        // Only after the commit: readiness never runs ahead of the
        // `ready_at` a restart reads back.
        self.state().mark_ready(&self.chains, ready_at);
        Ok(())
    }

    pub(super) async fn exit(&self) -> Step {
        if self.state().has_exited {
            return Ok(());
        }
        // A test indexer run fails rather than succeed when an item it
        // simulated never reached a handler: dead test input.
        let undelivered: Vec<(u64, Vec<usize>)> = self
            .chains
            .iter()
            .filter_map(|chain| {
                let delivery = chain.simulate_delivery.as_ref()?;
                Some((chain.config.chain_id, delivery.undelivered()))
            })
            .collect();
        if let Some(message) = undelivered_message(&undelivered) {
            self.fail(&message, None);
            return Ok(());
        }
        self.stage_chain_meta();
        self.host
            .ask(|request| HostRequest::Flush { request })
            .await?;
        // A reorg found during the flush parks a rollback to recover instead.
        let should_exit = {
            let mut state = self.state();
            !state.reorg.is_resolving() && !std::mem::replace(&mut state.has_exited, true)
        };
        if should_exit {
            self.host.tell(HostRequest::Exit);
        }
        Ok(())
    }
}
