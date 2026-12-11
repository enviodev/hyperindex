//! The running indexer: `start` builds each chain's address store, buffer,
//! sources and fetch state, and the loops over them. From then on JavaScript
//! only answers what they ask (`processing::host`) and reads what they report.

use std::sync::Arc;

use napi::bindgen_prelude::{BigInt, Function};
use napi::Env;
use napi_derive::napi;

use super::config::{Chain as ConfigChain, StartupConfig};
use super::{ChainStartingRows, ConfigChains, Indexer, IndexerChains, StartingRows};
use crate::address_store::{AddressStore, AddressStoreContract};
use crate::chain_buffer::page::ObservedBlock;
use crate::chain_buffer::{ChainBuffer, ChainHandlers};
use crate::clock::{Clock, ClockHandle};
use crate::fetching::chain::ChainFetch;
use crate::fetching::chain_parts::{make_chain_parts, ChainFetchParams, ContractStartBlock};
use crate::fetching::fetch_state::{BlockRegistration, EventRegistration, TransactionRegistration};
use crate::fetching::source_manager::{SourceManager, Timing};
use crate::fetching::source_manager_js::{sources_by_chain, timing, ChainSource, SourceTiming};
use crate::js_number::{chain_id_from_js, checkpoint_id_from_js, u64_to_js};
use crate::js_thread::{run_woken, JsCallback, JsThread};
use crate::logger::Logger;
use crate::processing::chain::{is_progress_in_reorg_threshold, log_notice, Chain, ChainStart};
use crate::processing::checkpoints::{SafeCheckpointTracking, WrittenOnChain};
use crate::processing::host::{ChainHistory, Host, HostAnswer, HostRequest, RuntimeActivity};
use crate::processing::indexer::{Indexer as Running, IndexerParts, RunConfig};
use crate::sources::data_source::DataSource;
use crate::sources::simulate::{
    self, DeclaredContract, DeclaredEvent, SimulateChain, SimulateSource,
};
use crate::sources::source::{make_chain_sources, ChainSourcesConfig};
use crate::storage::types::ResumedChain;

/// A chain's handlers as JavaScript registered them. Where the chain starts
/// is the indexer's already.
#[napi(object, object_to_js = false)]
pub struct StartChain {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub chain_id: i64,
    pub handlers: ChainHandlers,
    pub on_event_registrations: Vec<EventRegistration>,
    pub on_block_registrations: Vec<BlockRegistration>,
    pub on_transaction_registrations: Vec<TransactionRegistration>,
    /// The addon sources config.yaml names. Left out for a chain whose
    /// sources JavaScript makes.
    pub sources: Option<ChainSourcesConfig>,
    /// The fields the chain's log lines carry.
    pub bound_fields_json: Vec<String>,
    /// The test indexer's `simulate` items for the chain, as JSON: the
    /// chain's one source then. A bigint is its decimal string, bytes `0x`
    /// hex.
    pub simulate: Option<String>,
}

/// Where a chain's processing stands, as storage resumed it or, for the test
/// indexer, as the run's block range puts it.
#[napi(object)]
#[derive(Clone)]
pub struct ChainProgress {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub id: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    /// The resumed depth, not the config one.
    pub max_reorg_depth: i64,
    /// The last block processing committed: -1 for a chain that has
    /// processed nothing.
    pub progress_block_number: i64,
    /// Unix seconds.
    pub progress_block_time: Option<i64>,
    pub num_events_processed: f64,
    pub first_event_block_number: Option<i64>,
    /// Unix milliseconds.
    pub ready_at: Option<f64>,
    pub source_block_number: i64,
    /// The last checkpoint processing committed on the chain.
    pub checkpoint_id: BigInt,
}

