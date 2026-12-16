//! Processing: builds each batch from the chains' buffers, hands it to
//! JavaScript to run and write, and moves each chain on.

use std::sync::Arc;

use anyhow::{Context as _, Result};

use super::batch::{self, Batch, Prebuilt};
use super::chain::Chain;
use super::host::{BatchToRun, ChainHistory, ChainItems, HostRequest, ProgressedChain};
use super::{Engine, RollbackState, Step, UNEXPECTED_ERROR_MESSAGE};
use crate::indexer::storage::RegisteredAddresses;
use crate::js_number::u64_to_js;
use crate::storage::types::Addresses;

impl Engine {
    pub(crate) fn schedule_processing(self: &Arc<Self>) {
        let indexer = self.clone();
        self.launch(async move { indexer.start_processing().await });
    }

    /// The single processing loop: runs batches back to back while there is
    /// work and no reorg is resolving, then exits for producers to kick it
    /// again.
    pub(super) async fn start_processing(self: Arc<Self>) {
        {
            let mut run = self.run();
            if run.is_processing {
                run.is_processing_requested = true;
                return;
            }
            if self.fetcher.is_stopped() {
                return;
            }
            self.settle_stalled_on_fetch(&mut run);
            run.is_processing = true;
        }
        // The first batch always runs: it handles the caught-up exit even
        // with nothing to process.
        let mut has_more_work = true;
        while has_more_work && !self.fetcher.is_stopped() && !self.fetcher.is_resolving_reorg() {
            // An event loop turn before every batch, as `main` had from its
            // promise for the built items. Responses that landed join the
            // batch, and the previous batch's write commits, in an I/O
            // callback, before it runs. Without it, batches built ahead ran
            // back to back with no I/O callback between them, writes waited
            // behind all of them and the in-memory store held every change
            // meanwhile.
            self.js_thread.event_loop_turn(self.clock.busy()).await;
            if self.fetcher.is_stopped() || self.fetcher.is_resolving_reorg() {
                break;
            }
            let processed_before = {
                let mut run = self.run();
                run.is_processing_requested = false;
                run.processed_batches_count
            };
            match self.process_next_batch().await {
                Err(error) => self.fail_step(UNEXPECTED_ERROR_MESSAGE, error),
                Ok(()) => {
                    let mut run = self.run();
                    has_more_work = run.processed_batches_count > processed_before
                        || std::mem::take(&mut run.is_processing_requested);
                }
            }
        }
        self.run().is_processing = false;
        self.report_arrival_at_head();

        // A reorg detected mid-batch parks its rollback until the loop idles.
        if self.fetcher.is_resolving_reorg() {
            self.schedule_rollback();
        } else if !self.fetcher.is_stopped() && !self.chains.iter().all(Chain::is_fetching_at_head)
        {
            // Only a stall on fetching while some chain still has blocks to
            // bring in: otherwise it idles at the tip.
            let now = self.clock.now_ms();
            self.run().stalled_on_fetch.mark(now);
        }
    }

    pub(super) async fn process_next_batch(self: &Arc<Self>) -> Step {
        // The transitions below advance the chains for the next round;
        // this batch is made and processed against them as they are now.
        let is_in_reorg_threshold_before = self.is_in_reorg_threshold();
        let is_realtime_before = self.fetcher.is_realtime();
        let epoch = self.run().epoch;
        let batch = batch::make(
            self.chains.iter().map(Chain::before_batch).collect(),
            self.config.batch_size,
            is_realtime_before,
        )
        .await?;
        for chain_items in &batch.chains {
            if let Some(chain) = self.chain(chain_items.chain_id) {
                chain.state().parse_seconds += chain_items.parse_seconds;
            }
        }
        // A reorg that began, or a stop, while the items were built removed or
        // replaced what they were built from. Only those move the epoch
        // mid-batch: a rollback executes once processing is idle.
        if self.is_stale(epoch) {
            return Ok(());
        }
        self.process_built_batch(batch, is_in_reorg_threshold_before, is_realtime_before)
            .await
    }

