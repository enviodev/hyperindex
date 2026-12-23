//! Makes the batches `process` decides: turns the event loop before each,
//! builds its items from the chains' buffers, and hands it to JavaScript to
//! run, taking back what its handlers staged.

use std::sync::Arc;

use anyhow::Result;
use napi::bindgen_prelude::BigInt;

use super::batch::{self, Batch, ChainBeforeBatch, Prebuild};
use super::commits::{Commit, StagedPart, StagedTable};
use super::host::{
    BatchToRun, ChainItems, DiffCheckpointToRun, HostAnswer, HostRequest, ProgressedChain,
    StagedBatch,
};
use super::process::{BatchRan, BatchRun, StagingSeconds};
use super::state::StagedRows;
use super::tasks::Outcome;
use super::{Engine, TaskError, TaskResult};
use crate::js_number::{chain_id_from_js, u64_to_js};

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
                engine
                    .make_batch(chains, is_realtime)
                    .await
                    .map_err(TaskError::into_cause),
            )
        });
    }

    /// Builds the batch, with what its handlers will read in memory.
    async fn make_batch(
        self: &Arc<Self>,
        chains: Vec<ChainBeforeBatch>,
        is_realtime: bool,
    ) -> TaskResult<Batch> {
        let mut batch = batch::make(chains, self.config.batch_size, is_realtime).await?;
        // Together: with many chains near the head, each would wait for the
        // reads of those before it.
        batch.expected_rows =
            futures_util::future::try_join_all(batch.chains.iter_mut().map(async |chain| {
                match chain.expected_rows.take() {
                    // Nothing when reading ahead failed: the handlers ask instead.
                    Some(expected_rows) => Ok(expected_rows.await.unwrap_or_default()),
                    None => {
                        self.expected_rows(chain.chain_id, &chain.items.events)
                            .await
                    }
                }
            }))
            .await?;
        Ok(batch)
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

    pub(super) fn prebuild(self: &Arc<Self>, prebuild: Prebuild) {
        let engine = self.clone();
        self.clock.spawn(Box::pin(async move {
            if let Some(rows) = prebuild.run().await
                && let Ok(expected) = engine.expected_rows(rows.chain_id, &rows.events).await
            {
                // The batch they were for may have gone without them.
                let _ = rows.expected_rows.send(expected);
            }
        }));
    }

    /// Hands the batch to JavaScript, waits for its handlers to run and
    /// takes what they staged. Returns what Rust keeps of it, and its write.
    async fn ask_to_run(&self, mut run: BatchRun) -> TaskResult<BatchRan> {
        // As the batches before left them: nothing runs between them and this.
        let (rows, named_by) = self.rows_of(std::mem::take(&mut run.batch.expected_rows))?;
        let events = run
            .batch
            .chains
            .iter()
            .map(|chain| (chain.chain_id, chain.items.events.clone()))
            .collect();
        let storage_reads = {
            let mut state = self.state();
            state.running = state.running.next(events, named_by);
            std::mem::take(&mut state.storage_reads)
        };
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
            history_chain_ids: self
                .commit
                .history_policy
                .decide(&run.batch.history)
                .into_iter()
                .filter(|&(_, keeps)| keeps)
                .map(|(chain_id, _)| u64_to_js(chain_id))
                .collect(),
            rows: Vec::new(),
            storage_reads,
            is_realtime: run.is_realtime,
        };
        // Handed over only once the request is made: a request a stopped host
        // never makes leaves the rows held, and dropping them frees them.
        let HostAnswer::BatchDone {
            staged,
            unread_rows,
        } = self
            .host
            .ask(|request| HostRequest::RunBatch {
                request,
                batch: BatchToRun {
                    chains: held
                        .into_iter()
                        .map(|(chain_id, items)| ChainItems {
                            chain_id: u64_to_js(chain_id),
                            items: items.hand_over(),
                        })
                        .collect(),
                    rows: rows
                        .into_iter()
                        .map(|rows| rows.hand_over(&self.commit.staging))
                        .collect(),
                    ..to_run
                },
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the batch's staged rows").into());
        };
        self.judge_reads(unread_rows)?;
        let (staged, staging_seconds) = self.take_staged(staged)?;
        let mut ran = run.ran(staged, staging_seconds, self.commit.history_policy);
        if let Commit::Batch(commit) = &mut ran.commit {
            let frontier = commit.frontier();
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
