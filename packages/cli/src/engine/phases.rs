//! The run's phases and what moves it across them: entering the reorg
//! threshold, catching up, finalizing the backfill into realtime, and exiting.

use std::sync::Arc;

use serde_json::json;

use super::Engine;
use super::batch::Batch;
use super::chain::{Finished, REORG_THRESHOLD_ENTRY_MESSAGE};
use super::commits::ChainMeta;
use super::state::{IndexerState, Phase};
use super::tasks::Outcome;
use crate::fetching::chain::Chain;
use crate::logger::Level;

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
    pub(super) fn mark_ready(&mut self, chains: &[Chain], ready_at: f64) {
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

    /// Stages the chains' metadata for the next write. Whether it changed
    /// since it was last written: the throttle then writes it on its own,
    /// unless a batch carries it sooner.
    pub(super) fn stage_chain_meta_rows(&mut self, chains: &[Chain]) -> bool {
        let meta = self.chain_meta(chains);
        self.commits.queue.stage_chain_meta(meta)
    }

    fn chain_meta(&self, chains: &[Chain]) -> Vec<ChainMeta> {
        chains
            .iter()
            .zip(&self.chains)
            .map(|(chain, state)| ChainMeta {
                chain_id: chain.config.chain_id,
                first_event_block: state.fetch.first_event_block,
                buffer_block: state.fetch.buffer_block_number(),
                ready_at: state.ready_at,
                is_hyper_sync: chain.source_manager.active_source().powered_by_hyper_sync(),
            })
            .collect()
    }
}

impl Engine {
    /// Queues the chain metadata the throttle holds back for the next write
    /// now: what a test stopping its run writes before the stop.
    pub(crate) fn flush_chain_meta(self: &Arc<Self>) {
        self.drive(Outcome::ChainMetaFlushed);
    }
}