impl From<ResumedChain> for ChainProgress {
    fn from(chain: ResumedChain) -> Self {
        ChainProgress {
            id: chain.id,
            start_block: chain.start_block.into(),
            end_block: chain.end_block.map(Into::into),
            max_reorg_depth: chain.max_reorg_depth.into(),
            progress_block_number: chain.progress_block.into(),
            progress_block_time: chain.progress_block_time,
            num_events_processed: chain.events_processed,
            first_event_block_number: chain.first_event_block.map(Into::into),
            ready_at: chain.ready_at,
            source_block_number: chain.source_block.into(),
            checkpoint_id: BigInt::from(chain.checkpoint_id),
        }
    }
}

#[napi(object, object_to_js = false)]
pub struct StartConfig {
    /// Indexer-wide fetch buffer pool (item count), shared across chains.
    pub target_buffer_size: f64,
    pub batch_size: u32,
    pub exit_after_first_event_block: bool,
    /// Set on a process driving part of a split run.
    pub hold_realtime: bool,
    pub keep_process_alive: bool,
    pub should_rollback_on_reorg: bool,
    pub max_addr_in_partition: i64,
    /// The address count past which a contract's addresses are filtered
    /// client-side.
    pub client_filter_address_threshold: i64,
    /// How close to the head the frontier counts as ready to enter the reorg
    /// threshold.
    pub reorg_threshold_ready_tolerance: i64,
    pub source_timing: Option<SourceTiming>,
}

/// The checkpoints a write committed, as columns.
#[napi(object, object_to_js = false)]
pub struct WrittenCheckpoints {
    pub ids: Vec<BigInt>,
    pub chain_ids: Vec<i64>,
    pub block_numbers: Vec<i64>,
}

/// A chain's safe checkpoint: the last one a reorg can no longer reach.
#[napi(object, object_from_js = false)]
pub struct SafeCheckpoint {
    pub chain_id: i64,
    /// A chain that can't roll back tracks none: everything committed is
    /// safe from it.
    pub is_tracked: bool,
    pub checkpoint_id: Option<BigInt>,
}

#[napi(object, object_from_js = false)]
pub struct ChainMetrics {
    pub chain_id: i64,
    pub first_event_block_number: Option<i64>,
    pub committed_progress_block_number: i64,
    pub committed_progress_block_time: Option<i64>,
    pub progress_latency_ms: Option<i64>,
    /// Milliseconds since the epoch.
    pub ready_at: Option<f64>,
    pub num_events_processed: f64,
    pub buffer_block_number: i64,
    /// The end block once the chain has processed to it, else the head.
    pub known_height: i64,
    pub source_block_number: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub partitions_count: u32,
    pub block_range_fetch_seconds: f64,
    pub block_range_fetch_count: f64,
    pub block_range_fetched_events: f64,
    pub block_range_fetched_blocks: f64,
    pub parse_seconds: f64,
    pub reorg_count: u32,
    pub reorg_detected_block: Option<i64>,
    pub rollback_target_block: Option<i64>,
    pub powered_by_hyper_sync: bool,
    /// Every live registration, an address registered for two contracts
    /// counted twice.
    pub num_addresses: i64,
    /// Contract name and count, in the chain's contract-id order.
    pub addresses_by_contract: Vec<(String, i64)>,
    pub address_store_bytes: f64,
    pub buffer_row_count: u32,
    pub buffer_bytes: f64,
    /// Partition queries in flight on the chain's sources.
    pub in_flight_count: u32,
    /// The status times count the status the sources are in now up to this
    /// reading.
    pub idle_seconds: f64,
    pub waiting_for_new_block_seconds: f64,
    pub querying_seconds: f64,
    /// Rate-limit waits, the one in progress included.
    pub rate_limit_time_ms: f64,
    /// Until the longest rate-limit window in progress resets.
    pub rate_limit_reset_in_ms: Option<f64>,
}

