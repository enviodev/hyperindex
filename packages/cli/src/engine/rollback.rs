//! Rolling back on a reorg: finding how deep it goes, then rewinding every
//! chain and storage to the last valid block.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use anyhow::Context as _;
use serde_json::json;

use super::chain::RolledBackTo;
use super::host::{ChainBlock, HostAnswer, HostRequest, ProgressedChain, RolledBackAddressKey};
use super::state::{BatchLoop, Reorg};
use super::{Engine, Step, UNEXPECTED_ERROR_MESSAGE};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::logger::Level;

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

        let HostAnswer::RollbackPrepared {
            progress_diffs,
            fork_blocks,
        } = self
            .host
            .ask(|request| HostRequest::RollbackPrepare {
                request,
                reorg_chain_id: u64_to_js(reorg_chain_id),
                target_block_number,
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback's progress diff").into());
        };

        let rollbacked_events: f64 = progress_diffs
            .iter()
            .map(|diff| diff.events_processed)
            .sum();
        let mut progressed_chains = Vec::new();
        let mut progress_before_rollback = Vec::new();
        let mut rolled_back_addresses = Vec::new();
        let committed_progress = {
            let mut state = self.state();
            for (chain, chain_state) in self.chains.iter().zip(&mut state.chains) {
                let chain_id = u64_to_js(chain.config.chain_id);
                let from_block = chain_state.committed_progress_block_number;
                let diff = progress_diffs.iter().find(|diff| diff.chain_id == chain_id);
                let fork_block = fork_blocks
                    .iter()
                    .find(|fork| fork.chain_id == chain_id)
                    .map(|fork| fork.block_number);
                let rolled_back_to = match (diff, fork_block) {
                    (Some(diff), fork_block) => RolledBackTo::RecomputedProgress {
                        block_number: fork_block
                            .map_or(diff.block_number, |fork| diff.block_number.min(fork)),
                        events_processed: diff.events_processed,
                    },
                    (None, Some(fork_block)) => RolledBackTo::ForkBlock(fork_block),
                    (None, None) => RolledBackTo::Untouched,
                };
                rolled_back_addresses.extend(
                    chain_state
                        .rollback(chain, rolled_back_to)?
                        .into_iter()
                        .map(|address| RolledBackAddressKey {
                            chain_id: u64_to_js(address.chain_id),
                            address: address.address.into(),
                            contract_id: address.contract_id,
                        }),
                );
                let to_block = chain_state.committed_progress_block_number;
                if from_block != to_block {
                    progressed_chains.push(ProgressedChain {
                        chain_id,
                        batch_size: 0,
                        progress_block_number: to_block,
                        progress_block_time: chain_state.committed_progress_block_time,
                        source_block_number: chain_state.fetch.known_height,
                        total_events_processed: chain_state.num_events_processed,
                    });
                    progress_before_rollback.push(ChainBlock {
                        chain_id,
                        block_number: from_block,
                    });
                    logger.log(
                        Level::INFO,
                        "Rollbacked",
                        &json!({
                            "chainId": chain_id,
                            "fromBlock": from_block,
                            "toBlock": to_block,
                            "rollbackedEvents": diff.map_or(0., |diff| diff.events_processed),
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
        let HostAnswer::RollbackCommitted = self
            .host
            .ask(|request| HostRequest::RollbackCommit {
                request,
                progressed_chains,
                rolled_back_addresses,
                committed_progress,
                progress_before_rollback,
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback to be committed").into());
        };

        let events_processed_diff = progress_diffs
            .iter()
            .map(|diff| Ok((chain_id_from_js(diff.chain_id)?, diff.events_processed)))
            .collect::<napi::Result<HashMap<_, _>>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        let chains_with_backlog: Vec<u64> = {
            let mut state = self.state();
            state.counters.rollback_seconds += started.elapsed().as_secs_f64();
            state.counters.rollback_count += 1;
            state.counters.rollback_events_count += rollbacked_events;
            state.end_rollback(events_processed_diff);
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
