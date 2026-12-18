//! What a scrape, the dev console and the progress display read the run from:
//! this process's indexer once it starts, or, for a split run's supervisor,
//! what its workers last reported. Rust's own numbers are read straight off
//! the running loops; JavaScript is asked for its counters once per scrape.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::watch;

use super::config::{StartBlock, StartupConfig};
use super::metrics::{
    self, ChainMetrics, HistoryPruneMetrics, HostCounters, HostReport, RunReading, RuntimeSample,
    Snapshot, SourceHeightMetrics, SourceHeightStreamMetrics, SourceRequestMetrics,
    StorageWriteMetrics, WorkerReport,
};
use super::runtime::ChainProgress;
use crate::clock::Clock;
use crate::engine::Engine;
use crate::engine::host::{HostAnswer, HostRequest};
use crate::engine::state::{ChainState, IndexerState};
use crate::fetching::chain::Chain;
use crate::js_number::u64_to_js;

/// Milliseconds since the epoch, as a scrape dates itself.
pub(crate) fn wall_clock_ms() -> f64 {
    #[expect(
        clippy::disallowed_methods,
        reason = "the metrics report wall-clock dates as they are; no timer waits on them"
    )]
    let now = std::time::SystemTime::now();
    now.duration_since(std::time::UNIX_EPOCH)
        .map_or(0., |elapsed| elapsed.as_secs_f64() * 1000.)
}

pub(crate) struct Readings {
    phase: watch::Sender<Phase>,
}

#[derive(Clone)]
enum Phase {
    /// Before the indexer starts: nothing to report yet.
    Starting,
    Indexing(Arc<Indexing>),
    Supervising(Arc<Supervising>),
}

/// This process's run, from its start.
pub(crate) struct Indexing {
    pub engine: Arc<Engine>,
    pub start_time: f64,
    /// `clock.now_ms()` at the start: elapsed time is read on the run's clock,
    /// which a test may drive.
    pub start_clock_ms: f64,
    pub clock: Arc<dyn Clock>,
    pub rollback_enabled: bool,
    pub max_batch_size: u32,
    pub target_buffer_size: f64,
}

/// A split run's supervisor: its workers' latest reports, by worker.
pub(crate) struct Supervising {
    start_time: f64,
    start_clock_ms: f64,
    clock: Arc<dyn Clock>,
    target_buffer_size: f64,
    /// Every chain where it resumed, in config order: what the display draws
    /// for a worker it hasn't heard from yet.
    resumed: Vec<ChainMetrics>,
    workers: Mutex<BTreeMap<String, WorkerReport>>,
}

impl Readings {
    pub(crate) fn new() -> Arc<Readings> {
        Arc::new(Readings {
            phase: watch::channel(Phase::Starting).0,
        })
    }

    fn phase(&self) -> Phase {
        self.phase.borrow().clone()
    }

    fn set_phase(&self, phase: Phase) {
        self.phase.send_replace(phase);
    }

