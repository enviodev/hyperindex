//! The indexer, JavaScript's one handle on Rust: `Indexer.make` connects the
//! storage, `prepare` makes it fit the config and reads back where each chain
//! starts, and `start` runs the fetch and processing loops from there. Every
//! storage call goes through it too (`storage`). JavaScript hosts the rest:
//! handlers, the in-memory entity store, the server and the display.

pub(crate) mod config;
mod config_diff;
mod latest_start_block;
mod resume_plan;
// The addon registers these; a test build has no registration and would see
// every export as dead.
#[cfg_attr(test, allow(dead_code))]
pub(crate) mod runtime;
mod startup;
#[cfg_attr(test, allow(dead_code))]
pub(crate) mod storage;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use anyhow::Result;
use napi::bindgen_prelude::{Buffer, PromiseRaw};
use napi::Env;
use napi_derive::napi;
use serde_json::json;

use crate::clock::ClockHandle;
use crate::fetching::source_manager_js::{timing, ChainSource, SourceTiming};
use crate::logger::{BoundLogger, Level, Logger};
use crate::processing::indexer::Indexer as Running;
use crate::sources::source::ChainSourcesConfig;
use crate::storage::effect_cache::CacheEvent;
use crate::storage::types::{Frontier, ReorgCheckpoint, ResumedChain};
use crate::storage::{AddChain, Holding, Initialize, Resumed};
use latest_start_block::HeadRetry;
use resume_plan::{Stored, StoredChain};
use startup::{Options, Started, StartupError, StartupStorage};
use storage::{
    resumed_chain_output, stored_effect_cache, ResumedChainOutput, StorageHandle, StorageOptions,
    StoredEffectCache,
};

/// What the start is for.
#[napi(string_enum)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum IndexerPurpose {
    /// A process about to index the config's chains.
    Index,
    /// A split run's supervisor, which indexes none of them.
    Supervise,
    /// `envio local db-migrate up/setup`.
    Migrate,
}

#[napi(object)]
pub struct PrepareOptions {
    pub purpose: IndexerPurpose,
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
}

/// A chain's stored addresses, one buffer per address.
#[napi(object)]
pub struct ChainAddressRows {
    pub addresses: Vec<Buffer>,
    pub contract_ids: Vec<u32>,
    pub registration_blocks: Vec<i32>,
}

#[napi(object)]
pub struct IndexerChain {
    pub progress: ResumedChainOutput,
    /// Empty for a supervisor, which reads no addresses.
    pub address_rows: ChainAddressRows,
}

/// What the process starts from.
#[napi(object)]
pub struct IndexerState {
    pub chains: Vec<IndexerChain>,
    pub effect_caches: Vec<StoredEffectCache>,
}

#[napi]
pub struct Indexer {
    /// The public config the CLI writes.
    config_json: Option<String>,
    /// None when JavaScript keeps the entities in memory: the test indexer.
    storage: Option<StorageHandle>,
    /// What `prepare` resumed every chain's reorg detection from, until
    /// `start` takes it.
    resumed_reorg_checkpoints: Arc<Mutex<Vec<ReorgCheckpoint>>>,
    running: OnceLock<Arc<Running>>,
}