/// One method's requests on one source, summed.
#[napi(object, object_from_js = false)]
pub struct SourceRequestMetrics {
    pub source: String,
    pub chain_id: i64,
    pub method: String,
    pub count: u32,
    pub seconds: f64,
    pub response_blocks: Option<i64>,
    pub empty_response_count: u32,
}

#[napi(object, object_from_js = false)]
pub struct SourceHeightMetrics {
    pub source: String,
    pub chain_id: i64,
    pub height: f64,
}

#[napi(object, object_from_js = false)]
pub struct SourceHeightStreamMetrics {
    pub source: String,
    pub chain_id: i64,
    pub connect_count: u32,
    pub disconnects_by_reason: Vec<(String, u32)>,
}

#[napi(object, object_from_js = false)]
pub struct RuntimeMetrics {
    pub is_in_reorg_threshold: bool,
    pub has_arrived_at_head: bool,
    pub processing_stalled_on_fetch_seconds: f64,
    pub rollback_seconds: f64,
    pub rollback_count: u32,
    pub rollback_events_count: f64,
    pub chains: Vec<ChainMetrics>,
    pub source_requests: Vec<SourceRequestMetrics>,
    /// A source with no height yet is left out.
    pub source_heights: Vec<SourceHeightMetrics>,
    /// Every source a wait has asked for a height stream, one that never
    /// connected included.
    pub source_height_streams: Vec<SourceHeightStreamMetrics>,
}

