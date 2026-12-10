//! The indexer's one napi class. JavaScript makes it from each chain's
//! buffer, address store and sources, starts it, and from then on only
//! answers what it asks (`host`) and reads what it reports.

use std::sync::Arc;

use napi::bindgen_prelude::{BigInt, Buffer, Function};
use napi::Env;
use napi_derive::napi;

use super::chain::{is_progress_in_reorg_threshold, log_notice, Chain, ChainStart};
use super::checkpoints::{CheckpointSequence, SafeCheckpointTracking};
use super::host::{frontier_from_js, ChainCheckpoint, ChainHistory, Host, HostAnswer, HostRequest};
use super::indexer::{Indexer, IndexerParts, RunConfig};
use crate::address_store::AddressStore;
use crate::chain_buffer::page::ObservedBlock;
use crate::chain_buffer::ChainBuffer;
use crate::clock::ClockHandle;
use crate::fetching::chain::ChainFetch;
use crate::fetching::fetch_state_js::{make_chain_parts, ChainFetchParams};
use crate::fetching::source_manager_js::SourceManagerHandle;
use crate::js_number::{checkpoint_id_from_js, u64_to_js};
use crate::js_thread::{run_woken, JsCallback, JsThread};
use crate::logger::Logger;

/// What a chain starts from.
#[napi(object, object_to_js = false)]
pub struct RuntimeChain {
    pub fetch: ChainFetchParams,
    /// The chain's stored addresses, laid out as `fetch` says.
    pub addresses: Buffer,
    /// The fields the chain's log lines carry.
    pub bound_fields_json: Vec<String>,
    pub committed_progress_block_time: Option<i64>,
    pub num_events_processed: f64,
    /// Milliseconds since the epoch.
    pub ready_at: Option<f64>,
}

/// A stored checkpoint still inside its chain's reorg window, with the hash
/// of its block.
#[napi(object, object_to_js = false)]
pub struct StoredReorgCheckpoint {
    pub checkpoint_id: BigInt,
    pub chain_id: i64,
    pub block_number: i64,
    pub block_hash: String,
}

#[napi(object, object_to_js = false)]
pub struct RuntimeConfig {
    /// Indexer-wide fetch buffer pool (item count), shared across chains.
    pub target_buffer_size: f64,
    pub batch_size: u32,
    pub exit_after_first_event_block: bool,
    /// Set on a process driving part of a split run.
    pub hold_realtime: bool,
    pub keep_process_alive: bool,
    /// One checkpoint counter for every chain, else one per chain.
    pub shares_checkpoints_across_chains: bool,
    pub should_rollback_on_reorg: bool,
    /// Where each chain's committed checkpoints stand.
    pub committed_frontier: Vec<ChainCheckpoint>,
    /// Every chain's, ascending by id.
    pub reorg_checkpoints: Vec<StoredReorgCheckpoint>,
}

