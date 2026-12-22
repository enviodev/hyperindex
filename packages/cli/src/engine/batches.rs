//! Processing: builds each batch from the chains' buffers, hands it to
//! JavaScript to run and write, and moves each chain on.

use std::sync::Arc;

use anyhow::{Context as _, Result};

use super::batch::{self, Batch, Prebuilt};
use super::batch_rows::ExpectedRows;
use napi::bindgen_prelude::BigInt;

use super::commits::{
    BatchCommit, ChainProgress, Checkpoint, Commit, RegisteredAddress, StagedPart, StagedTable,
};
use super::host::{
    BatchToRun, ChainItems, DiffCheckpointToRun, HostAnswer, HostRequest, ProgressedChain,
    StagedBatch,
};
use super::state::{BatchLoop, ChainState, IndexerState};
use super::tasks::ProcessingEvent;
use super::{Engine, Step, UNEXPECTED_ERROR_MESSAGE};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::storage::columnar::Arena;

impl Engine {
    pub(crate) fn schedule_processing(self: &Arc<Self>) {
        self.launch(self.clone().start_processing());
    }

    /// Whether the loop stops: the run stopped, or a reorg is resolving.
    fn is_processing_paused(&self) -> bool {
        let state = self.state();
        state.stopped || state.reorg.is_resolving()
    }

    /// The single processing loop: runs batches back to back while there is
    /// work and no reorg is resolving, then exits for producers to kick it
    /// again.
    async fn start_processing(self: Arc<Self>) {
        {
            let mut state = self.state();
            if let BatchLoop::Running { requested_again } = &mut state.batch_loop {
                *requested_again = true;
                return;
            }
            if state.stopped {
                return;
            }
            state.counters.stalled_on_fetch.settle(self.clock.now_ms());
            state.batch_loop = BatchLoop::Running {
                requested_again: false,
            };
        }
        // The first batch always runs: it handles the caught-up exit even
        // with nothing to process.
        let mut has_more_work = true;
        while has_more_work && !self.is_processing_paused() {
            // An event loop turn before every batch, as `main` had from its
            // promise for the built items. Responses that landed join the
            // batch, and the previous batch's write commits, in an I/O
            // callback, before it runs. Without it, batches built ahead ran
            // back to back with no I/O callback between them, writes waited
            // behind all of them and the in-memory store held every change
            // meanwhile.
            self.js_thread.event_loop_turn(self.clock.busy()).await;
            if self.is_processing_paused() || self.wait_for_storage_capacity().await.is_err() {
                break;
            }
            if self.is_processing_paused() {
                break;
            }
            let processed_before = {
                let mut state = self.state();
                state.batch_loop = BatchLoop::Running {
                    requested_again: false,
                };
                state.processed_batches_count
            };
            match self.process_next_batch().await {
                Err(error) => self.fail_step(UNEXPECTED_ERROR_MESSAGE, error),
                Ok(()) => {
                    let state = self.state();
                    has_more_work = state.processed_batches_count > processed_before
                        || matches!(
                            state.batch_loop,
                            BatchLoop::Running {
                                requested_again: true
                            }
                        );
                }
            }
        }
        self.state().batch_loop = BatchLoop::Idle;
        self.report_arrival_at_head();

        let is_resolving_reorg = {
            let mut state = self.state();
            let is_resolving_reorg = state.reorg.is_resolving();
            // Only a stall on fetching while some chain still has blocks to
            // bring in: otherwise it idles at the tip.
            if !is_resolving_reorg
                && !state.stopped
                && !state
                    .chains
                    .iter()
                    .all(|chain_state| chain_state.fetch.is_fetching_at_head())
            {
                state.counters.stalled_on_fetch.mark(self.clock.now_ms());
            }
            is_resolving_reorg
        };
        // A reorg detected mid-batch parks its rollback until the loop idles.
        if is_resolving_reorg {
            self.report_processing(ProcessingEvent::WentIdle);
        }
    }

