//! The running indexer: `start` builds each chain's address store, buffer,
//! sources and fetch state, and the loops over them. From then on JavaScript
//! only answers what they ask (`engine::host`) and reads what they report.

use std::sync::Arc;

use napi::Env;
use napi::bindgen_prelude::{BigInt, Function};
use napi_derive::napi;

use super::config::{Chain as ConfigChain, HostContract, StartupConfig};
use super::metrics::HostReport;
use super::readings::{Indexing, wall_clock_ms};
use super::{ChainStartingRows, ConfigChains, Indexer, IndexerChains, StartingRows};
use crate::address_store::{AddressStore, AddressStoreContract};
use crate::chain_buffer::ChainBuffer;
use crate::chain_buffer::page::ObservedBlock;
use crate::clock::{Clock, ClockHandle};
use crate::engine::chain::{is_progress_in_reorg_threshold, log_notice};
use crate::engine::checkpoints::SafeCheckpointTracking;
use crate::engine::commits::{CheckpointIds, Sequence};
use crate::engine::history::HistoryPolicy;
use crate::engine::host::{Host, HostAnswer, HostRequest, RowsToRead, RuntimeActivity, WantedRows};
use crate::engine::state::{ChainStart, ChainState};
use crate::engine::{BATCHES_AHEAD, CommitSettings, Engine, EngineParts, ProcessingSettings};
use crate::fetching::chain::Chain;
use crate::fetching::chain_parts::{ChainFetchParams, ContractStartBlock, make_chain_parts};
use crate::fetching::fetch_state::EventRegistration;
use crate::fetching::source_manager::{SourceManager, Timing};
use crate::fetching::source_manager_js::{SourceTiming, timing};
use crate::indexer::registration::{ChainInputs, CompiledRegistrations, RegistrationNames};
use crate::js_number::{chain_id_from_js, checkpoint_id_from_js, u64_to_js};
use crate::js_thread::{JsCallback, JsThread, run_woken};
use crate::js_value::JsTape;
use crate::logger::Logger;
use crate::sources::data_source::DataSource;
use crate::sources::simulate::{
    self, DeclaredContract, DeclaredEvent, SimulateChain, SimulateSource,
};
use crate::sources::source::{ChainSourcesConfig, make_chain_sources};
use crate::sources::testing::scripted_source::{
    ScriptedChain, ScriptedSource, scripted_sources_by_chain,
};
use crate::storage::postgres::error::to_napi;
use crate::storage::stores::Stores;
use crate::storage::types::{ResumedChain, Sequence as StoredSequence};