    pub(super) async fn process_built_batch(
        self: &Arc<Self>,
        batch: Batch,
        is_in_reorg_threshold_before: bool,
        is_realtime_before: bool,
    ) -> Step {
        let should_enter_reorg_threshold = !is_in_reorg_threshold_before
            && self.config.should_rollback_on_reorg
            && self.is_ready_to_enter_reorg_threshold(&batch);
        if should_enter_reorg_threshold {
            self.enter_reorg_threshold();
        }

        if batch.progressed_chains.is_empty() {
            if should_enter_reorg_threshold {
                self.fetcher.schedule_fetch();
            }
            // A backfill that reached the head and died before finalizing
            // resumes here, still owing the schema its deferred indexes.
            self.mark_caught_up_if_settled();
            if self.should_finalize_indexes() {
                self.finalize_backfill().await?;
            }
            self.switch_to_realtime_source(is_realtime_before);
            // Resumed from storage, everything may already be processed.
            self.report_finished();
            if self.all_processed_to_end_block() && !self.may_stay_up() {
                self.exit().await?;
            }
            return Ok(());
        }

        for chain in &self.chains {
            chain.advance_after_batch(&batch);
        }
        // The next batch's items build while this one's handlers run.
        self.prebuild_next_batch();
        // A response landing mid-batch commits only fetch-frontier fields,
        // and the batch's progress only progress fields.
        self.fetcher.schedule_fetch();

        let batch = self.ask_to_run(batch).await?;
        self.run().processed_batches_count += 1;

        if self.fetcher.is_resolving_reorg() {
            // Progress applied so the rollback diff is computed against it;
            // the loop exit hands off to the rollback.
            self.apply_batch_progress(&batch);
            return Ok(());
        }
        self.run().rollback = RollbackState::None;
        self.apply_batch_progress(&batch);
        drop(batch);
        self.report_finished();
        // Holds the loop for the whole finalize, which is what pauses
        // processing while the indexes are built.
        if self.should_finalize_indexes() {
            self.finalize_backfill().await?;
        }
        self.switch_to_realtime_source(is_realtime_before);

        let all_caught_up = self.all_processed_to_end_block();
        if all_caught_up && !self.may_stay_up() {
            self.exit().await?;
        } else if !all_caught_up
            && self.config.exit_after_first_event_block
            && self.chains.iter().all(Chain::is_at_head_without_end_block)
        {
            self.fail(
                "No events found between startBlock and chain head. Cannot auto-detect endBlock.",
                None,
            );
        } else {
            self.stage_chain_meta();
        }
        Ok(())
    }

