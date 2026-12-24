//! Rolling back on a reorg, decided with no I/O: find how deep it goes, wait
//! for what was built of the chain to be written, read where storage lands,
//! rewind the chain, then hand JavaScript what it restores. Its executor is
//! `rollback_executor.rs`.
//!
//! A reorg stops the chains it takes back and no other: itself alone, or every
//! chain when one's rows can be made from another's. Chains that share its
//! handler thread also wait, for the last two steps only.

use std::collections::BTreeMap;

use serde_json::json;

use super::chain::RolledBackTo;
use super::commits::{
    AddressKey, ChainProgress, Frontier, PendingRollback, RollbackFloors, Sequence,
};
use super::process::Lifetime;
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
    blocks_before: Vec<(u64, i64)>,
    removed_addresses: Vec<AddressKey>,
    diff_blocks: Vec<(u64, i64)>,
    events_processed_diff: BTreeMap<u64, f64>,
}

/// Where storage keeps the rollback's target, and what it reads against.
pub(crate) struct RollbackRead {
    /// The reorged chain.
    pub(crate) chain_index: usize,
    pub(crate) reorg_chain_id: u64,
    pub(crate) target_block_number: i64,
    sequence: Sequence,
    pub(crate) chain_ids: Vec<u64>,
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

/// What JavaScript reloads: the rows below `bounds`, and the progress after
/// the rollback of every chain it took back.
pub(crate) struct LoadRollback {
    /// The reorged chain.
    pub(crate) chain_index: usize,
    /// The reorged chain's handler thread.
    pub(crate) thread_index: usize,
    pub(crate) bounds: Frontier,
    /// The chains whose committed progress moved, where it stands now.
    pub(crate) progressed: Vec<ChainProgress>,
    /// By chain id: the committed progress block of each chain the rollback
    /// took back, after it and before it.
    pub(crate) committed_blocks: Vec<(u64, i64)>,
    pub(crate) blocks_before: Vec<(u64, i64)>,
    /// The thread that had loaded it before ran out of memory. The rollback
    /// itself is over.
    pub(crate) is_repeated: bool,
}

impl IndexerState {
    /// A response's hash differs from the stored one at `block_number` on a
    /// chain that rolls back: nothing more is fetched or built of the chains
    /// it takes back, nothing in flight of them lands, and the chain's sources
    /// are asked how deep the reorg goes.
    pub(super) fn detect_reorg(&mut self, lent: &Lent, chain_index: usize, block_number: i64) {
        self.chains[chain_index].record_reorg_detected(block_number);
        self.chains[chain_index].reorg = Reorg::FindingDepth;
        let rolled_back = self.chains_rolled_back_with(chain_index);
        for chain_state in &mut self.chains[rolled_back.clone()] {
            chain_state.invalidate_work_in_flight();
        }
        if self
            .thread_plan
            .chain_move
            .is_some_and(|chain_move| rolled_back.contains(&chain_move.chain_index))
        {
            self.thread_plan.chain_move = None;
        }
        // Settled here, or the rollback would count as a stall on fetching.
        let thread_index = self.handler_thread_of(chain_index);
        self.handler_threads[thread_index]
            .stalled_on_fetch
            .settle(lent.now_ms);
        // The reorg block itself always rolls back: sources may disagree on
        // the head's hash.
        self.tasks.push(Task::FindReorgDepth {
            chain_index,
            scanned: self.chains[chain_index]
                .threshold_block_numbers_below(&lent.chains[chain_index], block_number),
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
        if self.stopped || self.chains[chain_index].reorg != Reorg::FindingDepth {
            return;
        }
        let chain = &lent.chains[chain_index];
        let chain_id = chain.config.chain_id;
        let chain_state = &mut self.chains[chain_index];
        let target_block_number =
            target_block_number.unwrap_or_else(|| chain_state.highest_block_below_threshold(chain));
        chain_state.counters.rollback_target_block = Some(target_block_number);
        chain_state.reorg = Reorg::WaitingForChainWrites {
            target_block_number,
        };
        if self.commits.ids.has_unwritten(chain_id) {
            lent.logger.log(
                Level::TRACE,
                "Waiting for the chain's batches to be written before executing rollback",
                &json!({}),
            );
        }
        // No delivery of the chains it may take back is sent until its write
        // commits.
        self.tasks.push(Task::TellRollbackStarted {
            thread_index: self.handler_thread_of(chain_index),
            chain_id,
        });
        self.advance_rollbacks(lent);
    }

    /// Moves every reorg being resolved on as far as it goes without I/O.
    pub(super) fn advance_rollbacks(&mut self, lent: &Lent) {
        for chain_index in 0..self.chains.len() {
            if self.stopped {
                return;
            }
            self.advance_rollback(lent, chain_index);
        }
    }

    /// Once what was built of the chain is written, its rollback takes the
    /// handler thread over; once the thread has run the batches it holds,
    /// storage is read.
    fn advance_rollback(&mut self, lent: &Lent, chain_index: usize) {
        let chain_id = lent.chains[chain_index].config.chain_id;
        let thread_index = self.handler_thread_of(chain_index);
        if let Reorg::WaitingForChainWrites {
            target_block_number,
        } = self.chains[chain_index].reorg
        {
            if self.commits.ids.has_unwritten(chain_id) {
                return;
            }
            self.chains[chain_index].reorg = Reorg::WaitingForHandlerThread {
                target_block_number,
            };
            self.end_storage_wait(thread_index, lent.now_ms);
        }
        if let Reorg::WaitingForHandlerThread {
            target_block_number,
        } = self.chains[chain_index].reorg
        {
            let thread = &self.handler_threads[thread_index];
            // The target checkpoint, the progress diff and the restored rows
            // are read from one state of the chain's rows. A batch of other
            // chains, being built until now, may have taken an earlier
            // rollback of this one along.
            if self.commits.ids.has_unwritten(chain_id)
                || self.run_step.is_some()
                || !thread.is_idle()
                || thread.has_run_out_of_memory()
                || thread.is_repeating_rollback
                || self.commits.writer.is_pruning()
            {
                return;
            }
            lent.logger
                .with_fields(&rollback_fields(chain_id, target_block_number))
                .log(Level::INFO, "Started rollback on reorg", &json!({}));
            let rolled_back = self.chains_rolled_back_with(chain_index);
            let chain_ids: Vec<u64> = lent.chains[rolled_back.clone()]
                .iter()
                .map(|chain| chain.config.chain_id)
                .collect();
            // From here on no batch can carry the pending rollback before this
            // one merges into it. What it took from each events counter is
            // given back first, since this one takes it again.
            let pending_floors = thread.pending_rollback.as_ref().map(|pending| {
                for (chain_id, chain_state) in chain_ids.iter().zip(&mut self.chains[rolled_back]) {
                    if let Some(&diff) = pending.events_processed_diff.get(chain_id) {
                        chain_state.give_back_rolled_back_events(diff);
                    }
                }
                pending.floors.of_chains(&chain_ids)
            });
            self.chains[chain_index].reorg = Reorg::ReadingRollbackFromStorage {
                target_block_number,
                started_ms: lent.now_ms,
            };
            self.tasks.push(Task::ReadRollback(RollbackRead {
                chain_index,
                reorg_chain_id: chain_id,
                target_block_number,
                sequence: lent.history_policy.sequence,
                chain_ids,
                committed_position: self.commits.ids.committed_position(chain_id),
                pending_floors,
            }));
        }
    }

    /// Rewinds every chain the reorg takes back to where storage's diff and
    /// the floors put it.
    pub(super) fn apply_rollback_read(
        &mut self,
        lent: &Lent,
        reorg_chain_index: usize,
        read: RollbackReadDone,
    ) {
        let Reorg::ReadingRollbackFromStorage {
            target_block_number,
            started_ms,
        } = self.chains[reorg_chain_index].reorg
        else {
            return;
        };
        if self.stopped {
            return;
        }
        let reorg_chain_id = lent.chains[reorg_chain_index].config.chain_id;
        let rolled_back = self.chains_rolled_back_with(reorg_chain_index);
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
        let mut committed_blocks = Vec::new();
        for (chain, chain_state) in lent.chains[rolled_back.clone()]
            .iter()
            .zip(&mut self.chains[rolled_back])
        {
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
            committed_blocks.push((chain_id, to_block));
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
        let thread_index = self.handler_thread_of(reorg_chain_index);
        self.tasks.push(Task::LoadRollback(LoadRollback {
            chain_index: reorg_chain_index,
            thread_index,
            bounds: floors.checkpoints.clone(),
            progressed: progress.clone(),
            committed_blocks: committed_blocks.clone(),
            blocks_before: blocks_before.clone(),
            is_repeated: false,
        }));
        self.chains[reorg_chain_index].reorg = Reorg::LoadingRollbackInJavaScript {
            started_ms,
            rolled_back: Box::new(RolledBack {
                thread_index,
                floors,
                progress,
                blocks_before,
                removed_addresses,
                // The blocks its diff checkpoints record.
                diff_blocks: committed_blocks,
                events_processed_diff,
            }),
        };
    }

    /// JavaScript loaded what the rollback restores: the chains go on, and the
    /// write of the thread's next batch carries the rollback.
    pub(super) fn end_rollback(&mut self, lent: &Lent, chain_index: usize, cancelled_at: f64) {
        let Reorg::LoadingRollbackInJavaScript {
            started_ms,
            rolled_back,
        } = std::mem::replace(&mut self.chains[chain_index].reorg, Reorg::None)
        else {
            return;
        };
        let RolledBack {
            thread_index,
            floors,
            progress,
            blocks_before,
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
            blocks_before,
            removed_addresses,
            diff_blocks,
            cancelled_at,
            events_processed_diff,
            repeats_out_of_memory: 0,
        };
        self.handler_threads[thread_index].keep_rollback(rollback);
        self.plan_fetch(lent);
        self.kick_processing(lent);
        self.take_back_lost_work(lent, thread_index);
        // A contractRegister run that ended during the rollback was dropped;
        // the backlog the rollback kept still runs.
        for chain_index in self.chains_rolled_back_with(chain_index) {
            self.start_contract_register(chain_index);
        }
    }
}

impl IndexerState {
    /// Has the thread load again what a rollback restores, since the one that
    /// had it ran out of memory before its write.
    pub(super) fn repeat_rollback(&mut self, thread_index: usize, rollback: PendingRollback) {
        self.tasks.push(Task::LoadRollback(LoadRollback {
            // Which of them reorged has no part in it.
            chain_index: 0,
            thread_index,
            bounds: rollback.floors.checkpoints.clone(),
            progressed: rollback.progress.clone(),
            committed_blocks: rollback.diff_blocks.clone(),
            blocks_before: rollback.blocks_before.clone(),
            is_repeated: true,
        }));
        let thread = &mut self.handler_threads[thread_index];
        thread.is_repeating_rollback = true;
        thread.keep_rollback(rollback);
    }

    pub(super) fn repeated_rollback(&mut self, lent: &Lent, thread_index: usize) {
        let thread = &mut self.handler_threads[thread_index];
        thread.is_repeating_rollback = false;
        if let Some(rollback) = &mut thread.pending_rollback
            && thread.lifetime == Lifetime::Running
        {
            rollback.repeats_out_of_memory = 0;
        }
        self.take_back_lost_work(lent, thread_index);
        self.advance_rollbacks(lent);
        self.start_contract_registers(thread_index);
        self.kick_handler_thread(lent, thread_index);
    }
}

fn rollback_fields(reorg_chain_id: u64, target_block_number: i64) -> serde_json::Value {
    json!({
        "action": "Rollback",
        "reorgChain": reorg_chain_id,
        "targetBlockNumber": target_block_number,
    })
}