#[napi]
impl Indexer {
    /// Builds every chain from where it starts and starts fetching and
    /// processing. `hostSources` are the sources JavaScript made, with
    /// `hostSourceChainIds` naming each one's chain. Everything the loops ask
    /// goes to `dispatch`.
    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        env: Env,
        mut config: StartConfig,
        chains: Vec<StartChain>,
        host_sources: Vec<&ChainSource>,
        host_source_chain_ids: Vec<i64>,
        logger: &Logger,
        clock: &ClockHandle,
        dispatch: Function<HostRequest, ()>,
    ) -> napi::Result<()> {
        let indexing = self.indexing()?;
        if indexing.running.get().is_some() {
            return Err(napi::Error::from_reason("The indexer has already started."));
        }
        let ConfigChains {
            config: startup,
            progress,
        } = &indexing.chains;
        let source_timing = timing(config.source_timing.take());
        let clock = clock.clock();
        let js_thread = JsThread::of(&env)?;
        let host = Host::new(
            js_thread.clone(),
            clock.clone(),
            JsCallback::new(dispatch.create_ref()?),
        );
        // A resumed run starts in the reorg threshold once any chain's stored
        // progress is past its safe block.
        let is_in_reorg_threshold = progress.iter().any(|chain| {
            is_progress_in_reorg_threshold(
                chain.progress_block_number,
                chain.source_block_number,
                chain.max_reorg_depth,
            )
        });
        let mut host_sources_by_chain = sources_by_chain(&host_sources, host_source_chain_ids);
        let mut rows = indexing.starting_rows();
        let mut built = Vec::with_capacity(chains.len());
        for chain in chains {
            let chain_progress = progress
                .iter()
                .find(|progress| progress.id == chain.chain_id)
                .ok_or_else(|| {
                    napi::Error::from_reason(format!(
                        "The indexer resumed no chain {}.",
                        chain.chain_id
                    ))
                })?;
            let host_sources = host_sources_by_chain
                .remove(&chain.chain_id)
                .unwrap_or_default();
            let no_rows = ChainStartingRows::default();
            let chain_rows = rows.by_chain.get(&chain.chain_id).unwrap_or(&no_rows);
            built.push(build_chain(
                chain,
                chain_progress,
                host_sources,
                chain_rows,
                startup,
                &config,
                is_in_reorg_threshold,
                source_timing,
                logger,
                &clock,
            )?);
        }
        // Dropped only once every chain is built: a start that fails leaves
        // `contractAddresses` answering from them.
        *rows = StartingRows::default();
        drop(rows);
        let running = Running::new(IndexerParts {
            chains: built,
            config: RunConfig {
                batch_size: config.batch_size,
                should_rollback_on_reorg: config.should_rollback_on_reorg,
                keep_process_alive: config.keep_process_alive,
                exit_after_first_event_block: config.exit_after_first_event_block,
            },
            hold_realtime: config.hold_realtime,
            target_buffer_size: config.target_buffer_size,
            logger: logger.bind(Vec::new()),
            clock,
            js_thread,
            host,
        });
        if indexing.running.set(running.clone()).is_err() {
            return Err(napi::Error::from_reason("The indexer has already started."));
        }
        running.start();
        run_woken(&env)
    }

    /// The address store of a chain the indexer runs, shared with its fetch
    /// loop and sources.
    #[napi]
    pub fn address_store(&self, chain_id: i64) -> napi::Result<AddressStore> {
        self.running()?
            .chains
            .iter()
            .find(|chain| u64_to_js(chain.id) == chain_id)
            .map(|chain| chain.fetch.address_store.clone())
            .ok_or_else(|| {
                napi::Error::from_reason(format!("The indexer runs no chain {chain_id}."))
            })
    }

    /// Answers the request `request` names. An error JavaScript ran into
    /// goes to its own error exit instead, which stops the runtime.
    #[napi]
    pub fn answer(&self, request: u32, answer: HostAnswer, env: Env) -> napi::Result<()> {
        self.running()?.host.answer(request, answer);
        run_woken(&env)
    }

    /// Stops every loop for good, dropping what waits for an answer. Does
    /// nothing before the start.
    #[napi]
    pub fn stop(&self) {
        if let Some(running) = self.running_if_started() {
            running.stop();
        }
    }

    /// The supervisor's go-ahead: every chain of the run reached the head.
    #[napi]
    pub fn release_realtime(&self, env: Env) -> napi::Result<()> {
        self.running()?.release_realtime();
        run_woken(&env)
    }

    /// Before the start, whether every chain had reached its head or end
    /// block when it was stored.
    #[napi]
    pub fn is_realtime(&self) -> bool {
        match self.running_if_started() {
            Some(running) => running.fetcher.is_realtime(),
            None => self.config_chains().is_ok_and(|chains| {
                !chains.progress.is_empty()
                    && chains.progress.iter().all(|chain| chain.ready_at.is_some())
            }),
        }
    }

    #[napi]
    pub fn is_resolving_reorg(&self) -> napi::Result<bool> {
        Ok(self.running()?.fetcher.is_resolving_reorg())
    }

    /// What the loops are doing now, for a caller waiting on them to settle.
    #[napi]
    pub fn activity(&self) -> napi::Result<RuntimeActivity> {
        Ok(self.running()?.activity())
    }

    /// Tracks the checkpoints a write committed, each on its own chain, so a
    /// later prune knows how far back it may go.
    #[napi]
    pub fn record_written_checkpoints(&self, written: WrittenCheckpoints) -> napi::Result<()> {
        // Chains are sorted by id, so a checkpoint finds its chain by search.
        let chains = &self.running()?.chains;
        let mut written_by_chain = vec![WrittenOnChain::default(); chains.len()];
        for ((id, &chain_id), &block_number) in written
            .ids
            .iter()
            .zip(&written.chain_ids)
            .zip(&written.block_numbers)
        {
            let chain_id = chain_id_from_js(chain_id)?;
            let chain_index = chains
                .binary_search_by_key(&chain_id, |chain| chain.id)
                .map_err(|_| {
                    napi::Error::from_reason(format!(
                        "A written checkpoint names chain {chain_id}, which is not indexed"
                    ))
                })?;
            written_by_chain[chain_index].push(checkpoint_id_from_js(id)?, block_number);
        }
        for (chain, written) in chains.iter().zip(&written_by_chain) {
            chain.record_written_checkpoints(written);
        }
        Ok(())
    }

    /// Whether each chain's writes keep history now.
    #[napi]
    pub fn should_save_history(&self) -> Vec<ChainHistory> {
        self.running_chains()
            .iter()
            .map(|chain| ChainHistory {
                chain_id: u64_to_js(chain.id),
                should_save_history: chain.should_save_history(),
            })
            .collect()
    }

    #[napi]
    pub fn safe_checkpoints(&self) -> Vec<SafeCheckpoint> {
        self.running_chains()
            .iter()
            .map(|chain| {
                let known_height = chain.known_height();
                let state = chain.state();
                SafeCheckpoint {
                    chain_id: u64_to_js(chain.id),
                    is_tracked: state.safe_checkpoint_tracking.is_some(),
                    checkpoint_id: state
                        .safe_checkpoint_tracking
                        .as_ref()
                        .and_then(|tracking| tracking.safe_checkpoint_id(known_height))
                        .map(BigInt::from),
                }
            })
            .collect()
    }

    #[napi]
    pub fn metrics(&self) -> napi::Result<RuntimeMetrics> {
        let indexer = self.running()?;
        let (rollback_seconds, rollback_count, rollback_events_count) = indexer.rollback_metrics();
        Ok(RuntimeMetrics {
            is_in_reorg_threshold: indexer.is_in_reorg_threshold(),
            has_arrived_at_head: indexer.has_arrived_at_head(),
            processing_stalled_on_fetch_seconds: indexer.stalled_on_fetch_seconds(),
            rollback_seconds,
            rollback_count,
            rollback_events_count,
            chains: indexer
                .chains
                .iter()
                .map(|chain| {
                    let counters = chain.fetch.counters();
                    let (
                        first_event_block_number,
                        buffer_block_number,
                        start_block,
                        end_block,
                        known_height,
                        partitions_count,
                    ) = {
                        let fetch_state = chain.fetch.fetch_state();
                        (
                            fetch_state.first_event_block,
                            fetch_state.buffer_block_number(),
                            fetch_state.start_block,
                            fetch_state.end_block,
                            fetch_state.known_height,
                            u32::try_from(fetch_state.partitions_count()).unwrap_or(u32::MAX),
                        )
                    };
                    let source_block_number = known_height;
                    // A chain done with its range shows the end block as its
                    // head, so its progress reads complete.
                    let known_height = match end_block {
                        Some(end_block) if chain.has_processed_to_end_block() => end_block,
                        _ => known_height,
                    };
                    let source_manager = &chain.fetch.source_manager;
                    let address_store = &chain.fetch.address_store;
                    let chain_buffer = &chain.fetch.chain_buffer;
                    let state = chain.state();
                    ChainMetrics {
                        chain_id: u64_to_js(chain.id),
                        first_event_block_number,
                        committed_progress_block_number: state.committed_progress_block_number,
                        committed_progress_block_time: state.committed_progress_block_time,
                        progress_latency_ms: state.progress_latency_ms,
                        ready_at: state.ready_at,
                        num_events_processed: state.num_events_processed,
                        buffer_block_number,
                        known_height,
                        source_block_number,
                        start_block,
                        end_block,
                        partitions_count,
                        block_range_fetch_seconds: counters.block_range_fetch_seconds,
                        block_range_fetch_count: counters.block_range_fetch_count,
                        block_range_fetched_events: counters.block_range_fetched_events,
                        block_range_fetched_blocks: counters.block_range_fetched_blocks,
                        parse_seconds: state.parse_seconds,
                        reorg_count: state.reorg_count,
                        reorg_detected_block: state.reorg_detected_block,
                        rollback_target_block: state.rollback_target_block,
                        powered_by_hyper_sync: source_manager
                            .active_source()
                            .powered_by_hyper_sync(),
                        num_addresses: address_store.size(),
                        addresses_by_contract: address_store.contract_counts(),
                        address_store_bytes: address_store.heap_bytes(),
                        buffer_row_count: chain_buffer.row_count(),
                        buffer_bytes: chain_buffer.heap_bytes(),
                        in_flight_count: source_manager.in_flight_count(),
                        idle_seconds: source_manager.idle_seconds(),
                        waiting_for_new_block_seconds: source_manager
                            .waiting_for_new_block_seconds(),
                        querying_seconds: source_manager.querying_seconds(),
                        rate_limit_time_ms: source_manager.rate_limit_time_ms(),
                        rate_limit_reset_in_ms: source_manager.rate_limit_reset_in_ms(),
                    }
                })
                .collect(),
            source_requests: indexer
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.id);
                    chain
                        .fetch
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
            source_heights: indexer
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.id);
                    chain
                        .fetch
                        .source_manager
                        .source_height_samples()
                        .into_iter()
                        .map(move |(source, height)| SourceHeightMetrics {
                            source,
                            chain_id,
                            height: height as f64,
                        })
                })
                .collect(),
            source_height_streams: indexer
                .chains
                .iter()
                .flat_map(|chain| {
                    let chain_id = u64_to_js(chain.id);
                    chain
                        .fetch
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
        })
    }
}

