//! The indexer, JavaScript's one handle on Rust: `Indexer.make` connects the
//! storage, makes it fit the config and resumes where each chain starts, and
//! `start` runs the fetch and processing loops from there. Every storage call
//! goes through it too (`storage`). JavaScript hosts the rest: handlers, the
//! in-memory entity store, the server and the display.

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
use napi::bindgen_prelude::PromiseRaw;
use napi::Env;
use napi_derive::napi;
use serde_json::json;

use crate::address_store::shown_address_string;
use crate::clock::ClockHandle;
use crate::fetching::source_manager_js::{timing, ChainSource, SourceTiming};
use crate::logger::{BoundLogger, Level, Logger};
use crate::processing::indexer::Indexer as Running;
use crate::sources::source::ChainSourcesConfig;
use crate::storage::effect_cache::CacheEvent;
use crate::storage::types::{Addresses, Frontier, ReorgCheckpoint, ResumedChain};
use crate::storage::{AddChain, Holding, Initialize, Resumed};
use latest_start_block::HeadRetry;
use resume_plan::{Stored, StoredChain};
use runtime::ChainProgress;
use startup::{Options, Started, StartupError, StartupStorage};
use storage::{
    stored_effect_cache, AddressesInput, StorageHandle, StorageOptions, StoredEffectCache,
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
pub struct MakeOptions {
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

#[napi]
pub struct Indexer {
    /// None when JavaScript keeps the entities in memory: the test indexer.
    storage: Option<StorageHandle>,
    /// None for an indexer made only for its storage, or after a migration.
    chains: Option<ConfigChains>,
    effect_caches: Vec<StoredEffectCache>,
    /// The rows the chains start from, until `start` takes them.
    starting_rows: Mutex<StartingRows>,
    running: OnceLock<Arc<Running>>,
}

/// The config's chains, from where each starts.
struct ConfigChains {
    config: config::StartupConfig,
    progress: Vec<ChainProgress>,
}

/// Every chain's stored addresses and the checkpoints its reorg detection
/// resumes from. Empty for a supervisor, which runs no chain.
#[derive(Default)]
struct StartingRows {
    addresses: Addresses,
    reorg_checkpoints: Vec<ReorgCheckpoint>,
}

#[napi]
impl Indexer {
    /// The indexer of the chains `configJson` declares, kept in the stores
    /// `storage` names: connects them, makes them fit the config, and resumes
    /// where each chain starts. What reads the head of a chain whose
    /// `start_block` is `latest`: the config of its Rust sources, and the
    /// sources JavaScript made, with `latestStartBlockSourceChainIds` naming
    /// each one's chain. Logs through `logger`, with `boundFieldsJson` as the
    /// JavaScript logger binds them.
    #[napi(ts_return_type = "Promise<Indexer>")]
    #[allow(clippy::too_many_arguments)]
    pub fn make<'env>(
        env: &'env Env,
        storage: StorageOptions,
        config_json: String,
        options: MakeOptions,
        latest_start_block_sources_configs: Vec<ChainSourcesConfig>,
        latest_start_block_sources: Vec<&ChainSource>,
        latest_start_block_source_chain_ids: Vec<i64>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        clock: &ClockHandle,
    ) -> napi::Result<PromiseRaw<'env, Indexer>> {
        let logger = logger.bind(bound_fields_json);
        let config = config::StartupConfig::from_public_json(&config_json)
            .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?;
        let storage = StorageHandle::connect(storage, Some(&config_json), logger.clone())?;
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
        env.spawn_future(async move {
            let started =
                startup::start(&startup_storage, &heads, &config, &startup_options, &logger).await;
            match started {
                Ok(started) => Ok(Indexer::started(config, storage, started)),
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

    /// The indexer of `configJson`'s entities kept in the stores `storage`
    /// names, made only for its storage: it runs no chain. Without
    /// `configJson` it keeps no entities.
    #[napi(factory)]
    pub fn open(
        storage: StorageOptions,
        config_json: Option<String>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> napi::Result<Indexer> {
        let storage = StorageHandle::connect(
            storage,
            config_json.as_deref(),
            logger.bind(bound_fields_json),
        )?;
        Ok(Indexer::new(Some(storage), None))
    }

    /// The test indexer's: its entities stay in JavaScript's memory, and its
    /// chains start where the run's block range puts them, from `addresses`.
    #[napi(factory)]
    pub fn in_memory(
        config_json: String,
        chains: Vec<ChainProgress>,
        addresses: AddressesInput,
    ) -> napi::Result<Indexer> {
        let config = config::StartupConfig::from_public_json(&config_json)
            .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?;
        let mut indexer = Indexer::new(
            None,
            Some(ConfigChains {
                config,
                progress: chains,
            }),
        );
        indexer.starting_rows = Mutex::new(StartingRows {
            addresses: storage::addresses(addresses)?,
            reorg_checkpoints: vec![],
        });
        Ok(indexer)
    }

    /// Where each chain starts, or where it stood for a supervisor.
    #[napi]
    pub fn chains(&self) -> Vec<ChainProgress> {
        self.chains
            .as_ref()
            .map(|chains| chains.progress.clone())
            .unwrap_or_default()
    }

    /// The effect caches storage holds, as the indexer resumed them.
    #[napi]
    pub fn stored_effect_caches(&self) -> Vec<StoredEffectCache> {
        self.effect_caches.clone()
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
        let config = &self.config_chains()?.config;
        let should_checksum = !config.lowercase_addresses;
        if self.running.get().is_some() {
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
        let rows = self.starting_rows();
        let addresses = &rows.addresses;
        Ok((0..addresses.chain_ids.len())
            .filter(|&row| {
                addresses.chain_ids[row] == chain_id
                    && addresses.contract_ids[row] as usize == contract_id
            })
            .map(|row| {
                shown_address_string(config.ecosystem, should_checksum, &addresses.addresses[row])
            })
            .collect())
    }
}

impl Indexer {
    fn new(storage: Option<StorageHandle>, chains: Option<ConfigChains>) -> Indexer {
        Indexer {
            storage,
            chains,
            effect_caches: vec![],
            starting_rows: Mutex::default(),
            running: OnceLock::new(),
        }
    }

    /// The indexer a start leaves: what it resumed stays here for `start`.
    fn started(config: config::StartupConfig, storage: StorageHandle, started: Started) -> Indexer {
        let config_chains = |chains: Vec<ResumedChain>| {
            Some(ConfigChains {
                config,
                progress: chains.into_iter().map(ChainProgress::from).collect(),
            })
        };
        let mut indexer = Indexer::new(Some(storage), None);
        match started {
            Started::Migrated => {}
            Started::Supervising(chains) => {
                indexer.chains = config_chains(chains);
            }
            Started::Indexing(Resumed {
                chains,
                addresses,
                reorg_checkpoints,
                caches,
            }) => {
                indexer.chains = config_chains(chains);
                indexer.effect_caches = caches.into_iter().map(stored_effect_cache).collect();
                indexer.starting_rows = Mutex::new(StartingRows {
                    addresses,
                    reorg_checkpoints,
                });
            }
        }
        indexer
    }

    fn starting_rows(&self) -> std::sync::MutexGuard<'_, StartingRows> {
        self.starting_rows
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn config_chains(&self) -> napi::Result<&ConfigChains> {
        self.chains.as_ref().ok_or_else(|| {
            napi::Error::from_reason("The indexer was made only for its storage: it runs no chain.")
        })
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
        let config = config::StartupConfig::from_public_json(
            &json!({
                "name": "indexer",
                "storage": {"postgres": true, "clickhouse": false},
                "evm": {
                    "addressFormat": "lowercase",
                    "contracts": {"Pool": {"abi": []}, "Token": {"abi": []}},
                    "chains": [{"name": "1", "id": 1, "startBlock": 0}]
                }
            })
            .to_string(),
        )
        .unwrap();
        let key = |byte: u8| vec![byte; 20];
        let indexer = Indexer::new(
            None,
            Some(ConfigChains {
                config,
                progress: vec![],
            }),
        );
        // Pool is contract 0 and Token contract 1: ids follow the names' order.
        *indexer.starting_rows() = StartingRows {
            addresses: Addresses {
                chain_ids: vec![1, 1, 10, 1],
                addresses: vec![key(1), key(2), key(3), key(4)],
                contract_ids: vec![1, 0, 1, 1],
                registration_blocks: vec![-1, 5, 6, 7],
            },
            reorg_checkpoints: vec![],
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
