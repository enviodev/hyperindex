//! One chain's processing: where its batches got to, what it has committed,
//! and what it says when it gets somewhere. Its fetching half is
//! `ChainFetch`, which owns the facts both read (`ProcessingFacts`).

use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Result;
use serde_json::json;

use super::batch::{Batch, ChainBeforeBatch, Prebuilt, ScannedHashes};
use super::checkpoints::{SafeCheckpointTracking, WrittenOnChain};
use crate::fetching::chain::ChainFetch;
use crate::fetching::fetch_state::Notice;
use crate::logger::{BoundLogger, Level};
use crate::sources::simulate::SimulateDelivery;

/// Block span over which a batch fully replaces the chain density estimate;
/// smaller batches blend in proportionally.
const DENSITY_BLEND_WINDOW: f64 = 100.;

/// Only ever said by a chain the crossing lifts the fetch ceiling of.
pub(crate) const REORG_THRESHOLD_ENTRY_MESSAGE: &str = "Indexing the latest blocks now. These can be reorged, so the indexer starts storing a history of every change to roll back with.";

/// Whether stored progress is past the chain's safe block, the head less the
/// reorg depth less one: the first block reorg detection compares is itself
/// reorgable. `read_reorg_checkpoints` in `storage/postgres/internal.rs`
/// selects chains by the same rule in SQL.
pub(crate) fn is_progress_in_reorg_threshold(
    progress_block_number: i64,
    source_block_number: i64,
    max_reorg_depth: i64,
) -> bool {
    max_reorg_depth > 0
        && source_block_number > 0
        && progress_block_number > source_block_number - max_reorg_depth - 1
}

pub(crate) fn log_notice(logger: &BoundLogger, notice: Notice) {
    match notice {
        Notice::SwitchedToClientSideFiltering {
            contract_name,
            address_count,
            threshold,
        } => logger.log(
            Level::TRACE,
            "Switching contract to client-side address filtering: registered address count crossed the server-side threshold.",
            &json!({"contractName": contract_name, "addressCount": address_count, "threshold": threshold}),
        ),
        Notice::SkippedInvalidAddress {
            contract_name,
            contract_address,
        } => logger.log(
            Level::WARN,
            "Skipping contract registration: Not a valid address for this chain's ecosystem.",
            &json!({"contractName": contract_name, "contractAddress": contract_address}),
        ),
        Notice::SkippedStoredDuplicate {
            contract_name,
            contract_address,
            registered_from_block,
            requested_from_block,
        } => logger.log(
            Level::WARN,
            "Skipping a stored address: it is already registered for this contract.",
            &json!({
                "contractName": contract_name,
                "contractAddress": contract_address,
                "registeredFromBlock": registered_from_block,
                "requestedFromBlock": requested_from_block,
            }),
        ),
    }
}

/// Whether trading the pre-threshold lag for the configured one lets a chain
/// fetch further: the last block it may fetch before against after.
fn lifts_ceiling(
    known_height: i64,
    end_block: Option<i64>,
    pre_threshold_block_lag: i64,
    block_lag: i64,
) -> bool {
    let ceiling = |block_lag: i64| {
        let head = 0.max(known_height - block_lag);
        end_block.map_or(head, |end_block| end_block.min(head))
    };
    ceiling(block_lag) > ceiling(pre_threshold_block_lag)
}

/// Where a chain finished indexing, the first time it gets there.
pub(crate) enum Finished {
    /// Terminal: the chain indexed everything it was configured to.
    EndBlock(i64),
    /// The history up to where blocks can still reorg.
    Backfill(i64),
}

/// How a rollback moves a chain.
pub(crate) enum RolledBackTo {
    /// Progress recomputed from the checkpoints left in the database.
    RecomputedProgress {
        block_number: i64,
        events_processed: f64,
    },
    /// Nothing of the chain's is above its floor: only back to the fork.
    ForkBlock(i64),
    Untouched,
}

/// A registration a rollback dropped, for storage to delete.
pub(crate) struct RolledBackAddress {
    pub(crate) chain_id: u64,
    pub(crate) address: Vec<u8>,
    pub(crate) contract_id: u32,
}