    /// Holds the next batch while the writes owed hold as many rows and items
    /// as the run keeps in memory and a batch waits behind the one in flight:
    /// only a write can free them, and with no batch queued the next batch is
    /// what the next write takes. A reorg stops the wait: its rollback drains
    /// the queue.
    async fn wait_for_storage_capacity(&self) -> Step {
        let target = self.commit.in_memory_objects_target;
        let is_over = |state: &IndexerState| {
            state.commits.queue.has_queued_batch() && state.commits.queue.staged_rows() >= target
        };
        if !is_over(&self.state()) {
            return Ok(());
        }
        let started_ms = self.clock.now_ms();
        let waited = self
            .wait_for_commits(|state| !is_over(state) || state.reorg.is_resolving())
            .await;
        self.state().counters.stalled_on_storage_write_seconds +=
            (self.clock.now_ms() - started_ms) / 1000.;
        waited
    }

    async fn process_next_batch(self: &Arc<Self>) -> Step {
        // The transitions below advance the chains for the next round; this
        // batch is made and processed against them as they are now.
        let (chains, is_in_reorg_threshold_before, is_realtime_before, reorg_epoch) = {
            let mut state = self.state();
            let is_in_reorg_threshold_before = state.is_in_reorg_threshold();
            let is_realtime_before = state.is_realtime();
            let chains = self
                .chains
                .iter()
                .zip(&mut state.chains)
                .map(|(chain, chain_state)| chain_state.before_batch(chain))
                .collect();
            (
                chains,
                is_in_reorg_threshold_before,
                is_realtime_before,
                state.reorg_epoch,
            )
        };
        let mut batch = batch::make(chains, self.config.batch_size, is_realtime_before).await?;
        let mut expected = Vec::with_capacity(batch.chains.len());
        for chain in &mut batch.chains {
            expected.push(match chain.expected_rows.take() {
                // Nothing when reading ahead failed: the handlers ask instead.
                Some(expected_rows) => expected_rows.await.unwrap_or_default(),
                None => {
                    self.expected_rows(chain.chain_id, &chain.items.events)
                        .await?
                }
            });
        }
        {
            let mut state = self.state();
            for chain_items in &batch.chains {
                if let Some(chain_index) = self.chain_index(chain_items.chain_id) {
                    state.chains[chain_index].counters.parse_seconds += chain_items.parse_seconds;
                }
            }
            // A reorg that began, or a stop, while the items were built
            // removed or replaced what they were built from. Only those move
            // the epoch mid-batch: a rollback executes once processing is
            // idle.
            if state.is_reorg_stale(reorg_epoch) {
                return Ok(());
            }
        }
        self.process_built_batch(
            batch,
            expected,
            is_in_reorg_threshold_before,
            is_realtime_before,
        )
        .await
    }

