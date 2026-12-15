//! The indexer, JavaScript's one handle on Rust: `Indexer.make` connects the
//! storage, makes it fit the config and resumes where each chain starts, and
//! `start` runs the fetch and processing loops from there. Every storage call
//! goes through it too (`storage`), and it serves the run's metrics, health and
//! dev console over HTTP (`http`). JavaScript hosts the rest: handlers and the
//! in-memory entity store.

pub(crate) mod config;
mod config_diff;
mod http;
mod latest_start_block;
pub(crate) mod metrics;
pub(crate) mod readings;
mod resume_plan;
pub(crate) mod runtime;
mod startup;
pub(crate) mod storage;

use parking_lot::{Mutex, MutexGuard};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use anyhow::Result;
use napi::bindgen_prelude::PromiseRaw;
use napi::threadsafe_function::ThreadsafeFunction;
use napi::{Env, Status};
use napi_derive::napi;
use serde_json::json;

use crate::address_store::shown_address_string;
use crate::clock::ClockHandle;
use crate::fetching::fetch_state::SeedRows;
use crate::fetching::source_manager_js::{ChainSource, SourceTiming, sources_by_chain, timing};
use crate::indexer_env::{IndexerEnv, Terminal};
use crate::logger::{BoundLogger, Level, Logger};
use crate::processing::indexer::Indexer as Running;
use crate::storage::effect_cache::CacheEvent;
use crate::storage::types::{
    Addresses, Frontier, ReorgCheckpoint, ResumedChain, ResumedEffects, Sequence,
};
use crate::storage::{AddChain, Holding, Initialize, Resumed};
use latest_start_block::HeadRetry;
use metrics::WorkerReport;
use readings::Readings;
use resume_plan::{Stored, StoredChain};
use runtime::ChainProgress;
use startup::{Options, Purpose, Started, StartupError, StartupStorage};
use storage::{
    AddressesInput, ResumedEffectsOutput, StorageHandle, StorageOptions, StoredEffectCache,
    resumed_effects_output, stored_effect_cache,
};

#[napi(object)]
pub struct MakeOptions {
    pub purpose: Purpose,
    /// Wipes the storage first: `envio start -r`.
    pub reset: bool,
    /// Names `envio dev` rather than `envio start` in what a refusal prints.
    pub is_development_mode: bool,
    /// How long a `latest` start block waits on a chain that won't answer.
    /// Defaults to `UntilItAnswers`, or `Once` for a migration.
    pub head_retry: Option<HeadRetry>,
    /// Where the effect cache is uploaded from when storage is built.
    pub cache_dir: String,
    pub source_timing: Option<SourceTiming>,
    /// Serves metrics, health and the dev console over HTTP once the indexer
    /// is set up.
    pub serve: Option<ServeOptions>,
}

#[napi(object)]
pub struct ServeOptions {
    /// Overrides the port the environment names. 0 binds any free port, which
    /// `httpPort` then reads.
    pub port: Option<u32>,
    /// Holds the process open while it serves, as a listening Node server
    /// does: off for a test's indexer.
    pub keep_process_alive: bool,
}

#[napi]
pub struct Indexer {
    /// None when JavaScript keeps the entities in memory: the test indexer.
    storage: Option<StorageHandle>,
    chains: IndexerChains,
    /// What the server and the display read the run from.
    readings: Arc<Readings>,
    /// None for an indexer that doesn't serve. Stops serving when dropped.
    server: Option<Server>,
}

/// The HTTP server of a serving indexer.
struct Server {
    port: u16,
    /// Dropped to stop serving.
    _stop: tokio::sync::oneshot::Sender<()>,
    /// Holds the Node process open while set.
    _keep_process_alive: Option<ThreadsafeFunction<(), (), (), Status, false, false>>,
}

/// A server that has everything it serves but its port, which it binds once
/// the indexer is set up: health answers for an indexer that is ready.
struct UnboundServer {
    port: u16,
    routes: Arc<http::Routes>,
    logger: BoundLogger,
    keep_process_alive: Option<ThreadsafeFunction<(), (), (), Status, false, false>>,
}