    /// Resolves once this process's run has started and then stopped. A
    /// supervisor's run is its workers', which never stops it.
    pub(crate) fn run_stopped(&self) -> impl Future<Output = ()> + Send + 'static {
        let mut phases = self.phase.subscribe();
        async move {
            loop {
                let indexing = match &*phases.borrow_and_update() {
                    Phase::Indexing(indexing) => Some(indexing.clone()),
                    Phase::Starting | Phase::Supervising(_) => None,
                };
                if let Some(indexing) = indexing {
                    return indexing.engine.host.stopped().await;
                }
                if phases.changed().await.is_err() {
                    return std::future::pending().await;
                }
            }
        }
    }

    pub(crate) fn start_indexing(&self, indexing: Indexing) {
        self.set_phase(Phase::Indexing(Arc::new(indexing)));
    }

    pub(crate) fn start_supervising(
        &self,
        config: &StartupConfig,
        progress: &[ChainProgress],
        clock: Arc<dyn Clock>,
        target_buffer_size: f64,
    ) {
        self.set_phase(Phase::Supervising(Arc::new(Supervising {
            start_time: wall_clock_ms(),
            start_clock_ms: clock.now_ms(),
            clock,
            target_buffer_size,
            resumed: resumed_chains(config, progress),
            workers: Mutex::default(),
        })));
    }

    /// Keeps a worker's latest report. `worker` names the worker, as its
    /// runtime samples are labelled.
    pub(crate) fn add_worker_report(
        &self,
        worker: String,
        report: WorkerReport,
    ) -> Result<(), String> {
        match self.phase() {
            Phase::Supervising(supervising) => {
                supervising.workers.lock().insert(worker, report);
                Ok(())
            }
            Phase::Starting | Phase::Indexing(_) => {
                Err("Only a split run's supervisor takes its workers' reports.".to_string())
            }
        }
    }

    /// When the run started, in milliseconds since the epoch: None before.
    pub(crate) fn start_time(&self) -> Option<f64> {
        match self.phase() {
            Phase::Starting => None,
            Phase::Indexing(indexing) => Some(indexing.start_time),
            Phase::Supervising(supervising) => Some(supervising.start_time),
        }
    }

    /// The chains the display draws: every chain of the run, a worker not
    /// heard from yet drawn where its chains resumed.
    pub(crate) fn displayed_chains(&self) -> Vec<ChainMetrics> {
        match self.phase() {
            Phase::Starting => vec![],
            Phase::Indexing(indexing) => chain_metrics(&indexing.engine),
            Phase::Supervising(supervising) => {
                let reported: HashMap<i64, ChainMetrics> = supervising
                    .reports()
                    .into_iter()
                    .flat_map(|(_, report)| report.snapshot.chains)
                    .map(|chain| (chain.chain_id, chain))
                    .collect();
                supervising
                    .resumed
                    .iter()
                    .map(|chain| reported.get(&chain.chain_id).unwrap_or(chain).clone())
                    .collect()
            }
        }
    }

    /// What the dev console shows: None until there is something to report,
    /// which for a supervisor is a worker's first report.
    pub(crate) fn console(&self) -> Option<ConsoleRun> {
        match self.phase() {
            Phase::Starting => None,
            Phase::Indexing(indexing) => Some(ConsoleRun {
                start_time: indexing.start_time,
                rollback_enabled: indexing.rollback_enabled,
                chains: chain_metrics(&indexing.engine),
            }),
            Phase::Supervising(supervising) => supervising.merged().map(|snapshot| ConsoleRun {
                start_time: supervising.start_time,
                rollback_enabled: snapshot.rollback_enabled,
                chains: snapshot.chains,
            }),
        }
    }

    /// The `/metrics` body.
    pub(crate) async fn render_metrics(&self) -> String {
        let snapshot = match self.phase() {
            Phase::Starting => None,
            // A stopped run reads as one not started yet: the server stops
            // serving it in a moment.
            Phase::Indexing(indexing) => indexing
                .ask_host(false)
                .await
                .map(|report| indexing.snapshot(report.counters)),
            Phase::Supervising(supervising) => supervising.merged(),
        };
        metrics::render(snapshot.as_ref())
    }

    /// The `/metrics/runtime` body: this process's Node runtime, or each
    /// worker's under a `worker` label.
    pub(crate) async fn render_runtime_metrics(&self) -> String {
        match self.phase() {
            Phase::Starting => metrics::render_runtime(&[]),
            Phase::Indexing(indexing) => match indexing.ask_host(true).await {
                Some(report) => metrics::render_runtime(&[(None, &report.runtime)]),
                None => metrics::render_runtime(&[]),
            },
            Phase::Supervising(supervising) => {
                let reports = supervising.reports();
                let samples: Vec<(Option<&str>, &RuntimeSample)> = reports
                    .iter()
                    .map(|(worker, report)| (Some(worker.as_str()), &report.runtime))
                    .collect();
                metrics::render_runtime(&samples)
            }
        }
    }

    /// What a split run's worker reports to its supervisor: its snapshot, JSON
    /// encoded, and whether it has arrived at the head. None before its run
    /// starts, and once the run has stopped.
    pub(crate) async fn supervisor_report(&self) -> Option<(String, bool)> {
        let Phase::Indexing(indexing) = self.phase() else {
            return None;
        };
        let host = indexing.ask_host(true).await?;
        let snapshot = self.worker_report(host).ok()?;
        Some((snapshot, indexing.engine.has_arrived_at_head()))
    }

    /// The supervisor's go-ahead for this process's run: every chain of the
    /// split run reached the head. Does nothing before the run starts.
    pub(crate) fn release_realtime(&self) {
        if let Phase::Indexing(indexing) = self.phase() {
            indexing.engine.release_realtime();
        }
    }

    /// What a worker sends its supervisor, JSON encoded: its snapshot with
    /// JavaScript's counters and runtime, `host`.
    pub(crate) fn worker_report(&self, host: HostReport) -> Result<String, String> {
        let Phase::Indexing(indexing) = self.phase() else {
            return Err("The indexer has not started yet.".to_string());
        };
        let report = WorkerReport {
            snapshot: indexing.snapshot(host.counters),
            runtime: host.runtime,
        };
        serde_json::to_string(&report).map_err(|error| error.to_string())
    }
}