    async fn process_built_batch(
        self: &Arc<Self>,
        batch: Batch,
        expected: Vec<ExpectedRows>,
        is_in_reorg_threshold_before: bool,
        is_realtime_before: bool,
    ) -> Step {
        let should_enter_reorg_threshold = {
            let mut state = self.state();
            let should_enter_reorg_threshold = !is_in_reorg_threshold_before
                && self.config.should_rollback_on_reorg
                && state.is_ready_to_enter_reorg_threshold(&self.chains, &batch);
            if should_enter_reorg_threshold {
                state.enter_reorg_threshold(&self.chains);
            }
            should_enter_reorg_threshold
        };

        if batch.progressed_chains.is_empty() {
            if should_enter_reorg_threshold {
                self.report_processing(ProcessingEvent::MovedChains);
            }
            // A backfill that reached the head and died before finalizing
            // resumes here, still owing the schema its deferred indexes.
            let should_finalize_indexes = {
                let mut state = self.state();
                state.mark_caught_up_if_settled(&self.chains);
                state.should_finalize_indexes()
            };
            if should_finalize_indexes {
                self.finalize_backfill().await?;
            }
            self.switch_to_realtime_source(is_realtime_before);
            let should_exit = {
                let mut state = self.state();
                // Resumed from storage, everything may already be processed.
                state.report_finished(&self.chains);
                state.all_processed_to_end_block()
                    && !state.may_stay_up(self.config.keep_process_alive)
            };
            if should_exit {
                self.exit().await?;
            }
            return Ok(());
        }

        {
            let mut state = self.state();
            for (chain, chain_state) in self.chains.iter().zip(&mut state.chains) {
                chain_state.advance_after_batch(chain, &batch);
            }
            // The next batch's items build while this one's handlers run.
            self.prebuild_next_batch(&mut state);
        }
        // A response landing mid-batch commits only fetch-frontier fields,
        // and the batch's progress only progress fields.
        self.report_processing(ProcessingEvent::MovedChains);

        let batch = self.ask_to_run(batch, expected).await?;
        let should_finalize_indexes = {
            let mut state = self.state();
            state.processed_batches_count += 1;
            if state.reorg.is_resolving() {
                // Progress applied so the rollback diff is computed against
                // it; the loop exit hands off to the rollback.
                state.apply_batch_progress(&self.chains, &batch);
                return Ok(());
            }
            state.apply_batch_progress(&self.chains, &batch);
            drop(batch);
            state.report_finished(&self.chains);
            state.should_finalize_indexes()
        };
        // Holds the loop for the whole finalize, which is what pauses
        // processing while the indexes are built.
        if should_finalize_indexes {
            self.finalize_backfill().await?;
        }
        self.switch_to_realtime_source(is_realtime_before);

        let (all_caught_up, may_stay_up, is_at_head_without_end_block) = {
            let state = self.state();
            (
                state.all_processed_to_end_block(),
                state.may_stay_up(self.config.keep_process_alive),
                state
                    .chains
                    .iter()
                    .all(ChainState::is_at_head_without_end_block),
            )
        };
        if all_caught_up && !may_stay_up {
            self.exit().await?;
        } else if !all_caught_up
            && self.config.exit_after_first_event_block
            && is_at_head_without_end_block
        {
            self.fail(
                "No events found between startBlock and chain head. Cannot auto-detect endBlock.",
                None,
            );
        } else {
            self.report_processing(ProcessingEvent::ChangedChainMeta);
        }
        Ok(())
    }

