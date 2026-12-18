//! Rolling back on a reorg: finding how deep it goes, then rewinding every
//! chain and storage to the last valid block.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Instant;

use anyhow::Context as _;
use serde_json::json;

use super::chain::RolledBackTo;
use super::commit_executor::{frontier_to_js, frontier_to_storage, storage_sequence};
use super::commits::{AddressKey, ChainProgress, PendingRollback, RollbackFloors};
use super::host::{ChainBlock, HostAnswer, HostRequest, ProgressedChain, RolledBackAddressKey};
use super::state::{BatchLoop, Reorg};
use super::{Engine, Step, UNEXPECTED_ERROR_MESSAGE};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::logger::Level;
use crate::storage::types::Bounds;

impl Engine {
    pub(super) fn schedule_rollback(self: &Arc<Self>) {
        let engine = self.clone();
        self.launch(async move {
            if let Err(error) = engine.rollback().await {
                engine.fail_step(UNEXPECTED_ERROR_MESSAGE, error);
            }
        });
    }

    async fn rollback(self: &Arc<Self>) -> Step {
        enum Next {
            FindDepth(u64, i64),
            Wait,
            Execute(u64, i64),
        }
        let next = {
            let mut state = self.state();
            match state.reorg {
                Reorg::None => {
                    return Err(anyhow::anyhow!(
                        "Internal error: Rollback initiated with invalid state"
                    )
                    .into());
                }
                Reorg::Detected {
                    chain_id,
                    block_number,
                } => {
                    state.reorg = Reorg::FindingDepth;
                    Next::FindDepth(chain_id, block_number)
                }
                // A batch finished while the depth wasn't found yet: finding
                // it kicks the rollback again. Or another pass runs it.
                Reorg::FindingDepth | Reorg::RollingBack => Next::Wait,
                Reorg::FoundDepth { .. } if state.batch_loop != BatchLoop::Idle => {
                    self.logger.log(
                        Level::TRACE,
                        "Waiting for batch to finish processing before executing rollback",
                        &json!({}),
                    );
                    Next::Wait
                }
                Reorg::FoundDepth {
                    chain_id,
                    target_block_number,
                } => {
                    state.reorg = Reorg::RollingBack;
                    Next::Execute(chain_id, target_block_number)
                }
            }
        };
        match next {
            Next::FindDepth(chain_id, block_number) => {
                let target_block_number =
                    self.last_known_valid_block(chain_id, block_number).await?;
                self.state().reorg = Reorg::FoundDepth {
                    chain_id,
                    target_block_number,
                };
                // Whichever of {depth found, loop idle} happens last runs the
                // rollback.
                self.schedule_rollback();
                Ok(())
            }
            Next::Wait => Ok(()),
            Next::Execute(chain_id, target_block_number) => {
                self.execute_rollback(chain_id, target_block_number).await
            }
        }
    }

    /// The last scanned block below the reorg block whose hash still matches,
    /// else the highest block below the threshold.
    async fn last_known_valid_block(&self, chain_id: u64, reorg_block_number: i64) -> Step<i64> {
        let chain_index = self
            .chain_index(chain_id)
            .with_context(|| format!("No chain with id {chain_id} found in chain states"))?;
        let chain = &self.chains[chain_index];
        // Before the search: a read in flight from before the reorg describes
        // the orphaned chain.
        chain.source_manager.on_reorg();
        // The reorg block itself always rolls back: sources may disagree on
        // the head's hash.
        let (scanned, highest_block_below_threshold, is_realtime) = {
            let state = self.state();
            let chain_state = &state.chains[chain_index];
            (
                chain_state.threshold_block_numbers_below(chain, reorg_block_number),
                chain_state.highest_block_below_threshold(chain),
                state.is_realtime(),
            )
        };
        if scanned.is_empty() {
            return Ok(highest_block_below_threshold);
        }
        let requested: Vec<u32> = scanned
            .iter()
            .map(|block| u32::try_from(*block).unwrap_or(u32::MAX))
            .collect();
        let page = chain
            .source_manager
            .get_block_hashes(&requested, is_realtime)
            .await
            // The lookup's own error is what a user can act on.
            .map_err(|fatal| anyhow::anyhow!("{}", fatal.cause.unwrap_or(fatal.message)))?;
        match chain
            .chain_buffer
            .find_latest_block_with_matching_hash(&page, scanned)
        {
            Some(block_number) => Ok(block_number),
            None => Ok(self.state().chains[chain_index].highest_block_below_threshold(chain)),
        }
    }