/// The dev console's view of the run.
pub(crate) struct ConsoleRun {
    pub start_time: f64,
    pub rollback_enabled: bool,
    pub chains: Vec<ChainMetrics>,
}

impl Indexing {
    /// JavaScript's counters, and its runtime sample when `runtime`: sampling
    /// resets the event loop histogram, so only a runtime scrape asks for it.
    /// None once the run has stopped.
    async fn ask_host(&self, runtime: bool) -> Option<HostReport> {
        let answer = self
            .engine
            .host
            .ask(|request| HostRequest::ReportMetrics { request, runtime })
            .await;
        let Ok(HostAnswer::Metrics {
            counters,
            runtime: sample,
        }) = answer
        else {
            return None;
        };
        Some(HostReport {
            counters,
            runtime: sample.unwrap_or_default(),
        })
    }

    fn snapshot(&self, host: HostCounters) -> Snapshot {
        let engine = &self.engine;
        // Released before the sources' samples, which read only their own.
        let (
            is_in_reorg_threshold,
            has_arrived_at_head,
            processing_stalled_on_fetch_seconds,
            processing_stalled_on_storage_write_seconds,
            storage_writes,
            history_prunes,
            rollback_seconds,
            rollback_count,
            rollback_events_count,
            chains,
        ) = {
            let state = engine.state();
            (
                state.is_in_reorg_threshold(),
                state.has_arrived_at_head(&engine.chains),
                state.counters.stalled_on_fetch.seconds(self.clock.now_ms()),
                state.counters.stalled_on_storage_write_seconds,
                state
                    .counters
                    .storage_writes
                    .iter()
                    .map(|(storage, timed)| StorageWriteMetrics {
                        storage: storage.clone(),
                        seconds: timed.seconds,
                        count: timed.count,
                    })
                    .collect(),
                state
                    .counters
                    .history_prunes
                    .iter()
                    .map(|(entity, timed)| HistoryPruneMetrics {
                        entity: entity.clone(),
                        seconds: timed.seconds,
                        count: timed.count,
                    })
                    .collect(),
                state.counters.rollback_seconds,
                state.counters.rollback_count,
                state.counters.rollback_events_count,
                chain_metrics_under(engine, &state),
            )
        };
        Snapshot {
            start_time: self.start_time,
            metric_time: wall_clock_ms(),
            elapsed_seconds: (self.clock.now_ms() - self.start_clock_ms) / 1000.,
            target_buffer_size: self.target_buffer_size,
            is_in_reorg_threshold,
            has_arrived_at_head,
            rollback_enabled: self.rollback_enabled,
            max_batch_size: self.max_batch_size,
            processing_stalled_on_fetch_seconds,
            processing_stalled_on_storage_write_seconds,
            storage_writes,
            history_prunes,
            rollback_seconds,
            rollback_count,
            rollback_events_count,
            chains,
            source_requests: engine
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.config.chain_id);
                    chain
                        .source_manager
                        .request_stat_samples()
                        .into_iter()
                        .map(move |sample| SourceRequestMetrics {
                            source: sample.source_name,
                            chain_id,
                            method: sample.method,
                            count: sample.total.count,
                            seconds: sample.total.seconds,
                            response_blocks: sample.total.response_blocks,
                            empty_response_count: sample.total.empty_response_count,
                        })
                })
                .collect(),
            source_heights: engine
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.config.chain_id);
                    chain
                        .source_manager
                        .source_height_samples()
                        .into_iter()
                        .map(move |(source, height)| SourceHeightMetrics {
                            source,
                            chain_id,
                            height,
                        })
                })
                .collect(),
            source_height_streams: engine
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.config.chain_id);
                    chain
                        .source_manager
                        .height_stream_samples()
                        .into_iter()
                        .map(move |(source, sample)| SourceHeightStreamMetrics {
                            source,
                            chain_id,
                            connect_count: sample.connect_count,
                            disconnects_by_reason: sample
                                .disconnects
                                .into_iter()
                                .map(|(reason, count)| (reason.label(), count))
                                .collect(),
                        })
                })
                .collect(),
            host,
        }
    }
}