/// The chain's processing state, kept between the steps of the loop.
pub(crate) struct ChainState {
    pub(crate) committed_progress_block_number: i64,
    /// The time of the committed progress block itself.
    pub(crate) committed_progress_block_time: Option<i64>,
    pub(crate) num_events_processed: f64,
    pub(crate) safe_checkpoint_tracking: Option<SafeCheckpointTracking>,
    /// Latched once a batch's progress met the head known when it was made.
    pub(crate) is_progress_at_head: bool,
    /// Milliseconds since the epoch of the committed `ready_at`.
    pub(crate) ready_at: Option<f64>,
    /// Being finished stays true for the rest of the run, and is said once.
    pub(crate) reported_finished: bool,
    pub(crate) prebuilt: Option<Prebuilt>,
    pub(crate) parse_seconds: f64,
    pub(crate) reorg_count: u32,
    pub(crate) reorg_detected_block: Option<i64>,
    pub(crate) rollback_target_block: Option<i64>,
    pub(crate) progress_latency_ms: Option<i64>,
}

/// What a chain starts from.
pub(crate) struct ChainStart {
    pub(crate) committed_progress_block_time: Option<i64>,
    pub(crate) num_events_processed: f64,
    pub(crate) ready_at: Option<f64>,
    pub(crate) safe_checkpoint_tracking: Option<SafeCheckpointTracking>,
    /// A test indexer chain's `simulate` items no batch has run yet.
    pub(crate) simulate_delivery: Option<Arc<SimulateDelivery>>,
}

pub(crate) struct Chain {
    pub(crate) id: u64,
    pub(crate) fetch: Arc<ChainFetch>,
    state: Mutex<ChainState>,
    pub(crate) simulate_delivery: Option<Arc<SimulateDelivery>>,
}

impl Chain {
    pub(crate) fn new(fetch: Arc<ChainFetch>, start: ChainStart) -> Chain {
        let committed_progress_block_number = fetch.facts().processing_block_number;
        Chain {
            id: fetch.config.chain_id,
            state: Mutex::new(ChainState {
                committed_progress_block_number,
                committed_progress_block_time: start.committed_progress_block_time,
                num_events_processed: start.num_events_processed,
                safe_checkpoint_tracking: start.safe_checkpoint_tracking,
                is_progress_at_head: false,
                ready_at: start.ready_at,
                reported_finished: false,
                prebuilt: None,
                parse_seconds: 0.,
                reorg_count: 0,
                reorg_detected_block: None,
                rollback_target_block: None,
                progress_latency_ms: None,
            }),
            fetch,
            simulate_delivery: start.simulate_delivery,
        }
    }

