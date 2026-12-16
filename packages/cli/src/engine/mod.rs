//! The engine: the owner of the run. It builds batches from the chains'
//! buffers, asks JavaScript to run their handlers and write them, rolls back
//! on a reorg, runs contractRegister handlers, and kicks fetching. Rust leads:
//! JavaScript answers what `host` asks of it. Must not be imported by
//! fetching.

pub(crate) mod batch;
mod batches;
pub(crate) mod chain;
pub(crate) mod checkpoints;
mod contract_register;
pub(crate) mod host;
mod phases;
mod rollback;

use parking_lot::{Mutex, MutexGuard};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Weak};

use self::chain::Chain;
use self::host::{Host, HostRequest, RuntimeActivity, Stopped};
use crate::clock::{Clock, Task};
use crate::fetching::fetcher::{FetchEvent, Fetcher};
use crate::js_thread::JsThread;
use crate::logger::BoundLogger;
use futures_util::FutureExt;
use std::panic::AssertUnwindSafe;

const UNEXPECTED_ERROR_MESSAGE: &str = "Indexer has failed with an unexpected error";

/// A panic in a step fails the indexer, which JavaScript reports and exits on,
/// instead of unwinding into the JavaScript thread that polls it.
fn failing_on_panic(me: Weak<Engine>, step: Task) -> Task {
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

pub(crate) struct Engine {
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

pub(crate) struct EngineParts {
    pub(crate) chains: Vec<Chain>,
    pub(crate) config: RunConfig,
    pub(crate) hold_realtime: bool,
    pub(crate) target_buffer_size: f64,
    pub(crate) logger: BoundLogger,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) js_thread: Arc<JsThread>,
    pub(crate) host: Host,
}

impl Engine {
    pub(crate) fn new(parts: EngineParts) -> Arc<Engine> {
        let EngineParts {
            mut chains,
            config,
            hold_realtime,
            target_buffer_size,
            logger,
            clock,
            js_thread,
            host,
        } = parts;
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
        let indexer = Arc::new_cyclic(|me: &Weak<Engine>| {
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
            Engine {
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

    fn launch(self: &Arc<Self>, step: impl Future<Output = ()> + Send + 'static) {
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

    /// What the loops are doing now, for a caller waiting on them to settle.
    pub(crate) fn activity(&self) -> RuntimeActivity {
        let is_registering_contracts = self
            .chains
            .iter()
            .any(|chain| chain.fetch.is_registering_contracts());
        let should_finalize_indexes = self.should_finalize_indexes();
        let run = self.run();
        #[expect(clippy::cast_precision_loss, reason = "a batch count, far below 2^53")]
        RuntimeActivity {
            is_processing: run.is_processing,
            is_registering_contracts,
            should_finalize_indexes,
            processed_batches_count: run.processed_batches_count as f64,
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
    }

    /// The single fatal path: stops every loop before reporting, and only the
    /// first failure is reported.
    fn fail(&self, message: &str, cause: Option<String>) {
        if self.fetcher.stop() {
            self.report_failure(message, cause);
        }
    }

    /// Reports a failure the run already stopped on.
    fn report_failure(&self, message: &str, cause: Option<String>) {
        self.settle_stalled_on_fetch(&mut self.run());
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
            FetchEvent::Failed { message, cause } => self.report_failure(&message, cause),
        }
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
