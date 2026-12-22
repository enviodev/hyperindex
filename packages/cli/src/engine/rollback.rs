//! Rolling back on a reorg, decided with no I/O: find how deep it goes, wait
//! for the batches in flight, drain the writes owed, read where storage lands,
//! rewind every chain, then hand JavaScript what it restores. Its executor is
//! `rollback_executor.rs`.

use std::collections::BTreeMap;

use serde_json::json;

use super::chain::RolledBackTo;
use super::commits::{
    AddressKey, ChainProgress, Frontier, PendingRollback, RollbackFloors, Sequence,
};
use super::state::{IndexerState, Reorg};
use super::tasks::{Failure, Lent, Task};
use crate::logger::Level;

/// What a rollback has rewound, kept until JavaScript has loaded what it
/// restores: then it becomes the pending rollback the next write carries.
#[derive(Debug, PartialEq)]
pub(crate) struct RolledBack {
    /// The reorged chain's handler thread, whose next batch carries it.
    thread_index: usize,
    floors: RollbackFloors,
    progress: Vec<ChainProgress>,
    removed_addresses: Vec<AddressKey>,
    diff_blocks: Vec<(u64, i64)>,
    events_processed_diff: BTreeMap<u64, f64>,
}

/// Where storage keeps the rollback's target, and what it reads against.
pub(crate) struct RollbackRead {
    pub(crate) reorg_chain_id: u64,
    pub(crate) target_block_number: i64,
    sequence: Sequence,
    chain_ids: Vec<u64>,
    /// The reorg chain's committed checkpoint: the floor when storage keeps
    /// no checkpoint the rollback can revert, so every committed batch stays.
    committed_position: i64,
    /// A rollback not yet written is superseded: its floors and this one's
    /// merge, so the diff read covers what it would have deleted.
    pending_floors: Option<RollbackFloors>,
}

impl RollbackRead {
    /// The floors for the checkpoint storage found at the target, if any.
    pub(crate) fn floors(&self, floor_checkpoint_id: Option<i64>) -> RollbackFloors {
        let floors = RollbackFloors::new(
            self.sequence,
            &self.chain_ids,
            self.reorg_chain_id,
            floor_checkpoint_id.unwrap_or(self.committed_position),
            self.target_block_number,
        );
        match &self.pending_floors {
            Some(pending) => {
                let mut merged = pending.clone();
                merged.merge(&floors);
                merged
            }
            None => floors,
        }
    }
}

/// A chain's committed progress as storage recomputes it below the floors.
pub(crate) struct ProgressDiff {
    pub(crate) chain_id: u64,
    pub(crate) progress_block: i64,
    pub(crate) events_processed: f64,
}

/// What storage answered for a `RollbackRead`.
pub(crate) struct RollbackReadDone {
    pub(crate) floors: RollbackFloors,
    pub(crate) progress_diffs: Vec<ProgressDiff>,
}

/// What JavaScript reloads: the rows below `bounds`, and every chain's
/// progress after the rollback.
pub(crate) struct LoadRollback {
    /// The reorged chain's handler thread.
    pub(crate) thread_index: usize,
    pub(crate) bounds: Frontier,
    /// The chains whose committed progress moved, where it stands now.
    pub(crate) progressed: Vec<ChainProgress>,
    /// By chain id: each of the thread's chains' committed progress block, after and before.
    pub(crate) committed_blocks: Vec<(u64, i64)>,
    pub(crate) blocks_before: Vec<(u64, i64)>,
}

impl IndexerState {
    /// A response's hash differs from the stored one at `block_number` on a
    /// chain that rolls back: fetching pauses, nothing in flight lands, the
    /// batch and contractRegister work started on the state the rollback
    /// changes is dropped, and the chain's sources are asked how deep the
    /// reorg goes. What a pending rollback took from each events counter is
    /// given back first, before this one takes again.
    pub(super) fn detect_reorg(&mut self, lent: &Lent, chain_index: usize, block_number: i64) {
        let chain = &lent.chains[chain_index];
        self.chains[chain_index].record_reorg_detected(block_number);
        self.reorg = Reorg::FindingDepth {
            chain_id: chain.config.chain_id,
        };
        self.invalidate_inflight_fetches();
        self.reorg_epoch += 1;
        self.chain_move = None;
        self.abandon_storage_waits(lent.now_ms);
        let thread = &self.handler_threads[self.handler_thread_of(chain_index)];
        if let Some(pending) = &thread.pending_rollback {
            for (chain, chain_state) in lent.chains.iter().zip(&mut self.chains) {
                let diff = pending.events_processed_diff.get(&chain.config.chain_id);
                chain_state.prepare_reorg(diff.copied());
            }
        }
        // Settled here, or the rollback would count as a stall on fetching.
        self.settle_fetch_stalls(lent.now_ms);
        // The reorg block itself always rolls back: sources may disagree on
        // the head's hash.
        self.tasks.push(Task::FindReorgDepth {
            chain_index,
            scanned: self.chains[chain_index].threshold_block_numbers_below(chain, block_number),
            is_realtime: self.is_realtime(),
        });
    }

