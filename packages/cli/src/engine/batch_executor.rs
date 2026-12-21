//! Makes the batches `process` decides: turns the event loop before each,
//! builds its items from the chains' buffers, and hands it to JavaScript to
//! run, taking back what its handlers staged.

use std::sync::Arc;

use anyhow::Result;
use napi::bindgen_prelude::BigInt;

use super::batch::{self, Batch, ChainBeforeBatch, Prebuild};
use super::commits::{BatchCommit, ChainProgress, Checkpoint, Commit, StagedPart, StagedTable};
use super::host::{
    BatchToRun, ChainItems, DiffCheckpointToRun, HostAnswer, HostRequest, ProgressedChain,
    StagedBatch,
};
use super::process::{BatchRan, BatchRun, StagingSeconds};
use super::tasks::Outcome;
use super::{Engine, Step, StepError};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::storage::columnar::Arena;

impl Engine {
    pub(super) fn turn_event_loop(self: &Arc<Self>) {
        let engine = self.clone();
        let launched = self.launch(async move {
            engine.js_thread.event_loop_turn(engine.clock.busy()).await;
            engine.drive(Outcome::EventLoopTurned);
        });
        if !launched {
            self.drive(Outcome::EventLoopTurned);
        }
    }

    pub(super) fn build_batch(self: &Arc<Self>, chains: Vec<ChainBeforeBatch>, is_realtime: bool) {
        let engine = self.clone();
        let launched = self.launch(async move {
            let built = batch::make(chains, engine.config.batch_size, is_realtime)
                .await
                .map_err(|error| Some(format!("{error:#}")));
            engine.drive(Outcome::BatchBuilt(built));
        });
        if !launched {
            self.drive(Outcome::BatchBuilt(Err(None)));
        }
    }

    pub(super) fn run_batch(self: &Arc<Self>, run: BatchRun) {
        let engine = self.clone();
        let launched = self.launch(async move {
            let ran = match engine.ask_to_run(run).await {
                Ok(ran) => Ok(Box::new(ran)),
                Err(StepError::Stopped) => Err(None),
                Err(StepError::Failed(error)) => Err(Some(format!("{error:#}"))),
            };
            engine.drive(Outcome::BatchRan(ran));
        });
        if !launched {
            self.drive(Outcome::BatchRan(Err(None)));
        }
    }

    pub(super) fn prebuild(&self, prebuild: Prebuild) {
        self.clock.spawn(Box::pin(prebuild.run()));
    }

    /// Hands the batch to JavaScript, waits for its handlers to run and
    /// takes what they staged. Returns what Rust keeps of it, and its write.
    async fn ask_to_run(&self, run: BatchRun) -> Step<BatchRan> {
        let BatchRun {
            batch,
            addresses,
            rollback,
            diff_checkpoints,
            checkpoint_ids,
            is_realtime,
        } = run;
        let Batch {
            total_batch_size,
            chains,
            progressed_chains,
            mut checkpoints,
            history,
        } = batch;
        let mut kept = Vec::with_capacity(chains.len());
        let mut held = Vec::with_capacity(chains.len());
        for mut chain_items in chains {
            let meta = std::mem::take(&mut chain_items.items.meta);
            if let Some(delivery) = self
                .chain_index(chain_items.chain_id)
                .and_then(|chain_index| self.chains[chain_index].simulate_delivery.as_ref())
            {
                delivery.mark_delivered(&meta);
            }
            held.push((u64_to_js(chain_items.chain_id), chain_items.items));
            kept.push((chain_items.chain_id, meta));
        }
        let to_run = BatchToRun {
            chains: Vec::new(),
            progressed_chains: progressed_chains.iter().map(progressed_to_js).collect(),
            checkpoint_ids: checkpoint_ids.iter().copied().map(BigInt::from).collect(),
            checkpoint_chain_ids: checkpoints
                .chain_ids
                .iter()
                .copied()
                .map(u64_to_js)
                .collect(),
            checkpoint_block_numbers: checkpoints.block_numbers.clone(),
            checkpoint_events_processed: checkpoints.events_processed.clone(),
            diff_checkpoints: diff_checkpoints
                .iter()
                .map(|diff| DiffCheckpointToRun {
                    chain_id: u64_to_js(diff.chain_id),
                    checkpoint_id: BigInt::from(diff.checkpoint_id),
                })
                .collect(),
            is_realtime,
        };
        // Handed over only once the request is made: a request a stopped host
        // never makes leaves the rows held, and dropping them frees them.
        let HostAnswer::BatchDone { staged } = self
            .host
            .ask(|request| HostRequest::RunBatch {
                request,
                batch: BatchToRun {
                    chains: held
                        .into_iter()
                        .map(|(chain_id, items)| ChainItems {
                            chain_id,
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
        let commit = BatchCommit {
            checkpoints: checkpoint_ids
                .iter()
                .enumerate()
                .map(|(index, &id)| Checkpoint {
                    id,
                    chain_id: checkpoints.chain_ids[index],
                    block_number: checkpoints.block_numbers[index],
                    block_hash: checkpoints.block_hashes[index].take(),
                    events_processed: checkpoints.events_processed[index],
                })
                .collect(),
            diff_checkpoints,
            staged,
            history: self.commit.history_policy.decide(&history),
            progress: progressed_chains
                .iter()
                .map(|after| ChainProgress {
                    chain_id: after.chain_id,
                    progress_block: after.progress_block_number,
                    progress_block_time: after.progress_block_time,
                    source_block: after.source_block_number,
                    events_processed: after.total_events_processed,
                })
                .collect(),
            addresses,
            chain_meta: Vec::new(),
            rollback,
            items: total_batch_size as usize,
        };
        let batch = Batch {
            total_batch_size,
            chains: kept
                .into_iter()
                .map(|(chain_id, meta)| batch::ChainItems {
                    chain_id,
                    items: crate::chain_buffer::HeldItems::meta_only(meta),
                    parse_seconds: 0.,
                })
                .collect(),
            progressed_chains,
            checkpoints,
            history,
        };
        Ok(BatchRan {
            batch,
            commit: Commit::Batch(Box::new(commit)),
            staging_seconds,
        })
    }

    /// What JavaScript staged for the batch, taken out of staging, and the
    /// staging time of each store it was for.
    fn take_staged(&self, staged: StagedBatch) -> Result<(Vec<StagedPart<Arena>>, StagingSeconds)> {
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
                creates: false,
                rows: take(handle)?,
            });
        }
        if let Some(handle) = staged.deliveries {
            parts.push(StagedPart {
                table: StagedTable::Deliveries,
                creates: false,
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
                creates: false,
                rows: take(changes.handle)?,
            });
        }
        for cache in staged.effect_caches {
            parts.push(StagedPart {
                table: StagedTable::EffectCache { table: cache.table },
                creates: cache.create,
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