impl UnboundServer {
    /// Serves on the port `indexer_env` names, or `serve.port`. Made on the
    /// JavaScript thread, which holding the process open needs.
    fn new(
        env: Env,
        serve: ServeOptions,
        indexer_env: &IndexerEnv,
        is_development_mode: bool,
        readings: Arc<Readings>,
        dump_effect_cache: http::DumpEffectCache,
        logger: BoundLogger,
    ) -> napi::Result<UnboundServer> {
        let port = match serve.port {
            Some(port) => u16::try_from(port).map_err(|_| {
                napi::Error::from_reason(format!(
                    "Expected a port between 0 and 65535, received {port}"
                ))
            })?,
            None => indexer_env.server_port,
        };
        let keep_process_alive = if serve.keep_process_alive {
            Some(
                env.create_function_from_closure::<(), (), _>("indexerServer", |_| Ok(()))?
                    .build_threadsafe_function::<()>()
                    .callee_handled::<false>()
                    .weak::<false>()
                    .build()?,
            )
        } else {
            None
        };
        Ok(UnboundServer {
            port,
            routes: Arc::new(http::Routes {
                readings,
                is_development_mode,
                envio_app_url: indexer_env.envio_app_url.clone(),
                dump_effect_cache,
                dumping: Mutex::new(None),
            }),
            logger,
            keep_process_alive,
        })
    }

    /// Binds the port and serves from the napi runtime until dropped, or
    /// until the run stops: a process that exits takes its server with it,
    /// and `envio dev` keeps serving because its run doesn't stop.
    fn bind(self) -> napi::Result<Server> {
        let listener = http::bind(self.port).map_err(napi::Error::from_reason)?;
        let port = listener
            .local_addr()
            .map_err(|error| napi::Error::from_reason(error.to_string()))?
            .port();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let run_stopped = self.routes.readings.run_stopped();
        let (routes, logger) = (self.routes, self.logger);
        napi::bindgen_prelude::within_runtime_if_available(|| {
            tokio::spawn(async move {
                let stopped = async {
                    tokio::select! {
                        _ = stopped => {}
                        () = run_stopped => {}
                    }
                };
                if let Err(error) = http::serve(listener, routes, stopped).await {
                    logger.log(
                        Level::ERROR,
                        "The indexer server stopped serving.",
                        &json!({ "err": error.to_string() }),
                    );
                }
            })
        });
        Ok(Server {
            port,
            _stop: stop,
            _keep_process_alive: self.keep_process_alive,
        })
    }
}

/// Dumps the effect cache through the indexer's own storage.
fn dump_on(
    storage: Arc<crate::storage::Storage>,
    logger: BoundLogger,
    cache_dir: PathBuf,
) -> http::DumpEffectCache {
    Arc::new(move || {
        let storage = storage.clone();
        let logger = logger.clone();
        let cache_dir = cache_dir.clone();
        Box::pin(async move {
            let report = |event: CacheEvent| event.log(&logger, &cache_dir);
            storage.dump_effect_cache(&cache_dir, &report).await;
            Ok(())
        })
    })
}

/// Dumps the effect cache through a storage of its own, closed once done.
fn dump_on_own_connection(
    options: StorageOptions,
    schema: Arc<crate::storage::schema::Schema>,
    logger: BoundLogger,
    cache_dir: PathBuf,
) -> http::DumpEffectCache {
    Arc::new(move || {
        let connected = StorageHandle::connect(options.clone(), schema.clone(), logger.clone());
        let logger = logger.clone();
        let cache_dir = cache_dir.clone();
        Box::pin(async move {
            let storage = match connected {
                Ok(storage) => storage,
                Err(error) => {
                    logger.log(
                        Level::ERROR,
                        "Failed to sync the effect cache",
                        &json!({ "err": error.reason }),
                    );
                    return Err(error.reason.clone());
                }
            };
            let report = |event: CacheEvent| event.log(&storage.logger, &cache_dir);
            storage.inner.dump_effect_cache(&cache_dir, &report).await;
            storage.inner.close();
            Ok(())
        })
    })
}