/// A chain to run. Its handlers are the compiled registrations'; where it
/// starts is the indexer's already.
#[napi(object, object_to_js = false)]
pub struct StartChain {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub chain_id: i64,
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

/// What a start runs with, read off the run's config.
struct StartConfig {
    /// Indexer-wide fetch buffer pool (item count), shared across chains.
    target_buffer_size: f64,
    batch_size: u32,
    exit_after_first_event_block: bool,
    /// Set on a process driving part of a split run.
    hold_realtime: bool,
    keep_process_alive: bool,
    should_rollback_on_reorg: bool,
    max_addr_in_partition: u32,
    /// The address count past which a contract's addresses are filtered
    /// client-side.
    client_filter_address_threshold: u32,
    /// How close to the head the frontier counts as ready to enter the reorg
    /// threshold.
    reorg_threshold_ready_tolerance: u32,
}

impl StartConfig {
    fn of(chains: &ConfigChains, starting: &[StartChain]) -> StartConfig {
        let config = &chains.config;
        let settings = &config.settings;
        // The test indexer never rolls back, and a chain it runs with neither
        // an end block nor `simulate` items stops after its first block with
        // events, one event at a time.
        let exit_after_first_event_block = chains.is_test_indexer
            && starting.iter().any(|start| {
                start.simulate.is_none()
                    && chains
                        .progress
                        .iter()
                        .any(|chain| chain.id == start.chain_id && chain.end_block.is_none())
            });
        StartConfig {
            target_buffer_size: f64::from(settings.indexing_max_buffer_size),
            batch_size: if exit_after_first_event_block {
                1
            } else {
                config.startup.batch_size
            },
            exit_after_first_event_block,
            hold_realtime: settings.hold_realtime,
            keep_process_alive: settings.command.keeps_running_when_done(),
            should_rollback_on_reorg: config.startup.should_rollback_on_reorg
                && !chains.is_test_indexer,
            max_addr_in_partition: settings.max_partition_size,
            client_filter_address_threshold: settings.client_filter_address_threshold,
            reorg_threshold_ready_tolerance: settings.reorg_threshold_ready_tolerance,
        }
    }
}

#[napi]
impl Indexer {
    /// Builds every chain from where it starts and starts fetching and
    /// processing. A chain fetches from the sources config.yaml names, or
    /// from a test's `scriptedSources` for it, in their place. Everything the
    /// loops ask goes to `dispatch`.
    #[napi]
    pub fn start(
        &self,
        env: Env,
        source_timing: Option<SourceTiming>,
        registrations: &CompiledRegistrations,
        chains: Vec<StartChain>,
        scripted_sources: Vec<&ScriptedSource>,
        logger: &Logger,
        clock: &ClockHandle,
        dispatch: Function<HostRequest, ()>,
    ) -> napi::Result<()> {
        let indexing = self.indexing()?;
        if indexing.engine.get().is_some() {
            return Err(napi::Error::from_reason("The indexer has already started."));
        }
        let ConfigChains {
            config: startup,
            progress,
            ..
        } = &indexing.chains;
        let config = StartConfig::of(&indexing.chains, &chains);
        let source_timing = timing(source_timing);
        let clock = clock.clock();
        let js_thread = JsThread::of(env)?;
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
        let max_addresses_per_request = config.max_addr_in_partition;
        let mut scripted_sources_by_chain = scripted_sources_by_chain(&scripted_sources);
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
            let no_rows = ChainStartingRows::default();
            let chain_rows = rows.by_chain.get(&chain.chain_id).unwrap_or(&no_rows);
            let sources = match scripted_sources_by_chain.remove(&chain.chain_id) {
                Some(sources) => ChainSources::Scripted {
                    sources,
                    names: registrations.registration_names(chain.chain_id),
                },
                None => ChainSources::Config(
                    startup.chain_sources(chain.chain_id, max_addresses_per_request),
                ),
            };
            let handlers = registrations.chain_handlers(chain.chain_id)?;
            built.push(build_chain(
                chain,
                handlers,
                chain_progress,
                sources,
                chain_rows,
                &startup.startup,
                &startup.host.contracts,
                &config,
                is_in_reorg_threshold,
                source_timing,
                logger,
                &clock,
            )?);
        }
        // A display holds the process open, as it is the operator's to stop.
        let keep_process_alive = config.keep_process_alive || self.draws_progress();
        // Dropped only once every chain is built: a start that fails leaves
        // `contractAddresses` answering from them.
        *rows = StartingRows::default();
        drop(rows);
        let run_clock = clock.clone();
        let stores = match (&self.storage, &self.memory) {
            (Some(storage), _) => Stores::Database(storage.inner.clone()),
            (None, Some(memory)) => Stores::Memory(memory.clone()),
            (None, None) => {
                return Err(napi::Error::from_reason(
                    "Internal error: the indexer has neither storage nor an in-memory store.",
                ));
            }
        };
        let sequence = match stores.schema().sequence {
            StoredSequence::PerChain => Sequence::PerChain,
            StoredSequence::SharedAcrossChains => Sequence::SharedAcrossChains,
        };
        let committed = progress
            .iter()
            .map(|chain| {
                Ok((
                    chain_id_from_js(chain.id)?,
                    checkpoint_id_from_js(&chain.checkpoint_id)?,
                ))
            })
            .collect::<napi::Result<_>>()?;
        let host_config = &startup.host;
        let engine = Engine::new(EngineParts {
            chains: built,
            config: ProcessingSettings {
                batch_size: config.batch_size,
                should_rollback_on_reorg: config.should_rollback_on_reorg,
                keep_process_alive,
                exit_after_first_event_block: config.exit_after_first_event_block,
                target_buffer_size: config.target_buffer_size,
                // JavaScript is handed none of a store that is memory: every row
                // is at hand there, and running ahead gains nothing.
                items_ahead: match &stores {
                    Stores::Database(_) => config.batch_size.saturating_mul(BATCHES_AHEAD),
                    Stores::Memory(_) => 1,
                },
            },
            hold_realtime: config.hold_realtime,
            logger: logger.bind(Vec::new()),
            clock: clock.clone(),
            js_thread,
            host,
            commit: CommitSettings {
                stores,
                staging: self.staging.clone(),
                history_policy: HistoryPolicy {
                    save_full_history: host_config.should_save_full_history,
                    sequence,
                },
                in_memory_objects_target: host_config.in_memory_objects_target as usize,
                chain_meta_interval_ms: u64::from(
                    host_config.throttle.chain_metadata_interval_millis,
                ),
                prune_interval_ms: f64::from(host_config.throttle.prune_stale_data_interval_millis),
                storage_hook: self.storage_hook.lock().clone(),
            },
            checkpoint_ids: CheckpointIds::new(sequence, committed),
        })
        .map_err(to_napi)?;
        if indexing.engine.set(engine.clone()).is_err() {
            return Err(napi::Error::from_reason("The indexer has already started."));
        }
        self.readings.start_indexing(Indexing {
            engine: engine.clone(),
            start_time: wall_clock_ms(),
            start_clock_ms: run_clock.now_ms(),
            clock: run_clock,
            rollback_enabled: config.should_rollback_on_reorg,
            max_batch_size: config.batch_size,
            target_buffer_size: config.target_buffer_size,
        });
        engine.start();
        // Once the run's readings have started: the display draws its first
        // frame from them at once.
        self.draw_progress(env);
        run_woken(env)
    }