    /// Hands the batch to JavaScript, waits for its handlers to run and
    /// queues the write of what they staged. Returns what Rust keeps of it.
    pub(super) async fn ask_to_run(
        self: &Arc<Self>,
        batch: Batch,
        expected: Vec<ExpectedRows>,
    ) -> Step<Batch> {
        let rows = self.rows_of(expected)?;
        let events = batch
            .chains
            .iter()
            .map(|chain| (chain.chain_id, chain.items.events.clone()))
            .collect();
        let addresses = self.drain_registered_addresses(&batch)?;
        // Numbered when it is handed over, with no await before: a batch
        // carries the rollback executed before it, whose diff takes the first
        // ids, and a reorg found later drains it before it reads storage.
        let (rollback, diff_checkpoints, checkpoint_ids, is_realtime, storage_reads) = {
            let mut state = self.state();
            state.running = state.running.next(events);
            let rollback = state.commits.pending_rollback.take();
            let diff_blocks = rollback
                .as_ref()
                .map_or(&[][..], |rollback| rollback.diff_blocks.as_slice());
            let (diff_checkpoints, checkpoint_ids) = state
                .commits
                .ids
                .allocate(diff_blocks, &batch.checkpoints.chain_ids);
            // Every chain is ready: what `context.chain` says.
            let is_realtime = state.chains.iter().all(ChainState::is_ready);
            (
                rollback,
                diff_checkpoints,
                checkpoint_ids,
                is_realtime,
                std::mem::take(&mut state.storage_reads),
            )
        };
        let Batch {
            total_batch_size,
            chains,
            progressed_chains,
            mut checkpoints,
            history,
        } = batch;
        let keeps_history = self.commit.history_policy.decide(&history);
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
            history_chain_ids: keeps_history
                .iter()
                .filter(|&(_, &keeps)| keeps)
                .map(|(&chain_id, _)| u64_to_js(chain_id))
                .collect(),
            rows: Vec::new(),
            storage_reads,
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
        let staged = self.take_staged(staged)?;
        let mut commit = BatchCommit {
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
            history: keeps_history,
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
        let frontier = commit.frontier();
        self.keep_batch(&mut commit.staged, frontier, &commit.diff_checkpoints)?;
        self.enqueue_commit(Commit::Batch(Box::new(commit)));
        Ok(Batch {
            total_batch_size,
            chains: kept
                .into_iter()
                .map(|(chain_id, meta)| batch::ChainItems {
                    chain_id,
                    items: crate::chain_buffer::HeldItems::meta_only(meta),
                    parse_seconds: 0.,
                    expected_rows: None,
                })
                .collect(),
            progressed_chains,
            checkpoints,
            history,
        })
    }

    /// What JavaScript staged for the batch, taken out of staging. Staging
    /// time is charged to the store it was for.
    fn take_staged(&self, staged: StagedBatch) -> Result<Vec<StagedPart<Arena>>> {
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
        let mut state = self.state();
        for (store, seconds) in [
            ("postgres", staged.postgres_staging_seconds),
            ("clickhouse", staged.clickhouse_staging_seconds),
        ] {
            if seconds > 0. {
                *state
                    .counters
                    .unwritten_staging_seconds
                    .entry(store.to_string())
                    .or_default() += seconds;
            }
        }
        Ok(parts)
    }

    /// The registrations each progressed chain's batch commits.
    pub(super) fn drain_registered_addresses(
        &self,
        batch: &Batch,
    ) -> Result<Vec<RegisteredAddress>> {
        let mut registered = Vec::new();
        for after in &batch.progressed_chains {
            let Some(chain_index) = self.chain_index(after.chain_id) else {
                continue;
            };
            let address_store = &self.chains[chain_index].address_store;
            // Most batches register nothing.
            if address_store.pending_count() == 0 {
                continue;
            }
            for address in address_store.drain_for_write(after.progress_block_number) {
                registered.push(RegisteredAddress {
                    chain_id: after.chain_id,
                    address: address.address,
                    contract_id: address.contract_id,
                    // Fetching refuses a height past what storage keeps, and
                    // an address registers at a fetched block.
                    registration_block: i32::try_from(address.registration_block)
                        .context("Internal error: a registration block passed the known height")?,
                });
            }
        }
        Ok(registered)
    }

    /// Builds ahead the items of the chain the next batch starts with.
    fn prebuild_next_batch(self: &Arc<Self>, state: &mut IndexerState) {
        let target_items = self.config.batch_size;
        let inputs: Vec<_> = self
            .chains
            .iter()
            .zip(&state.chains)
            .map(|(chain, chain_state)| batch::ChainOrderInput {
                buffer: &chain.chain_buffer,
                buffer_block_number: chain_state.fetch.buffer_block_number(),
                progress_percentage: chain_state.progress_percentage(chain),
                progress_block_number: chain_state.processing_block_number,
            })
            .collect();
        let order = batch::sort_for_batch(&inputs, target_items);
        let Some(&first) = order.first() else {
            return;
        };
        let input = &inputs[first];
        let from_block = input.progress_block_number + 1;
        let max_block = input.buffer_block_number;
        let buffer = input.buffer.clone();
        if buffer.count_items_in_block_range(from_block, max_block) == 0 {
            state.chains[first].prebuilt = None;
            return;
        }
        let (sender, items) = tokio::sync::oneshot::channel();
        let (rows_sender, expected_rows) = tokio::sync::oneshot::channel();
        state.chains[first].prebuilt = Some(Prebuilt {
            from_block,
            max_block,
            target_items,
            items,
            expected_rows,
        });
        let engine = self.clone();
        let chain_id = self.chains[first].config.chain_id;
        self.clock.spawn(Box::pin(async move {
            let built = buffer
                .build_handlers(from_block, max_block, target_items)
                .await;
            let events = built.as_ref().ok().map(|items| items.events.clone());
            let _ = sender.send(built);
            if let Some(events) = events
                && let Ok(expected) = engine.expected_rows(chain_id, &events).await
            {
                let _ = rows_sender.send(expected);
            }
        }));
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