#[napi]
impl Indexer {
    /// The indexer of the entities `configJson` declares, or of none, kept in
    /// the stores `storage` names, or in JavaScript's memory without it. Logs
    /// what Postgres's indexes are doing and what ClickHouse retried through
    /// `logger`, with `boundFieldsJson` as the JavaScript logger binds them.
    #[napi(factory)]
    pub fn make(
        storage: Option<StorageOptions>,
        config_json: Option<String>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> napi::Result<Indexer> {
        let storage = storage
            .map(|options| {
                StorageHandle::connect(
                    options,
                    config_json.as_deref(),
                    logger.bind(bound_fields_json),
                )
            })
            .transpose()?;
        Ok(Indexer {
            config_json,
            storage,
            resumed_reorg_checkpoints: Arc::default(),
            running: OnceLock::new(),
        })
    }

    /// Makes the storage fit the config, then reads where each chain starts.
    /// What reads the head of a chain whose `start_block` is `latest`: the
    /// config of its Rust sources, and the sources JavaScript made, with
    /// `latestStartBlockSourceChainIds` naming each one's chain. Null after a
    /// migration, which starts nothing.
    #[napi(ts_return_type = "Promise<IndexerState | null>")]
    #[allow(clippy::too_many_arguments)]
    pub fn prepare<'env>(
        &self,
        env: &'env Env,
        options: PrepareOptions,
        latest_start_block_sources_configs: Vec<ChainSourcesConfig>,
        latest_start_block_sources: Vec<&ChainSource>,
        latest_start_block_source_chain_ids: Vec<i64>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        clock: &ClockHandle,
    ) -> napi::Result<PromiseRaw<'env, Option<IndexerState>>> {
        let config = self.config()?;
        let storage = self.storage()?;
        let logger = logger.bind(bound_fields_json);
        let purpose = match options.purpose {
            IndexerPurpose::Index => startup::Purpose::Index,
            IndexerPurpose::Supervise => startup::Purpose::Supervise,
            IndexerPurpose::Migrate => startup::Purpose::Migrate,
        };
        let mut host_sources_by_chain: HashMap<i64, Vec<_>> = HashMap::new();
        for (source, chain_id) in latest_start_block_sources
            .iter()
            .zip(latest_start_block_source_chain_ids)
        {
            host_sources_by_chain
                .entry(chain_id)
                .or_default()
                .push(source.source.clone());
        }
        let heads = latest_start_block::SourceHeads {
            sources_configs_by_chain: latest_start_block_sources_configs
                .into_iter()
                .map(|sources| (sources.chain_id, sources))
                .collect(),
            host_sources_by_chain,
            ecosystem: config.ecosystem,
            should_checksum: !config.lowercase_addresses,
            retry: options.head_retry.unwrap_or(match purpose {
                startup::Purpose::Migrate => HeadRetry::Once,
                startup::Purpose::Index | startup::Purpose::Supervise => HeadRetry::UntilItAnswers,
            }),
            logger: logger.clone(),
            timing: timing(options.source_timing),
            clock: clock.clock(),
        };
        let service = storage.inner.clone();
        let startup_options = Options {
            purpose,
            reset: options.reset,
            is_development_mode: options.is_development_mode,
            is_per_chain: service
                .schema
                .entities
                .iter()
                .all(|entity| entity.chain_id.is_some()),
        };
        let startup_storage = ServiceStartup {
            storage: service,
            cache_dir: PathBuf::from(options.cache_dir),
            logger: storage.logger.clone(),
        };
        let resumed_reorg_checkpoints = self.resumed_reorg_checkpoints.clone();
        env.spawn_future(async move {
            let started =
                startup::start(&startup_storage, &heads, &config, &startup_options, &logger).await;
            match started {
                Ok(started) => Ok(state_of(started, &resumed_reorg_checkpoints)),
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
}

impl Indexer {
    fn config(&self) -> napi::Result<config::StartupConfig> {
        let json = self
            .config_json
            .as_deref()
            .ok_or_else(|| napi::Error::from_reason("The indexer was made without a config."))?;
        config::StartupConfig::from_public_json(json)
            .map_err(|error| napi::Error::from_reason(format!("{error:#}")))
    }

    fn storage(&self) -> napi::Result<&StorageHandle> {
        self.storage.as_ref().ok_or_else(|| {
            napi::Error::from_reason("The indexer keeps its entities in memory, with no storage.")
        })
    }
}

/// What JavaScript starts from. The reorg checkpoints stay with the indexer,
/// in `resumed_reorg_checkpoints`, for `start`.
fn state_of(
    started: Started,
    resumed_reorg_checkpoints: &Mutex<Vec<ReorgCheckpoint>>,
) -> Option<IndexerState> {
    let (chains, resumed) = match started {
        Started::Migrated => return None,
        Started::Supervising(chains) => (chains, None),
        Started::Indexing(resumed) => {
            let Resumed {
                chains,
                addresses,
                reorg_checkpoints,
                caches,
            } = resumed;
            (chains, Some((addresses, reorg_checkpoints, caches)))
        }
    };
    let chain_ids: Vec<i64> = chains.iter().map(|chain| chain.id).collect();
    let mut rows_by_chain: HashMap<i64, ChainAddressRows> = chain_ids
        .iter()
        .map(|&id| {
            (
                id,
                ChainAddressRows {
                    addresses: vec![],
                    contract_ids: vec![],
                    registration_blocks: vec![],
                },
            )
        })
        .collect();
    let effect_caches = match resumed {
        None => vec![],
        Some((addresses, reorg_checkpoints, caches)) => {
            for row in 0..addresses.chain_ids.len() {
                if let Some(rows) = rows_by_chain.get_mut(&addresses.chain_ids[row]) {
                    rows.addresses.push(addresses.addresses[row].clone().into());
                    rows.contract_ids.push(addresses.contract_ids[row]);
                    rows.registration_blocks
                        .push(addresses.registration_blocks[row]);
                }
            }
            *resumed_reorg_checkpoints
                .lock()
                .unwrap_or_else(PoisonError::into_inner) = reorg_checkpoints;
            caches.into_iter().map(stored_effect_cache).collect()
        }
    };
    Some(IndexerState {
        chains: chains
            .into_iter()
            .map(|chain: ResumedChain| IndexerChain {
                address_rows: rows_by_chain
                    .remove(&chain.id)
                    .expect("every chain has its rows"),
                progress: resumed_chain_output(chain),
            })
            .collect(),
        effect_caches,
    })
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
