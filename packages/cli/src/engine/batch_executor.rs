//! Makes the batches `process` decides: turns the event loop before each,
//! builds its items from the chains' buffers, and hands it to JavaScript to
//! run, taking back what its handlers staged.

use std::sync::Arc;

use anyhow::Result;
use napi::bindgen_prelude::BigInt;

use super::batch::{self, ChainBeforeBatch, Prebuilding};
use super::commits::{Commit, StagedPart, StagedTable};
use super::host::{
    BatchToRun, ChainItems, DiffCheckpointToRun, HostAnswer, HostRequest, ProgressedChain,
    StagedBatch,
};
use super::process::{BatchRan, BatchRun, StagingSeconds};
use super::run_planner::BatchBlocks;
use super::state::StagedRows;
use super::tasks::Outcome;
use super::{Engine, TaskError, TaskResult};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::storage::stores::Stores;

impl Engine {
    pub(super) fn turn_event_loop(self: &Arc<Self>) {
        let engine = self.clone();
        self.launch_answered(Outcome::EventLoopTurned, async move {
            engine.js_thread.event_loop_turn(engine.clock.busy()).await;
            Outcome::EventLoopTurned
        });
    }

    pub(super) fn build_batch(self: &Arc<Self>, chains: Vec<ChainBeforeBatch>, is_realtime: bool) {
        let engine = self.clone();
        self.launch_answered(Outcome::BatchBuilt(Err(None)), async move {
            Outcome::BatchBuilt(
                batch::make(chains, engine.config.batch_size, is_realtime)
                    .await
                    .map_err(|error| TaskError::Failed(error).into_cause()),
            )
        });
    }

    pub(super) fn run_batch(self: &Arc<Self>, run: BatchRun) {
        let engine = self.clone();
        self.launch_answered(Outcome::BatchRan(Err(None)), async move {
            Outcome::BatchRan(match engine.ask_to_run(run).await {
                Ok(ran) => Ok(Box::new(ran)),
                Err(error) => Err(error.into_cause()),
            })
        });
    }

    /// On the JavaScript thread, like the batch that waits for the items: what
    /// it tells JavaScript is queued before that batch can name it.
    pub(super) fn prebuild(self: &Arc<Self>, prebuild: Prebuilding) {
        let engine = self.clone();
        self.launch(async move {
            prebuild
                .run(|prebuild, items| {
                    let is_wanted = matches!(engine.commit.stores, Stores::Database(_))
                        && !engine.state().stopped;
                    if is_wanted {
                        engine.host.tell(HostRequest::HandOverAhead {
                            chunk: prebuild.chunk,
                            follows: prebuild.follows,
                            chain_id: u64_to_js(prebuild.chain_id),
                            items: items.hand_over(),
                        });
                    }
                    is_wanted
                })
                .await;
            engine.drive(Outcome::Prebuilt);
        });
    }

    /// Hands the batch to JavaScript, waits for its handlers to run and
    /// takes what they staged. Returns what Rust keeps of it, and its write.
    async fn ask_to_run(&self, mut run: BatchRun) -> TaskResult<BatchRan> {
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
            history_chain_ids: self
                .commit
                .history_policy
                .decide(&run.batch.history)
                .into_iter()
                .filter(|&(_, keeps)| keeps)
                .map(|(chain_id, _)| u64_to_js(chain_id))
                .collect(),
            is_realtime: run.is_realtime,
        };
        self.state().planning.blocks = BatchBlocks {
            chain_ids: checkpoints.chain_ids.clone(),
            block_numbers: checkpoints.block_numbers.clone(),
            checkpoint_ids: run.checkpoint_ids.clone(),
            history_chain_ids: to_run
                .history_chain_ids
                .iter()
                .map(|chain_id| chain_id.cast_unsigned())
                .collect(),
        };
        // Handed over only once the request is made: a request a stopped host
        // never makes leaves the rows held, and dropping them frees them.
        let chains = &mut run.batch.chains;
        let HostAnswer::BatchDone { staged, front } = self
            .host
            .ask(|request| HostRequest::RunBatch {
                request,
                batch: BatchToRun {
                    chains: chains
                        .iter_mut()
                        .map(|chain| {
                            let chain_id = u64_to_js(chain.chain_id);
                            match chain.chunk {
                                Some(chunk) => ChainItems::InChunk { chain_id, chunk },
                                None => ChainItems::Built {
                                    chain_id,
                                    items: chain.items.hand_over(),
                                },
                            }
                        })
                        .collect(),
                    ..to_run
                },
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the batch's staged rows").into());
        };
        let (mut staged, staging_seconds) = self.take_staged(staged)?;
        staged.append(&mut self.state().planning.batch);
        let mut ran = run.ran(staged, staging_seconds, self.commit.history_policy);
        if let Commit::Batch(commit) = &mut ran.commit {
            let frontier = commit.frontier();
            self.state().entities.front_reached(front.cast_unsigned());
            self.keep_batch(&mut commit.staged, frontier, &commit.diff_checkpoints)?;
        }
        Ok(ran)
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