/// What the indexer does with the config's chains.
enum IndexerChains {
    /// Nothing: it was made only for its storage, or for a migration.
    None,
    /// A split run's supervisor knows where each chain stood. Its workers run
    /// them.
    Supervising(ConfigChains),
    Indexing(Box<IndexingChains>),
}

/// The config's chains, from where each starts.
struct ConfigChains {
    config: Arc<config::IndexerConfig>,
    progress: Vec<ChainProgress>,
}

/// Chains the indexer runs: from their starting rows until `start`, then in
/// the loops. The loops sit in a `OnceLock` rather than one stage behind a
/// lock, because every runtime call reads them.
struct IndexingChains {
    chains: ConfigChains,
    effect_caches: Vec<StoredEffectCache>,
    /// The registered effects and what their deliveries start from, as the
    /// start read them.
    effects: ResumedEffects,
    /// Emptied by the start once every chain is built.
    starting_rows: Mutex<StartingRows>,
    running: OnceLock<Arc<Running>>,
}

/// Each chain's stored rows, by chain id.
#[derive(Default)]
struct StartingRows {
    by_chain: HashMap<i64, ChainStartingRows>,
}

/// A chain's stored addresses, flat as its address store is seeded, and the
/// checkpoints its reorg detection resumes from.
#[derive(Default)]
struct ChainStartingRows {
    address_bytes: Vec<u8>,
    address_lengths: Vec<u32>,
    contract_ids: Vec<u32>,
    registration_blocks: Vec<i64>,
    reorg_checkpoints: Vec<ReorgCheckpoint>,
}

impl StartingRows {
    fn new(addresses: Addresses, reorg_checkpoints: Vec<ReorgCheckpoint>) -> napi::Result<Self> {
        let mut by_chain: HashMap<i64, ChainStartingRows> = HashMap::new();
        let Addresses {
            chain_ids,
            addresses,
            contract_ids,
            registration_blocks,
        } = addresses;
        for (((chain_id, address), contract_id), registration_block) in chain_ids
            .into_iter()
            .zip(addresses)
            .zip(contract_ids)
            .zip(registration_blocks)
        {
            let rows = by_chain.entry(chain_id).or_default();
            rows.address_lengths.push(
                u32::try_from(address.len())
                    .map_err(|_| napi::Error::from_reason("A stored address is too long."))?,
            );
            rows.address_bytes.extend_from_slice(&address);
            rows.contract_ids.push(contract_id);
            rows.registration_blocks.push(registration_block.into());
        }
        for checkpoint in reorg_checkpoints {
            by_chain
                .entry(checkpoint.chain_id)
                .or_default()
                .reorg_checkpoints
                .push(checkpoint);
        }
        Ok(StartingRows { by_chain })
    }
}

impl ChainStartingRows {
    fn seed_rows(&self) -> SeedRows<'_> {
        SeedRows {
            addresses: &self.address_bytes,
            lengths: &self.address_lengths,
            contract_ids: &self.contract_ids,
            registration_blocks: &self.registration_blocks,
        }
    }

    /// Each row's contract id and address key.
    fn addresses(&self) -> impl Iterator<Item = (u32, &[u8])> {
        let mut offset = 0;
        self.address_lengths
            .iter()
            .zip(&self.contract_ids)
            .map(move |(&length, &contract_id)| {
                let start = offset;
                offset += length as usize;
                (contract_id, &self.address_bytes[start..offset])
            })
    }
}

