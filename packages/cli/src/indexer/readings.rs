//! What a scrape, the dev console and the progress display read the run from,
//! once it starts. Rust's own numbers are read straight off
//! the running loops; JavaScript is asked for its counters once per scrape.

use std::future::Future;
use std::sync::Arc;

use itertools::Itertools;
use tokio::sync::watch;

use super::metrics::{
    self, ChainMetrics, HistoryPruneMetrics, HostCounters, RuntimeSample, Snapshot,
    SourceHeightMetrics, SourceHeightStreamMetrics, SourceRequestMetrics, StorageWriteMetrics,
};
use crate::clock::Clock;
use crate::engine::Engine;
use crate::engine::host::{HostAnswer, HostRequest, Stopped};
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
    #[cfg(test)]
    Showing(Arc<Snapshot>),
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
    /// What the process may use. 0 when nothing says.
    pub memory_limit_bytes: f64,
    pub target_buffer_size: f64,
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

    /// Resolves once this process's run has started and then stopped.
    pub(crate) fn run_stopped(&self) -> impl Future<Output = ()> + Send + 'static {
        let mut phases = self.phase.subscribe();
        async move {
            loop {
                let indexing = match &*phases.borrow_and_update() {
                    Phase::Indexing(indexing) => Some(indexing.clone()),
                    Phase::Starting => None,
                    #[cfg(test)]
                    Phase::Showing(_) => None,
                };
                if let Some(indexing) = indexing {
                    return indexing.engine.main_host().stopped().await;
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

    /// Reads as a run that stands at `snapshot`.
    #[cfg(test)]
    pub(crate) fn show(&self, snapshot: Snapshot) {
        self.set_phase(Phase::Showing(Arc::new(snapshot)));
    }

    /// When the run started, in milliseconds since the epoch: None before.
    pub(crate) fn start_time(&self) -> Option<f64> {
        match self.phase() {
            Phase::Starting => None,
            Phase::Indexing(indexing) => Some(indexing.start_time),
            #[cfg(test)]
            Phase::Showing(snapshot) => Some(snapshot.start_time),
        }
    }

    /// The chains the display draws.
    pub(crate) fn displayed_chains(&self) -> Vec<ChainMetrics> {
        match self.phase() {
            Phase::Starting => vec![],
            Phase::Indexing(indexing) => chain_metrics(&indexing.engine),
            #[cfg(test)]
            Phase::Showing(snapshot) => snapshot.chains.clone(),
        }
    }

    /// What the dev console shows: None before the run starts.
    pub(crate) fn console(&self) -> Option<ConsoleRun> {
        match self.phase() {
            Phase::Starting => None,
            Phase::Indexing(indexing) => Some(ConsoleRun {
                start_time: indexing.start_time,
                rollback_enabled: indexing.rollback_enabled,
                chains: chain_metrics(&indexing.engine),
            }),
            #[cfg(test)]
            Phase::Showing(snapshot) => Some(ConsoleRun {
                start_time: snapshot.start_time,
                rollback_enabled: snapshot.rollback_enabled,
                chains: snapshot.chains.clone(),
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
                .host_counters()
                .await
                .map(|counters| indexing.snapshot(counters)),
            #[cfg(test)]
            Phase::Showing(snapshot) => Some((*snapshot).clone()),
        };
        metrics::render(snapshot.as_ref())
    }

    /// The `/metrics/runtime` body: the Node runtime of the process, each
    /// handler thread's under a `worker` label with its chains while there are
    /// several. One that waits for chains is left out: it has nothing to be
    /// named by.
    pub(crate) async fn render_runtime_metrics(&self) -> String {
        let Phase::Indexing(indexing) = self.phase() else {
            return metrics::render_runtime(0., &[]);
        };
        let mut samples = indexing.runtime_samples().await.unwrap_or_default();
        let chain_ids = indexing.engine.chain_ids_by_handler_thread();
        if samples.len() > 1 {
            samples.retain(|(thread_index, _)| !chain_ids[*thread_index].is_empty());
        }
        let workers: Vec<Option<String>> = samples
            .iter()
            .map(|(thread_index, _)| {
                (samples.len() > 1).then(|| chain_ids[*thread_index].iter().join(";"))
            })
            .collect();
        metrics::render_runtime(
            indexing.memory_limit_bytes,
            &workers
                .iter()
                .zip(&samples)
                .map(|(worker, (_, sample))| (worker.as_deref(), sample))
                .collect::<Vec<_>>(),
        )
    }
}

/// The dev console's view of the run.
pub(crate) struct ConsoleRun {
    pub start_time: f64,
    pub rollback_enabled: bool,
    pub chains: Vec<ChainMetrics>,
}

impl Indexing {
    /// What JavaScript counts, over every handler thread. None once the run
    /// has stopped.
    async fn host_counters(&self) -> Option<HostCounters> {
        let answers = self.ask_hosts(false).await?;
        Some(metrics::merge_host_counters(
            answers.into_iter().map(|(counters, _)| counters).collect(),
        ))
    }

    /// The sample of each handler thread that still runs. None once the run
    /// has stopped.
    async fn runtime_samples(&self) -> Option<Vec<(usize, RuntimeSample)>> {
        let answers = self.ask_hosts(true).await?;
        Some(
            answers
                .into_iter()
                .enumerate()
                .filter_map(|(thread_index, (_, sample))| Some((thread_index, sample?)))
                .collect(),
        )
    }

    /// Sampling the runtime resets the event loop histogram, so only a
    /// runtime scrape asks for it. A thread that ended has no sample.
    async fn ask_hosts(&self, runtime: bool) -> Option<Vec<(HostCounters, Option<RuntimeSample>)>> {
        let (hosts, replaced_threads_counters) = self.engine.hosts_and_replaced_threads_counters();
        let asked = hosts.into_iter().map(|host| async move {
            let answer = host
                .ask(|request| HostRequest::ReportMetrics { request, runtime })
                .await;
            match answer {
                Ok(HostAnswer::Metrics { counters, runtime }) => {
                    host.keep_counters(&counters);
                    Some((counters, runtime))
                }
                Ok(
                    HostAnswer::Done
                    | HostAnswer::HandlerThrew { .. }
                    | HostAnswer::RollbackHandlerThrew { .. }
                    | HostAnswer::BatchDone { .. }
                    | HostAnswer::Registrations { .. },
                ) => None,
                Err(Stopped) if self.engine.main_host().has_stopped() => None,
                Err(Stopped) => Some((host.last_counters(), None)),
            }
        });
        let mut answers = futures_util::future::join_all(asked)
            .await
            .into_iter()
            .collect::<Option<Vec<_>>>()?;
        answers.push((replaced_threads_counters, None));
        Some(answers)
    }

    fn snapshot(&self, host: HostCounters) -> Snapshot {
        let engine = &self.engine;
        // Released before the sources' samples, which read only their own.
        let (
            is_in_reorg_threshold,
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
                state
                    .handler_threads
                    .iter()
                    .map(|thread| thread.stalled_on_fetch.seconds(self.clock.now_ms()))
                    .sum(),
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
        indexing_error_at_block: state.indexing_error.map(|error| error.at_block),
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