impl Supervising {
    /// Each worker's report, in the order the workers were forked: a worker
    /// is dealt chains in config order, so its first chain places it.
    fn reports(&self) -> Vec<(String, WorkerReport)> {
        let config_index = |chain_id: i64| {
            self.resumed
                .iter()
                .position(|chain| chain.chain_id == chain_id)
                .unwrap_or(usize::MAX)
        };
        let mut reports: Vec<(String, WorkerReport)> = self
            .workers
            .lock()
            .iter()
            .map(|(worker, report)| (worker.clone(), report.clone()))
            .collect();
        reports.sort_by_key(|(_, report)| {
            report
                .snapshot
                .chains
                .iter()
                .map(|chain| config_index(chain.chain_id))
                .min()
                .unwrap_or(usize::MAX)
        });
        reports
    }

    /// Every report merged, None before the first: the run reads as
    /// initializing rather than as an indexer with no chains.
    fn merged(&self) -> Option<Snapshot> {
        let snapshots: Vec<Snapshot> = self
            .reports()
            .into_iter()
            .map(|(_, report)| report.snapshot)
            .collect();
        (!snapshots.is_empty()).then(|| {
            metrics::merge(
                &snapshots,
                &RunReading {
                    start_time: self.start_time,
                    metric_time: wall_clock_ms(),
                    elapsed_seconds: (self.clock.now_ms() - self.start_clock_ms) / 1000.,
                    // The run's pool, which its workers hold a share of each.
                    target_buffer_size: self.target_buffer_size,
                },
            )
        })
    }
}

fn chain_metrics(engine: &Engine) -> Vec<ChainMetrics> {
    chain_metrics_under(engine, &engine.state())
}

fn chain_metrics_under(engine: &Engine, state: &IndexerState) -> Vec<ChainMetrics> {
    engine
        .chains
        .iter()
        .zip(&state.chains)
        .map(|(chain, chain_state)| chain_metrics_of(chain, chain_state))
        .collect()
}

