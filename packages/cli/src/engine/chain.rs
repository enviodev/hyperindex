//! One chain's processing: where its batches got to, what it has committed,
//! and what it says when it gets somewhere. Its state is a `ChainState`, its
//! handles (buffer, sources, config) the fetching `Chain`.

use anyhow::Result;
use serde_json::json;

use super::batch::{Batch, ChainBeforeBatch, ScannedHashes};
use super::checkpoints::WrittenOnChain;
use super::rollback::ProgressDiff;
use super::state::ChainState;
use crate::fetching::chain::Chain;
use crate::fetching::fetch_state::Notice;
use crate::logger::{BoundLogger, Level};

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
    /// Progress recomputed from the checkpoints left in the database (see
    /// `ChainState::progress_below_removed`).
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

impl ChainState {
    pub(crate) fn is_ready(&self) -> bool {
        self.ready_at.is_some()
    }

    pub(crate) fn has_ready_item(&self, chain: &Chain) -> bool {
        self.fetch
            .is_actively_indexing(&chain.chain_buffer, self.processing_block_number)
            && self
                .fetch
                .has_ready_item(&chain.chain_buffer, self.processing_block_number)
    }

    /// Frontier at the lagged head with nothing left to process: the moment
    /// the chain can cross into the reorg threshold.
    pub(crate) fn is_ready_to_enter_reorg_threshold(
        &self,
        chain: &Chain,
        processing_block_number: i64,
    ) -> bool {
        self.fetch.is_ready_to_enter_reorg_threshold(
            chain.config.reorg_threshold_ready_tolerance,
            &chain.chain_buffer,
            processing_block_number,
        )
    }

    /// Lower is further behind, and goes first in a batch.
    pub(crate) fn progress_percentage(&self, chain: &Chain) -> f64 {
        self.fetch
            .get_progress_percentage(&chain.chain_buffer, self.processing_block_number)
    }

    /// Whether the chain's writes need history: only what a rollback could
    /// still reach.
    pub(crate) fn should_save_history(&self, chain: &Chain) -> bool {
        chain.config.should_rollback_on_reorg
            && chain.config.max_reorg_depth > 0
            && self.is_in_reorg_threshold
    }

    pub(crate) fn has_processed_to_end_block(&self) -> bool {
        self.fetch
            .end_block
            .is_some_and(|end_block| self.committed_progress_block_number >= end_block)
    }

    /// Caught up as judged by persisted values alone: progress reached the
    /// end block, or the head less the configured lag. Unlike
    /// `is_fetching_at_head` it doesn't move when a fresh height lands.
    fn is_durably_caught_up(&self, chain: &Chain) -> bool {
        let committed = self.committed_progress_block_number;
        let known_height = self.fetch.known_height;
        let at_head = known_height > 0 && committed >= 0.max(known_height - chain.config.block_lag);
        self.has_processed_to_end_block() || at_head
    }

    /// Indexed everything there was to index: reached its end block, or its
    /// progress reached the head.
    pub(crate) fn has_caught_up(&self, chain: &Chain) -> bool {
        self.is_progress_at_head || self.is_durably_caught_up(chain)
    }

    /// Reached the head on a chain with no end block: auto-exit found no
    /// event in the start to head range.
    pub(crate) fn is_at_head_without_end_block(&self) -> bool {
        self.is_progress_at_head && self.fetch.end_block.is_none()
    }

    pub(crate) fn take_finished(&mut self, chain: &Chain) -> Option<Finished> {
        if self.reported_finished {
            return None;
        }
        let finished = match (self.fetch.end_block, self.has_processed_to_end_block()) {
            (Some(end_block), true) => Some(Finished::EndBlock(end_block)),
            _ if self.has_caught_up(chain) => None,
            _ => return None,
        };
        self.reported_finished = true;
        // A chain resumed with its `ready_at` committed finished its backfill
        // in an earlier run. Being at the end block is said on every run.
        finished.or_else(|| {
            self.ready_at
                .is_none()
                .then_some(Finished::Backfill(self.committed_progress_block_number))
        })
    }

    /// The highest block below the one reorg detection compares from.
    pub(crate) fn highest_block_below_threshold(&self, chain: &Chain) -> i64 {
        0.max(self.fetch.known_height - chain.config.max_reorg_depth - 1)
    }

    /// The scanned block numbers still inside the reorg threshold, below
    /// `block_number`.
    pub(crate) fn threshold_block_numbers_below(
        &self,
        chain: &Chain,
        block_number: i64,
    ) -> Vec<i64> {
        chain
            .chain_buffer
            .get_block_hashes(
                0.max(self.fetch.known_height - chain.config.max_reorg_depth),
                block_number,
            )
            .block_numbers
    }

