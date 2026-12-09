//! The indexer's loops: processing batches, rolling back on a reorg, running
//! contractRegister handlers, and the transitions across them (entering the
//! reorg threshold, finalizing the backfill, exiting). Every step runs as a
//! task on the JavaScript thread, one at a time, between JavaScript's own
//! steps (see `js_thread`).

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Instant;

use anyhow::{Context as _, Result};
use serde_json::json;

use super::batch::{self, Batch, Prebuilt};
use super::chain::{log_notice, Chain, Finished, RolledBackTo, REORG_THRESHOLD_ENTRY_MESSAGE};
use super::checkpoints::{CheckpointCursor, CheckpointSequence, Frontier};
use super::host::{
    frontier_from_js, BatchToRun, ChainBlock, ChainHistory, ChainItems, ChainMeta, Host,
    HostAnswer, HostRequest, ProgressedChain, RolledBackAddressKey, Stopped,
};
use super::runtime::RuntimeActivity;
use crate::address_store::AddressRegistration;
use crate::clock::{Clock, Task};
use crate::fetching::fetcher::{FetchEvent, Fetcher};
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::js_thread::JsThread;
use crate::logger::{BoundLogger, Level};
use crate::storage::types::Addresses;
use crate::storage::RegisteredAddresses;
use futures_util::FutureExt;
use napi::bindgen_prelude::BigInt;
use std::panic::AssertUnwindSafe;

/// Items one contractRegister run builds at most; a run ends at the first
/// block boundary past it.
const CONTRACT_REGISTER_TARGET_ITEMS: u32 = 5_000;

const UNEXPECTED_ERROR_MESSAGE: &str = "Indexer has failed with an unexpected error";

/// A panic in a step fails the indexer, which JavaScript reports and exits on,
/// instead of unwinding into the JavaScript thread that polls it.
fn failing_on_panic(me: Weak<Indexer>, step: Task) -> Task {
    Box::pin(async move {
        if let Err(panic) = AssertUnwindSafe(step).catch_unwind().await {
            let message = panic
                .downcast_ref::<&str>()
                .map(|message| (*message).to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_default();
            if let Some(indexer) = me.upgrade() {
                let cause = format!(
                    "A step panicked: {message}. This is a bug in envio: report it at https://github.com/enviodev/hyperindex/issues with these logs."
                );
                let failed = std::panic::catch_unwind(AssertUnwindSafe(|| {
                    indexer.fail(UNEXPECTED_ERROR_MESSAGE, Some(cause.clone()))
                }));
                // The step panicked holding a lock `fail` takes: still report
                // it, through the one path that takes none of them.
                if failed.is_err() {
                    indexer.host.tell(HostRequest::Failed {
                        message: UNEXPECTED_ERROR_MESSAGE.to_string(),
                        cause: Some(cause),
                    });
                }
            }
        }
    })
}

pub(crate) struct RunConfig {
    pub(crate) batch_size: u32,
    pub(crate) sequence: CheckpointSequence,
    pub(crate) should_rollback_on_reorg: bool,
    /// Development mode and the TUI keep the process up once caught up.
    pub(crate) keep_process_alive: bool,
    pub(crate) exit_after_first_event_block: bool,
}

enum RollbackState {
    None,
    ReorgDetected {
        chain_id: u64,
        block_number: i64,
    },
    FindingReorgDepth,
    FoundReorgDepth {
        chain_id: u64,
        target_block_number: i64,
    },
    /// Taken by the one pass that runs the rollback, so another pass the
    /// same reorg scheduled finds it taken.
    Executing,
    /// The diff is armed for the next write. What the rollback took from each
    /// chain's events counter, which a rollback redone before that write
    /// gives back first.
    Ready {
        events_processed_diff: HashMap<u64, f64>,
    },
}

/// Time processing sat idle waiting on fetching, for its metric. Settled
/// whenever the reason for the idle changes, so it never spans time another
/// counter owns (a rollback) or runs on past a stop.
#[derive(Default)]
struct FetchStall {
    since_ms: Option<f64>,
    seconds: f64,
}

impl FetchStall {
    /// A mark while one is open keeps the first, or a loop idling across
    /// several fetch kicks would under-report.
    fn mark(&mut self, now_ms: f64) {
        self.since_ms.get_or_insert(now_ms);
    }

    fn settle(&mut self, now_ms: f64) {
        if let Some(since_ms) = self.since_ms.take() {
            self.seconds += (now_ms - since_ms) / 1000.;
        }
    }

    /// With the open interval, so a scrape mid-stall isn't stale.
    fn seconds(&self, now_ms: f64) -> f64 {
        self.seconds
            + self
                .since_ms
                .map_or(0., |since_ms| (now_ms - since_ms) / 1000.)
    }
}

struct Run {
    /// Every chain has caught up and the indexes they owe are committed.
    is_realtime: bool,
    /// Every chain has caught up with nothing left to process, before the
    /// deferred indexes and `ready_at` are committed: the gap to
    /// `is_realtime` is the FinalizingIndexes phase.
    is_caught_up: bool,
    /// Set on a process driving part of a split run, until its supervisor
    /// says every chain of the run has arrived.
    hold_realtime: bool,
    is_processing: bool,
    /// Asked for while a batch ran, which was built before whatever asked.
    is_processing_requested: bool,
    /// Set once on a fatal error or a stop: every loop stops at it.
    stopped: bool,
    /// Bumped on a reorg and on the realtime transition. A batch or a
    /// contractRegister run started on an older one drops its result.
    epoch: u64,
    rollback: RollbackState,
    /// Runs ahead of the committed frontier while writes lag.
    processed_frontier: Frontier,
    processed_batches_count: u64,
    reported_arrival_at_head: bool,
    stalled_on_fetch: FetchStall,
    rollback_seconds: f64,
    rollback_count: u32,
    rollback_events_count: f64,
}

pub(crate) struct Indexer {
    /// By chain id, ascending.
    pub(crate) chains: Vec<Chain>,
    pub(crate) fetcher: Arc<Fetcher>,
    pub(crate) host: Host,
    config: RunConfig,
    run: Mutex<Run>,
    logger: BoundLogger,
    clock: Arc<dyn Clock>,
    js_thread: Arc<JsThread>,
}

/// A step stops quietly once the indexer has, whatever it was waiting on.
enum StepError {
    Stopped,
    Failed(anyhow::Error),
}

impl From<Stopped> for StepError {
    fn from(_: Stopped) -> Self {
        StepError::Stopped
    }
}

impl From<anyhow::Error> for StepError {
    fn from(error: anyhow::Error) -> Self {
        StepError::Failed(error)
    }
}

type Step<T = ()> = std::result::Result<T, StepError>;

pub(crate) struct IndexerParts {
    pub(crate) chains: Vec<Chain>,
    pub(crate) config: RunConfig,
    pub(crate) is_realtime: bool,
    pub(crate) hold_realtime: bool,
    pub(crate) committed_frontier: Frontier,
    pub(crate) target_buffer_size: f64,
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) js_thread: Arc<JsThread>,
    pub(crate) host: Host,
}