    async fn execute_rollback(
        self: &Arc<Self>,
        reorg_chain_id: u64,
        target_block_number: i64,
    ) -> Step {
        let started = Instant::now();
        let logger = self.logger.with_fields(&json!({
            "action": "Rollback",
            "reorgChain": reorg_chain_id,
            "targetBlockNumber": target_block_number,
        }));
        logger.log(Level::INFO, "Started rollback on reorg", &json!({}));
        if let Some(chain_index) = self.chain_index(reorg_chain_id) {
            self.state().chains[chain_index]
                .counters
                .rollback_target_block = Some(target_block_number);
        }

        // Nothing more of the chains it may take back is sent until its
        // write commits. Everything queued before it lands first: the target
        // checkpoint, the progress diff and the restored rows are read from
        // one state of storage.
        self.host.tell(HostRequest::RollbackStarted {
            reorg_chain_id: u64_to_js(reorg_chain_id),
        });
        self.drain_commits().await?;

        let stores = self.commit.stores.clone();
        let target_block = i32::try_from(target_block_number)
            .with_context(|| format!("Block {target_block_number} is past what storage keeps"))?;
        let floor_checkpoint_id = match self
            .storage_call(
                "getRollbackTargetCheckpoint",
                || json!({ "reorgChainId": u64_to_js(reorg_chain_id), "blockNumber": target_block }),
                async move {
                    stores
                        .rollback_target_checkpoint(u64_to_js(reorg_chain_id), target_block)
                        .await
                },
            )
            .await?
        {
            Some(checkpoint_id) => checkpoint_id,
            // Storage keeps no checkpoint a rollback can revert: every
            // committed batch stays.
            None => self
                .state()
                .commits
                .ids
                .committed_position(reorg_chain_id),
        };
        let sequence = self.commit.history_policy.sequence;
        // A rollback not yet written is superseded: its floors and this one's
        // merge, so the diff read below covers what it would have deleted.
        let floors = {
            let chain_ids: Vec<u64> = self
                .chains
                .iter()
                .map(|chain| chain.config.chain_id)
                .collect();
            let mut floors = RollbackFloors::new(
                sequence,
                &chain_ids,
                reorg_chain_id,
                floor_checkpoint_id,
                target_block_number,
            );
            if let Some(pending) = &self.state().commits.pending_rollback {
                let mut merged = pending.floors.clone();
                merged.merge(&floors);
                floors = merged;
            }
            floors
        };
        let stores = self.commit.stores.clone();
        let bounds = Bounds {
            sequence: storage_sequence(sequence),
            frontier: frontier_to_storage(&floors.checkpoints),
        };
        let progress_diffs = self
            .storage_call("getRollbackProgressDiff", || json!({}), async move {
                stores.rollback_progress_diff(&bounds).await
            })
            .await?;

        #[expect(
            clippy::cast_precision_loss,
            reason = "an events count is far below 2^53"
        )]
        let events_processed_diff: BTreeMap<u64, f64> = progress_diffs
            .iter()
            .map(|diff| {
                Ok((
                    chain_id_from_js(diff.chain_id)?,
                    diff.events_processed as f64,
                ))
            })
            .collect::<napi::Result<_>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        let rollbacked_events: f64 = events_processed_diff.values().sum();
        let mut progressed_chains = Vec::new();
        let mut progress = Vec::new();
        let mut progress_before_rollback = Vec::new();
        let mut rolled_back_addresses = Vec::new();
        let mut removed_addresses = Vec::new();
        let committed_progress: Vec<ChainBlock> = {
            let mut state = self.state();
            for (chain, chain_state) in self.chains.iter().zip(&mut state.chains) {
                let chain_id = chain.config.chain_id;
                let from_block = chain_state.committed_progress_block_number;
                let diff = progress_diffs
                    .iter()
                    .find(|diff| diff.chain_id == u64_to_js(chain_id));
                let fork_block = floors.fork_blocks.get(&chain_id).copied();
                let rolled_back_to = match (diff, fork_block) {
                    (Some(diff), fork_block) => {
                        let block_number = i64::from(diff.progress_block);
                        RolledBackTo::RecomputedProgress {
                            block_number: fork_block
                                .map_or(block_number, |fork| block_number.min(fork)),
                            events_processed: events_processed_diff
                                .get(&chain_id)
                                .copied()
                                .unwrap_or(0.),
                        }
                    }
                    (None, Some(fork_block)) => RolledBackTo::ForkBlock(fork_block),
                    (None, None) => RolledBackTo::Untouched,
                };
                for address in chain_state.rollback(chain, rolled_back_to)? {
                    rolled_back_addresses.push(RolledBackAddressKey {
                        chain_id: u64_to_js(address.chain_id),
                        address: address.address.clone().into(),
                        contract_id: address.contract_id,
                    });
                    removed_addresses.push(AddressKey {
                        chain_id: address.chain_id,
                        address: address.address,
                        contract_id: address.contract_id,
                    });
                }
                let to_block = chain_state.committed_progress_block_number;
                if from_block != to_block {
                    progressed_chains.push(ProgressedChain {
                        chain_id: u64_to_js(chain_id),
                        batch_size: 0,
                        progress_block_number: to_block,
                        progress_block_time: chain_state.committed_progress_block_time,
                        source_block_number: chain_state.fetch.known_height,
                        total_events_processed: chain_state.num_events_processed,
                    });
                    progress.push(ChainProgress {
                        chain_id,
                        progress_block: to_block,
                        progress_block_time: chain_state.committed_progress_block_time,
                        source_block: chain_state.fetch.known_height,
                        events_processed: chain_state.num_events_processed,
                    });
                    progress_before_rollback.push(ChainBlock {
                        chain_id: u64_to_js(chain_id),
                        block_number: from_block,
                    });
                    logger.log(
                        Level::INFO,
                        "Rollbacked",
                        &json!({
                            "chainId": u64_to_js(chain_id),
                            "fromBlock": from_block,
                            "toBlock": to_block,
                            "rollbackedEvents": events_processed_diff.get(&chain_id).copied().unwrap_or(0.),
                        }),
                    );
                }
            }
            self.chains
                .iter()
                .zip(&state.chains)
                .map(|(chain, chain_state)| ChainBlock {
                    chain_id: u64_to_js(chain.config.chain_id),
                    block_number: chain_state.committed_progress_block_number,
                })
                .collect()
        };
        // Where the rollback left each chain the floors name: the block its
        // diff checkpoint records.
        let diff_blocks: Vec<(u64, i64)> = floors
            .checkpoints
            .keys()
            .filter_map(|&chain_id| {
                committed_progress
                    .iter()
                    .find(|chain| chain.chain_id == u64_to_js(chain_id))
                    .map(|chain| (chain_id, chain.block_number))
            })
            .collect();
        let HostAnswer::Done = self
            .host
            .ask(|request| HostRequest::LoadRollback {
                request,
                bounds: frontier_to_js(&floors.checkpoints),
                progressed_chains,
                rolled_back_addresses,
                committed_progress,
                progress_before_rollback,
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback to be loaded").into());
        };
        let rollback = PendingRollback {
            floors,
            progress,
            removed_addresses,
            diff_blocks,
            cancelled_at: self.clock.wall_ms(),
            events_processed_diff,
        };

        let chains_with_backlog: Vec<u64> = {
            let mut state = self.state();
            state.counters.rollback_seconds += started.elapsed().as_secs_f64();
            state.counters.rollback_count += 1;
            state.counters.rollback_events_count += rollbacked_events;
            state.end_rollback(rollback);
            self.chains
                .iter()
                .zip(&state.chains)
                .filter(|(_, chain_state)| !chain_state.fetch.contract_register_backlog.is_empty())
                .map(|(chain, _)| chain.config.chain_id)
                .collect()
        };
        self.schedule_fetch();
        self.schedule_processing();
        // A contractRegister run that ended during the rollback was dropped,
        // and its drain with it; the backlog the rollback kept still runs.
        for chain_id in chains_with_backlog {
            self.schedule_contract_register(chain_id);
        }
        Ok(())
    }
}