    /// `target_block_number` is the last scanned block whose hash still
    /// matches; with none, the highest block below the reorg threshold.
    pub(super) fn found_reorg_depth(
        &mut self,
        lent: &Lent,
        chain_index: usize,
        target_block_number: Option<i64>,
    ) {
        let chain = &lent.chains[chain_index];
        let chain_id = chain.config.chain_id;
        if self.stopped || self.reorg != (Reorg::FindingDepth { chain_id }) {
            return;
        }
        let target_block_number = target_block_number
            .unwrap_or_else(|| self.chains[chain_index].highest_block_below_threshold(chain));
        self.reorg = Reorg::FoundDepth {
            chain_id,
            target_block_number,
        };
        if !self.is_processing_idle() {
            lent.logger.log(
                Level::TRACE,
                "Waiting for batch to finish processing before executing rollback",
                &json!({}),
            );
        }
        self.advance_rollback(lent);
    }

    fn reorged_handler_thread(&self, lent: &Lent, chain_id: u64) -> usize {
        lent.chain_index(chain_id)
            .map_or(0, |chain_index| self.handler_thread_of(chain_index))
    }

    /// Moves the reorg being resolved on as far as it goes without I/O: once
    /// the batches in flight end, the rollback starts; once the writes owed
    /// land, storage is read.
    pub(super) fn advance_rollback(&mut self, lent: &Lent) {
        if self.stopped {
            return;
        }
        if let Reorg::FoundDepth {
            chain_id,
            target_block_number,
        } = self.reorg
        {
            if !self.is_processing_idle() {
                return;
            }
            lent.logger
                .with_fields(&rollback_fields(chain_id, target_block_number))
                .log(Level::INFO, "Started rollback on reorg", &json!({}));
            if let Some(chain_index) = lent.chain_index(chain_id) {
                self.chains[chain_index].counters.rollback_target_block = Some(target_block_number);
            }
            self.reorg = Reorg::Draining {
                chain_id,
                target_block_number,
                started_ms: lent.now_ms,
            };
            // Nothing more of the chains it may take back is sent until its
            // write commits. Everything queued before it lands first: the
            // target checkpoint, the progress diff and the restored rows are
            // read from one state of storage.
            self.tasks.push(Task::TellRollbackStarted {
                thread_index: self.reorged_handler_thread(lent, chain_id),
                chain_id,
            });
        }
        if let Reorg::Draining {
            chain_id,
            target_block_number,
            started_ms,
        } = self.reorg
        {
            if !self.commits_idle() {
                return;
            }
            let thread = &self.handler_threads[self.reorged_handler_thread(lent, chain_id)];
            let pending_floors = thread
                .pending_rollback
                .as_ref()
                .map(|pending| pending.floors.clone());
            self.reorg = Reorg::ReadingRollbackFromStorage {
                chain_id,
                target_block_number,
                started_ms,
            };
            self.tasks.push(Task::ReadRollback(RollbackRead {
                reorg_chain_id: chain_id,
                target_block_number,
                sequence: lent.history_policy.sequence,
                chain_ids: lent
                    .chains
                    .iter()
                    .map(|chain| chain.config.chain_id)
                    .collect(),
                committed_position: self.commits.ids.committed_position(chain_id),
                pending_floors,
            }));
        }
    }