impl Indexer {
    pub(crate) fn new(parts: IndexerParts) -> Arc<Indexer> {
        let IndexerParts {
            mut chains,
            config,
            is_realtime,
            hold_realtime,
            committed_frontier,
            target_buffer_size,
            logger,
            clock,
            js_thread,
            host,
        } = parts;
        chains.sort_by_key(|chain| chain.id);
        let indexer = Arc::new_cyclic(|me: &Weak<Indexer>| {
            let (spawning, spawn_clock, spawner) = (js_thread.clone(), clock.clone(), me.clone());
            let (delivering, busy_clock, notified) = (js_thread.clone(), clock.clone(), me.clone());
            let fetcher = Fetcher::new(
                chains.iter().map(|chain| chain.fetch.clone()).collect(),
                target_buffer_size,
                config.exit_after_first_event_block,
                is_realtime,
                Box::new(move |task| {
                    spawning.spawn(spawn_clock.clone(), failing_on_panic(spawner.clone(), task));
                }),
                // Handled as a delivery, after what is already queued for
                // JavaScript and before the next task runs, as when
                // JavaScript handled it.
                Box::new(move |event| {
                    let indexer = notified.clone();
                    delivering.deliver(
                        busy_clock.busy(),
                        Box::new(move |_| {
                            if let Some(indexer) = indexer.upgrade() {
                                indexer.on_fetch_event(event);
                            }
                            Ok(())
                        }),
                    );
                }),
            );
            Indexer {
                chains,
                fetcher,
                host,
                config,
                run: Mutex::new(Run {
                    is_realtime,
                    is_caught_up: is_realtime,
                    hold_realtime,
                    is_processing: false,
                    is_processing_requested: false,
                    stopped: false,
                    epoch: 0,
                    rollback: RollbackState::None,
                    processed_frontier: committed_frontier,
                    processed_batches_count: 0,
                    reported_arrival_at_head: false,
                    stalled_on_fetch: FetchStall::default(),
                    rollback_seconds: 0.,
                    rollback_count: 0,
                    rollback_events_count: 0.,
                }),
                logger,
                clock,
                js_thread,
            }
        });
        indexer.mark_caught_up_on_resume();
        indexer
    }

    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap()
    }

    fn chain(&self, chain_id: u64) -> Option<&Chain> {
        self.chains.iter().find(|chain| chain.id == chain_id)
    }

    fn launch(self: &Arc<Self>, step: impl Future<Output = ()> + Send + 'static) {
        if !self.run().stopped {
            self.js_thread.spawn(
                self.clock.clone(),
                failing_on_panic(Arc::downgrade(self), Box::pin(step)),
            );
        }
    }

    pub(crate) fn start(self: &Arc<Self>) {
        self.fetcher.schedule_fetch();
        self.schedule_processing();
    }

    // --- Run state. ---

    pub(crate) fn is_stopped(&self) -> bool {
        self.run().stopped
    }

    pub(crate) fn is_realtime(&self) -> bool {
        self.run().is_realtime
    }

    /// From when a reorg is detected until its rollback target is resolved.
    pub(crate) fn is_resolving_reorg(&self) -> bool {
        matches!(
            self.run().rollback,
            RollbackState::ReorgDetected { .. }
                | RollbackState::FindingReorgDepth
                | RollbackState::FoundReorgDepth { .. }
                | RollbackState::Executing
        )
    }

    /// What the loops are doing now, for a caller waiting on them to settle.
    pub(crate) fn activity(&self) -> RuntimeActivity {
        let is_registering_contracts = self
            .chains
            .iter()
            .any(|chain| chain.fetch.is_registering_contracts());
        let should_finalize_indexes = self.should_finalize_indexes();
        let run = self.run();
        #[allow(clippy::cast_precision_loss, reason = "a batch count, far below 2^53")]
        RuntimeActivity {
            is_processing: run.is_processing,
            is_registering_contracts,
            should_finalize_indexes,
            processed_batches_count: run.processed_batches_count as f64,
        }
    }

    fn is_stale(&self, epoch: u64) -> bool {
        let run = self.run();
        run.stopped || run.epoch != epoch
    }

    /// Chains enter the threshold together: the run-wide reading.
    pub(crate) fn is_in_reorg_threshold(&self) -> bool {
        !self.chains.is_empty() && self.chains.iter().all(Chain::is_in_reorg_threshold)
    }

    fn next_item_is_none(&self) -> bool {
        !self.chains.iter().any(Chain::has_ready_item)
    }

    /// Whether this process got as far as it can without the run's leave:
    /// caught up, resumed realtime, or every chain waiting to enter the
    /// reorg threshold, which is as far as one fetches while the
    /// pre-threshold lag holds it.
    pub(crate) fn has_arrived_at_head(&self) -> bool {
        {
            let run = self.run();
            if run.is_caught_up || run.is_realtime {
                return true;
            }
        }
        !self.chains.is_empty()
            && self.chains.iter().all(|chain| {
                chain.is_ready_to_enter_reorg_threshold(chain.processing_block_number())
            })
    }

    /// The FinalizingIndexes phase, unless the run holds this process back.
    fn should_finalize_indexes(&self) -> bool {
        let run = self.run();
        run.is_caught_up && !run.is_realtime && !run.hold_realtime
    }

    fn settle_stalled_on_fetch(&self, run: &mut Run) {
        run.stalled_on_fetch.settle(self.clock.now_ms());
    }

    pub(crate) fn stalled_on_fetch_seconds(&self) -> f64 {
        self.run().stalled_on_fetch.seconds(self.clock.now_ms())
    }

    pub(crate) fn rollback_metrics(&self) -> (f64, u32, f64) {
        let run = self.run();
        (
            run.rollback_seconds,
            run.rollback_count,
            run.rollback_events_count,
        )
    }

    /// Stops every loop without reporting anything.
    pub(crate) fn stop(&self) {
        {
            let mut run = self.run();
            self.settle_stalled_on_fetch(&mut run);
            run.stopped = true;
        }
        self.fetcher.stop();
        self.host.stop();
    }

    /// The single fatal path: stops every loop before reporting, and only the
    /// first failure is reported.
    fn fail(&self, message: &str, cause: Option<String>) {
        {
            let mut run = self.run();
            if run.stopped {
                return;
            }
            self.settle_stalled_on_fetch(&mut run);
            run.stopped = true;
        }
        self.fetcher.stop();
        self.host.tell(HostRequest::Failed {
            message: message.to_string(),
            cause,
        });
        // A step already past its last check asks nothing after the failure:
        // JavaScript would run it against a stopped indexer.
        self.host.stop();
    }

    fn fail_step(&self, message: &str, error: StepError) {
        if let StepError::Failed(error) = error {
            self.fail(message, Some(format!("{error:#}")));
        }
    }

    pub(crate) fn release_realtime(self: &Arc<Self>) {
        self.run().hold_realtime = false;
        // Every chain is parked at the head with no batch coming: only a pass
        // through processing notices the hold is gone.
        self.schedule_processing();
    }

    fn invalidate_inflight(&self) {
        self.run().epoch += 1;
        self.fetcher.invalidate_inflight();
    }

    // --- Fetch events. ---

    fn on_fetch_event(self: &Arc<Self>, event: FetchEvent) {
        match event {
            FetchEvent::ScheduleProcessing => self.schedule_processing(),
            FetchEvent::ScheduleContractRegister { chain_id } => {
                self.schedule_contract_register(chain_id)
            }
            FetchEvent::StageMetadata => self.stage_chain_meta(),
            FetchEvent::ReorgDetected {
                chain_id,
                block_number,
                rollback,
            } => {
                if let Some(chain) = self.chain(chain_id) {
                    chain.record_reorg_detected(block_number);
                }
                if rollback {
                    self.begin_reorg(chain_id, block_number);
                    self.schedule_rollback();
                }
            }
            FetchEvent::Failed { message, cause } => self.fail(&message, cause),
        }
    }

    /// Fetching already paused for the reorg. Gives back what an unwritten
    /// rollback took from each events counter, before this one takes again,
    /// and drops the batch and contractRegister work started on the state
    /// the rollback changes.
    fn begin_reorg(&self, chain_id: u64, block_number: i64) {
        let mut run = self.run();
        if let RollbackState::Ready {
            events_processed_diff,
        } = &run.rollback
        {
            for chain in &self.chains {
                chain.prepare_reorg(events_processed_diff.get(&chain.id).copied());
            }
        }
        // Settled here, or the rollback would count as a stall on fetching.
        self.settle_stalled_on_fetch(&mut run);
        run.epoch += 1;
        run.rollback = RollbackState::ReorgDetected {
            chain_id,
            block_number,
        };
    }

    // --- Processing. ---

    pub(crate) fn schedule_processing(self: &Arc<Self>) {
        let indexer = self.clone();
        self.launch(async move { indexer.start_processing().await });
    }

    /// The single processing loop: runs batches back to back while there is
    /// work and no reorg is resolving, then exits for producers to kick it
    /// again.
    async fn start_processing(self: Arc<Self>) {
        {
            let mut run = self.run();
            if run.is_processing {
                run.is_processing_requested = true;
                return;
            }
            if run.stopped {
                return;
            }
            self.settle_stalled_on_fetch(&mut run);
            run.is_processing = true;
        }
        // The first batch always runs: it handles the caught-up exit even
        // with nothing to process.
        let mut has_more_work = true;
        while has_more_work && !self.is_stopped() && !self.is_resolving_reorg() {
            // An event loop turn before every batch, as `main` had from its
            // promise for the built items. Responses that landed join the
            // batch, and the previous batch's write commits, in an I/O
            // callback, before it runs. Without it, batches built ahead ran
            // back to back with no I/O callback between them, writes waited
            // behind all of them and the in-memory store held every change
            // meanwhile.
            self.js_thread.event_loop_turn(self.clock.busy()).await;
            if self.is_stopped() || self.is_resolving_reorg() {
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
        if self.is_resolving_reorg() {
            self.schedule_rollback();
        } else if !self.is_stopped() && !self.chains.iter().all(Chain::is_fetching_at_head) {
            // Only a stall on fetching while some chain still has blocks to
            // bring in: otherwise it idles at the tip.
            let now = self.clock.now_ms();
            self.run().stalled_on_fetch.mark(now);
        }
    }

    async fn process_next_batch(self: &Arc<Self>) -> Step {
        // The transitions below advance the chains for the next round;
        // this batch is made and processed against them as they are now.
        let is_in_reorg_threshold_before = self.is_in_reorg_threshold();
        let (is_realtime_before, epoch, frontier) = {
            let run = self.run();
            (run.is_realtime, run.epoch, run.processed_frontier.clone())
        };
        let batch = batch::make(
            self.chains.iter().map(Chain::before_batch).collect(),
            CheckpointCursor::new(self.config.sequence, frontier),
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

    async fn process_built_batch(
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
        {
            let mut run = self.run();
            run.processed_batches_count += 1;
            run.processed_frontier
                .merge_max(&Frontier::from_entries(batch.checkpoints.frontier()));
        }

        if self.is_resolving_reorg() {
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

    fn may_stay_up(&self) -> bool {
        self.config.keep_process_alive || self.run().hold_realtime
    }

    fn all_processed_to_end_block(&self) -> bool {
        self.chains.iter().all(Chain::has_processed_to_end_block)
    }

    /// Catching up switches the active source (sync to live): the waiter
    /// parked during backfill is bound to the old one.
    fn switch_to_realtime_source(&self, is_realtime_before: bool) {
        if !is_realtime_before && self.is_realtime() {
            self.invalidate_inflight();
            self.fetcher.schedule_fetch();
        }
    }

    /// Hands the batch to JavaScript and waits for its handlers to run.
    /// Returns what Rust keeps of it.
    async fn ask_to_run(&self, batch: Batch) -> Step<Batch> {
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
            held.push((u64_to_js(chain_items.chain_id), chain_items.items));
            kept.push((chain_items.chain_id, meta));
        }
        let to_run = BatchToRun {
            total_batch_size,
            chains: Vec::new(),
            progressed_chains: progressed_chains.iter().map(progressed_to_js).collect(),
            checkpoint_ids: checkpoints.ids.iter().copied().map(BigInt::from).collect(),
            checkpoint_chain_ids: checkpoints
                .chain_ids
                .iter()
                .copied()
                .map(u64_to_js)
                .collect(),
            checkpoint_block_numbers: checkpoints.block_numbers.clone(),
            // Only storage reads the hashes and event counts.
            checkpoint_block_hashes: std::mem::take(&mut checkpoints.block_hashes),
            checkpoint_items_count: checkpoints.items_count.clone(),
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

    /// The registrations each progressed chain's batch commits, each with the
    /// checkpoint of its block. Fails with nothing drained when one's block
    /// has no checkpoint in the batch.
    fn drain_registered_addresses(&self, batch: &Batch) -> Result<Option<RegisteredAddresses>> {
        let mut columns = Addresses::default();
        let mut checkpoint_ids = Vec::new();
        for after in &batch.progressed_chains {
            let Some(chain) = self.chain(after.chain_id) else {
                continue;
            };
            let address_store = &chain.fetch.address_store;
            // Most batches register nothing.
            if address_store.pending_count() == 0 {
                continue;
            }
            let checkpoints = &batch.checkpoints;
            let (ids, blocks): (Vec<i64>, Vec<i64>) = (0..checkpoints.ids.len())
                .filter(|&index| checkpoints.chain_ids[index] == after.chain_id)
                .map(|index| (checkpoints.ids[index], checkpoints.block_numbers[index]))
                .unzip();
            let drained = address_store
                .drain_for_write(after.progress_block_number, blocks)
                .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
            for address in drained {
                columns.chain_ids.push(u64_to_js(after.chain_id));
                columns.addresses.push(address.address);
                columns.contract_ids.push(
                    i32::try_from(address.contract_id)
                        .context("Internal error: a contract id is past what storage keeps")?,
                );
                // The stored column is a 32-bit integer.
                columns.registration_blocks.push(
                    i32::try_from(address.registration_block).with_context(|| {
                        format!(
                            "An address registered at block {} is past the highest block \
                             storage keeps registrations for, {}.",
                            address.registration_block,
                            i32::MAX
                        )
                    })?,
                );
                checkpoint_ids.push(ids[address.checkpoint_idx as usize]);
            }
        }
        Ok((!checkpoint_ids.is_empty()).then(|| RegisteredAddresses::new(columns, checkpoint_ids)))
    }

    /// Builds ahead the items of the chain the next batch starts with.
    fn prebuild_next_batch(self: &Arc<Self>) {
        let target_items = self.config.batch_size;
        let befores: Vec<_> = self
            .chains
            .iter()
            .map(|chain| {
                (
                    chain,
                    batch::ChainBeforeBatch {
                        chain_id: chain.id,
                        buffer: chain.fetch.chain_buffer.clone(),
                        buffer_block_number: chain.buffer_block_number(),
                        progress_percentage: chain.progress_percentage(),
                        progress_block_number: chain.processing_block_number(),
                        scanned_hashes: batch::ScannedHashes::empty(),
                        source_block_number: 0,
                        total_events_processed: 0.,
                        block_lag: 0,
                        should_save_history: false,
                        prebuilt: None,
                    },
                )
            })
            .collect();
        let order = batch::sort_for_batch(
            &befores.iter().map(|(_, before)| before).collect::<Vec<_>>(),
            target_items,
        );
        let Some(&first) = order.first() else {
            return;
        };
        let (chain, before) = &befores[first];
        let from_block = before.progress_block_number + 1;
        let max_block = before.buffer_block_number;
        let buffer = before.buffer.clone();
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

    fn is_ready_to_enter_reorg_threshold(&self, batch: &Batch) -> bool {
        !self.run().hold_realtime
            && self.chains.iter().all(|chain| {
                chain.is_ready_to_enter_reorg_threshold(
                    batch
                        .progressed(chain.id)
                        .map_or(chain.processing_block_number(), |after| {
                            after.progress_block_number
                        }),
                )
            })
    }

    /// Said by each chain: what crossing changes is a chain's own.
    fn enter_reorg_threshold(&self) {
        for chain in &self.chains {
            let lifts_ceiling = chain.reorg_threshold_lifts_ceiling();
            chain.enter_reorg_threshold();
            if lifts_ceiling {
                chain
                    .logger()
                    .log(Level::INFO, REORG_THRESHOLD_ENTRY_MESSAGE, &json!({}));
            }
        }
    }

    /// Commits each progressed chain's batch progress, then whether the whole
    /// indexer caught up. Being caught up doesn't make it ready: the deferred
    /// indexes still have to be committed (`mark_ready`).
    fn apply_batch_progress(&self, batch: &Batch) {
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
            every_chain_caught_up && self.next_item_is_none() && !self.is_resolving_reorg();
        let mut run = self.run();
        run.is_caught_up = run.is_caught_up || (!run.hold_realtime && caught_up);
    }

    /// Every chain buffered up to its head with nothing processable left.
    fn is_settled_at_head(&self) -> bool {
        self.next_item_is_none() && self.chains.iter().all(Chain::is_fetching_at_head)
    }

    /// Not while the run holds this process back: the hold keeps the
    /// pre-threshold lag, and a chain that fetched to a lagged head reads as
    /// settled without having indexed anything.
    fn mark_caught_up_if_settled(&self) {
        if !self.run().hold_realtime && self.is_settled_at_head() {
            self.run().is_caught_up = true;
        }
    }

    /// The same resume, decided from persisted values before any source
    /// request, so the indexes a run owes stay tied to what it committed.
    fn mark_caught_up_on_resume(&self) {
        let every_chain_caught_up =
            !self.chains.is_empty() && self.chains.iter().all(Chain::has_caught_up);
        if every_chain_caught_up && !self.is_realtime() && self.next_item_is_none() {
            self.run().is_caught_up = true;
        }
    }

    /// Ends the FinalizingIndexes phase with the committed `ready_at`.
    fn mark_ready(&self, ready_at: f64) {
        for chain in &self.chains {
            let was_ready = {
                let mut state = chain.state();
                let was_ready = state.ready_at.is_some();
                state.ready_at.get_or_insert(ready_at);
                was_ready
            };
            // One line per chain: `ready_at` is one column per chain.
            if !was_ready {
                chain
                    .logger()
                    .log(Level::INFO, "Ready. Fully indexed for queries.", &json!({}));
            }
        }
        self.run().is_realtime = true;
        self.fetcher.set_realtime(true);
    }

    /// What a caught-up chain waits on before its process can finalize.
    fn is_waiting_on_others(&self, chain: &Chain) -> bool {
        self.run().hold_realtime
            || self
                .chains
                .iter()
                .any(|other| other.id != chain.id && !other.has_caught_up())
    }

    /// Each chain that has just finished indexing says so, once.
    fn report_finished(&self) {
        for chain in &self.chains {
            match chain.take_finished() {
                Some(Finished::EndBlock(block)) => chain.logger().log(
                    Level::INFO,
                    "Indexed to the end block. This chain is done.",
                    &json!({"block": block}),
                ),
                Some(Finished::Backfill(block)) => chain.logger().log(
                    Level::INFO,
                    if self.is_waiting_on_others(chain) {
                        "Finished backfill. Waiting for the other chains."
                    } else {
                        "Finished backfill."
                    },
                    &json!({"block": block}),
                ),
                None => {}
            }
        }
    }

    fn report_arrival_at_head(&self) {
        let arrived = {
            let run = self.run();
            !run.reported_arrival_at_head && run.hold_realtime
        } && self.has_arrived_at_head();
        if arrived {
            self.run().reported_arrival_at_head = true;
            self.host.tell(HostRequest::ArrivedAtHead);
        }
    }

    fn chain_meta(&self) -> Vec<ChainMeta> {
        self.chains
            .iter()
            .map(|chain| {
                // One lock at a time: a guard taken inside the literal would
                // live to its end, and the next read takes the same lock.
                let first_event_block_number = chain.fetch.fetch_state().first_event_block;
                let latest_fetched_block_number = chain.buffer_block_number();
                let ready_at = chain.state().ready_at;
                ChainMeta {
                    chain_id: u64_to_js(chain.id),
                    first_event_block_number,
                    is_hyper_sync: chain
                        .fetch
                        .source_manager
                        .active_source()
                        .powered_by_hyper_sync(),
                    latest_fetched_block_number,
                    ready_at,
                }
            })
            .collect()
    }

    fn stage_chain_meta(&self) {
        self.host.tell(HostRequest::StageChainMeta {
            chains: self.chain_meta(),
        });
    }

    /// The FinalizingIndexes phase: processing is paused while JavaScript
    /// builds every index the schema promises these chains and commits their
    /// `ready_at`.
    async fn finalize_backfill(&self) -> Step {
        // Whatever brought the process here, its chains say where they
        // finished before it says what it does about that.
        self.report_finished();
        let chain_ids: Vec<i64> = self
            .chains
            .iter()
            .map(|chain| u64_to_js(chain.id))
            .collect();
        let message = "Building database indexes. Indexing is paused until they are ready, which can take a while on a large database.";
        let params = match chain_ids.as_slice() {
            [chain_id] => json!({"chainId": chain_id}),
            chain_ids => json!({"chainIds": chain_ids}),
        };
        self.logger.log(Level::INFO, message, &params);
        let HostAnswer::Finalized { ready_at } = self
            .host
            .ask(|request| HostRequest::FinalizeBackfill { request, chain_ids })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the committed ready_at").into());
        };
        // Only after the commit: readiness never runs ahead of the
        // `ready_at` a restart reads back.
        self.mark_ready(ready_at);
        Ok(())
    }

    async fn exit(&self) -> Step {
        self.stage_chain_meta();
        self.host
            .ask(|request| HostRequest::Exit { request })
            .await?;
        Ok(())
    }

    // --- Rollback. ---

    fn schedule_rollback(self: &Arc<Self>) {
        let indexer = self.clone();
        self.launch(async move {
            if let Err(error) = indexer.rollback().await {
                indexer.fail_step(UNEXPECTED_ERROR_MESSAGE, error);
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
            let mut run = self.run();
            match run.rollback {
                RollbackState::None | RollbackState::Ready { .. } => {
                    return Err(anyhow::anyhow!(
                        "Internal error: Rollback initiated with invalid state"
                    )
                    .into());
                }
                RollbackState::ReorgDetected {
                    chain_id,
                    block_number,
                } => {
                    run.rollback = RollbackState::FindingReorgDepth;
                    Next::FindDepth(chain_id, block_number)
                }
                // A batch finished while the depth wasn't found yet: finding
                // it kicks the rollback again. Or another pass runs it.
                RollbackState::FindingReorgDepth | RollbackState::Executing => Next::Wait,
                RollbackState::FoundReorgDepth { .. } if run.is_processing => {
                    self.logger.log(
                        Level::TRACE,
                        "Waiting for batch to finish processing before executing rollback",
                        &json!({}),
                    );
                    Next::Wait
                }
                RollbackState::FoundReorgDepth {
                    chain_id,
                    target_block_number,
                } => {
                    run.rollback = RollbackState::Executing;
                    Next::Execute(chain_id, target_block_number)
                }
            }
        };
        match next {
            Next::FindDepth(chain_id, block_number) => {
                let target_block_number =
                    self.last_known_valid_block(chain_id, block_number).await?;
                self.run().rollback = RollbackState::FoundReorgDepth {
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
        let chain = self
            .chain(chain_id)
            .with_context(|| format!("No chain with id {chain_id} found in chain states"))?;
        let source_manager = chain.fetch.source_manager.clone();
        // Before the search: a read in flight from before the reorg describes
        // the orphaned chain.
        source_manager.on_reorg();
        // The reorg block itself always rolls back: sources may disagree on
        // the head's hash.
        let scanned = chain.threshold_block_numbers_below(reorg_block_number);
        if scanned.is_empty() {
            return Ok(chain.highest_block_below_threshold());
        }
        let requested: Vec<u32> = scanned
            .iter()
            .map(|block| u32::try_from(*block).unwrap_or(u32::MAX))
            .collect();
        let page = source_manager
            .get_block_hashes(&requested, self.is_realtime())
            .await
            // The lookup's own error is what a user can act on.
            .map_err(|fatal| anyhow::anyhow!("{}", fatal.cause.unwrap_or(fatal.message)))?;
        Ok(chain
            .fetch
            .chain_buffer
            .find_latest_block_with_matching_hash(&page, scanned)
            .unwrap_or_else(|| chain.highest_block_below_threshold()))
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
        if let Some(chain) = self.chain(reorg_chain_id) {
            chain.state().rollback_target_block = Some(target_block_number);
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
        let mut rolled_back_addresses = Vec::new();
        for chain in &self.chains {
            let chain_id = u64_to_js(chain.id);
            let from_block = chain.state().committed_progress_block_number;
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
            rolled_back_addresses.extend(chain.rollback(rolled_back_to)?.into_iter().map(
                |address| RolledBackAddressKey {
                    chain_id: u64_to_js(address.chain_id),
                    address: address.address.into(),
                    contract_id: address.contract_id,
                },
            ));
            let state = chain.state();
            let to_block = state.committed_progress_block_number;
            if from_block != to_block {
                progressed_chains.push(ProgressedChain {
                    chain_id,
                    batch_size: 0,
                    progress_block_number: to_block,
                    progress_block_time: state.committed_progress_block_time,
                    source_block_number: chain.known_height(),
                    total_events_processed: state.num_events_processed,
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

        let committed_progress = self
            .chains
            .iter()
            .map(|chain| ChainBlock {
                chain_id: u64_to_js(chain.id),
                block_number: chain.state().committed_progress_block_number,
            })
            .collect();
        let HostAnswer::RollbackCommitted { diff_frontier } = self
            .host
            .ask(|request| HostRequest::RollbackCommit {
                request,
                progressed_chains,
                rolled_back_addresses,
                committed_progress,
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback's diff frontier").into());
        };

        let diff_frontier = frontier_from_js(&diff_frontier)
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        let events_processed_diff = progress_diffs
            .iter()
            .map(|diff| Ok((chain_id_from_js(diff.chain_id)?, diff.events_processed)))
            .collect::<napi::Result<HashMap<_, _>>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        {
            let mut run = self.run();
            run.processed_frontier.merge_max(&diff_frontier);
            run.rollback_seconds += started.elapsed().as_secs_f64();
            run.rollback_count += 1;
            run.rollback_events_count += rollbacked_events;
            run.rollback = RollbackState::Ready {
                events_processed_diff,
            };
        }
        self.fetcher.end_reorg();
        self.fetcher.schedule_fetch();
        self.schedule_processing();
        // A contractRegister run that ended during the rollback was dropped,
        // and its drain with it; the backlog the rollback kept still runs.
        for chain in &self.chains {
            if !chain
                .fetch
                .fetch_state()
                .contract_register_backlog
                .is_empty()
            {
                self.schedule_contract_register(chain.id);
            }
        }
        Ok(())
    }

    // --- contractRegister. ---

    /// At most one run in flight per chain; a run drains the backlog and
    /// kicks fetching and processing after each pass.
    fn schedule_contract_register(self: &Arc<Self>, chain_id: u64) {
        let indexer = self.clone();
        self.launch(async move { indexer.drain_contract_register(chain_id).await });
    }

    async fn drain_contract_register(self: Arc<Self>, chain_id: u64) {
        let Some(chain) = self.chain(chain_id) else {
            return;
        };
        loop {
            let epoch = self.run().epoch;
            let has_backlog = !chain
                .fetch
                .fetch_state()
                .contract_register_backlog
                .is_empty();
            if self.is_stopped()
                || self.is_resolving_reorg()
                || !has_backlog
                || chain.fetch.is_registering_contracts()
            {
                return;
            }
            let ran = self.run_contract_register(chain, epoch).await;
            chain.fetch.end_contract_register_run();
            match ran {
                Ok(()) => {
                    self.stage_chain_meta();
                    self.fetcher.schedule_fetch();
                    self.schedule_processing();
                }
                Err(error) => {
                    self.fail_step("Failed running contractRegister", error);
                    return;
                }
            }
        }
    }

    /// One run over the front of the chain's backlog. Its result is dropped
    /// when a rollback started meanwhile.
    async fn run_contract_register(&self, chain: &Chain, epoch: u64) -> Step {
        let block_numbers = chain.fetch.begin_contract_register_run();
        let built = chain
            .fetch
            .chain_buffer
            .build_contract_registers(&block_numbers, CONTRACT_REGISTER_TARGET_ITEMS)
            .await?;
        let last_block = built.last_block();
        let items = built.meta.len();
        let HostAnswer::Registrations { registrations } = self
            .host
            .ask(|request| HostRequest::RunContractRegister {
                request,
                chain_id: u64_to_js(chain.id),
                items: built.hand_over(),
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the run's registrations").into());
        };
        let stale = self.is_stale(epoch);
        chain.logger().log(
            Level::TRACE,
            "Finished contractRegister run",
            &json!({
                "blocks": block_numbers.len(),
                "lastBlock": last_block,
                "items": items,
                "registrations": registrations.len(),
                "stale": stale,
                "backlog": chain.fetch.fetch_state().contract_register_backlog.len(),
            }),
        );
        if !stale {
            let built_block_numbers: Vec<i64> = match last_block {
                Some(last_block) => block_numbers
                    .into_iter()
                    .filter(|block| *block <= last_block)
                    .collect(),
                None => Vec::new(),
            };
            register_contracts(chain, registrations, &built_block_numbers)?;
        }
        Ok(())
    }
}

/// Registers what a contractRegister run added, the address store keeping
/// each address's earliest registration, and takes the backlog blocks it
/// covered out of the backlog.
fn register_contracts(
    chain: &Chain,
    registrations: Vec<AddressRegistration>,
    built_block_numbers: &[i64],
) -> Result<()> {
    let count = registrations.len();
    let covered = chain.fetch.covered_by_run(built_block_numbers);
    let mut notices = Vec::new();
    {
        let mut fetch_state = chain.fetch.fetch_state();
        if !registrations.is_empty() {
            // A run comes out of no response, so a query claims no further
            // than the chain has fetched or knows of.
            let claim_ceiling = fetch_state
                .known_height
                .max(fetch_state.highest_fetched_block());
            fetch_state
                .register_dynamic_contracts(
                    &chain.fetch.address_store,
                    &mut |notice| notices.push(notice),
                    claim_ceiling,
                    registrations,
                )
                .map_err(anyhow::Error::msg)?;
        }
        fetch_state.pop_contract_register_backlog(&covered);
    }
    for notice in notices {
        log_notice(chain.logger(), notice);
    }
    let (partitions, backlog) = {
        let fetch_state = chain.fetch.fetch_state();
        (
            fetch_state.partitions_count(),
            fetch_state.contract_register_backlog.len(),
        )
    };
    chain.logger().log(
        Level::TRACE,
        "Registered contracts",
        &json!({
            "registrations": count,
            "partitions": partitions,
            "backlog": backlog,
            "addresses": chain.fetch.address_store.size(),
        }),
    );
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::FetchStall;

    #[test]
    fn fetch_stall_counts_from_the_first_mark_and_stops_at_a_settle() {
        let mut stall = FetchStall::default();
        stall.mark(1_000.);
        stall.mark(1_040.);
        let open = stall.seconds(1_050.);
        // A reorg settles it: the rollback that follows isn't a stall.
        stall.settle(1_050.);
        assert_eq!(
            (open, stall.seconds(1_100.), stall.since_ms),
            (0.05, 0.05, None)
        );
    }
}