impl Indexer {
    fn running(&self) -> napi::Result<&Arc<Running>> {
        self.indexing()?
            .running
            .get()
            .ok_or_else(|| napi::Error::from_reason("The indexer has not started yet."))
    }

    /// None before the indexer starts, and for one that runs no chain.
    fn running_if_started(&self) -> Option<&Arc<Running>> {
        match &self.chains {
            IndexerChains::Indexing(indexing) => indexing.running.get(),
            IndexerChains::None | IndexerChains::Supervising(_) => None,
        }
    }

    /// None before the indexer starts.
    fn running_chains(&self) -> &[Chain] {
        self.running_if_started()
            .map_or(&[], |running| running.chains.as_slice())
    }
}

/// A chain's address store, buffer, sources and fetch state, from where it
/// starts.
fn build_chain(
    chain: StartChain,
    progress: &ChainProgress,
    host_sources: Vec<Arc<dyn DataSource>>,
    rows: &ChainStartingRows,
    startup: &StartupConfig,
    config: &StartConfig,
    is_in_reorg_threshold: bool,
    source_timing: Timing,
    logger: &Logger,
    clock: &Arc<dyn Clock>,
) -> napi::Result<Chain> {
    let StartChain {
        chain_id: _,
        handlers,
        on_event_registrations,
        on_block_registrations,
        on_transaction_registrations,
        sources,
        bound_fields_json,
        simulate,
    } = chain;
    let chain_config = startup
        .chains
        .iter()
        .find(|chain| chain.id == progress.id)
        .ok_or_else(|| {
            napi::Error::from_reason(format!(
                "Chain {} is not configured in config.yaml.",
                progress.id
            ))
        })?;
    let chain_logger = logger.bind(bound_fields_json);
    let start_block = progress.start_block;
    // Before the buffer and the sources: the fetch loop registers the
    // chain's addresses into it, and every source client holds the same one.
    let address_store = AddressStore::with_ecosystem(
        startup.ecosystem,
        address_store_contracts(&startup.contract_names, &on_event_registrations)?,
    )?;
    let has_contract_register = !handlers.contract_register_indexes.is_empty();
    let simulate = simulate.map(|items_json| {
        (
            items_json,
            simulate::registration_names(&handlers.registrations),
        )
    });
    let chain_buffer = ChainBuffer::make(
        handlers.into_config(!startup.lowercase_addresses, start_block),
        &address_store,
    )?;
    let mut chain_sources = host_sources;
    let mut simulate_delivery = None;
    if let Some((items_json, registrations)) = simulate {
        let source = SimulateSource::new(
            &simulate_chain(startup, chain_config, progress, items_json, registrations),
            &chain_buffer,
        )
        .map_err(napi::Error::from_reason)?;
        simulate_delivery = Some(source.delivery());
        chain_sources = vec![Arc::new(source) as Arc<dyn DataSource>];
    } else if let Some(sources) = sources {
        chain_sources.extend(
            make_chain_sources(sources, &chain_buffer, &chain_logger)
                .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?
                .into_iter()
                .map(|source| Arc::new(source) as Arc<dyn DataSource>),
        );
    }
    let source_manager = SourceManager::new(
        chain_sources,
        chain_logger.clone(),
        source_timing,
        clock.clone(),
    )
    .map_err(napi::Error::from_reason)?;
    let params = ChainFetchParams {
        chain_id: progress.id,
        start_block,
        end_block: progress.end_block,
        on_event_registrations,
        max_addr_in_partition: config.max_addr_in_partition,
        known_height: progress.source_block_number,
        stored_progress_block_number: progress.progress_block_number,
        on_block_registrations,
        on_transaction_registrations,
        block_lag: chain_config.block_lag,
        block_throttle: chain_config.block_throttle,
        first_event_block: progress.first_event_block_number,
        client_filter_address_threshold: config.client_filter_address_threshold,
        should_rollback_on_reorg: config.should_rollback_on_reorg,
        // The resumed depth, not the config one: the pre-threshold lag must
        // match the window reorg detection compares.
        max_reorg_depth: progress.max_reorg_depth,
        has_contract_register,
        contract_start_blocks: contract_start_blocks(chain_config),
        reorg_threshold_ready_tolerance: config.reorg_threshold_ready_tolerance,
    };
    let mut notices = Vec::new();
    let (fetch_config, facts, fetch_state) = make_chain_parts(
        params,
        is_in_reorg_threshold,
        progress.num_events_processed,
        &address_store,
        rows.seed_rows(),
        &mut |notice| notices.push(notice),
    )?;
    for notice in notices {
        log_notice(&chain_logger, notice);
    }
    let reorg_checkpoints = &rows.reorg_checkpoints;
    let safe_checkpoint_tracking = SafeCheckpointTracking::new(
        fetch_config.max_reorg_depth,
        fetch_config.should_rollback_on_reorg,
        reorg_checkpoints
            .iter()
            .map(|checkpoint| checkpoint.id)
            .collect(),
        reorg_checkpoints
            .iter()
            .map(|checkpoint| checkpoint.block_number.into())
            .collect(),
    );
    chain_buffer.seed_block_hashes(
        &reorg_checkpoints
            .iter()
            .map(|checkpoint| ObservedBlock {
                block_number: checkpoint.block_number.into(),
                block_hash: Some(checkpoint.block_hash.clone()),
                block_timestamp: None,
            })
            .collect::<Vec<_>>(),
    )?;
    let fetch = Arc::new(ChainFetch::new(
        fetch_config,
        chain_logger,
        fetch_state,
        chain_buffer,
        address_store,
        source_manager,
        facts,
    ));
    Ok(Chain::new(
        fetch,
        ChainStart {
            // A block's time never changes, so the stored one stays true for
            // the block progress is at.
            committed_progress_block_time: progress.progress_block_time,
            num_events_processed: progress.num_events_processed,
            ready_at: progress.ready_at,
            safe_checkpoint_tracking,
            simulate_delivery,
        },
    ))
}

