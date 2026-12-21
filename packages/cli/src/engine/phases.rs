//! The run's phases and what moves it across them: entering the reorg
//! threshold, catching up, finalizing the backfill into realtime, and exiting.

use std::sync::Arc;

use serde_json::json;

use super::batch::Batch;
use super::chain::{Finished, REORG_THRESHOLD_ENTRY_MESSAGE};
use super::commits::{ChainMeta, Commit};
use super::host::HostRequest;
use super::state::{IndexerState, Phase, Throttled};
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
    pub(super) fn stage_chain_meta(&mut self, chains: &[Chain]) -> bool {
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

    /// Stages the chains' metadata for the next write. Written on its own
    /// at most once per interval, when no batch carries it sooner.
    pub(super) fn stage_chain_meta(self: &Arc<Self>) {
        let is_dirty = self.state().stage_chain_meta(&self.chains);
        if is_dirty {
            self.throttle_chain_meta();
        }
    }

    /// Queues the chain metadata the throttle holds back for the next write
    /// now: what a test stopping its run writes before the stop.
    pub(crate) fn flush_chain_meta(self: &Arc<Self>) {
        {
            let mut state = self.state();
            if state.stopped || !state.commits.queue.has_staged_chain_meta() {
                return;
            }
            state.commits.queue.enqueue(Commit::ChainMeta(Vec::new()));
        }
        self.kick_commits();
    }

    pub(super) fn throttle_chain_meta(self: &Arc<Self>) {
        let wait_ms = {
            let mut state = self.state();
            if state.stopped {
                return;
            }
            let interval_ms = self.commit.chain_meta_interval_ms as f64;
            match state
                .commits
                .chain_meta_throttle
                .next(self.clock.now_ms(), interval_ms)
            {
                Throttled::Pending => return,
                Throttled::Run => {
                    state.commits.queue.enqueue(Commit::ChainMeta(Vec::new()));
                    None
                }
                Throttled::WaitMs(wait_ms) => Some(wait_ms),
            }
        };
        match wait_ms {
            None => self.kick_commits(),
            Some(wait_ms) => {
                let engine = self.clone();
                self.launch(async move {
                    #[expect(
                        clippy::cast_possible_truncation,
                        clippy::cast_sign_loss,
                        reason = "positive and below the interval"
                    )]
                    let wait_ms = wait_ms.round() as u64;
                    engine.clock.sleep("throttled write", wait_ms).await;
                    engine.state().commits.chain_meta_throttle.timer_fired();
                    engine.throttle_chain_meta();
                });
            }
        }
    }

    /// The FinalizingIndexes phase: processing is paused while storage builds
    /// every index the schema promises these chains and commits their
    /// `ready_at`, once everything before it is written.
    pub(super) async fn finalize_backfill(self: &Arc<Self>) -> Step {
        // Whatever brought the process here, its chains say where they
        // finished before it says what it does about that.
        self.state().report_finished(&self.chains);
        let chain_ids: Vec<u64> = self
            .chains
            .iter()
            .map(|chain| chain.config.chain_id)
            .collect();
        let message = "Building database indexes. Indexing is paused until they are ready, which can take a while on a large database.";
        let params = match chain_ids.as_slice() {
            [chain_id] => json!({"chainId": u64_to_js(*chain_id)}),
            chain_ids => {
                json!({"chainIds": chain_ids.iter().copied().map(u64_to_js).collect::<Vec<_>>()})
            }
        };
        self.logger.log(Level::INFO, message, &params);
        self.enqueue_commit(Commit::Finalize { chain_ids });
        self.drain_commits().await
    }

    pub(super) async fn exit(self: &Arc<Self>) -> Step {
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
        // The last metadata goes out now, not after the throttle's interval.
        {
            let mut state = self.state();
            let meta = state.chain_meta(&self.chains);
            state.commits.queue.stage_chain_meta(meta);
            state.commits.queue.enqueue(Commit::ChainMeta(Vec::new()));
        }
        self.drain_commits().await?;
        // A reorg found while it drained parks a rollback to recover instead.
        let should_exit = {
            let mut state = self.state();
            let should_exit = !state.reorg.is_resolving() && !state.has_exited;
            if should_exit {
                state.has_exited = true;
            }
            should_exit
        };
        if should_exit {
            self.host.tell(HostRequest::Exit);
        }
        Ok(())
    }
}