    /// Hands the batch to JavaScript and waits for its handlers to run.
    /// Returns what Rust keeps of it.
    pub(super) async fn ask_to_run(&self, batch: Batch) -> Step<Batch> {
        let registered_addresses = self.drain_registered_addresses(&batch)?;
        let is_realtime = self.chains.iter().all(Chain::is_ready);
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
                .chains
                .iter()
                .find(|chain| chain.id == chain_items.chain_id)
                .and_then(|chain| chain.simulate_delivery.as_ref())
            {
                delivery.mark_delivered(&meta);
            }
            held.push((u64_to_js(chain_items.chain_id), chain_items.items));
            kept.push((chain_items.chain_id, meta));
        }
        let to_run = BatchToRun {
            total_batch_size,
            chains: Vec::new(),
            progressed_chains: progressed_chains.iter().map(progressed_to_js).collect(),
            checkpoint_chain_ids: checkpoints
                .chain_ids
                .iter()
                .copied()
                .map(u64_to_js)
                .collect(),
            checkpoint_block_numbers: checkpoints.block_numbers.clone(),
            // Only storage reads the hashes and event counts.
            checkpoint_block_hashes: std::mem::take(&mut checkpoints.block_hashes),
            checkpoint_events_processed: std::mem::take(&mut checkpoints.events_processed),
            registered_addresses,
            history: history
                .iter()
                .map(|&(chain_id, should_save_history)| ChainHistory {
                    chain_id: u64_to_js(chain_id),
                    should_save_history,
                })
                .collect(),
            is_realtime,
        };
        // Handed over only once the request is made: a request a stopped host
        // never makes leaves the rows held, and dropping them frees them.
        self.host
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
            .await?;
        Ok(Batch {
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
        })
    }

    /// The registrations each progressed chain's batch commits.
    pub(super) fn drain_registered_addresses(
        &self,
        batch: &Batch,
    ) -> Result<Option<RegisteredAddresses>> {
        let mut columns = Addresses::default();
        for after in &batch.progressed_chains {
            let Some(chain) = self.chain(after.chain_id) else {
                continue;
            };
            let address_store = &chain.fetch.address_store;
            // Most batches register nothing.
            if address_store.pending_count() == 0 {
                continue;
            }
            for address in address_store.drain_for_write(after.progress_block_number) {
                columns.chain_ids.push(u64_to_js(after.chain_id));
                columns.addresses.push(address.address);
                columns.contract_ids.push(address.contract_id);
                // Fetching refuses a height past what storage keeps, and an
                // address registers at a fetched block.
                columns.registration_blocks.push(
                    i32::try_from(address.registration_block)
                        .context("Internal error: a registration block passed the known height")?,
                );
            }
        }
        Ok((!columns.chain_ids.is_empty()).then(|| RegisteredAddresses::new(columns)))
    }

    /// Builds ahead the items of the chain the next batch starts with.
    pub(super) fn prebuild_next_batch(self: &Arc<Self>) {
        let target_items = self.config.batch_size;
        let inputs: Vec<_> = self
            .chains
            .iter()
            .map(|chain| batch::ChainOrderInput {
                buffer: &chain.fetch.chain_buffer,
                buffer_block_number: chain.buffer_block_number(),
                progress_percentage: chain.progress_percentage(),
                progress_block_number: chain.processing_block_number(),
            })
            .collect();
        let order = batch::sort_for_batch(&inputs, target_items);
        let Some(&first) = order.first() else {
            return;
        };
        let (chain, input) = (&self.chains[first], &inputs[first]);
        let from_block = input.progress_block_number + 1;
        let max_block = input.buffer_block_number;
        let buffer = input.buffer.clone();
        if buffer.count_items_in_block_range(from_block, max_block) == 0 {
            chain.state().prebuilt = None;
            return;
        }
        let (sender, receiver) = tokio::sync::oneshot::channel();
        chain.state().prebuilt = Some(Prebuilt {
            from_block,
            max_block,
            target_items,
            items: receiver,
        });
        self.clock.spawn(Box::pin(async move {
            let _ = sender.send(
                buffer
                    .build_handlers(from_block, max_block, target_items)
                    .await,
            );
        }));
    }

    /// Commits each progressed chain's batch progress, then whether the whole
    /// indexer caught up. Being caught up doesn't make it ready: the deferred
    /// indexes still have to be committed (`mark_ready`).
    pub(super) fn apply_batch_progress(&self, batch: &Batch) {
        let mut every_chain_caught_up = true;
        for chain in &self.chains {
            chain.apply_batch_progress(batch);
            if !chain.has_caught_up() {
                every_chain_caught_up = false;
            }
        }
        // A batch applied while a reorg resolves catches nothing up: the
        // rollback rewinds it, and finalizing then would enter realtime
        // before the rolled back blocks are indexed again.
        let caught_up =
            every_chain_caught_up && self.next_item_is_none() && !self.fetcher.is_resolving_reorg();
        let mut run = self.run();
        run.is_caught_up = run.is_caught_up || (!run.hold_realtime && caught_up);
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