#[napi]
impl Indexer {
    /// The indexer of the chains `config` declares, kept in the stores
    /// `storage` names: connects them, makes them fit the config, and resumes
    /// where each chain starts. What reads the head of a chain whose
    /// `start_block` is `latest`: the sources config.yaml names, or for a
    /// chain `hostSourcedChainIds` names, the sources JavaScript made, with
    /// `latestStartBlockSourceChainIds` naming each one's chain. Logs through
    /// `logger`, with `boundFieldsJson` as the JavaScript logger binds them.
    #[napi(ts_return_type = "Promise<Indexer>")]
    pub fn make<'env>(
        env: &'env Env,
        storage: StorageOptions,
        config: &config::ProjectConfig,
        options: MakeOptions,
        host_sourced_chain_ids: Vec<i64>,
        latest_start_block_sources: Vec<&ChainSource>,
        latest_start_block_source_chain_ids: Vec<i64>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        clock: &ClockHandle,
    ) -> napi::Result<PromiseRaw<'env, Indexer>> {
        let logger = logger.bind(bound_fields_json);
        let config = config.inner.clone();
        let purpose = options.purpose;
        let readings = Readings::new();
        // The supervisor hands its connections to the workers, so a dump
        // opens one of its own: only `envio dev` asks for one, and the
        // alternative is pausing the indexing to free one.
        let dump_storage = options
            .serve
            .as_ref()
            .filter(|_| purpose == Purpose::Supervise)
            .map(|_| StorageOptions {
                postgres: storage::PostgresOptions {
                    max_connections: 1,
                    ..storage.postgres.clone()
                },
                clickhouse: storage.clickhouse.clone(),
            });
        let storage = StorageHandle::connect(storage, config.schema.clone(), logger.clone())?;
        let (server, target_buffer_size) = match options.serve {
            Some(serve) => {
                use std::io::IsTerminal;
                let indexer_env = IndexerEnv::read(
                    &crate::env::var,
                    Terminal {
                        stdout_is_tty: std::io::stdout().is_terminal(),
                    },
                )
                .map_err(napi::Error::from_reason)?;
                let dump_effect_cache = match dump_storage {
                    Some(dump_storage) => dump_on_own_connection(
                        dump_storage,
                        config.schema.clone(),
                        logger.clone(),
                        PathBuf::from(&options.cache_dir),
                    ),
                    None => dump_on(
                        storage.inner.clone(),
                        storage.logger.clone(),
                        PathBuf::from(&options.cache_dir),
                    ),
                };
                let server = UnboundServer::new(
                    *env,
                    serve,
                    &indexer_env,
                    options.is_development_mode,
                    readings.clone(),
                    dump_effect_cache,
                    logger.clone(),
                )?;
                (
                    Some(server),
                    f64::from(indexer_env.indexing_max_buffer_size),
                )
            }
            None => (None, 0.),
        };
        let host_sources_by_chain = sources_by_chain(
            &latest_start_block_sources,
            latest_start_block_source_chain_ids,
        );
        let startup = &config.startup;
        let heads = latest_start_block::SourceHeads {
            // Only the height is read, never an address-filtered range.
            sources_configs_by_chain: startup
                .chains
                .iter()
                .filter(|chain| !host_sourced_chain_ids.contains(&chain.id))
                .filter_map(|chain| config.chain_sources(chain.id, 1))
                .map(|sources| (sources.chain_id, sources))
                .collect(),
            host_sources_by_chain,
            ecosystem: startup.ecosystem,
            should_checksum: !startup.lowercase_addresses,
            retry: options.head_retry.unwrap_or(match purpose {
                Purpose::Migrate => HeadRetry::Once,
                Purpose::Index | Purpose::Supervise => HeadRetry::UntilItAnswers,
            }),
            logger: logger.clone(),
            timing: timing(options.source_timing),
            clock: clock.clock(),
        };
        let run_clock = clock.clock();
        let service = storage.inner.clone();
        let startup_options = Options {
            purpose,
            reset: options.reset,
            is_development_mode: options.is_development_mode,
            is_per_chain: service.schema.sequence == Sequence::PerChain,
        };
        let startup_storage = ServiceStartup {
            storage: service,
            cache_dir: PathBuf::from(options.cache_dir),
            logger: storage.logger.clone(),
        };
        env.spawn_future(async move {
            let started = startup::start(
                &startup_storage,
                &heads,
                &config.startup,
                &startup_options,
                &logger,
            )
            .await;
            match started {
                Ok(started) => {
                    let server = server.map(UnboundServer::bind).transpose()?;
                    let indexer = Indexer::started(config, storage, started, readings, server)?;
                    if let IndexerChains::Supervising(chains) = &indexer.chains {
                        indexer.readings.start_supervising(
                            &chains.config.startup,
                            &chains.progress,
                            run_clock,
                            target_buffer_size,
                        );
                    }
                    Ok(indexer)
                }
                Err(StartupError::Refused(message)) => Err(napi::Error::from_reason(message)),
                Err(StartupError::Failed(error)) => {
                    let message = format!("{error:#}");
                    logger.log(
                        Level::ERROR,
                        "Failed to initialize the indexer storage.",
                        &json!({ "err": message }),
                    );
                    Err(napi::Error::from_reason(message))
                }
            }
        })
    }

    /// The indexer of `config`'s entities kept in the stores `storage`
    /// names, made only for its storage: it runs no chain. Without `config` it
    /// keeps no entities.
    #[napi(factory)]
    pub fn open(
        storage: StorageOptions,
        config: Option<&config::ProjectConfig>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> napi::Result<Indexer> {
        let schema = match config {
            Some(config) => config.inner.schema.clone(),
            None => Arc::new(crate::storage::schema::Schema::empty(
                crate::config_parsing::system_config::ChainIdMode::Int32,
            )),
        };
        let storage = StorageHandle::connect(storage, schema, logger.bind(bound_fields_json))?;
        Ok(Indexer {
            storage: Some(storage),
            chains: IndexerChains::None,
            readings: Readings::new(),
            server: None,
        })
    }

    /// The test indexer's: its entities stay in JavaScript's memory, and its
    /// chains start where the run's block range puts them, from `addresses`.
    #[napi(factory)]
    pub fn in_memory(
        config: &config::ProjectConfig,
        chains: Vec<ChainProgress>,
        addresses: AddressesInput,
    ) -> napi::Result<Indexer> {
        let config = config.inner.clone();
        Ok(Indexer {
            storage: None,
            chains: IndexerChains::indexing(
                ConfigChains {
                    config,
                    progress: chains,
                },
                vec![],
                ResumedEffects::default(),
                StartingRows::new(storage::addresses(addresses)?, vec![])?,
            ),
            readings: Readings::new(),
            server: None,
        })
    }

    /// Where each chain starts, or where it stood for a supervisor.
    #[napi]
    pub fn chains(&self) -> Vec<ChainProgress> {
        self.config_chains()
            .map(|chains| chains.progress.clone())
            .unwrap_or_default()
    }

    /// The port the indexer serves on: None for one that doesn't serve.
    #[napi(getter)]
    pub fn http_port(&self) -> Option<u32> {
        self.server.as_ref().map(|server| u32::from(server.port))
    }

    /// Keeps a split run's worker's latest `metricsSnapshot`, which the
    /// supervisor's server and display then read. `workerId` labels the
    /// worker's runtime samples.
    #[napi]
    pub fn add_worker_snapshot(&self, worker_id: String, snapshot: String) -> napi::Result<()> {
        let report: WorkerReport = serde_json::from_str(&snapshot).map_err(|error| {
            napi::Error::from_reason(format!(
                "A worker sent an unreadable metrics snapshot: {error}"
            ))
        })?;
        self.readings
            .add_worker_report(worker_id, report)
            .map_err(napi::Error::from_reason)
    }

    /// The effect caches storage holds, as the indexer resumed them.
    #[napi]
    pub fn stored_effect_caches(&self) -> Vec<StoredEffectCache> {
        match &self.chains {
            IndexerChains::Indexing(indexing) => indexing.effect_caches.clone(),
            IndexerChains::None | IndexerChains::Supervising(_) => vec![],
        }
    }

    /// Every effect any run registered, the deliveries the chains still have
    /// to send per effect and chain, and the pending ones called from
    /// onRollback, as the indexer resumed them.
    #[napi]
    pub fn resumed_effects(&self) -> ResumedEffectsOutput {
        match &self.chains {
            IndexerChains::Indexing(indexing) => resumed_effects_output(&indexing.effects),
            IndexerChains::None | IndexerChains::Supervising(_) => {
                resumed_effects_output(&ResumedEffects::default())
            }
        }
    }

    /// Every address of `contractName` on the chain, spelled the way the chain
    /// shows addresses: from the stored rows before the start, from the
    /// chain's address store after it.
    #[napi]
    pub fn contract_addresses(
        &self,
        chain_id: i64,
        contract_name: String,
    ) -> napi::Result<Vec<String>> {
        let indexing = self.indexing()?;
        let config = &indexing.chains.config.startup;
        let should_checksum = !config.lowercase_addresses;
        if indexing.running.get().is_some() {
            return Ok(self
                .address_store(chain_id)?
                .contract_addresses(contract_name, should_checksum));
        }
        let Some(contract_id) = config
            .contract_names
            .iter()
            .position(|name| *name == contract_name)
        else {
            return Ok(vec![]);
        };
        let rows = indexing.starting_rows();
        let Some(chain_rows) = rows.by_chain.get(&chain_id) else {
            return Ok(vec![]);
        };
        Ok(chain_rows
            .addresses()
            .filter(|&(row_contract_id, _)| row_contract_id as usize == contract_id)
            .map(|(_, key)| shown_address_string(config.ecosystem, should_checksum, key))
            .collect())
    }
}