fn chain_metrics_of(chain: &Chain, state: &ChainState) -> ChainMetrics {
    let counters = &state.counters;
    let fetch_state = &state.fetch;
    let source_manager = &chain.source_manager;
    let address_store = &chain.address_store;
    let chain_buffer = &chain.chain_buffer;
    ChainMetrics {
        chain_id: u64_to_js(chain.config.chain_id),
        powered_by_hyper_sync: source_manager.active_source().powered_by_hyper_sync(),
        first_event_block_number: fetch_state.first_event_block,
        ready_at: state.ready_at,
        num_events_processed: state.num_events_processed,
        start_block: fetch_state.start_block,
        end_block: fetch_state.end_block,
        source_block_number: fetch_state.known_height,
        progress_block_number: state.committed_progress_block_number,
        progress_block_time: state.committed_progress_block_time,
        progress_latency_ms: counters.progress_latency_ms,
        buffer_block_number: fetch_state.buffer_block_number(),
        num_addresses: address_store.size(),
        addresses_by_contract: address_store.contract_counts(),
        concurrency: source_manager.in_flight_count(),
        partitions_count: u32::try_from(fetch_state.partitions_count()).unwrap_or(u32::MAX),
        buffer_size: chain_buffer.row_count(),
        buffer_bytes: chain_buffer.heap_bytes(),
        address_store_bytes: address_store.heap_bytes(),
        idle_seconds: source_manager.idle_seconds(),
        waiting_for_new_block_seconds: source_manager.waiting_for_new_block_seconds(),
        querying_seconds: source_manager.querying_seconds(),
        block_range_fetch_seconds: counters.fetch.block_range_fetch_seconds,
        parse_seconds: counters.parse_seconds,
        block_range_fetch_count: counters.fetch.block_range_fetch_count,
        block_range_fetched_events: counters.fetch.block_range_fetched_events,
        block_range_fetched_blocks: counters.fetch.block_range_fetched_blocks,
        reorg_count: counters.reorg_count,
        reorg_detected_block: counters.reorg_detected_block,
        rollback_target_block: counters.rollback_target_block,
        rate_limit_time_ms: source_manager.rate_limit_time_ms(),
        rate_limit_reset_in_ms: source_manager.rate_limit_reset_in_ms(),
    }
}

