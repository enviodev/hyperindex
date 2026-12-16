//! The run's phases and what moves it across them: entering the reorg
//! threshold, catching up, finalizing the backfill into realtime, and exiting.

use serde_json::json;

use super::batch::Batch;
use super::chain::{Chain, Finished, REORG_THRESHOLD_ENTRY_MESSAGE};
use super::host::{ChainMeta, HostAnswer, HostRequest};
use super::{Engine, Step};
use crate::js_number::u64_to_js;
use crate::logger::Level;
use crate::sources::simulate::undelivered_message;

impl Engine {
    pub(super) fn may_stay_up(&self) -> bool {
        self.config.keep_process_alive || self.run().hold_realtime
    }

    pub(super) fn all_processed_to_end_block(&self) -> bool {
        self.chains.iter().all(Chain::has_processed_to_end_block)
    }

    /// Catching up switches the active source (sync to live): the waiter
    /// parked during backfill is bound to the old one.
    pub(super) fn switch_to_realtime_source(&self, is_realtime_before: bool) {
        if !is_realtime_before && self.fetcher.is_realtime() {
            self.fetcher.invalidate_inflight();
            self.fetcher.schedule_fetch();
        }
    }

    pub(super) fn is_ready_to_enter_reorg_threshold(&self, batch: &Batch) -> bool {
        !self.run().hold_realtime
            && self.chains.iter().all(|chain| {
                chain.is_ready_to_enter_reorg_threshold(batch.progressed(chain.id).map_or_else(
                    || chain.processing_block_number(),
                    |after| after.progress_block_number,
                ))
            })
    }

    /// Said by each chain: what crossing changes is a chain's own.
    pub(super) fn enter_reorg_threshold(&self) {
        for chain in &self.chains {
            let lifts_ceiling = chain.reorg_threshold_lifts_ceiling();
            chain.enter_reorg_threshold();
            if lifts_ceiling {
                chain
                    .logger()
                    .log(Level::INFO, REORG_THRESHOLD_ENTRY_MESSAGE, &json!({}));
            }
        }
    }

    /// Every chain buffered up to its head with nothing processable left.
    pub(super) fn is_settled_at_head(&self) -> bool {
        self.next_item_is_none() && self.chains.iter().all(Chain::is_fetching_at_head)
    }

    /// Not while the run holds this process back: the hold keeps the
    /// pre-threshold lag, and a chain that fetched to a lagged head reads as
    /// settled without having indexed anything.
    pub(super) fn mark_caught_up_if_settled(&self) {
        if !self.run().hold_realtime && self.is_settled_at_head() {
            self.run().is_caught_up = true;
        }
    }

    /// The same resume, decided from persisted values before any source
    /// request, so the indexes a run owes stay tied to what it committed.
    pub(super) fn mark_caught_up_on_resume(&self) {
        let every_chain_caught_up =
            !self.chains.is_empty() && self.chains.iter().all(Chain::has_caught_up);
        if every_chain_caught_up && !self.fetcher.is_realtime() && self.next_item_is_none() {
            self.run().is_caught_up = true;
        }
    }

    /// Ends the FinalizingIndexes phase with the committed `ready_at`.
    pub(super) fn mark_ready(&self, ready_at: f64) {
        for chain in &self.chains {
            let was_ready = {
                let mut state = chain.state();
                let was_ready = state.ready_at.is_some();
                state.ready_at.get_or_insert(ready_at);
                was_ready
            };
            // One line per chain: `ready_at` is one column per chain.
            if !was_ready {
                chain
                    .logger()
                    .log(Level::INFO, "Ready. Fully indexed for queries.", &json!({}));
            }
        }
        self.fetcher.enter_realtime();
    }

    /// What a caught-up chain waits on before its process can finalize.
    pub(super) fn is_waiting_on_others(&self, chain: &Chain) -> bool {
        self.run().hold_realtime
            || self
                .chains
                .iter()
                .any(|other| other.id != chain.id && !other.has_caught_up())
    }

    /// Each chain that has just finished indexing says so, once.
    pub(super) fn report_finished(&self) {
        for chain in &self.chains {
            match chain.take_finished() {
                Some(Finished::EndBlock(block)) => chain.logger().log(
                    Level::INFO,
                    "Indexed to the end block. This chain is done.",
                    &json!({"block": block}),
                ),
                Some(Finished::Backfill(block)) => chain.logger().log(
                    Level::INFO,
                    if self.is_waiting_on_others(chain) {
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

    pub(super) fn report_arrival_at_head(&self) {
        let arrived = {
            let run = self.run();
            !run.reported_arrival_at_head && run.hold_realtime
        } && self.has_arrived_at_head();
        if arrived {
            self.run().reported_arrival_at_head = true;
            self.host.tell(HostRequest::ArrivedAtHead);
        }
    }

    pub(super) fn chain_meta(&self) -> Vec<ChainMeta> {
        self.chains
            .iter()
            .map(|chain| {
                // One lock at a time: a guard taken inside the literal would
                // live to its end, and the next read takes the same lock.
                let first_event_block_number = chain.fetch.fetch_state().first_event_block;
                let latest_fetched_block_number = chain.buffer_block_number();
                let ready_at = chain.state().ready_at;
                ChainMeta {
                    chain_id: u64_to_js(chain.id),
                    first_event_block_number,
                    is_hyper_sync: chain
                        .fetch
                        .source_manager
                        .active_source()
                        .powered_by_hyper_sync(),
                    latest_fetched_block_number,
                    ready_at,
                }
            })
            .collect()
    }

    pub(super) fn stage_chain_meta(&self) {
        self.host.tell(HostRequest::StageChainMeta {
            chains: self.chain_meta(),
        });
    }

    /// The FinalizingIndexes phase: processing is paused while JavaScript
    /// builds every index the schema promises these chains and commits their
    /// `ready_at`.
    pub(super) async fn finalize_backfill(&self) -> Step {
        // Whatever brought the process here, its chains say where they
        // finished before it says what it does about that.
        self.report_finished();
        let chain_ids: Vec<i64> = self
            .chains
            .iter()
            .map(|chain| u64_to_js(chain.id))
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
        self.mark_ready(ready_at);
        Ok(())
    }

    pub(super) async fn exit(&self) -> Step {
        // A test indexer run fails rather than succeed when an item it
        // simulated never reached a handler: dead test input.
        let undelivered: Vec<(u64, Vec<usize>)> = self
            .chains
            .iter()
            .filter_map(|chain| {
                let delivery = chain.simulate_delivery.as_ref()?;
                Some((chain.id, delivery.undelivered()))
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
        if !self.fetcher.is_resolving_reorg() {
            self.host.tell(HostRequest::Exit);
        }
        Ok(())
    }
}
