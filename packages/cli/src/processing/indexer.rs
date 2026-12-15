//! The indexer's loops: processing batches, rolling back on a reorg, running
//! contractRegister handlers, and the transitions across them (entering the
//! reorg threshold, finalizing the backfill, exiting). Every step runs as a
//! task on the JavaScript thread, one at a time, between JavaScript's own
//! steps (see `js_thread`).

use parking_lot::{Mutex, MutexGuard};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Weak};
use std::time::Instant;

use anyhow::{Context as _, Result};
use serde_json::json;

use super::batch::{self, Batch, Prebuilt};
use super::chain::{Chain, Finished, REORG_THRESHOLD_ENTRY_MESSAGE, RolledBackTo, log_notice};
use super::host::{
    BatchToRun, ChainBlock, ChainCheckpoint, ChainItems, Host, HostAnswer, HostRequest,
    ProgressedChain, RuntimeActivity, Stopped,
};
use super::writing::{
    QueuedBatch, StorageStepError, WriteSettings, Writes, WrittenBlocks, decide_history,
};
use crate::address_store::AddressRegistration;
use crate::clock::{Clock, Task};
use crate::fetching::fetcher::{FetchEvent, Fetcher};
use crate::indexer::storage::StorageHandle;
use crate::js_number::{chain_id_from_js, u64_to_js};
use crate::js_thread::JsThread;
use crate::logger::{BoundLogger, Level};
use crate::storage::types::{Addresses, ChainMeta, Frontier, Progress};
use futures_util::FutureExt;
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
                // `fail` panicked in turn: still report the failure, through
                // the one path that takes no lock.
                if failed.is_err() {
                    indexer.host.tell(HostRequest::Failed {
                        message: UNEXPECTED_ERROR_MESSAGE.to_string(),
                        cause: Some(cause),
                        context: None,
                    });
                }
            }
        }
    })
}