    /// Whether crossing into the reorg threshold gives the chain more to
    /// index: the last block it may fetch after against the last it may now.
    pub(crate) fn reorg_threshold_lifts_ceiling(&self, chain: &Chain) -> bool {
        lifts_ceiling(
            self.fetch.known_height,
            self.fetch.end_block,
            self.fetch.block_lag,
            chain.config.block_lag,
        )
    }

    /// Lifts the pre-threshold lag to the configured one.
    pub(crate) fn enter_reorg_threshold(&mut self, chain: &Chain) {
        self.is_in_reorg_threshold = true;
        self.fetch.block_lag = chain.config.block_lag;
    }

    /// The chain as a batch begins: the frontier as it stood, while responses
    /// keep advancing the fetch state.
    pub(crate) fn before_batch(&mut self, chain: &Chain) -> ChainBeforeBatch {
        let buffer_block_number = self.fetch.buffer_block_number();
        let known_height = self.fetch.known_height;
        let hashed = chain.chain_buffer.get_block_hashes(
            0.max(known_height - chain.config.max_reorg_depth),
            known_height + 1,
        );
        let scanned_hashes = ScannedHashes {
            block_numbers: hashed.block_numbers,
            hashes: hashed.hashes,
            checkpoint_every_block: chain.config.should_rollback_on_reorg,
        };
        ChainBeforeBatch {
            chain_id: chain.config.chain_id,
            buffer: chain.chain_buffer.clone(),
            buffer_block_number,
            progress_percentage: self.progress_percentage(chain),
            progress_block_number: self.processing_block_number,
            scanned_hashes,
            source_block_number: known_height,
            total_events_processed: self.num_events_processed,
            block_lag: chain.config.block_lag,
            should_save_history: self.should_save_history(chain),
            prebuilt: self.prebuilt.take(),
        }
    }

    /// Moves the read position past the batch's items.
    pub(crate) fn advance_after_batch(&mut self, chain: &Chain, batch: &Batch) {
        if let Some(after) = batch.progressed(chain.config.chain_id) {
            self.processing_block_number = after.progress_block_number;
        }
    }

    /// Commits a processed batch's progress for this chain.
    pub(crate) fn apply_batch_progress(&mut self, chain: &Chain, batch: &Batch) {
        let chain_id = chain.config.chain_id;
        let Some(after) = batch.progressed(chain_id) else {
            return;
        };
        if let Some(timestamp) = batch
            .last_item_block(chain_id)
            .and_then(|block| chain.chain_buffer.get_block_timestamp(block, false))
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
            self.counters.progress_latency_ms = Some(now_ms - timestamp * 1000);
        }

        if self.fetch.first_event_block.is_none()
            && let Some(first) = batch.checkpoints.first_item_block(chain_id)
        {
            self.fetch.first_event_block = Some(first);
        }

        // Chain-wide density: seeded with the batch's own events per block,
        // then blended by the batch's block span.
        let delta_blocks = after.progress_block_number - self.committed_progress_block_number;
        if delta_blocks > 0 {
            let delta_events = after.total_events_processed - self.num_events_processed;
            if self.chain_density.is_some() || delta_events > 0. {
                let batch_density = delta_events / delta_blocks as f64;
                self.chain_density = Some(match self.chain_density {
                    None => batch_density,
                    Some(old) => {
                        let alpha = 1f64.min(delta_blocks as f64 / DENSITY_BLEND_WINDOW);
                        old * (1. - alpha) + batch_density * alpha
                    }
                });
            }
        }