/// The run's chains as their workers will first report them: where storage
/// resumed each. The display's first sight of a chain is what it measures the
/// sync pace from, so a resumed chain drawn from its start block would pass
/// the earlier runs' progress off as this one's.
fn resumed_chains(config: &StartupConfig, progress: &[ChainProgress]) -> Vec<ChainMetrics> {
    config
        .chains
        .iter()
        .map(|chain| {
            let row = progress.iter().find(|row| row.id == chain.id);
            let start_block = row.map_or(
                match chain.start_block {
                    StartBlock::Block(block) => block,
                    StartBlock::Latest => 0,
                },
                |row| row.start_block,
            );
            let progress_block_number = match row {
                Some(row) if row.progress_block_number >= 0 => row.progress_block_number,
                _ => start_block - 1,
            };
            ChainMetrics {
                chain_id: chain.id,
                powered_by_hyper_sync: chain.powered_by_hyper_sync,
                first_event_block_number: row.and_then(|row| row.first_event_block_number),
                ready_at: row.and_then(|row| row.ready_at),
                num_events_processed: row.map_or(0., |row| row.num_events_processed),
                start_block,
                end_block: row.map_or(chain.end_block, |row| row.end_block),
                source_block_number: row.map_or(0, |row| row.source_block_number),
                progress_block_number,
                progress_block_time: row.and_then(|row| row.progress_block_time),
                buffer_block_number: progress_block_number,
                ..ChainMetrics::default()
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::config::tests::startup_of;
    use napi::bindgen_prelude::BigInt;
    use pretty_assertions::assert_eq;

    fn config() -> StartupConfig {
        startup_of(
            r#"
name: indexer
contracts:
  - name: Gravatar
    events:
      - event: NewGravatar()
chains:
  - id: 1
    start_block: 100
    end_block: 500
    contracts:
      - name: Gravatar
  - id: 137
    start_block: 0
    rpc:
      url: http://localhost:8545
      for: sync
    contracts:
      - name: Gravatar
"#,
        )
    }

    fn resumed_row(id: i64, start_block: i64) -> ChainProgress {
        ChainProgress {
            id,
            start_block,
            end_block: None,
            max_reorg_depth: 200,
            progress_block_number: -1,
            progress_block_time: None,
            num_events_processed: 0.,
            first_event_block_number: None,
            ready_at: None,
            source_block_number: 0,
            checkpoint_id: BigInt::from(0u64),
        }
    }

    type Drawn = (
        i64,
        i64,
        Option<i64>,
        bool,
        Option<i64>,
        i64,
        Option<i64>,
        i64,
        f64,
        i64,
        bool,
    );

    fn drawn(chain: &ChainMetrics) -> Drawn {
        (
            chain.chain_id,
            chain.start_block,
            chain.end_block,
            chain.powered_by_hyper_sync,
            chain.first_event_block_number,
            chain.progress_block_number,
            chain.latest_processed_block(),
            chain.latest_fetched_block_number(),
            chain.num_events_processed,
            chain.known_height(),
            chain.is_ready(),
        )
    }

    // https://github.com/enviodev/hyperindex/issues/497
    #[test]
    fn draws_the_runs_chains_where_they_resume_as_their_workers_will_report_them() {
        let chains = resumed_chains(
            &config(),
            &[
                ChainProgress {
                    end_block: Some(500),
                    progress_block_number: 300,
                    first_event_block_number: Some(150),
                    num_events_processed: 42.,
                    source_block_number: 900,
                    ..resumed_row(1, 100)
                },
                resumed_row(137, 0),
            ],
        );
        assert_eq!(
            chains.iter().map(drawn).collect::<Vec<_>>(),
            vec![
                (
                    1,
                    100,
                    Some(500),
                    true,
                    Some(150),
                    300,
                    Some(300),
                    300,
                    42.,
                    900,
                    false
                ),
                (137, 0, None, false, None, -1, None, 0, 0., 0, false),
            ]
        );
    }

    fn report(chain: ChainMetrics) -> WorkerReport {
        WorkerReport {
            snapshot: Snapshot {
                chains: vec![chain],
                rollback_enabled: true,
                ..Snapshot::default()
            },
            runtime: RuntimeSample::default(),
        }
    }

    #[test]
    fn draws_a_worker_that_has_not_reported_yet_at_its_resumed_chains() {
        let readings = Readings::new();
        let config = config();
        readings.start_supervising(
            &config,
            &[resumed_row(1, 100), resumed_row(137, 0)],
            Arc::new(crate::clock::SystemClock::new()),
            100.,
        );
        let console_before = readings.console().is_none();
        let synced = ChainMetrics {
            ready_at: Some(1.),
            ..resumed_chains(&config, &[resumed_row(1, 100)])[0].clone()
        };
        readings
            .add_worker_report("1".to_string(), report(synced))
            .unwrap();
        assert_eq!(
            (
                console_before,
                readings
                    .displayed_chains()
                    .iter()
                    .map(|chain| (chain.chain_id, chain.is_ready()))
                    .collect::<Vec<_>>(),
                readings.console().map(|console| console
                    .chains
                    .iter()
                    .map(|chain| chain.chain_id)
                    .collect::<Vec<_>>()),
            ),
            (true, vec![(1, true), (137, false)], Some(vec![1])),
        );
    }

    #[test]
    fn merges_worker_reports_in_the_order_the_workers_were_forked() {
        // Chain 137 comes first in config.yaml, so neither the worker keys ("1" < "137")
        // nor the order the reports arrive in matches the order the workers were forked.
        let config = startup_of(
            r#"
name: indexer
contracts:
  - name: Gravatar
    events:
      - event: NewGravatar()
chains:
  - id: 137
    start_block: 0
    rpc:
      url: http://localhost:8545
      for: sync
    contracts:
      - name: Gravatar
  - id: 1
    start_block: 100
    rpc:
      url: http://localhost:8545
      for: sync
    contracts:
      - name: Gravatar
"#,
        );
        let progress = [resumed_row(137, 0), resumed_row(1, 100)];
        let readings = Readings::new();
        readings.start_supervising(
            &config,
            &progress,
            Arc::new(crate::clock::SystemClock::new()),
            100.,
        );
        let resumed = resumed_chains(&config, &progress);
        readings
            .add_worker_report("1".to_string(), report(resumed[1].clone()))
            .unwrap();
        readings
            .add_worker_report("137".to_string(), report(resumed[0].clone()))
            .unwrap();
        assert_eq!(
            readings.console().map(|console| console
                .chains
                .iter()
                .map(|chain| chain.chain_id)
                .collect::<Vec<_>>()),
            Some(vec![137, 1])
        );
    }
}