impl IndexerChains {
    /// Chains the indexer runs, not started yet.
    fn indexing(
        chains: ConfigChains,
        effect_caches: Vec<StoredEffectCache>,
        effects: ResumedEffects,
        starting_rows: StartingRows,
    ) -> IndexerChains {
        IndexerChains::Indexing(Box::new(IndexingChains {
            chains,
            effect_caches,
            effects,
            starting_rows: Mutex::new(starting_rows),
            running: OnceLock::new(),
        }))
    }
}

impl IndexingChains {
    fn starting_rows(&self) -> MutexGuard<'_, StartingRows> {
        self.starting_rows.lock()
    }
}

impl Indexer {
    /// What the display reads the run from.
    pub(crate) fn readings(&self) -> Arc<Readings> {
        self.readings.clone()
    }

    /// The indexer a start leaves: what it resumed stays here for `start`.
    fn started(
        config: Arc<config::IndexerConfig>,
        storage: StorageHandle,
        started: Started,
        readings: Arc<Readings>,
        server: Option<Server>,
    ) -> napi::Result<Indexer> {
        let config_chains = |chains: Vec<ResumedChain>| ConfigChains {
            config,
            progress: chains.into_iter().map(ChainProgress::from).collect(),
        };
        let chains = match started {
            Started::Migrated => IndexerChains::None,
            Started::Supervising(chains) => IndexerChains::Supervising(config_chains(chains)),
            Started::Indexing(resumed) => {
                let Resumed {
                    chains,
                    addresses,
                    reorg_checkpoints,
                    caches,
                    effects,
                } = *resumed;
                IndexerChains::indexing(
                    config_chains(chains),
                    caches.into_iter().map(stored_effect_cache).collect(),
                    effects,
                    StartingRows::new(addresses, reorg_checkpoints)?,
                )
            }
        };
        Ok(Indexer {
            storage: Some(storage),
            chains,
            readings,
            server,
        })
    }