/// What a chain's `simulate` items are read against.
fn simulate_chain(
    startup: &StartupConfig,
    chain_config: &ConfigChain,
    progress: &ChainProgress,
    items_json: String,
    registrations: Vec<simulate::RegistrationName>,
) -> SimulateChain {
    SimulateChain {
        chain_id: chain_config.id.unsigned_abs(),
        items_json,
        first_block: u64::try_from(progress.progress_block_number + 1).unwrap_or(0),
        end_block: progress
            .end_block
            .and_then(|end_block| u64::try_from(end_block).ok())
            .unwrap_or(0),
        chain_count: startup.chains.len(),
        contracts: startup
            .contract_events
            .iter()
            .map(|(name, events)| DeclaredContract {
                name: name.clone(),
                first_address: chain_config
                    .contracts
                    .iter()
                    .find(|contract| contract.name.eq_ignore_ascii_case(name))
                    .and_then(|contract| contract.addresses.first().cloned()),
                events: events
                    .iter()
                    .map(|event| DeclaredEvent {
                        name: event.name.clone(),
                        account_slots: event
                            .svm
                            .iter()
                            .flat_map(|instruction| &instruction.accounts)
                            .map(|slot| slot.name.clone())
                            .collect(),
                    })
                    .collect(),
            })
            .collect(),
        registrations,
    }
}