    /// The address store of a chain the indexer runs, shared with its fetch
    /// loop and sources.
    pub(crate) fn address_store(&self, chain_id: i64) -> napi::Result<AddressStore> {
        self.engine()?
            .chains
            .iter()
            .find(|chain| u64_to_js(chain.config.chain_id) == chain_id)
            .map(|chain| chain.address_store.clone())
            .ok_or_else(|| {
                napi::Error::from_reason(format!("The indexer runs no chain {chain_id}."))
            })
    }

    /// Hands the run the rows its memory store holds already, staged as a
    /// change set: the test indexer's entities from before it started. Before
    /// the first batch runs.
    #[napi]
    pub fn seed_entities(
        &self,
        entity: u32,
        chain_id: Option<i64>,
        handle: u32,
    ) -> napi::Result<()> {
        let staged = self.staging.take(handle)?;
        let chain_id = chain_id.map(chain_id_from_js).transpose()?;
        self.engine()?
            .seed_entities(entity, chain_id, &staged)
            .map_err(to_napi)
    }

    /// The row by id where memory knows it: undefined where only storage can
    /// say, null where there is none, its values in field order otherwise. Kept
    /// until the front got to the event at `wanted_until`.
    #[napi(ts_return_type = "undefined | null | unknown[]")]
    pub fn find_row(
        &self,
        entity: u32,
        chain_id: Option<i64>,
        id: String,
        wanted_until: i64,
    ) -> napi::Result<JsTape> {
        let chain_id = chain_id.map(chain_id_from_js).transpose()?;
        self.engine()?
            .find_row(entity, chain_id, &id, wanted_until.cast_unsigned())
            .map_err(to_napi)
    }

    /// Reads the rows a batch's handlers missed, answered from the rows
    /// earlier batches left and storage, and hands them back as the
    /// `RowsAnswer` request numbered `read`. Several can be in flight at once. The read
    /// starts on a turn of its own, not inside the handlers' step.
    #[napi]
    pub fn read_rows(&self, read: u32, reads: Vec<RowsToRead>) -> napi::Result<()> {
        self.engine()?.start_read(read, reads);
        Ok(())
    }

    /// Hands over what a slice of runs ahead of the front wants in memory, where
    /// `findRow` finds it once a `RowsBrought` request names its read. The front is
    /// at the event at `front`. With `is_idle` there is nothing to run until some row
    /// is there. `RoomAhead` tells when memory has no room for more, and when it has
    /// again.
    #[napi]
    pub fn look_ahead(
        &self,
        front: i64,
        is_idle: bool,
        wanted: Vec<WantedRows>,
    ) -> napi::Result<()> {
        self.engine()?
            .look_ahead(front.cast_unsigned(), is_idle, wanted);
        Ok(())
    }