    /// The config's chains, whether the indexer runs them or supervises them.
    fn config_chains(&self) -> napi::Result<&ConfigChains> {
        match &self.chains {
            IndexerChains::Supervising(chains) => Ok(chains),
            IndexerChains::Indexing(indexing) => Ok(&indexing.chains),
            IndexerChains::None => Err(Self::runs_no_chain()),
        }
    }

    /// The chains the indexer runs.
    fn indexing(&self) -> napi::Result<&IndexingChains> {
        match &self.chains {
            IndexerChains::Indexing(indexing) => Ok(indexing),
            IndexerChains::Supervising(_) => Err(napi::Error::from_reason(
                "A split run's supervisor runs no chain: each worker runs its own.",
            )),
            IndexerChains::None => Err(Self::runs_no_chain()),
        }
    }

    fn runs_no_chain() -> napi::Error {
        napi::Error::from_reason("The indexer was made only for its storage: it runs no chain.")
    }

    fn storage(&self) -> napi::Result<&StorageHandle> {
        self.storage.as_ref().ok_or_else(|| {
            napi::Error::from_reason("The indexer keeps its entities in memory, with no storage.")
        })
    }
}

/// The storage a start reads and builds.
struct ServiceStartup {
    storage: Arc<crate::storage::Storage>,
    cache_dir: PathBuf,
    logger: BoundLogger,
}