        self.committed_progress_block_number = after.progress_block_number;
        self.committed_progress_block_time = after.progress_block_time;
        self.processing_block_number = self
            .processing_block_number
            .max(after.progress_block_number);
        self.num_events_processed = after.total_events_processed;
        // Processed blocks' rows are no longer needed. Their blocks stay while
        // inside the reorg window, whose hashes reorg detection compares.
        let buffer = &chain.chain_buffer;
        buffer.remove_transaction_data_in_block_range(0, after.progress_block_number);
        buffer.remove_blocks_in_block_range(
            0,
            after
                .progress_block_number
                .min(self.fetch.known_height - chain.config.max_reorg_depth - 1),
        );
        self.is_progress_at_head |= after.is_progress_at_head_when_batch_created;
    }

    /// Tracks the chain's checkpoints among those a write committed.
    pub(crate) fn record_written_checkpoints(&mut self, written: &WrittenOnChain) {
        let known_height = self.fetch.known_height;
        if let Some(tracking) = self.safe_checkpoint_tracking.as_mut() {
            tracking.update_on_write(known_height, written);
        }
    }

    /// Restores the events-processed counter an uncommitted rollback took
    /// from, before the next rollback takes from it again.
    pub(crate) fn prepare_reorg(&mut self, events_processed_diff: Option<f64>) {
        if let Some(diff) = events_processed_diff {
            self.num_events_processed += diff;
        }
    }

    /// Where a rollback removing `diff` leaves the chain's progress. The blocks
    /// between the last checkpoint kept and the first one removed carried no
    /// items on the chain as it was read, but nothing says that chain still
    /// stands there: one a sibling's reorg takes back can have a reorg of its
    /// own. So progress lands on the last block known to hold, the fork the
    /// chain's own depth search found or else its last kept checkpoint, and
    /// never below what can't reorg any more.
    pub(crate) fn progress_below_removed(
        &self,
        chain: &Chain,
        diff: &ProgressDiff,
        fork_block: Option<i64>,
    ) -> i64 {
        let below_removed = diff.first_removed_block - 1;
        match fork_block {
            Some(fork_block) if fork_block <= below_removed => fork_block,
            Some(_) | None => self
                .last_final_block(chain)
                .max(diff.last_kept_block.unwrap_or(0))
                .min(below_removed),
        }
    }

    /// The highest block that can't reorg any more, or the one before the
    /// chain's start.
    fn last_final_block(&self, chain: &Chain) -> i64 {
        self.highest_block_below_threshold(chain)
            .max(self.fetch.start_block - 1)
    }

    /// The highest block up to `block_number` the next page can be checked
    /// against: one with a stored hash, or one that can't reorg any more. It is
    /// below `block_number` where a block handler ran on a block no source
    /// read, whose checkpoint has no hash.
    fn last_comparable_block(&self, chain: &Chain, block_number: i64) -> i64 {
        let last_final_block = self.last_final_block(chain);
        chain
            .chain_buffer
            .get_block_hashes(last_final_block + 1, block_number + 1)
            .block_numbers
            .last()
            .copied()
            .unwrap_or_else(|| last_final_block.min(block_number))
    }

    /// Fetching goes back to a block the refetch is checked against, or a reorg
    /// below the target would pass unseen. Items at or below the progress block
    /// are not processed again.
    fn rollback_to(
        &mut self,
        chain: &Chain,
        target_block_number: i64,
    ) -> Result<Vec<RolledBackAddress>> {
        self.prebuilt = None;
        let refetch_after = self.last_comparable_block(chain, target_block_number);
        let rolled_back = self
            .fetch
            .rollback(&chain.address_store, refetch_after)
            .map_err(anyhow::Error::msg)?;
        // Everything above the target is refetched: a hash kept of it would
        // compare the refetch against a fork the rollback disproved.
        let buffer = &chain.chain_buffer;
        buffer.remove_transaction_data_in_block_range(target_block_number + 1, i64::MAX);
        buffer.remove_blocks_in_block_range(target_block_number + 1, i64::MAX);
        Ok(rolled_back
            .into_iter()
            .map(|address| RolledBackAddress {
                chain_id: chain.config.chain_id,
                address: address.address.clone(),
                contract_id: address.contract_id,
            })
            .collect())
    }

    /// Rewinds progress to a reorg target, re-reading the time of the block
    /// it lands on. A target at the progress block leaves both alone.
    fn rollback_committed_progress(&mut self, chain: &Chain, block_number: i64) {
        if block_number != self.committed_progress_block_number {
            self.committed_progress_block_number = block_number;
            self.committed_progress_block_time =
                chain.chain_buffer.get_block_timestamp(block_number, false);
        }
    }

    /// Returns the registrations storage deletes with the chain's rows.
    pub(crate) fn rollback(
        &mut self,
        chain: &Chain,
        rolled_back_to: RolledBackTo,
    ) -> Result<Vec<RolledBackAddress>> {
        match rolled_back_to {
            RolledBackTo::RecomputedProgress {
                block_number,
                events_processed,
            } => {
                // A rollback only takes a chain back: one an unwritten rollback
                // already took below its checkpoints stays there.
                let new_progress = block_number.min(self.committed_progress_block_number);
                self.num_events_processed -= events_processed;
                if let Some(tracking) = self.safe_checkpoint_tracking.as_mut() {
                    tracking.rollback(new_progress);
                }
                let rolled_back = self.rollback_to(chain, new_progress)?;
                self.rollback_committed_progress(chain, new_progress);
                self.processing_block_number = new_progress;
                Ok(rolled_back)
            }
            RolledBackTo::ForkBlock(fork_block) => {
                // Rewinds the stores too: a stale hash would re-trigger the
                // same reorg.
                let rolled_back = self.rollback_to(chain, fork_block)?;
                let committed = self.committed_progress_block_number;
                self.rollback_committed_progress(chain, committed.min(fork_block));
                self.processing_block_number = self.processing_block_number.min(fork_block);
                Ok(rolled_back)
            }
            RolledBackTo::Untouched => Ok(Vec::new()),
        }
    }

    pub(crate) fn record_reorg_detected(&mut self, block_number: i64) {
        self.counters.reorg_count += 1;
        self.counters.reorg_detected_block = Some(block_number);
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