    /// Answers the request `request` names. An error JavaScript ran into
    /// goes to its own error exit instead, which stops the runtime. The last batch or
    /// rollback that changed rows, with what the answer led to: `NewestRows` of it are
    /// the newest until the next answer.
    #[napi]
    pub fn answer(&self, request: u32, answer: HostAnswer, env: Env) -> napi::Result<f64> {
        let engine = self.engine()?;
        engine.host.answer(request, answer);
        run_woken(env)?;
        Ok(engine.last_batch())
    }

    /// Stops every loop for good, dropping what waits for an answer. Does
    /// nothing before the start.
    #[napi]
    pub fn stop(&self) {
        if let Some(engine) = self.engine_if_started() {
            engine.stop();
        }
    }

    /// Nothing to write for an indexer that never started.
    pub(crate) fn flush_chain_meta(&self, env: Env) -> napi::Result<()> {
        let Some(engine) = self.engine_if_started() else {
            return Ok(());
        };
        engine.flush_chain_meta();
        run_woken(env)
    }

    /// The supervisor's go-ahead: every chain of the run reached the head.
    pub(crate) fn release_realtime(&self, env: Env) -> napi::Result<()> {
        self.engine()?.release_realtime();
        run_woken(env)
    }

    /// Before the start, whether every chain had reached its head or end
    /// block when it was stored.
    #[napi]
    pub fn is_realtime(&self) -> bool {
        match self.engine_if_started() {
            Some(engine) => engine.is_realtime(),
            None => self.config_chains().is_ok_and(|chains| {
                !chains.progress.is_empty()
                    && chains.progress.iter().all(|chain| chain.ready_at.is_some())
            }),
        }
    }

    #[napi]
    pub fn is_resolving_reorg(&self) -> napi::Result<bool> {
        Ok(self.engine()?.is_resolving_reorg())
    }

    /// What the loops are doing now, for a caller waiting on them to settle.
    #[napi]
    pub fn activity(&self) -> napi::Result<RuntimeActivity> {
        Ok(self.engine()?.activity())
    }

    /// What a split run's worker reports to its supervisor: its snapshot
    /// with JavaScript's counters and runtime, `host`, as an opaque string.
    pub(crate) fn metrics_snapshot(&self, host: HostReport) -> napi::Result<String> {
        self.readings
            .worker_report(host)
            .map_err(napi::Error::from_reason)
    }
}

impl Indexer {
    fn engine(&self) -> napi::Result<&Arc<Engine>> {
        self.indexing()?
            .engine
            .get()
            .ok_or_else(|| napi::Error::from_reason("The indexer has not started yet."))
    }

    /// None before the indexer starts, and for one that runs no chain.
    fn engine_if_started(&self) -> Option<&Arc<Engine>> {
        match &self.chains {
            IndexerChains::Indexing(indexing) => indexing.engine.get(),
            IndexerChains::None | IndexerChains::Supervising(_) => None,
        }
    }
}

/// Where a chain fetches from.
enum ChainSources {
    /// The sources config.yaml names, if it names any.
    Config(Option<ChainSourcesConfig>),
    /// A test's, in their place.
    Scripted {
        sources: Vec<ScriptedSource>,
        names: RegistrationNames,
    },
}