impl StartupStorage for ServiceStartup {
    async fn holding(&self) -> Result<Holding> {
        self.storage.holding().await
    }

    async fn read_stored_config(&self) -> Result<Stored> {
        let stored = self.storage.read_stored_config().await?;
        // Both are written in one transaction. A missing mapping means an
        // older envio wrote this schema, so the record is unreadable rather
        // than decoded against ids nothing assigned.
        Ok(match (stored.envio_info, stored.contract_names) {
            (Some(envio_info), Some(contract_names)) => Stored {
                envio_info: Some(serde_json::from_str(&envio_info)?),
                chains: stored
                    .chains
                    .into_iter()
                    .map(|chain| StoredChain {
                        id: chain.id,
                        start_block: chain.start_block.into(),
                        end_block: chain.end_block.map(Into::into),
                        max_reorg_depth: chain.max_reorg_depth.into(),
                    })
                    .collect(),
                contract_names,
            },
            _ => Stored {
                envio_info: None,
                chains: vec![],
                contract_names: vec![],
            },
        })
    }

    async fn initialize(&self, input: Initialize) -> Result<()> {
        self.storage.initialize(input).await
    }

    async fn upload_effect_cache(&self) -> Result<()> {
        let report = |event: CacheEvent| event.log(&self.logger, &self.cache_dir);
        self.storage
            .upload_effect_cache(&self.cache_dir, &report)
            .await
    }

    async fn add_chain(&self, input: AddChain) -> Result<()> {
        self.storage.add_chain(input).await
    }

    async fn resume(&self, chain_ids: &[i64]) -> Result<Resumed> {
        self.storage.resume(chain_ids).await
    }

    async fn take_over_clickhouse(&self, committed: Frontier) -> Result<()> {
        self.storage.take_over_clickhouse(committed).await
    }

    async fn read_chain_progress(&self, chain_ids: &[i64]) -> Result<Vec<ResumedChain>> {
        self.storage.read_chain_progress(chain_ids).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn before_the_start_a_contract_shows_only_its_own_stored_addresses_on_the_chain() {
        let config = Arc::new(config::tests::config_of(
            r#"
name: indexer
address_format: lowercase
contracts:
  - name: Pool
    events:
      - event: Swap()
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Pool
      - name: Token
"#,
            "",
            config::CommandFields::default(),
        ));
        let key = |byte: u8| vec![byte; 20];
        // Pool is contract 0 and Token contract 1: ids follow the names' order.
        let indexer = Indexer {
            storage: None,
            chains: IndexerChains::indexing(
                ConfigChains {
                    config,
                    progress: vec![],
                },
                vec![],
                ResumedEffects::default(),
                StartingRows::new(
                    Addresses {
                        chain_ids: vec![1, 1, 10, 1],
                        addresses: vec![key(1), key(2), key(3), key(4)],
                        contract_ids: vec![1, 0, 1, 1],
                        registration_blocks: vec![-1, 5, 6, 7],
                    },
                    vec![],
                )
                .unwrap(),
            ),
            readings: Readings::new(),
            server: None,
        };
        assert_eq!(
            indexer.contract_addresses(1, "Token".to_string()).unwrap(),
            vec![
                "0x0101010101010101010101010101010101010101",
                "0x0404040404040404040404040404040404040404",
            ]
        );
    }
}