/// The start blocks config.yaml gives the chain's contracts.
fn contract_start_blocks(chain: &ConfigChain) -> Vec<ContractStartBlock> {
    chain
        .contracts
        .iter()
        .filter_map(|contract| {
            contract.start_block.map(|start_block| ContractStartBlock {
                contract_name: contract.name.clone(),
                start_block,
            })
        })
        .collect()
}

/// Every contract the config declares, in id order, with what the chain's
/// event registrations say of it: the earliest of their start blocks, none
/// once one of them has none, and whether any is fetched by address.
fn address_store_contracts(
    contract_names: &[String],
    registrations: &[EventRegistration],
) -> napi::Result<Vec<AddressStoreContract>> {
    if let Some(registration) = registrations
        .iter()
        .find(|registration| !contract_names.contains(&registration.contract_name))
    {
        return Err(napi::Error::from_reason(format!(
            "Contract \"{}\" has event registrations but is missing from the indexer's contract \
             list.",
            registration.contract_name
        )));
    }
    Ok(contract_names
        .iter()
        .map(|name| {
            let of_contract: Vec<&EventRegistration> = registrations
                .iter()
                .filter(|registration| &registration.contract_name == name)
                .collect();
            AddressStoreContract {
                name: name.clone(),
                start_block: if of_contract
                    .iter()
                    .any(|registration| registration.start_block.is_none())
                {
                    None
                } else {
                    of_contract
                        .iter()
                        .filter_map(|registration| registration.start_block)
                        .min()
                },
                depends_on_addresses: of_contract
                    .iter()
                    .any(|registration| registration.depends_on_addresses),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registration(
        contract_name: &str,
        start_block: Option<i64>,
        by_address: bool,
    ) -> EventRegistration {
        EventRegistration {
            index: 0,
            contract_name: contract_name.to_string(),
            depends_on_addresses: by_address,
            start_block,
        }
    }

    #[test]
    fn address_store_contracts_take_the_earliest_start_unless_one_event_has_none() {
        let names = ["Pool", "Router", "Token"].map(String::from);
        let contracts = address_store_contracts(
            &names,
            &[
                registration("Token", Some(30), true),
                registration("Token", Some(20), false),
                registration("Pool", Some(10), false),
                registration("Pool", None, false),
            ],
        )
        .unwrap();
        assert_eq!(
            contracts
                .into_iter()
                .map(|contract| (
                    contract.name,
                    contract.start_block,
                    contract.depends_on_addresses
                ))
                .collect::<Vec<_>>(),
            vec![
                ("Pool".to_string(), None, false),
                ("Router".to_string(), None, false),
                ("Token".to_string(), Some(20), true),
            ]
        );
    }

    #[test]
    fn a_registration_of_an_undeclared_contract_is_refused() {
        let error =
            address_store_contracts(&["Token".to_string()], &[registration("Pool", None, true)])
                .err()
                .map(|error| error.reason.clone());
        assert_eq!(
            error,
            Some(
                "Contract \"Pool\" has event registrations but is missing from the indexer's \
                 contract list."
                    .to_string()
            )
        );
    }
}
