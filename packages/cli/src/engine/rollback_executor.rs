//! Rollback's executor: asks the reorged chain's sources for block hashes,
//! reads storage, and hands JavaScript what the rollback restores, for the
//! decisions in `rollback.rs`.

use std::sync::Arc;

use anyhow::Context as _;
use serde_json::json;

use super::commit_executor::{frontier_to_js, frontier_to_storage, storage_sequence};
use super::host::{ChainBlock, HostAnswer, HostRequest, ProgressedChain};
use super::rollback::{LoadRollback, ProgressDiff, RollbackRead, RollbackReadDone};
use super::tasks::{Failure, Outcome};
use super::{Engine, TaskError, TaskResult};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::storage::types::Bounds;

impl Engine {
    pub(super) fn find_reorg_depth(
        self: &Arc<Self>,
        chain_index: usize,
        scanned: Vec<i64>,
        is_realtime: bool,
    ) {
        let engine = self.clone();
        self.launch(async move {
            let found = engine
                .last_matching_block(chain_index, scanned, is_realtime)
                .await;
            engine.report_rollback(found, |target_block_number| Outcome::ReorgDepthFound {
                chain_index,
                target_block_number,
            });
        });
    }

    /// The last scanned block whose hash still matches.
    async fn last_matching_block(
        &self,
        chain_index: usize,
        scanned: Vec<i64>,
        is_realtime: bool,
    ) -> TaskResult<Option<i64>> {
        let chain = &self.chains[chain_index];
        // Before the search: a read in flight from before the reorg describes
        // the orphaned chain.
        chain.source_manager.on_reorg();
        if scanned.is_empty() {
            return Ok(None);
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
        Ok(chain
            .chain_buffer
            .find_latest_block_with_matching_hash(&page, scanned))
    }

    pub(super) fn tell_rollback_started(&self, thread_index: usize, reorg_chain_id: u64) {
        self.host(thread_index).tell(HostRequest::RollbackStarted {
            reorg_chain_id: u64_to_js(reorg_chain_id),
        });
    }

    pub(super) fn read_rollback(self: &Arc<Self>, read: RollbackRead) {
        let engine = self.clone();
        let chain_index = read.chain_index;
        self.launch(async move {
            let done = engine.read_rollback_from_storage(read).await;
            engine.report_rollback(done, |done| Outcome::RollbackRead {
                chain_index,
                done: Box::new(done),
            });
        });
    }

    async fn read_rollback_from_storage(&self, read: RollbackRead) -> TaskResult<RollbackReadDone> {
        let reorg_chain_id = u64_to_js(read.reorg_chain_id);
        let target_block_number = read.target_block_number;
        let target_block = i32::try_from(target_block_number)
            .with_context(|| format!("Block {target_block_number} is past what storage keeps"))?;
        let stores = self.commit.stores.clone();
        let floor_checkpoint_id = self
            .storage_call(
                "getRollbackTargetCheckpoint",
                || json!({ "reorgChainId": reorg_chain_id, "blockNumber": target_block }),
                async move {
                    stores
                        .rollback_target_checkpoint(reorg_chain_id, target_block)
                        .await
                },
            )
            .await?;
        let floors = read.floors(floor_checkpoint_id);
        let stores = self.commit.stores.clone();
        let bounds = Bounds {
            sequence: storage_sequence(self.commit.history_policy.sequence),
            frontier: frontier_to_storage(&floors.checkpoints),
        };
        let progress_diffs = self
            .storage_call("getRollbackProgressDiff", || json!({}), async move {
                stores.rollback_progress_diff(&bounds).await
            })
            .await?
            .into_iter()
            .map(|diff| {
                #[expect(
                    clippy::cast_precision_loss,
                    reason = "an events count is far below 2^53"
                )]
                let events_processed = diff.events_processed as f64;
                Ok(ProgressDiff {
                    chain_id: chain_id_from_js(diff.chain_id)?,
                    progress_block: i64::from(diff.progress_block),
                    events_processed,
                })
            })
            .collect::<napi::Result<_>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        Ok(RollbackReadDone {
            floors,
            progress_diffs,
        })
    }

    pub(super) fn load_rollback(self: &Arc<Self>, load: LoadRollback) {
        let engine = self.clone();
        let (chain_index, thread_index) = (load.chain_index, load.thread_index);
        let is_repeated = load.is_repeated;
        self.launch(async move {
            let loaded = match engine.ask_to_load_rollback(load).await {
                // Loaded again on the thread that takes the chains over. Told
                // first, or the end of the rollback would hand this thread its
                // next batch.
                Err(TaskError::OutOfMemory) => {
                    engine.drive(Outcome::HandlerThreadOutOfMemory { thread_index });
                    Ok(())
                }
                loaded => loaded,
            };
            let cancelled_at = engine.clock.wall_ms();
            engine.report_rollback(loaded, |()| {
                if is_repeated {
                    Outcome::RollbackRepeated { thread_index }
                } else {
                    Outcome::RollbackLoaded {
                        chain_index,
                        cancelled_at,
                    }
                }
            });
        });
    }

    async fn ask_to_load_rollback(&self, load: LoadRollback) -> TaskResult {
        let chain_blocks = |blocks: Vec<(u64, i64)>| -> Vec<ChainBlock> {
            blocks
                .into_iter()
                .map(|(chain_id, block_number)| ChainBlock {
                    chain_id: u64_to_js(chain_id),
                    block_number,
                })
                .collect()
        };
        let progressed_chains = load
            .progressed
            .into_iter()
            .map(|progress| ProgressedChain {
                chain_id: u64_to_js(progress.chain_id),
                batch_size: 0,
                progress_block_number: progress.progress_block,
                progress_block_time: progress.progress_block_time,
                source_block_number: progress.source_block,
                total_events_processed: progress.events_processed,
            })
            .collect();
        let HostAnswer::Done = self
            .host(load.thread_index)
            .ask_handlers(|request| HostRequest::LoadRollback {
                request,
                bounds: frontier_to_js(&load.bounds),
                progressed_chains,
                committed_progress: chain_blocks(load.committed_blocks),
                progress_before_rollback: chain_blocks(load.blocks_before),
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback to be loaded").into());
        };
        Ok(())
    }

    /// A rollback task's answer, or its failure; nothing once the run stopped.
    fn report_rollback<T>(
        self: &Arc<Self>,
        result: TaskResult<T>,
        outcome: impl FnOnce(T) -> Outcome,
    ) {
        match result {
            Ok(value) => self.drive(outcome(value)),
            Err(error) => {
                if let Some(cause) = error.into_cause() {
                    self.drive(Outcome::Failed(Failure::unexpected(cause)));
                }
            }
        }
    }
}