    pub(crate) fn state(&self) -> MutexGuard<'_, ChainState> {
        self.state.lock().unwrap()
    }

    pub(crate) fn logger(&self) -> &BoundLogger {
        &self.fetch.logger
    }

    fn max_reorg_depth(&self) -> i64 {
        self.fetch.config.max_reorg_depth
    }

    pub(crate) fn processing_block_number(&self) -> i64 {
        self.fetch.facts().processing_block_number
    }

    fn set_processing_block_number(&self, block_number: i64) {
        self.fetch
            .set_facts(|facts| facts.processing_block_number = block_number);
    }

    pub(crate) fn is_in_reorg_threshold(&self) -> bool {
        self.fetch.facts().is_in_reorg_threshold
    }

    pub(crate) fn known_height(&self) -> i64 {
        self.fetch.known_height()
    }

    pub(crate) fn end_block(&self) -> Option<i64> {
        self.fetch.fetch_state().end_block
    }

    pub(crate) fn buffer_block_number(&self) -> i64 {
        self.fetch.fetch_state().buffer_block_number()
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.state().ready_at.is_some()
    }

    pub(crate) fn has_ready_item(&self) -> bool {
        let processing_block_number = self.processing_block_number();
        let fetch_state = self.fetch.fetch_state();
        fetch_state.is_actively_indexing(&self.fetch.chain_buffer, processing_block_number)
            && fetch_state.has_ready_item(&self.fetch.chain_buffer, processing_block_number)
    }

    pub(crate) fn is_fetching_at_head(&self) -> bool {
        self.fetch.fetch_state().is_fetching_at_head()
    }

    /// Frontier at the lagged head with nothing left to process: the moment
    /// the chain can cross into the reorg threshold.
    pub(crate) fn is_ready_to_enter_reorg_threshold(&self, processing_block_number: i64) -> bool {
        self.fetch.fetch_state().is_ready_to_enter_reorg_threshold(
            self.fetch.config.reorg_threshold_ready_tolerance,
            &self.fetch.chain_buffer,
            processing_block_number,
        )
    }

    /// Lower is further behind, and goes first in a batch.
    pub(crate) fn progress_percentage(&self) -> f64 {
        let processing_block_number = self.processing_block_number();
        self.fetch
            .fetch_state()
            .get_progress_percentage(&self.fetch.chain_buffer, processing_block_number)
    }

    /// Whether the chain's writes need history: only what a rollback could
    /// still reach.
    pub(crate) fn should_save_history(&self) -> bool {
        self.fetch.config.should_rollback_on_reorg
            && self.max_reorg_depth() > 0
            && self.is_in_reorg_threshold()
    }

    pub(crate) fn has_processed_to_end_block(&self) -> bool {
        let committed = self.state().committed_progress_block_number;
        self.end_block()
            .is_some_and(|end_block| committed >= end_block)
    }

    /// Caught up as judged by persisted values alone: progress reached the
    /// end block, or the head less the configured lag. Unlike
    /// `is_fetching_at_head` it doesn't move when a fresh height lands.
    fn is_durably_caught_up(&self) -> bool {
        let committed = self.state().committed_progress_block_number;
        let known_height = self.known_height();
        let at_end_block = self
            .end_block()
            .is_some_and(|end_block| committed >= end_block);
        let at_head =
            known_height > 0 && committed >= 0.max(known_height - self.fetch.config.block_lag);
        at_end_block || at_head
    }

    /// Indexed everything there was to index: reached its end block, or its
    /// progress reached the head.
    pub(crate) fn has_caught_up(&self) -> bool {
        self.state().is_progress_at_head || self.is_durably_caught_up()
    }

    /// Reached the head on a chain with no end block: auto-exit found no
    /// event in the start to head range.
    pub(crate) fn is_at_head_without_end_block(&self) -> bool {
        self.state().is_progress_at_head && self.end_block().is_none()
    }

    pub(crate) fn take_finished(&self) -> Option<Finished> {
        if self.state().reported_finished {
            return None;
        }
        let finished = match (self.end_block(), self.has_processed_to_end_block()) {
            (Some(end_block), true) => Some(Finished::EndBlock(end_block)),
            _ if self.has_caught_up() => None,
            _ => return None,
        };
        let mut state = self.state();
        state.reported_finished = true;
        // A chain resumed with its `ready_at` committed finished its backfill
        // in an earlier run. Being at the end block is said on every run.
        finished.or_else(|| {
            state
                .ready_at
                .is_none()
                .then_some(Finished::Backfill(state.committed_progress_block_number))
        })
    }

    /// The highest block below the one reorg detection compares from.
    pub(crate) fn highest_block_below_threshold(&self) -> i64 {
        0.max(self.known_height() - self.max_reorg_depth() - 1)
    }

    /// The scanned block numbers still inside the reorg threshold, below
    /// `block_number`.
    pub(crate) fn threshold_block_numbers_below(&self, block_number: i64) -> Vec<i64> {
        self.fetch
            .chain_buffer
            .get_block_hashes(
                0.max(self.known_height() - self.max_reorg_depth()),
                block_number,
            )
            .block_numbers
    }

    /// Whether crossing into the reorg threshold gives the chain more to
    /// index: the last block it may fetch after against the last it may now.
    pub(crate) fn reorg_threshold_lifts_ceiling(&self) -> bool {
        let fetch_state = self.fetch.fetch_state();
        lifts_ceiling(
            fetch_state.known_height,
            fetch_state.end_block,
            fetch_state.block_lag,
            self.fetch.config.block_lag,
        )
    }

    /// Lifts the pre-threshold lag to the configured one.
    pub(crate) fn enter_reorg_threshold(&self) {
        self.fetch
            .set_facts(|facts| facts.is_in_reorg_threshold = true);
        self.fetch.fetch_state().block_lag = self.fetch.config.block_lag;
    }

    /// The chain as a batch begins: the frontier as it stood, while responses
    /// keep advancing the fetch state.
    pub(crate) fn before_batch(&self) -> ChainBeforeBatch {
        // The bound before the height: a response landing between the reads
        // raises both, and the hashes below must cover every block the batch
        // takes.
        let buffer_block_number = self.buffer_block_number();
        let known_height = self.known_height();
        let hashed = self.fetch.chain_buffer.get_block_hashes(
            0.max(known_height - self.max_reorg_depth()),
            known_height + 1,
        );
        let scanned_hashes = ScannedHashes {
            block_numbers: hashed.block_numbers,
            hashes: hashed.hashes,
            checkpoint_every_block: self.fetch.config.should_rollback_on_reorg,
        };
        let should_save_history = self.should_save_history();
        let mut state = self.state();
        ChainBeforeBatch {
            chain_id: self.id,
            buffer: self.fetch.chain_buffer.clone(),
            buffer_block_number,
            progress_percentage: self.progress_percentage(),
            progress_block_number: self.processing_block_number(),
            scanned_hashes,
            source_block_number: known_height,
            total_events_processed: state.num_events_processed,
            block_lag: self.fetch.config.block_lag,
            should_save_history,
            prebuilt: state.prebuilt.take(),
        }
    }

    /// Moves the read position past the batch's items.
    pub(crate) fn advance_after_batch(&self, batch: &Batch) {
        if let Some(after) = batch.progressed(self.id) {
            self.set_processing_block_number(after.progress_block_number);
        }
    }

    /// Commits a processed batch's progress for this chain.
    pub(crate) fn apply_batch_progress(&self, batch: &Batch) {
        let Some(after) = batch.progressed(self.id) else {
            return;
        };
        if let Some(timestamp) = batch
            .last_item_block(self.id)
            .and_then(|block| self.fetch.chain_buffer.get_block_timestamp(block, false))
        {
            #[expect(
                clippy::disallowed_methods,
                reason = "latency is against the block's own wall-clock timestamp, which no Clock keeps"
            )]
            let now = std::time::SystemTime::now();
            let now_ms = now
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |elapsed| {
                    i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
                });
            self.state().progress_latency_ms = Some(now_ms - timestamp * 1000);
        }

        {
            let mut fetch_state = self.fetch.fetch_state();
            if fetch_state.first_event_block.is_none() {
                if let Some(first) = batch.checkpoints.first_item_block(self.id) {
                    fetch_state.first_event_block = Some(first);
                }
            }
        }

        let known_height = self.known_height();
        let mut state = self.state();
        // Chain-wide density: seeded with the batch's own events per block,
        // then blended by the batch's block span.
        let delta_blocks = after.progress_block_number - state.committed_progress_block_number;
        if delta_blocks > 0 {
            let delta_events = after.total_events_processed - state.num_events_processed;
            let density = self.fetch.facts().chain_density;
            if density.is_some() || delta_events > 0. {
                let batch_density = delta_events / delta_blocks as f64;
                let blended = match density {
                    None => batch_density,
                    Some(old) => {
                        let alpha = 1f64.min(delta_blocks as f64 / DENSITY_BLEND_WINDOW);
                        old * (1. - alpha) + batch_density * alpha
                    }
                };
                self.fetch
                    .set_facts(|facts| facts.chain_density = Some(blended));
            }
        }

        state.committed_progress_block_number = after.progress_block_number;
        state.committed_progress_block_time = after.progress_block_time;
        self.set_processing_block_number(
            self.processing_block_number()
                .max(after.progress_block_number),
        );
        state.num_events_processed = after.total_events_processed;
        // Processed blocks' rows are no longer needed. Their blocks stay while
        // inside the reorg window, whose hashes reorg detection compares.
        let buffer = &self.fetch.chain_buffer;
        buffer.remove_transaction_data_in_block_range(0, after.progress_block_number);
        buffer.remove_blocks_in_block_range(
            0,
            after
                .progress_block_number
                .min(known_height - self.max_reorg_depth() - 1),
        );
        state.is_progress_at_head |= after.is_progress_at_head_when_batch_created;
    }

    /// Tracks the chain's checkpoints among those a write committed.
    pub(crate) fn record_written_checkpoints(&self, written: &WrittenOnChain) {
        let known_height = self.known_height();
        if let Some(tracking) = self.state().safe_checkpoint_tracking.as_mut() {
            tracking.update_on_write(known_height, written);
        }
    }

    /// Restores the events-processed counter an uncommitted rollback took
    /// from, before the next rollback takes from it again.
    pub(crate) fn prepare_reorg(&self, events_processed_diff: Option<f64>) {
        if let Some(diff) = events_processed_diff {
            self.state().num_events_processed += diff;
        }
    }

    fn rollback_to(&self, target_block_number: i64) -> Result<Vec<RolledBackAddress>> {
        self.state().prebuilt = None;
        let rolled_back = self
            .fetch
            .fetch_state()
            .rollback(&self.fetch.address_store, target_block_number)
            .map_err(anyhow::Error::msg)?;
        // Everything above the target is refetched: a hash kept of it would
        // compare the refetch against a fork the rollback disproved.
        let buffer = &self.fetch.chain_buffer;
        buffer.remove_transaction_data_in_block_range(target_block_number + 1, i64::MAX);
        buffer.remove_blocks_in_block_range(target_block_number + 1, i64::MAX);
        Ok(rolled_back
            .into_iter()
            .map(|address| RolledBackAddress {
                chain_id: self.id,
                address: address.address.clone(),
                contract_id: address.contract_id,
            })
            .collect())
    }

    /// Rewinds progress to a reorg target, re-reading the time of the block
    /// it lands on. A target at the progress block leaves both alone.
    fn rollback_committed_progress(&self, block_number: i64) {
        let mut state = self.state();
        if block_number != state.committed_progress_block_number {
            state.committed_progress_block_number = block_number;
            state.committed_progress_block_time = self
                .fetch
                .chain_buffer
                .get_block_timestamp(block_number, false);
        }
    }

    /// Returns the registrations storage deletes with the chain's rows.
    pub(crate) fn rollback(&self, rolled_back_to: RolledBackTo) -> Result<Vec<RolledBackAddress>> {
        match rolled_back_to {
            RolledBackTo::RecomputedProgress {
                block_number,
                events_processed,
            } => {
                // A rollback only takes a chain back: one an unwritten rollback
                // already took below its checkpoints stays there.
                let new_progress = {
                    let mut state = self.state();
                    let new_progress = block_number.min(state.committed_progress_block_number);
                    state.num_events_processed -= events_processed;
                    if let Some(tracking) = state.safe_checkpoint_tracking.as_mut() {
                        tracking.rollback(new_progress);
                    }
                    new_progress
                };
                let rolled_back = self.rollback_to(new_progress)?;
                self.rollback_committed_progress(new_progress);
                self.set_processing_block_number(new_progress);
                Ok(rolled_back)
            }
            RolledBackTo::ForkBlock(fork_block) => {
                // Rewinds the stores too: a stale hash would re-trigger the
                // same reorg.
                let rolled_back = self.rollback_to(fork_block)?;
                let committed = self.state().committed_progress_block_number;
                self.rollback_committed_progress(committed.min(fork_block));
                self.set_processing_block_number(self.processing_block_number().min(fork_block));
                Ok(rolled_back)
            }
            RolledBackTo::Untouched => Ok(Vec::new()),
        }
    }

    pub(crate) fn record_reorg_detected(&self, block_number: i64) {
        let mut state = self.state();
        state.reorg_count += 1;
        state.reorg_detected_block = Some(block_number);
    }
}

#[cfg(test)]
mod tests {
    use super::lifts_ceiling;

    // The head at 1000, held 200 blocks short of it before the threshold.
    #[test]
    fn crossing_the_threshold_lifts_the_ceiling_only_where_the_lag_held_the_chain_back() {
        assert_eq!(
            [
                // Runs to the head, so crossing is what lets it get there.
                lifts_ceiling(1000, None, 200, 0),
                // An end block above the held frontier: crossing opens the rest.
                lifts_ceiling(1000, Some(900), 200, 0),
                // An end block below it was never held back by the lag.
                lifts_ceiling(1000, Some(600), 200, 0),
                // No reorg depth, or no rollback, so no lag to lift.
                lifts_ceiling(1000, None, 0, 0),
            ],
            [true, true, false, false]
        );
    }
}
