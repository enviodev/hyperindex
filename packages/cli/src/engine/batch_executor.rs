//! Makes the batches `process` decides: builds each one's items from its
//! chains' buffers, and hands it to its JavaScript thread to run, taking back
//! what its handlers staged.

use std::sync::Arc;

use anyhow::Result;
use napi::bindgen_prelude::BigInt;

use super::batch::{self, ChainBeforeBatch};
use super::commits::{StagedPart, StagedTable};
use super::host::{
    BatchToRun, ChainItems, DiffCheckpointToRun, HostAnswer, HostRequest, ProgressedChain,
    StagedBatch,
};
use super::process::{BatchRun, HandlersRan, RanBatch, StagingSeconds};
use super::state::StagedRows;
use super::tasks::Outcome;
use super::{Engine, TaskError, TaskResult};
use crate::js_number::{chain_id_from_js, u64_to_js};

impl Engine {
    pub(super) fn build_batch(
        self: &Arc<Self>,
        thread_index: usize,
        chains: Vec<ChainBeforeBatch>,
        batch_size: u32,
        is_realtime: bool,
    ) {
        let answer = move |built| Outcome::BatchBuilt {
            thread_index,
            built,
        };
        self.launch_answered(answer(Err(None)), async move {
            answer(
                batch::make(chains, batch_size, is_realtime)
                    .await
                    .map_err(|error| Some(format!("{error:#}"))),
            )
        });
    }

    pub(super) fn run_batch(self: &Arc<Self>, mut run: Box<BatchRun>) {
        let engine = self.clone();
        let thread_index = run.thread_index;
        let answer = move |ran| Outcome::BatchRan { thread_index, ran };
        self.launch_answered(answer(RanBatch::Stopped), async move {
            answer(match engine.ask_to_run(&mut run).await {
                Ok(ran) => RanBatch::Finished(Box::new(run.ran(ran, engine.commit.history_policy))),
                Err(TaskError::HandlersCutOff(by)) => RanBatch::CutOff(run, by),
                Err(TaskError::Stopped) => RanBatch::Stopped,
                Err(TaskError::Failed(error)) => RanBatch::Failed(format!("{error:#}")),
            })
        });
    }

    /// Hands the batch to JavaScript, waits for its handlers to run and
    /// takes what they staged.
    async fn ask_to_run(&self, run: &mut BatchRun) -> TaskResult<HandlersRan> {
        if let Some(saved) = run.saved_as_running.take() {
            // Without it, a kill takes more starts to find out about. What
            // keeps storage from saving shows with the batch's write.
            let stores = self.commit.stores.clone();
            let _ = self
                .on_runtime(async move {
                    stores
                        .replace_running_batches(&saved.ended_chain_ids, &saved.running)
                        .await
                })
                .await;
        }
        let held = run.take_items();
        let checkpoints = &run.batch.checkpoints;
        let to_run = BatchToRun {
            chains: Vec::new(),
            progressed_chains: run
                .batch
                .progressed_chains
                .iter()
                .map(progressed_to_js)
                .collect(),
            checkpoint_ids: run
                .checkpoint_ids
                .iter()
                .copied()
                .map(BigInt::from)
                .collect(),
            checkpoint_chain_ids: checkpoints
                .chain_ids
                .iter()
                .copied()
                .map(u64_to_js)
                .collect(),
            checkpoint_block_numbers: checkpoints.block_numbers.clone(),
            checkpoint_events_processed: checkpoints.events_processed.clone(),
            diff_checkpoints: run
                .diff_checkpoints
                .iter()
                .map(|diff| DiffCheckpointToRun {
                    chain_id: u64_to_js(diff.chain_id),
                    checkpoint_id: BigInt::from(diff.checkpoint_id),
                })
                .collect(),
            is_realtime: run.is_realtime,
        };
        // Handed over only once the request is made: a request a stopped host
        // never makes leaves the rows held, and dropping them frees them.
        let HostAnswer::BatchDone { staged, heap_use } = self
            .host(run.thread_index)
            .ask_handlers(|request| HostRequest::RunBatch {
                request,
                batch: BatchToRun {
                    chains: held
                        .into_iter()
                        .map(|(chain_id, items)| ChainItems {
                            chain_id: u64_to_js(chain_id),
                            items: items.hand_over(),
                        })
                        .collect(),
                    ..to_run
                },
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the batch's staged rows").into());
        };
        let (staged, staging_seconds) = self.take_staged(staged)?;
        Ok(HandlersRan {
            staged,
            staging_seconds,
            heap_use,
        })
    }

    /// What JavaScript staged for the batch, taken out of staging, and the
    /// staging time of each store it was for.
    fn take_staged(&self, staged: StagedBatch) -> Result<(Vec<StagedRows>, StagingSeconds)> {
        let staging = &self.commit.staging;
        let take = |handle: u32| {
            staging
                .take(handle)
                .map_err(|error| anyhow::anyhow!("{}", error.reason))
        };
        let mut parts = Vec::new();
        if let Some(handle) = staged.raw_events {
            parts.push(StagedPart {
                table: StagedTable::RawEvents,
                rows: take(handle)?,
            });
        }
        if let Some(handle) = staged.deliveries {
            parts.push(StagedPart {
                table: StagedTable::Deliveries,
                rows: take(handle)?,
            });
        }
        for changes in staged.changes {
            parts.push(StagedPart {
                table: StagedTable::Changes {
                    entity: changes.entity,
                    chain_id: changes
                        .chain_id
                        .map(chain_id_from_js)
                        .transpose()
                        .map_err(|error| anyhow::anyhow!("{}", error.reason))?,
                },
                rows: take(changes.handle)?,
            });
        }
        for cache in staged.effect_caches {
            parts.push(StagedPart {
                table: StagedTable::EffectCache { table: cache.table },
                rows: take(cache.handle)?,
            });
        }
        let staging_seconds = [
            ("postgres", staged.postgres_staging_seconds),
            ("clickhouse", staged.clickhouse_staging_seconds),
        ]
        .into_iter()
        .filter(|&(_, seconds)| seconds > 0.)
        .collect();
        Ok((parts, staging_seconds))
    }
}

fn progressed_to_js(after: &batch::ChainAfterBatch) -> ProgressedChain {
    ProgressedChain {
        chain_id: u64_to_js(after.chain_id),
        batch_size: after.batch_size,
        progress_block_number: after.progress_block_number,
        progress_block_time: after.progress_block_time,
        source_block_number: after.source_block_number,
        total_events_processed: after.total_events_processed,
    }
}