/// A chain's address store, buffer, sources and fetch state, from where it
/// starts.
fn build_chain(
    chain: StartChain,
    ChainInputs {
        handlers,
        events: on_event_registrations,
        blocks: on_block_registrations,
        transactions: on_transaction_registrations,
    }: ChainInputs,
    progress: &ChainProgress,
    sources: ChainSources,
    rows: &ChainStartingRows,
    startup: &StartupConfig,
    // What config.yaml declares of each contract: `simulate` items are read
    // against it.
    declared_contracts: &[HostContract],
    config: &StartConfig,
    is_in_reorg_threshold: bool,
    source_timing: Timing,
    logger: &Logger,
    clock: &Arc<dyn Clock>,
) -> napi::Result<(Chain, ChainState)> {
    let StartChain {
        chain_id: _,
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
    let mut chain_sources: Vec<Arc<dyn DataSource>> = Vec::new();
    let mut simulate_delivery = None;
    let mut end_block = progress.end_block;
    if let Some((items_json, registrations)) = simulate {
        let source = SimulateSource::new(
            &simulate_chain(
                startup,
                declared_contracts,
                chain_config,
                progress,
                items_json,
                registrations,
            ),
            &chain_buffer,
        )
        .map_err(napi::Error::from_reason)?;
        if end_block.is_none() {
            end_block = Some(simulate_end_block(chain_config, source.end_block())?);
        }
        simulate_delivery = Some(source.delivery());
        chain_sources = vec![Arc::new(source) as Arc<dyn DataSource>];
    } else {
        match sources {
            ChainSources::Config(Some(sources)) => chain_sources.extend(
                make_chain_sources(sources, &chain_buffer, &chain_logger, clock)
                    .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?
                    .into_iter()
                    .map(|source| Arc::new(source) as Arc<dyn DataSource>),
            ),
            ChainSources::Config(None) => {}
            ChainSources::Scripted { sources, names } => {
                for source in sources {
                    source
                        .bind(ScriptedChain {
                            shared: chain_buffer.shared(),
                            address_store: address_store.clone(),
                            names: names.clone(),
                        })
                        .map_err(napi::Error::from_reason)?;
                    chain_sources.push(source.data_source());
                }
            }
        }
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
        end_block,
        on_event_registrations,
        max_addr_in_partition: config.max_addr_in_partition.into(),
        known_height: progress.source_block_number,
        stored_progress_block_number: progress.progress_block_number,
        on_block_registrations,
        on_transaction_registrations,
        block_lag: chain_config.block_lag,
        block_throttle: chain_config.block_throttle,
        first_event_block: progress.first_event_block_number,
        client_filter_address_threshold: config.client_filter_address_threshold.into(),
        should_rollback_on_reorg: config.should_rollback_on_reorg,
        // The resumed depth, not the config one: the pre-threshold lag must
        // match the window reorg detection compares.
        max_reorg_depth: progress.max_reorg_depth,
        has_contract_register,
        contract_start_blocks: contract_start_blocks(chain_config),
        reorg_threshold_ready_tolerance: config.reorg_threshold_ready_tolerance.into(),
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
    let chain = Chain {
        config: fetch_config,
        logger: chain_logger,
        chain_buffer,
        address_store,
        source_manager,
        simulate_delivery,
    };
    let chain_state = ChainState::new(
        fetch_state,
        facts,
        ChainStart {
            // A block's time never changes, so the stored one stays true for
            // the block progress is at.
            committed_progress_block_time: progress.progress_block_time,
            num_events_processed: progress.num_events_processed,
            ready_at: progress.ready_at,
            safe_checkpoint_tracking,
        },
    );
    Ok((chain, chain_state))
}

/// Where a run the test gave no endBlock ends: the highest block its
/// `simulate` items reach, which config.yaml's endBlock bounds.
fn simulate_end_block(chain_config: &ConfigChain, highest_block: u64) -> napi::Result<i64> {
    let highest_block = i64::try_from(highest_block).map_err(|_| {
        napi::Error::from_reason(format!(
            "The simulate items of chain {} reach block {highest_block}, past the highest block an indexer can run to.",
            chain_config.id
        ))
    })?;
    match chain_config.end_block {
        Some(config_end_block) if highest_block > config_end_block => {
            Err(napi::Error::from_reason(format!(
                "Invalid block range for chain {}: the simulate items reach block {highest_block}, past config.endBlock ({config_end_block}). Give every item a block at most {config_end_block}.",
                chain_config.id
            )))
        }
        Some(_) | None => Ok(highest_block),
    }
}

/// What a chain's `simulate` items are read against.
fn simulate_chain(
    startup: &StartupConfig,
    declared_contracts: &[HostContract],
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
            .and_then(|end_block| u64::try_from(end_block).ok()),
        chain_count: startup.chains.len(),
        contracts: declared_contracts
            .iter()
            .map(|contract| DeclaredContract {
                name: contract.name.clone(),
                first_address: chain_config
                    .contracts
                    .iter()
                    .find(|on_chain| on_chain.name.eq_ignore_ascii_case(&contract.name))
                    .and_then(|on_chain| on_chain.addresses.first().cloned()),
                events: contract
                    .events
                    .iter()
                    .map(|event| DeclaredEvent {
                        name: event.name.clone(),
                        account_slots: event
                            .svm
                            .iter()
                            .flat_map(|svm| &svm.accounts)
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