#[napi(object, object_from_js = false)]
pub struct RuntimeActivity {
    /// A batch is being built or run, or the phase it led to is being
    /// finalized or exited.
    pub is_processing: bool,
    pub is_registering_contracts: bool,
    /// Caught up, owing the indexes and `ready_at` the next pass commits.
    pub should_finalize_indexes: bool,
    pub processed_batches_count: f64,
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
pub struct Runtime {
    indexer: Arc<Indexer>,
}

#[napi]
impl Runtime {
    /// `chains`, `chain_buffers`, `address_stores` and `source_managers` are
    /// parallel, a chain each.
    #[napi(factory)]
    #[allow(clippy::too_many_arguments)]
    pub fn make(
        config: RuntimeConfig,
        chains: Vec<RuntimeChain>,
        chain_buffers: Vec<&ChainBuffer>,
        address_stores: Vec<&AddressStore>,
        source_managers: Vec<&SourceManagerHandle>,
        logger: &Logger,
        clock: &ClockHandle,
        dispatch: Function<HostRequest, ()>,
        env: Env,
    ) -> napi::Result<Runtime> {
        if chains.len() != chain_buffers.len()
            || chains.len() != address_stores.len()
            || chains.len() != source_managers.len()
        {
            return Err(napi::Error::from_reason(
                "Runtime.make takes a buffer, an address store and a source manager per chain",
            ));
        }
        let clock = clock.clock();
        let js_thread = JsThread::of(&env)?;
        let host = Host::new(
            js_thread.clone(),
            clock.clone(),
            JsCallback::new(dispatch.create_ref()?),
        );
        // A resumed run starts in the reorg threshold once any chain's stored
        // progress is past its safe block.
        let is_in_reorg_threshold = chains.iter().any(|chain| {
            is_progress_in_reorg_threshold(
                chain.fetch.stored_progress_block_number,
                chain.fetch.known_height,
                chain.fetch.max_reorg_depth,
            )
        });
        let mut built = Vec::with_capacity(chains.len());
        for (((chain, chain_buffer), address_store), source_manager) in chains
            .into_iter()
            .zip(chain_buffers)
            .zip(address_stores)
            .zip(source_managers)
        {
            let chain_logger = logger.bind(chain.bound_fields_json);
            let reorg_checkpoints: Vec<&StoredReorgCheckpoint> = config
                .reorg_checkpoints
                .iter()
                .filter(|checkpoint| checkpoint.chain_id == chain.fetch.chain_id)
                .collect();
            let mut notices = Vec::new();
            let (fetch_config, facts, fetch_state) = make_chain_parts(
                chain.fetch,
                is_in_reorg_threshold,
                chain.num_events_processed,
                address_store,
                &chain.addresses,
                &mut |notice| notices.push(notice),
            )?;
            for notice in notices {
                log_notice(&chain_logger, notice);
            }
            let safe_checkpoint_tracking = SafeCheckpointTracking::new(
                fetch_config.max_reorg_depth,
                fetch_config.should_rollback_on_reorg,
                reorg_checkpoints
                    .iter()
                    .map(|checkpoint| checkpoint_id_from_js(&checkpoint.checkpoint_id))
                    .collect::<napi::Result<_>>()?,
                reorg_checkpoints
                    .iter()
                    .map(|checkpoint| checkpoint.block_number)
                    .collect(),
            );
            chain_buffer.seed_block_hashes(
                &reorg_checkpoints
                    .iter()
                    .map(|checkpoint| ObservedBlock {
                        block_number: checkpoint.block_number,
                        block_hash: Some(checkpoint.block_hash.clone()),
                        block_timestamp: None,
                    })
                    .collect::<Vec<_>>(),
            )?;
            let fetch = Arc::new(ChainFetch::new(
                fetch_config,
                chain_logger,
                fetch_state,
                chain_buffer.clone(),
                address_store.clone(),
                source_manager.manager.clone(),
                facts,
            ));
            built.push(Chain::new(
                fetch,
                ChainStart {
                    committed_progress_block_time: chain.committed_progress_block_time,
                    num_events_processed: chain.num_events_processed,
                    ready_at: chain.ready_at,
                    safe_checkpoint_tracking,
                },
            ));
        }
        Ok(Runtime {
            indexer: Indexer::new(IndexerParts {
                chains: built,
                config: RunConfig {
                    batch_size: config.batch_size,
                    sequence: if config.shares_checkpoints_across_chains {
                        CheckpointSequence::SharedAcrossChains
                    } else {
                        CheckpointSequence::PerChain
                    },
                    should_rollback_on_reorg: config.should_rollback_on_reorg,
                    keep_process_alive: config.keep_process_alive,
                    exit_after_first_event_block: config.exit_after_first_event_block,
                },
                hold_realtime: config.hold_realtime,
                committed_frontier: frontier_from_js(&config.committed_frontier)?,
                target_buffer_size: config.target_buffer_size,
                logger: logger.bind(Vec::new()),
                clock,
                js_thread,
                host,
            }),
        })
    }

    /// Starts fetching and processing.
    #[napi]
    pub fn start(&self, env: Env) -> napi::Result<()> {
        self.indexer.start();
        run_woken(&env)
    }

    /// Answers the request `request` names. An error JavaScript ran into
    /// goes to its own error exit instead, which stops the runtime.
    #[napi]
    pub fn answer(&self, request: u32, answer: HostAnswer, env: Env) -> napi::Result<()> {
        self.indexer.host.answer(request, answer);
        run_woken(&env)
    }

    /// Stops every loop for good, dropping what waits for an answer.
    #[napi]
    pub fn stop(&self) {
        self.indexer.stop();
    }

    /// The supervisor's go-ahead: every chain of the run reached the head.
    #[napi]
    pub fn release_realtime(&self, env: Env) -> napi::Result<()> {
        self.indexer.release_realtime();
        run_woken(&env)
    }

    #[napi]
    pub fn is_realtime(&self) -> bool {
        self.indexer.fetcher.is_realtime()
    }

    #[napi]
    pub fn is_resolving_reorg(&self) -> bool {
        self.indexer.fetcher.is_resolving_reorg()
    }

    /// What the loops are doing now, for a caller waiting on them to settle.
    #[napi]
    pub fn activity(&self) -> RuntimeActivity {
        self.indexer.activity()
    }

    /// Whether each chain's writes keep history now.
    #[napi]
    pub fn should_save_history(&self) -> Vec<ChainHistory> {
        self.indexer
            .chains
            .iter()
            .map(|chain| ChainHistory {
                chain_id: u64_to_js(chain.id),
                should_save_history: chain.should_save_history(),
            })
            .collect()
    }

    #[napi]
    pub fn safe_checkpoints(&self) -> Vec<SafeCheckpoint> {
        self.indexer
            .chains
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
    pub fn metrics(&self) -> RuntimeMetrics {
        let indexer = &self.indexer;
        let (rollback_seconds, rollback_count, rollback_events_count) = indexer.rollback_metrics();
        RuntimeMetrics {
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
        }
    }
}