pub(crate) struct RunConfig {
    pub(crate) batch_size: u32,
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

/// Processing's own state. What the whole run shares (realtime, stopped, the
/// reorg pause) is the fetcher's.
struct Run {
    /// Every chain has caught up with nothing left to process, before the
    /// deferred indexes and `ready_at` are committed: the gap to realtime is
    /// the FinalizingIndexes phase.
    is_caught_up: bool,
    /// Set on a process driving part of a split run, until its supervisor
    /// says every chain of the run has arrived.
    hold_realtime: bool,
    is_processing: bool,
    /// Asked for while a batch ran, which was built before whatever asked.
    is_processing_requested: bool,
    /// Bumped on a reorg. A batch or a contractRegister run started on an
    /// older one drops its result: the rollback changed what it read.
    epoch: u64,
    rollback: RollbackState,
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
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    js_thread: Arc<JsThread>,
    /// None when JavaScript keeps the entities in memory: the test indexer,
    /// whose writes JavaScript makes while staging them.
    pub(crate) storage: Option<Arc<StorageHandle>>,
    pub(crate) write_settings: WriteSettings,
    pub(crate) writes: Mutex<Writes>,
    /// Moves on every change a flush waits on: a write ending, or failing.
    pub(crate) writes_changed: tokio::sync::watch::Sender<u64>,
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

impl From<StorageStepError> for StepError {
    fn from(error: StorageStepError) -> Self {
        match error {
            StorageStepError::Stopped => StepError::Stopped,
            StorageStepError::Failed(error) => StepError::Failed(error),
        }
    }
}

type Step<T = ()> = std::result::Result<T, StepError>;

pub(crate) struct IndexerParts {
    pub(crate) chains: Vec<Chain>,
    pub(crate) config: RunConfig,
    pub(crate) hold_realtime: bool,
    pub(crate) target_buffer_size: f64,
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) js_thread: Arc<JsThread>,
    pub(crate) host: Host,
    pub(crate) storage: Option<Arc<StorageHandle>>,
    pub(crate) write_settings: WriteSettings,
    /// The last checkpoint each chain committed, and the last block whose
    /// changes are in storage.
    pub(crate) committed_frontier: Frontier,
    pub(crate) written_blocks: WrittenBlocks,
}

impl Indexer {
    pub(crate) fn new(parts: IndexerParts) -> Arc<Indexer> {
        let IndexerParts {
            mut chains,
            config,
            hold_realtime,
            target_buffer_size,
            logger,
            clock,
            js_thread,
            host,
            storage,
            write_settings,
            committed_frontier,
            written_blocks,
        } = parts;
        let writes = Writes::new(
            committed_frontier,
            written_blocks,
            write_settings.chain_meta_interval_ms,
        );
        chains.sort_by_key(|chain| chain.id);
        // `ready_at` is durable: a run whose every chain once caught up resumes
        // realtime, and the deferred indexes committed alongside that stamp are
        // not owed again.
        let is_realtime = !chains.is_empty() && chains.iter().all(Chain::is_ready);
        if is_realtime {
            for chain in &chains {
                chain.fetch.source_manager.start_in_realtime();
            }
        }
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
                    is_caught_up: is_realtime,
                    hold_realtime,
                    is_processing: false,
                    is_processing_requested: false,
                    epoch: 0,
                    rollback: RollbackState::None,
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
                storage,
                write_settings,
                writes: Mutex::new(writes),
                writes_changed: tokio::sync::watch::channel(0).0,
            }
        });
        indexer.mark_caught_up_on_resume();
        indexer
    }

    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock()
    }

    fn chain(&self, chain_id: u64) -> Option<&Chain> {
        self.chains.iter().find(|chain| chain.id == chain_id)
    }

    pub(crate) fn launch(self: &Arc<Self>, step: impl Future<Output = ()> + Send + 'static) {
        if !self.fetcher.is_stopped() {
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

    /// What the loops are doing now, for a caller waiting on them to settle.
    pub(crate) fn activity(&self) -> RuntimeActivity {
        let is_registering_contracts = self
            .chains
            .iter()
            .any(|chain| chain.fetch.is_registering_contracts());
        let should_finalize_indexes = self.should_finalize_indexes();
        let (
            is_writing,
            has_unwritten_batches,
            waiting_on_database,
            storage_calls_in_flight,
            database_calls_in_flight,
        ) = self.write_activity();
        let run = self.run();
        #[expect(clippy::cast_precision_loss, reason = "a batch count, far below 2^53")]
        RuntimeActivity {
            is_processing: run.is_processing,
            is_registering_contracts,
            should_finalize_indexes,
            processed_batches_count: run.processed_batches_count as f64,
            is_writing,
            has_unwritten_batches,
            waiting_on_database,
            storage_calls_in_flight,
            database_calls_in_flight,
        }
    }

    fn is_stale(&self, epoch: u64) -> bool {
        self.fetcher.is_stopped() || self.run().epoch != epoch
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
        if self.run().is_caught_up || self.fetcher.is_realtime() {
            return true;
        }
        !self.chains.is_empty()
            && self.chains.iter().all(|chain| {
                chain.is_ready_to_enter_reorg_threshold(chain.processing_block_number())
            })
    }

    /// The FinalizingIndexes phase, unless the run holds this process back.
    fn should_finalize_indexes(&self) -> bool {
        let is_realtime = self.fetcher.is_realtime();
        let run = self.run();
        run.is_caught_up && !is_realtime && !run.hold_realtime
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
        self.fetcher.stop();
        self.settle_stalled_on_fetch(&mut self.run());
        self.host.stop();
        self.notify_writes();
    }

    /// The single fatal path: stops every loop before reporting, and only the
    /// first failure is reported.
    pub(crate) fn fail(&self, message: &str, cause: Option<String>) {
        self.fail_with_context(message, cause, None);
    }

    /// `context` says what a store was doing when it refused, and `cause` is
    /// its own error.
    pub(crate) fn fail_with_context(
        &self,
        message: &str,
        cause: Option<String>,
        context: Option<String>,
    ) {
        if self.fetcher.stop() {
            self.report_failure(message, cause, context);
        }
        // A flush waiting on the writes stops waiting.
        self.notify_writes();
    }

    /// Reports a failure the run already stopped on.
    fn report_failure(&self, message: &str, cause: Option<String>, context: Option<String>) {
        self.settle_stalled_on_fetch(&mut self.run());
        self.host.tell(HostRequest::Failed {
            message: message.to_string(),
            cause,
            context,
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
            // Fetching stopped the run already, and reports only its first.
            FetchEvent::Failed { message, cause } => {
                self.report_failure(&message, cause, None);
                self.notify_writes();
            }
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

    async fn process_next_batch(self: &Arc<Self>) -> Step {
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

    fn may_stay_up(&self) -> bool {
        self.config.keep_process_alive || self.run().hold_realtime
    }

    fn all_processed_to_end_block(&self) -> bool {
        self.chains.iter().all(Chain::has_processed_to_end_block)
    }

    /// Catching up switches the active source (sync to live): the waiter
    /// parked during backfill is bound to the old one.
    fn switch_to_realtime_source(&self, is_realtime_before: bool) {
        if !is_realtime_before && self.fetcher.is_realtime() {
            self.fetcher.invalidate_inflight();
            self.fetcher.schedule_fetch();
        }
    }

    /// Hands the batch to JavaScript, waits for its handlers to run, and
    /// queues its write. Returns what Rust keeps of it.
    async fn ask_to_run(self: &Arc<Self>, batch: Batch) -> Step<Batch> {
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
            checkpoint_chain_ids: checkpoints
                .chain_ids
                .iter()
                .copied()
                .map(u64_to_js)
                .collect(),
            checkpoint_block_numbers: checkpoints.block_numbers.clone(),
            is_realtime,
        };
        // Only the write reads the hashes and event counts.
        let queued = QueuedBatch {
            progressed_chains: progressed_chains.clone(),
            checkpoints: batch::Checkpoints {
                chain_ids: checkpoints.chain_ids.clone(),
                block_numbers: checkpoints.block_numbers.clone(),
                block_hashes: std::mem::take(&mut checkpoints.block_hashes),
                items_count: Vec::new(),
                events_processed: std::mem::take(&mut checkpoints.events_processed),
            },
            history: decide_history(&self.write_settings, &history),
            registered_addresses,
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
        self.queue_write(queued);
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
    fn drain_registered_addresses(&self, batch: &Batch) -> Result<Option<Addresses>> {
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
        Ok((!columns.chain_ids.is_empty()).then_some(columns))
    }

    /// Builds ahead the items of the chain the next batch starts with.
    fn prebuild_next_batch(self: &Arc<Self>) {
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

    fn is_ready_to_enter_reorg_threshold(&self, batch: &Batch) -> bool {
        !self.run().hold_realtime
            && self.chains.iter().all(|chain| {
                chain.is_ready_to_enter_reorg_threshold(batch.progressed(chain.id).map_or_else(
                    || chain.processing_block_number(),
                    |after| after.progress_block_number,
                ))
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
            every_chain_caught_up && self.next_item_is_none() && !self.fetcher.is_resolving_reorg();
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
        if every_chain_caught_up && !self.fetcher.is_realtime() && self.next_item_is_none() {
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
        self.fetcher.enter_realtime();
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

    /// Fetching refuses a height past what storage keeps, so every block here
    /// fits its 32-bit columns.
    pub(crate) fn chain_meta(&self) -> Vec<ChainMeta> {
        let stored = |block: i64| i32::try_from(block).unwrap_or(i32::MAX);
        self.chains
            .iter()
            .map(|chain| {
                // One lock at a time: a guard taken inside the literal would
                // live to its end, and the next read takes the same lock.
                let first_event_block = chain.fetch.fetch_state().first_event_block;
                let buffer_block = chain.buffer_block_number();
                let ready_at = chain.state().ready_at;
                ChainMeta {
                    chain_id: u64_to_js(chain.id),
                    first_event_block: first_event_block.map(stored),
                    is_hyper_sync: chain
                        .fetch
                        .source_manager
                        .active_source()
                        .powered_by_hyper_sync(),
                    buffer_block: stored(buffer_block),
                    ready_at,
                }
            })
            .collect()
    }

    /// The FinalizingIndexes phase: processing is paused while storage builds
    /// every index the schema promises these chains and commits their
    /// `ready_at`.
    async fn finalize_backfill(self: &Arc<Self>) -> Step {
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
        let ready_at = self
            .commit_ready_at(&chain_ids)
            .await
            .map_err(StepError::from)?;
        // Only after the commit: readiness never runs ahead of the
        // `ready_at` a restart reads back.
        self.mark_ready(ready_at);
        Ok(())
    }

    async fn exit(self: &Arc<Self>) -> Step {
        self.stage_chain_meta();
        if !self.flush_writes().await {
            return Err(StepError::Stopped);
        }
        // A reorg found during the flush parks a rollback to recover instead.
        if !self.fetcher.is_resolving_reorg() {
            self.host.tell(HostRequest::Exit);
        }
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
            .get_block_hashes(&requested, self.fetcher.is_realtime())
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

        let reorg_chain_js_id = u64_to_js(reorg_chain_id);
        let (floors, progress_diffs) = self
            .read_rollback(reorg_chain_js_id, target_block_number)
            .await?;

        #[expect(clippy::cast_precision_loss, reason = "event counts, far below 2^53")]
        let events_of = |diff: &crate::storage::types::ProgressDiff| diff.events_processed as f64;
        let rollbacked_events: f64 = progress_diffs.iter().map(events_of).sum();
        let mut progressed_chains = Vec::new();
        let mut rolled_back_progress = Vec::new();
        let mut progress_before_rollback = Vec::new();
        let mut removed_addresses = Addresses::default();
        for chain in &self.chains {
            let chain_id = u64_to_js(chain.id);
            let from_block = chain.state().committed_progress_block_number;
            let diff = progress_diffs.iter().find(|diff| diff.chain_id == chain_id);
            let fork_block = floors.fork_blocks.get(&chain_id).copied();
            let rolled_back_to = match (diff, fork_block) {
                (Some(diff), fork_block) => {
                    let block_number = i64::from(diff.progress_block);
                    RolledBackTo::RecomputedProgress {
                        block_number: fork_block
                            .map_or(block_number, |fork| block_number.min(fork)),
                        events_processed: events_of(diff),
                    }
                }
                (None, Some(fork_block)) => RolledBackTo::ForkBlock(fork_block),
                (None, None) => RolledBackTo::Untouched,
            };
            for address in chain.rollback(rolled_back_to)? {
                removed_addresses
                    .chain_ids
                    .push(u64_to_js(address.chain_id));
                removed_addresses.addresses.push(address.address);
                removed_addresses.contract_ids.push(address.contract_id);
            }
            let state = chain.state();
            let to_block = state.committed_progress_block_number;
            if from_block != to_block {
                let progressed = ProgressedChain {
                    chain_id,
                    batch_size: 0,
                    progress_block_number: to_block,
                    progress_block_time: state.committed_progress_block_time,
                    source_block_number: chain.known_height(),
                    total_events_processed: state.num_events_processed,
                };
                rolled_back_progress.push(stored_progress(&progressed));
                progressed_chains.push(progressed);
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
                        "rollbackedEvents": diff.map_or(0., events_of),
                    }),
                );
            }
        }

        // Each chain the floors bound gets its diff checkpoint at the block
        // the rollback left it on.
        let diff_blocks: Vec<(i64, i64)> = floors
            .bounds
            .keys()
            .filter_map(|&chain_id| {
                self.chains
                    .iter()
                    .find(|chain| u64_to_js(chain.id) == chain_id)
                    .map(|chain| (chain_id, chain.state().committed_progress_block_number))
            })
            .collect();
        let bounds = floors
            .bounds
            .iter()
            .map(|(&chain_id, &checkpoint_id)| ChainCheckpoint {
                chain_id,
                checkpoint_id: checkpoint_id.into(),
            })
            .collect();
        let diff_blocks_to_js = diff_blocks
            .iter()
            .map(|&(chain_id, block_number)| ChainBlock {
                chain_id,
                block_number,
            })
            .collect();
        self.arm_rollback(floors, diff_blocks, rolled_back_progress, removed_addresses);
        let HostAnswer::RollbackCommitted = self
            .host
            .ask(|request| HostRequest::RollbackCommit {
                request,
                progressed_chains,
                bounds,
                diff_blocks: diff_blocks_to_js,
                progress_before_rollback,
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the rollback to be committed").into());
        };

        let events_processed_diff = progress_diffs
            .iter()
            .map(|diff| Ok((chain_id_from_js(diff.chain_id)?, events_of(diff))))
            .collect::<napi::Result<HashMap<_, _>>>()
            .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
        {
            let mut run = self.run();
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
            if self.fetcher.is_stopped()
                || self.fetcher.is_resolving_reorg()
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

/// Where a rollback left a chain, as storage keeps it. Fetching refuses a
/// height past what storage keeps.
fn stored_progress(chain: &ProgressedChain) -> Progress {
    let stored = |block: i64| i32::try_from(block).unwrap_or(i32::MAX);
    #[expect(clippy::cast_precision_loss, reason = "unix seconds, far below 2^53")]
    Progress {
        chain_id: chain.chain_id,
        progress_block: stored(chain.progress_block_number),
        progress_block_time: chain.progress_block_time.map(|time| time as f64),
        events_processed: chain.total_events_processed,
        source_block: stored(chain.source_block_number),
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