    /// Rewinds every chain to where storage's diff and the floors put it.
    pub(super) fn apply_rollback_read(&mut self, lent: &Lent, read: RollbackReadDone) {
        let Reorg::ReadingRollbackFromStorage {
            chain_id: reorg_chain_id,
            target_block_number,
            started_ms,
        } = self.reorg
        else {
            return;
        };
        if self.stopped {
            return;
        }
        let RollbackReadDone {
            floors,
            progress_diffs,
        } = read;
        let logger = lent
            .logger
            .with_fields(&rollback_fields(reorg_chain_id, target_block_number));
        let events_processed_diff: BTreeMap<u64, f64> = progress_diffs
            .iter()
            .map(|diff| (diff.chain_id, diff.events_processed))
            .collect();
        let mut progress = Vec::new();
        let mut blocks_before = Vec::new();
        let mut removed_addresses = Vec::new();
        for (chain, chain_state) in lent.chains.iter().zip(&mut self.chains) {
            let chain_id = chain.config.chain_id;
            let from_block = chain_state.committed_progress_block_number;
            let diff = progress_diffs.iter().find(|diff| diff.chain_id == chain_id);
            let fork_block = floors.fork_blocks.get(&chain_id).copied();
            let rolled_back_to = match (diff, fork_block) {
                (Some(diff), fork_block) => RolledBackTo::RecomputedProgress {
                    block_number: fork_block
                        .map_or(diff.progress_block, |fork| diff.progress_block.min(fork)),
                    events_processed: diff.events_processed,
                },
                (None, Some(fork_block)) => RolledBackTo::ForkBlock(fork_block),
                (None, None) => RolledBackTo::Untouched,
            };
            let removed = match chain_state.rollback(chain, rolled_back_to) {
                Ok(removed) => removed,
                Err(error) => {
                    self.fail(lent, Failure::unexpected(format!("{error:#}")));
                    return;
                }
            };
            removed_addresses.extend(removed.into_iter().map(|address| AddressKey {
                chain_id: address.chain_id,
                address: address.address,
                contract_id: address.contract_id,
            }));
            let to_block = chain_state.committed_progress_block_number;
            if from_block != to_block {
                progress.push(ChainProgress {
                    chain_id,
                    progress_block: to_block,
                    progress_block_time: chain_state.committed_progress_block_time,
                    source_block: chain_state.fetch.known_height,
                    events_processed: chain_state.num_events_processed,
                });
                blocks_before.push((chain_id, from_block));
                logger.log(
                    Level::INFO,
                    "Rollbacked",
                    &json!({
                        "chainId": chain_id,
                        "fromBlock": from_block,
                        "toBlock": to_block,
                        "rollbackedEvents": events_processed_diff.get(&chain_id).copied().unwrap_or(0.),
                    }),
                );
            }
        }
        // A rollback stays within the reorged chain's thread: one that can
        // reach other chains' rows has every chain on one thread.
        let thread_index = self.reorged_handler_thread(lent, reorg_chain_id);
        let committed_blocks: Vec<(u64, i64)> = self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .map(|&chain_index| {
                (
                    lent.chains[chain_index].config.chain_id,
                    self.chains[chain_index].committed_progress_block_number,
                )
            })
            .collect();
        // Where the rollback left each chain the floors name: the block its
        // diff checkpoint records.
        let diff_blocks: Vec<(u64, i64)> = committed_blocks
            .iter()
            .copied()
            .filter(|(chain_id, _)| floors.checkpoints.contains_key(chain_id))
            .collect();
        self.tasks.push(Task::LoadRollback(LoadRollback {
            thread_index,
            bounds: floors.checkpoints.clone(),
            progressed: progress.clone(),
            committed_blocks,
            blocks_before,
        }));
        self.reorg = Reorg::LoadingRollbackInJavaScript {
            started_ms,
            rolled_back: Box::new(RolledBack {
                thread_index,
                floors,
                progress,
                removed_addresses,
                diff_blocks,
                events_processed_diff,
            }),
        };
    }

    /// JavaScript loaded what the rollback restores: fetching and processing
    /// resume, and the next batch's write carries the rollback.
    pub(super) fn end_rollback(&mut self, lent: &Lent, cancelled_at: f64) {
        let Reorg::LoadingRollbackInJavaScript {
            started_ms,
            rolled_back,
        } = std::mem::replace(&mut self.reorg, Reorg::None)
        else {
            return;
        };
        let RolledBack {
            thread_index,
            floors,
            progress,
            removed_addresses,
            diff_blocks,
            events_processed_diff,
        } = *rolled_back;
        self.counters.rollback_seconds += (lent.now_ms - started_ms) / 1000.;
        self.counters.rollback_count += 1;
        self.counters.rollback_events_count += events_processed_diff.values().sum::<f64>();
        let rollback = PendingRollback {
            floors,
            progress,
            removed_addresses,
            diff_blocks,
            cancelled_at,
            events_processed_diff,
        };
        let pending = &mut self.handler_threads[thread_index].pending_rollback;
        match pending {
            Some(pending) => pending.merge(rollback),
            None => *pending = Some(rollback),
        }
        self.plan_fetch(lent);
        self.kick_processing(lent);
        // A contractRegister run that ended during the rollback was dropped;
        // the backlog the rollback kept still runs.
        for chain_index in 0..self.chains.len() {
            self.start_contract_register(chain_index);
        }
    }
}

fn rollback_fields(reorg_chain_id: u64, target_block_number: i64) -> serde_json::Value {
    json!({
        "action": "Rollback",
        "reorgChain": reorg_chain_id,
        "targetBlockNumber": target_block_number,
    })
}
