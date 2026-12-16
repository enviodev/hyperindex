//! The project's config as the runtime reads it, decoded once when a process
//! loads it: the chains storage keeps a row for, the contract ids its address
//! rows point at, the record it checks a restart against, each chain's
//! sources, the schema, and the `HostConfig` JavaScript reads.
//!
//! Everything here is read off the typed public config, the same value the
//! `envio_info` record serializes, so the runtime can't read the config
//! differently from what it stores and diffs on a restart.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use napi_derive::napi;
use serde::Serialize;
use serde_json::Value;

use crate::chain_buffer::Ecosystem;
use crate::config_parsing::human_config::svm::ArgType;
use crate::config_parsing::human_config::{ColumnNameFormat, StartBlock as HumanStartBlock};
use crate::config_parsing::indexer_config::{ChainIdMode, IndexerConfig, VERSION};
use crate::config_parsing::process_env::ProcessEnv;
use crate::config_parsing::public_config::{
    ChainConfig, ContractConfig, EntityJson, EventParam, EventParamComponent, PublicConfigJson,
    RpcConfig, SvmEventItem,
};
use crate::config_parsing::run_settings::{
    ClickHouseSettings, HasuraSettings, LoggerSettings, RunSettings, ThrottleSettings,
};
use crate::sources::evm_hypersync::config::SerializationFormat;
use crate::sources::source::{
    ChainSourcesConfig, HyperSyncOptions, RpcOptions, RpcSyncOptions, SourceFor,
};
use crate::storage::schema::Schema;
use crate::utils::text::Capitalize;

/// `start_block` as config.yaml gives it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StartBlock {
    Block(i64),
    /// The chain's head when storage first writes the chain's row.
    Latest,
}

impl Serialize for StartBlock {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            StartBlock::Block(block) => serializer.serialize_i64(*block),
            StartBlock::Latest => serializer.serialize_str("latest"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Contract {
    pub name: String,
    /// As config.yaml spells them.
    pub addresses: Vec<String>,
    pub start_block: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Chain {
    pub id: i64,
    pub start_block: StartBlock,
    pub end_block: Option<i64>,
    pub max_reorg_depth: i64,
    pub block_lag: i64,
    pub block_throttle: i64,
    pub contracts: Vec<Contract>,
    /// Fetched from HyperSync (HyperFuel for Fuel) rather than an RPC.
    pub powered_by_hyper_sync: bool,
}

#[derive(Debug)]
pub(crate) struct StartupConfig {
    pub ecosystem: Ecosystem,
    /// The chains this process drives: every configured one, or the ones an
    /// `envio start --chain` names.
    pub chains: Vec<Chain>,
    /// Set for an `envio start --chain` process.
    pub isolated: bool,
    /// A split run's worker: waits for its supervisor before entering the
    /// reorg threshold or switching to realtime.
    pub hold_realtime: bool,
    /// config.yaml's `full_batch_size`.
    pub batch_size: u32,
    /// config.yaml's `rollback_on_reorg`.
    pub should_rollback_on_reorg: bool,
    /// In id order, from every configured chain: an isolated process's ids
    /// must be the ones the whole schema was stored with.
    pub contract_names: Vec<String>,
    /// What `envio_info` records: the config without its chains. A chain is
    /// recorded by its own `envio_chains` row and its config's
    /// `envio_addresses` rows instead, so adding one never rewrites this
    /// record.
    pub envio_info: Value,
    pub lowercase_addresses: bool,
    pub has_clickhouse: bool,
    /// The operator's `-d` / `--config` flags, repeated in every command
    /// printed for them to run next.
    pub project_flags: String,
}

impl StartupConfig {
    /// `command` with the operator's project flags.
    pub(crate) fn command(&self, command: &str) -> String {
        if self.project_flags.is_empty() {
            command.to_string()
        } else {
            format!("{command} {}", self.project_flags)
        }
    }
}

/// What the command decided rather than the project's files.
#[napi(object)]
#[derive(Clone, Debug, Default)]
pub(crate) struct CommandFields {
    /// The chains an `envio start --chain` process drives. Absent drives
    /// every configured chain.
    pub isolated_chains: Option<Vec<i64>>,
    /// `envio dev`.
    pub is_dev: Option<bool>,
    /// A split run's worker, which waits for its supervisor before entering
    /// the reorg threshold or switching to realtime.
    pub hold_realtime: Option<bool>,
    /// The operator's `-d` / `--config` flags.
    pub project_flags: Option<String>,
}

/// `testing.projectConfigFromUserApi`'s options.
#[napi(object)]
#[derive(Default)]
pub(crate) struct FromUserApiOptions {
    pub schema: Option<String>,
    pub env: Option<HashMap<String, String>>,
    pub files: Option<HashMap<String, String>>,
    pub command: Option<CommandFields>,
}

/// The config a process runs, as Rust decoded it.
pub(crate) struct RunConfig {
    pub startup: StartupConfig,
    pub schema: Arc<Schema>,
    /// The sources config.yaml names, by chain id, for every chain this
    /// process drives.
    pub sources: HashMap<i64, ChainSourcesConfig>,
    pub host: HostConfig,
    /// Every environment variable the runtime reads, read once with the
    /// config.
    pub settings: Arc<RunSettings>,
}

/// The project's config, loaded once per process: what JavaScript reads it
/// through, and what makes an indexer.
#[napi(js_name = "RunConfig")]
pub struct RunConfigHandle {
    pub(crate) inner: Arc<RunConfig>,
    /// What `inner` was decoded from, so a test can load it again under
    /// another command or settings.
    indexer_config: Arc<IndexerConfig>,
    command: CommandFields,
}

fn to_napi(error: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(format!("{error:#}"))
}

#[napi]
impl RunConfigHandle {
    /// Parses the working directory's project the way every command does:
    /// `ENVIO_CONFIG`, else `config.yaml`.
    #[napi(factory)]
    pub fn load() -> napi::Result<RunConfigHandle> {
        let config_path = ProcessEnv::read()
            .config_path
            .unwrap_or_else(|| "config.yaml".to_string());
        let project_paths = crate::project_paths::ParsedProjectPaths::new(".", &config_path)
            .map_err(|e| napi::Error::from_reason(format!("Failed parsing project paths: {e}")))?;
        let indexer_config =
            IndexerConfig::parse_from_project_files(&project_paths).map_err(to_napi)?;
        RunConfigHandle::new(Arc::new(indexer_config), CommandFields::default())
    }

    /// What JavaScript reads off the config.
    #[napi]
    pub fn host(&self) -> napi::Result<Value> {
        serde_json::to_value(&self.inner.host)
            .map_err(|error| napi::Error::from_reason(format!("{error}")))
    }
}

impl RunConfigHandle {
    /// The config a command's run loads: `indexer_config` under what the
    /// command decided, with the settings the environment gives as `adjust`
    /// changes them for this run.
    pub(crate) fn for_run(
        indexer_config: Arc<IndexerConfig>,
        command: CommandFields,
        adjust: impl FnOnce(&mut RunSettings),
    ) -> napi::Result<RunConfigHandle> {
        let inner = RunConfig::for_run(&indexer_config, &command, adjust).map_err(to_napi)?;
        Ok(RunConfigHandle {
            inner: Arc::new(inner),
            indexer_config,
            command,
        })
    }

    fn new(
        indexer_config: Arc<IndexerConfig>,
        command: CommandFields,
    ) -> napi::Result<RunConfigHandle> {
        RunConfigHandle::for_run(indexer_config, command, |_| {})
    }

    fn with(
        indexer_config: Arc<IndexerConfig>,
        command: CommandFields,
        env: Arc<RunSettings>,
    ) -> napi::Result<RunConfigHandle> {
        let inner = RunConfig::new(&indexer_config, &command, env).map_err(to_napi)?;
        Ok(RunConfigHandle {
            inner: Arc::new(inner),
            indexer_config,
            command,
        })
    }

    /// The same config, made again with `change` made to its settings.
    fn with_settings(
        &self,
        change: impl FnOnce(&mut RunSettings),
    ) -> napi::Result<RunConfigHandle> {
        let mut env = (*self.inner.settings).clone();
        change(&mut env);
        RunConfigHandle::with(
            self.indexer_config.clone(),
            self.command.clone(),
            Arc::new(env),
        )
    }
}

// --- Only tests call these. ---

/// Parses an inline config the way a user's project would, without the
/// filesystem: the schema, interpolation variables and ABI/IDL file bodies
/// are given. Runtime settings still come from the process environment.
#[napi(namespace = "testing")]
pub(crate) fn run_config_from_user_api(
    yaml: String,
    options: Option<FromUserApiOptions>,
) -> napi::Result<RunConfigHandle> {
    let options = options.unwrap_or_default();
    let indexer_config = IndexerConfig::parse_yaml(
        &yaml,
        options.schema.as_deref(),
        &options.env.unwrap_or_default(),
        &options.files.unwrap_or_default(),
    )
    .map_err(to_napi)?;
    RunConfigHandle::new(
        Arc::new(indexer_config),
        options.command.unwrap_or_default(),
    )
}

/// The same config, loaded again under `command`: what a worker started with
/// those flags loads.
#[napi(namespace = "testing")]
pub(crate) fn run_config_with_command(
    config: &RunConfigHandle,
    command: CommandFields,
) -> napi::Result<RunConfigHandle> {
    RunConfigHandle::with(
        config.indexer_config.clone(),
        command,
        config.inner.settings.clone(),
    )
}

/// Where a test's ClickHouse is.
#[napi(object, namespace = "testing")]
pub(crate) struct TestClickHouse {
    pub host: String,
    pub username: String,
    pub password: String,
    pub database: String,
}

/// The same config with the ClickHouse a test made, or with none to reach.
#[napi(namespace = "testing")]
pub(crate) fn run_config_with_click_house(
    config: &RunConfigHandle,
    click_house: Option<TestClickHouse>,
) -> napi::Result<RunConfigHandle> {
    config.with_settings(|env| {
        env.click_house = click_house.map_or_else(ClickHouseSettings::default, |click_house| {
            ClickHouseSettings {
                host: Some(click_house.host),
                username: Some(click_house.username),
                password: Some(click_house.password),
                database: Some(click_house.database),
                replicated: false,
                database_engine: None,
            }
        });
    })
}

/// Where a test's Hasura is, and how a run reaches it.
#[napi(object, namespace = "testing")]
pub(crate) struct TestHasura {
    pub enabled: bool,
    pub graphql_endpoint: String,
    pub role: String,
    pub secret: String,
    pub response_limit: Option<u32>,
    pub aggregate_entities: Vec<String>,
}

/// The same config with the Hasura a test made.
#[napi(namespace = "testing")]
pub(crate) fn run_config_with_hasura(
    config: &RunConfigHandle,
    hasura: TestHasura,
) -> napi::Result<RunConfigHandle> {
    config.with_settings(|env| {
        let (graphql_endpoint, url) = HasuraSettings::at(hasura.graphql_endpoint);
        env.hasura = HasuraSettings {
            enabled: hasura.enabled,
            response_limit: hasura.response_limit,
            graphql_endpoint,
            url,
            role: hasura.role,
            secret: hasura.secret,
            aggregate_entities: hasura.aggregate_entities,
        };
    })
}

/// What a test sets that a user has no say over: values that make a
/// scenario reach a state that would otherwise take thousands of blocks or
/// addresses, and a split run's worker without its supervisor.
#[napi(object, namespace = "testing")]
pub(crate) struct TestOverrides {
    pub indexing_max_buffer_size: Option<u32>,
    pub in_memory_objects_target: Option<u32>,
    pub max_partition_size: Option<u32>,
    pub client_filter_address_threshold: Option<u32>,
    pub reorg_threshold_ready_tolerance: Option<u32>,
    pub hold_realtime: Option<bool>,
}

/// The same config with what `overrides` sets.
#[napi(namespace = "testing")]
pub(crate) fn run_config_with_overrides(
    config: &RunConfigHandle,
    overrides: TestOverrides,
) -> napi::Result<RunConfigHandle> {
    let TestOverrides {
        indexing_max_buffer_size,
        in_memory_objects_target,
        max_partition_size,
        client_filter_address_threshold,
        reorg_threshold_ready_tolerance,
        hold_realtime,
    } = overrides;
    let mut settings = (*config.inner.settings).clone();
    let set = |value: &mut u32, to: Option<u32>| *value = to.unwrap_or(*value);
    set(
        &mut settings.indexing_max_buffer_size,
        indexing_max_buffer_size,
    );
    set(
        &mut settings.in_memory_objects_target,
        in_memory_objects_target,
    );
    set(&mut settings.max_partition_size, max_partition_size);
    set(
        &mut settings.client_filter_address_threshold,
        client_filter_address_threshold,
    );
    set(
        &mut settings.reorg_threshold_ready_tolerance,
        reorg_threshold_ready_tolerance,
    );
    let command = CommandFields {
        hold_realtime: hold_realtime.or(config.command.hold_realtime),
        ..config.command.clone()
    };
    RunConfigHandle::with(config.indexer_config.clone(), command, Arc::new(settings))
}

/// The `.envio/types.d.ts` codegen writes for the config, so a test can
/// type-check handlers against its generated `indexer` surface.
#[napi(namespace = "testing")]
pub(crate) fn indexer_types(config: &RunConfigHandle) -> napi::Result<String> {
    let template =
        crate::codegen::codegen_templates::ProjectTemplate::from_config(&config.indexer_config)
            .map_err(|e| {
                napi::Error::from_reason(format!("Failed generating indexer types: {e:#}"))
            })?;
    Ok(template.indexer_types_dts().to_string())
}

/// An EVM event param, `indexed` and `components` spelled out.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ParamJson {
    pub(crate) name: String,
    pub(crate) abi_type: String,
    pub(crate) indexed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) components: Option<Vec<ParamJson>>,
}

impl From<EventParam> for ParamJson {
    fn from(param: EventParam) -> Self {
        ParamJson {
            name: param.name,
            abi_type: param.abi_type,
            indexed: param.indexed,
            components: param.components.map(components_of),
        }
    }
}

fn components_of(components: Vec<EventParamComponent>) -> Vec<ParamJson> {
    components
        .into_iter()
        .map(|component| ParamJson {
            name: component.name,
            abi_type: component.abi_type,
            indexed: false,
            components: component.components.map(components_of),
        })
        .collect()
}

// --- What JavaScript reads. ---

/// The config as JavaScript reads it, defaults resolved.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostConfig {
    pub(crate) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
    /// Where handler files are auto-loaded from.
    pub(crate) handlers: String,
    pub(crate) ecosystem: &'static str,
    pub(crate) is_dev: bool,
    /// An `envio start --chain` process.
    pub(crate) isolated: bool,
    pub(crate) should_save_full_history: bool,
    pub(crate) enable_raw_events: bool,
    /// False when `disable_default_cross_chain: true`: the default for
    /// effects that don't state their own.
    pub(crate) default_cross_chain: bool,
    pub(crate) chain_id_mode: ChainIdMode,
    pub(crate) lowercase_addresses: bool,
    storage: HostStorage,
    /// Every contract the project declares, by its capitalized name.
    pub(crate) contracts: Vec<HostContract>,
    /// In id order, from every configured chain, isolated or not: the ids
    /// address rows are stored by.
    pub(crate) contract_names: Vec<String>,
    /// The chains this process drives, in config order.
    pub(crate) chains: Vec<HostChain>,
    pub(crate) enums: BTreeMap<String, Vec<String>>,
    pub(crate) entities: Vec<EntityJson>,
    /// The run's settings that processing reads.
    pub(crate) in_memory_objects_target: u32,
    pub(crate) throttle: ThrottleSettings,
    /// What a test indexer makes its own logger from.
    pub(crate) logger: LoggerSettings,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct HostStorage {
    postgres: bool,
    clickhouse: bool,
    postgres_column_name_format: ColumnNameFormat,
    clickhouse_column_name_format: ColumnNameFormat,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostContract {
    pub(crate) name: String,
    /// EVM and Fuel: the contract's ABI. Null for an SVM program.
    pub(crate) abi: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) handler: Option<String>,
    pub(crate) events: Vec<HostEvent>,
    /// SVM: the program's defined-types registry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) svm_defined_types: Option<BTreeMap<String, ArgType>>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostEvent {
    pub(crate) name: String,
    /// Absent for an anonymous EVM event.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) sighash: Option<String>,
    pub(crate) params: Vec<ParamJson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    /// EVM: the block fields the event selects, the always-selected number,
    /// timestamp and hash first.
    pub(crate) block_fields: Vec<String>,
    /// EVM: the transaction fields the event selects.
    pub(crate) transaction_fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) svm: Option<SvmEventItem>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostChain {
    pub(crate) id: i64,
    pub(crate) name: String,
    /// What config.yaml says, never rewritten.
    pub(crate) start_block: StartBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) end_block: Option<i64>,
    pub(crate) contracts: Vec<HostChainContract>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostChainContract {
    pub(crate) name: String,
    pub(crate) addresses: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_block: Option<i64>,
}

/// Every event's block fields start with these, whatever it selects.
const ALWAYS_SELECTED_BLOCK_FIELDS: [&str; 3] = ["number", "timestamp", "hash"];

/// By default, one less than the 200 blocks behind the head a source checks
/// for a lagging node, so the backfill, which stops one block below the
/// window, ends exactly where those checks begin. For SVM the window counts
/// slots, which skipped slots make wider than the 32 blocks Tower BFT can
/// replace. Fuel doesn't reorg.
fn max_reorg_depth(ecosystem: Ecosystem, configured: Option<i64>) -> i64 {
    match ecosystem {
        Ecosystem::Evm | Ecosystem::Svm => configured.unwrap_or(199),
        Ecosystem::Fuel => 0,
    }
}

/// The fields in order, each once.
fn ordered_set<'a>(fields: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    for field in fields {
        if !seen.iter().any(|known| known == field) {
            seen.push(field.to_string());
        }
    }
    seen
}

/// One ecosystem's part of the public config.
struct EcosystemConfig<'a> {
    chains: Vec<ChainConfig>,
    contracts: BTreeMap<&'a str, ContractConfig>,
    lowercase_addresses: bool,
    global_block_fields: Vec<String>,
    global_transaction_fields: Vec<String>,
}

fn to_i64(value: u64, what: &str) -> Result<i64> {
    i64::try_from(value).with_context(|| format!("The {what} {value} is too large"))
}

impl RunConfig {
    /// The config a command runs: `indexer_config` under what the command
    /// decided, with the settings the environment gives as `adjust` changes
    /// them for this run. The one place a run reads its settings.
    pub(crate) fn for_run(
        indexer_config: &IndexerConfig,
        command: &CommandFields,
        adjust: impl FnOnce(&mut RunSettings),
    ) -> Result<Self> {
        let mut settings = RunSettings::from_process().map_err(|error| anyhow!(error))?;
        adjust(&mut settings);
        RunConfig::new(indexer_config, command, Arc::new(settings))
    }

    /// Decodes the config a process runs, chains included.
    pub(crate) fn new(
        indexer_config: &IndexerConfig,
        command: &CommandFields,
        env: Arc<RunSettings>,
    ) -> Result<Self> {
        let config = indexer_config.public_config()?;
        let envio_info =
            envio_info_of(serde_json::to_value(&config).context("Failed serializing the config")?);
        let schema = Schema::from_public_config(&config)?;
        let PublicConfigJson {
            name,
            description,
            handlers,
            full_batch_size,
            rollback_on_reorg,
            save_full_history,
            raw_events,
            chain_id_mode,
            default_cross_chain,
            storage,
            evm,
            fuel,
            svm,
            enums,
            entities,
            ..
        } = config;
        let (ecosystem, ecosystem_config) = match (evm, fuel, svm) {
            (Some(evm), None, None) => (
                Ecosystem::Evm,
                EcosystemConfig {
                    chains: evm.chains,
                    contracts: evm.contracts,
                    lowercase_addresses: evm.address_format == "lowercase",
                    global_block_fields: evm.global_block_fields,
                    global_transaction_fields: evm.global_transaction_fields,
                },
            ),
            (None, Some(fuel), None) => (
                Ecosystem::Fuel,
                EcosystemConfig {
                    chains: fuel.chains,
                    contracts: fuel.contracts,
                    lowercase_addresses: false,
                    global_block_fields: vec![],
                    global_transaction_fields: vec![],
                },
            ),
            (None, None, Some(svm)) => (
                Ecosystem::Svm,
                EcosystemConfig {
                    chains: svm.chains,
                    contracts: svm.programs,
                    lowercase_addresses: false,
                    global_block_fields: vec![],
                    global_transaction_fields: vec![],
                },
            ),
            _ => bail!("Invalid indexer config: expected exactly one of evm, fuel or svm"),
        };
        let EcosystemConfig {
            chains: chain_configs,
            contracts: declared,
            lowercase_addresses,
            global_block_fields,
            global_transaction_fields,
        } = ecosystem_config;
        let declared_names: Vec<String> = declared
            .keys()
            .map(|name| name.to_string().capitalize())
            .collect();

        let all_chains: Vec<Chain> = chain_configs
            .iter()
            .map(|chain| {
                Ok(Chain {
                    id: to_i64(chain.id, "chain id")?,
                    start_block: match chain.start_block {
                        HumanStartBlock::Number(block) => {
                            StartBlock::Block(to_i64(block, "start block")?)
                        }
                        HumanStartBlock::Tag(_) => StartBlock::Latest,
                    },
                    end_block: chain
                        .end_block
                        .map(|block| to_i64(block, "end block"))
                        .transpose()?,
                    max_reorg_depth: max_reorg_depth(
                        ecosystem,
                        chain.max_reorg_depth.map(i64::from),
                    ),
                    block_lag: chain.block_lag.map_or(0, i64::from),
                    block_throttle: chain.block_throttle.map_or(0, i64::from),
                    // Fuel and SVM chains are only ever fetched from HyperSync.
                    powered_by_hyper_sync: ecosystem != Ecosystem::Evm || chain.hypersync.is_some(),
                    contracts: declared_names
                        .iter()
                        // An SVM program the config left off a chain has
                        // nothing to index there, and no dynamic registration
                        // can add it later.
                        .filter(|name| {
                            ecosystem != Ecosystem::Svm || chain.contracts.contains_key(*name)
                        })
                        .map(|name| {
                            let on_chain = chain.contracts.get(name);
                            Ok(Contract {
                                name: name.clone(),
                                addresses: on_chain
                                    .map(|contract| contract.addresses.clone())
                                    .unwrap_or_default(),
                                start_block: on_chain
                                    .and_then(|contract| contract.start_block)
                                    .map(|block| to_i64(block, "start block"))
                                    .transpose()?,
                            })
                        })
                        .collect::<Result<_>>()?,
                })
            })
            .collect::<Result<_>>()?;
        let contract_names = crate::address_store::canonical_contract_names(
            all_chains
                .iter()
                .flat_map(|chain| chain.contracts.iter().map(|contract| contract.name.clone()))
                .collect(),
        );

        let isolated = command.isolated_chains.is_some();
        if let Some(ids) = &command.isolated_chains {
            isolation_check(&schema, ids, &all_chains)?;
        }
        let is_driven = |id: i64| {
            command
                .isolated_chains
                .as_ref()
                .is_none_or(|ids| ids.contains(&id))
        };
        // In config order, so a repeated `--chain` collapses. Each chain with
        // the config it was decoded from.
        let driven: Vec<(Chain, &ChainConfig)> = all_chains
            .into_iter()
            .zip(&chain_configs)
            .filter(|(chain, _)| is_driven(chain.id))
            .collect();

        let sources: HashMap<i64, ChainSourcesConfig> = driven
            .iter()
            .map(|(chain, config)| {
                Ok((
                    chain.id,
                    chain_sources(chain.id, config, ecosystem, &env, env.max_partition_size)?,
                ))
            })
            .collect::<Result<_>>()?;

        let host_chains: Vec<HostChain> = driven
            .iter()
            .map(|(chain, config)| HostChain {
                id: chain.id,
                name: config.name.clone(),
                start_block: chain.start_block,
                end_block: chain.end_block,
                contracts: chain
                    .contracts
                    .iter()
                    .map(|contract| HostChainContract {
                        name: contract.name.clone(),
                        addresses: contract.addresses.clone(),
                        start_block: contract.start_block,
                    })
                    .collect(),
            })
            .collect();
        let chains: Vec<Chain> = driven.into_iter().map(|(chain, _)| chain).collect();

        let contracts: Vec<HostContract> = declared
            .into_iter()
            .map(|(name, contract)| {
                Ok(HostContract {
                    name: name.to_string().capitalize(),
                    abi: serde_json::from_str(contract.abi.get())
                        .with_context(|| format!("Invalid ABI of contract {name}"))?,
                    handler: contract.handler,
                    events: contract
                        .events
                        .into_iter()
                        .map(|event| HostEvent {
                            block_fields: match ecosystem {
                                Ecosystem::Evm => ordered_set(
                                    ALWAYS_SELECTED_BLOCK_FIELDS.into_iter().chain(
                                        event
                                            .block_fields
                                            .as_ref()
                                            .unwrap_or(&global_block_fields)
                                            .iter()
                                            .map(String::as_str),
                                    ),
                                ),
                                Ecosystem::Fuel | Ecosystem::Svm => vec![],
                            },
                            transaction_fields: match ecosystem {
                                Ecosystem::Evm => ordered_set(
                                    event
                                        .transaction_fields
                                        .as_ref()
                                        .unwrap_or(&global_transaction_fields)
                                        .iter()
                                        .map(String::as_str),
                                ),
                                Ecosystem::Fuel | Ecosystem::Svm => vec![],
                            },
                            name: event.name,
                            sighash: event.sighash,
                            params: event.params.into_iter().map(ParamJson::from).collect(),
                            kind: event.kind,
                            svm: event.svm,
                        })
                        .collect(),
                    svm_defined_types: contract
                        .svm_abi
                        .map(|svm_abi| svm_abi.defined_types)
                        .filter(|defined_types| !defined_types.is_empty()),
                })
            })
            .collect::<Result<_>>()?;

        let format =
            |format: Option<ColumnNameFormat>| format.unwrap_or(ColumnNameFormat::Original);
        let host = HostConfig {
            name: name.to_string(),
            description: description.map(str::to_string),
            handlers: handlers.unwrap_or("src/handlers").to_string(),
            ecosystem: ecosystem_name(ecosystem),
            is_dev: command.is_dev.unwrap_or(false),
            isolated,
            should_save_full_history: save_full_history,
            enable_raw_events: raw_events,
            default_cross_chain,
            chain_id_mode,
            lowercase_addresses,
            storage: HostStorage {
                postgres: storage.postgres,
                clickhouse: storage.clickhouse,
                postgres_column_name_format: format(storage.postgres_column_name_format),
                clickhouse_column_name_format: format(storage.clickhouse_column_name_format),
            },
            contracts,
            contract_names: contract_names.clone(),
            chains: host_chains,
            enums,
            entities,
            in_memory_objects_target: env.in_memory_objects_target,
            throttle: env.throttle.clone(),
            logger: env.logger.clone(),
        };

        Ok(RunConfig {
            startup: StartupConfig {
                ecosystem,
                chains,
                isolated,
                hold_realtime: command.hold_realtime.unwrap_or(false),
                batch_size: full_batch_size
                    .map_or(5000, |size| size.try_into().unwrap_or(u32::MAX)),
                should_rollback_on_reorg: rollback_on_reorg,
                contract_names,
                envio_info,
                lowercase_addresses,
                has_clickhouse: storage.clickhouse,
                project_flags: command.project_flags.clone().unwrap_or_default(),
            },
            schema: Arc::new(schema),
            sources,
            host,
            settings: env,
        })
    }

    /// The sources config.yaml names for a chain this process drives.
    /// The sources config.yaml names for the chain, `max_addresses_per_request`
    /// per address-filtered query.
    pub(crate) fn chain_sources(
        &self,
        chain_id: i64,
        max_addresses_per_request: u32,
    ) -> Option<ChainSourcesConfig> {
        self.sources
            .get(&chain_id)
            .map(|sources| ChainSourcesConfig {
                max_addresses_per_request,
                ..sources.clone()
            })
    }
}

/// An `envio start --chain` process drives a subset of the schema's chains
/// while sibling processes drive the rest, each advancing its own checkpoint
/// counter, which only holds while no entity has rows another chain can reach.
fn isolation_check(schema: &Schema, ids: &[i64], chains: &[Chain]) -> Result<()> {
    let shared: Vec<&str> = schema
        .entities
        .iter()
        .filter(|entity| entity.chain_id.is_none())
        .map(|entity| entity.name.as_str())
        .collect();
    if !shared.is_empty() {
        bail!(
            "Only a schema whose entities are all per-chain can be split across processes. \
             Shared across chains: {}.",
            shared.join(", ")
        );
    }
    for id in ids {
        if !chains.iter().any(|chain| chain.id == *id) {
            bail!("No chain with id {id} found in config.yaml");
        }
    }
    Ok(())
}

fn source_for(name: &str) -> Result<SourceFor> {
    Ok(match name {
        "sync" => SourceFor::Sync,
        "fallback" => SourceFor::Fallback,
        "realtime" => SourceFor::Realtime,
        other => {
            return Err(anyhow!(
                "Invalid indexer config: unknown rpc for \"{other}\""
            ));
        }
    })
}

/// The environment overrides config.yaml for the range knobs.
fn rpc_sync(rpc: &RpcConfig, env: &RunSettings) -> RpcSyncOptions {
    RpcSyncOptions {
        initial_block_interval: env
            .rpc_sync
            .initial_block_interval
            .or(rpc.initial_block_interval),
        backoff_multiplicative: env
            .rpc_sync
            .backoff_multiplicative
            .or(rpc.backoff_multiplicative),
        acceleration_additive: env
            .rpc_sync
            .acceleration_additive
            .or(rpc.acceleration_additive),
        interval_ceiling: env.rpc_sync.interval_ceiling.or(rpc.interval_ceiling),
        backoff_millis: rpc.backoff_millis,
        query_timeout_millis: rpc.query_timeout_millis,
        polling_interval: rpc.polling_interval,
    }
}

/// The sources Rust makes for a chain, `maxAddressesPerRequest` per
/// `eth_getLogs`.
fn chain_sources(
    chain_id: i64,
    chain: &ChainConfig,
    ecosystem: Ecosystem,
    env: &RunSettings,
    max_addresses_per_request: u32,
) -> Result<ChainSourcesConfig> {
    let hyper_sync = chain.hypersync.as_ref().map(|url| HyperSyncOptions {
        url: url.clone(),
        api_token: env.envio_api_token.clone(),
        http_req_timeout_millis: env.hyper_sync.client_timeout_millis,
        serialization_format: match env.hyper_sync.serialization_format {
            "Json" => SerializationFormat::Json,
            _ => SerializationFormat::CapnProto,
        },
        enable_query_caching: env.hyper_sync.enable_query_caching,
        log_filter: env.hyper_sync.log_filter.clone(),
    });
    let rpcs = chain
        .rpcs
        .iter()
        .map(|rpc| {
            Ok(RpcOptions {
                url: rpc.url.clone(),
                source_for: source_for(rpc.source_for)?,
                ws: rpc.ws.clone(),
                headers: rpc
                    .headers
                    .as_ref()
                    .map(|headers| headers.clone().into_iter().collect()),
                sync_config: rpc_sync(rpc, env),
            })
        })
        .collect::<Result<_>>()?;
    Ok(ChainSourcesConfig {
        chain_id,
        ecosystem: ecosystem_name(ecosystem).to_string(),
        hyper_sync,
        rpcs,
        max_addresses_per_request,
        user_agent: format!("hyperindex/{VERSION}"),
    })
}

fn ecosystem_name(ecosystem: Ecosystem) -> &'static str {
    match ecosystem {
        Ecosystem::Evm => "evm",
        Ecosystem::Fuel => "fuel",
        Ecosystem::Svm => "svm",
    }
}

const ECOSYSTEM_FIELDS: [&str; 3] = ["evm", "fuel", "svm"];

fn envio_info_of(mut public_config: Value) -> Value {
    if let Value::Object(fields) = &mut public_config {
        for ecosystem in ECOSYSTEM_FIELDS {
            if let Some(Value::Object(ecosystem)) = fields.get_mut(ecosystem) {
                ecosystem.remove("chains");
            }
        }
    }
    public_config
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::config_parsing::run_settings::Terminal;
    use serde_json::json;

    pub(crate) fn test_env() -> RunSettings {
        RunSettings::read(
            &|_| None,
            Terminal {
                stdout_is_tty: false,
            },
        )
        .unwrap()
    }

    pub(crate) fn config_of(yaml: &str, schema: &str, command: CommandFields) -> RunConfig {
        let indexer_config =
            IndexerConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &HashMap::new())
                .unwrap();
        RunConfig::new(&indexer_config, &command, Arc::new(test_env())).unwrap()
    }

    /// What starting reads off `yaml`, with no schema and no command flags.
    pub(crate) fn startup_of(yaml: &str) -> StartupConfig {
        config_of(yaml, "", CommandFields::default()).startup
    }

    /// A chain's id, HyperSync URL and RPCs `(url, for, ws)`.
    type ChainSources = (
        i64,
        Option<String>,
        Vec<(String, SourceFor, Option<String>)>,
    );

    /// The sources Rust makes from `yaml` with `env` interpolated, by chain.
    fn sources_of(yaml: &str, env: &[(&str, &str)]) -> Vec<ChainSources> {
        let env = env
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        let indexer_config =
            IndexerConfig::parse_yaml(yaml, Some(""), &env, &HashMap::new()).unwrap();
        let config = RunConfig::new(
            &indexer_config,
            &CommandFields::default(),
            Arc::new(test_env()),
        )
        .unwrap();
        let mut sources: Vec<_> = config
            .sources
            .into_values()
            .map(|chain| {
                (
                    chain.chain_id,
                    chain.hyper_sync.map(|hyper_sync| hyper_sync.url),
                    chain
                        .rpcs
                        .into_iter()
                        .map(|rpc| (rpc.url, rpc.source_for, rpc.ws))
                        .collect(),
                )
            })
            .collect();
        sources.sort_by_key(|(chain_id, _, _)| *chain_id);
        sources
    }

    #[test]
    fn makes_the_sources_config_yaml_names() {
        let evm = |chain: &str| format!("name: sources\nchains:\n{chain}");
        let svm = |chains: &str, program_id: &str| {
            format!(
                "name: sources\necosystem: svm\nchains:\n{chains}programs:\n  - name: Program\n    \
                 program_id: {program_id}\n    instructions: []\n"
            )
        };
        const PROGRAM: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
        let cases = [
            sources_of(
                &evm(
                    "  - id: 1\n    start_block: 0\n    rpc:\n      url: ${RPC_URL}\n      for: sync\n",
                ),
                &[("RPC_URL", "https://rpc.example.test")],
            ),
            // An entry whose url interpolates to nothing, quoted or not, is left out.
            sources_of(
                &evm(
                    "  - id: 1\n    start_block: 0\n    rpc:\n      - url: ${ENVIO_RPC_URL_1:-}\n        \
                     for: realtime\n        ws: ${ENVIO_WS_URL_1:-}\n      - url: \"${ENVIO_RPC_URL_2:-}\"\n        \
                     for: fallback\n",
                ),
                &[],
            ),
            // A quoted ws that interpolates to nothing keeps the entry, without the ws.
            sources_of(
                &evm(
                    "  - id: 1\n    start_block: 0\n    rpc:\n      - url: ${ENVIO_RPC_URL_1:-}\n        \
                     for: realtime\n        ws: \"${ENVIO_WS_URL_1:-}\"\n",
                ),
                &[("ENVIO_RPC_URL_1", "https://rpc.example.test")],
            ),
            sources_of(
                &evm(
                    "  - id: 1\n    start_block: 0\n    hypersync_config:\n      url: https://eth.hypersync.xyz//\n",
                ),
                &[],
            ),
            sources_of(
                &svm(
                    "  - id: solana\n    start_slot: 0\n  - id: solana-devnet\n    start_slot: 0\n",
                    &format!("\n      solana: {PROGRAM}\n      solana-devnet: {PROGRAM}"),
                ),
                &[],
            ),
            sources_of(
                &svm(
                    "  - id: solana\n    start_slot: 0\n    hypersync_config:\n      url: https://custom.hypersync.test//\n",
                    PROGRAM,
                ),
                &[],
            ),
            // SVM fetches from HyperSync only.
            sources_of(
                &svm(
                    "  - id: solana\n    start_slot: 0\n    rpc: https://api.mainnet-beta.solana.com\n",
                    PROGRAM,
                ),
                &[],
            ),
        ];
        let hyper_sync = |url: &str| Some(url.to_string());
        assert_eq!(
            cases,
            [
                vec![(
                    1,
                    None,
                    vec![(
                        "https://rpc.example.test".to_string(),
                        SourceFor::Sync,
                        None
                    )]
                )],
                vec![(1, hyper_sync("https://1.hypersync.xyz"), vec![])],
                vec![(
                    1,
                    hyper_sync("https://1.hypersync.xyz"),
                    vec![(
                        "https://rpc.example.test".to_string(),
                        SourceFor::Realtime,
                        None
                    )]
                )],
                vec![(1, hyper_sync("https://eth.hypersync.xyz"), vec![])],
                vec![
                    (7565164, hyper_sync("https://solana.hypersync.xyz"), vec![]),
                    (
                        7565165,
                        hyper_sync("https://solana-devnet.hypersync.xyz"),
                        vec![]
                    ),
                ],
                vec![(7565164, hyper_sync("https://custom.hypersync.test"), vec![])],
                vec![(7565164, hyper_sync("https://solana.hypersync.xyz"), vec![])],
            ]
        );
    }

    const TWO_CHAINS: &str = r#"
name: indexer
address_format: lowercase
disable_default_cross_chain: true
storage:
  clickhouse: true
contracts:
  - name: Pool
    events:
      - event: Swap()
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 10
    contracts:
      - name: Pool
      - name: Token
  - id: 137
    start_block: latest
    end_block: 500
    max_reorg_depth: 50
    block_lag: 3
    block_throttle: 7
    contracts:
      - name: Pool
      - name: Token
        address: "0xab00000000000000000000000000000000000000"
"#;

    #[test]
    fn reads_what_starting_needs_off_the_config() {
        let config = config_of(
            TWO_CHAINS,
            "type Counter { id: ID! }",
            CommandFields {
                isolated_chains: Some(vec![137]),
                is_dev: Some(true),
                hold_realtime: None,
                project_flags: Some("-d sub".to_string()),
            },
        );
        let startup = &config.startup;
        assert_eq!(
            (
                startup.command("envio start"),
                startup.ecosystem,
                startup.chains.clone(),
                startup.isolated,
                startup.contract_names.clone(),
                startup.envio_info["evm"].get("chains").is_none(),
                startup.lowercase_addresses,
                startup.has_clickhouse,
                config.sources.keys().copied().collect::<Vec<_>>(),
            ),
            (
                "envio start -d sub".to_string(),
                Ecosystem::Evm,
                vec![Chain {
                    id: 137,
                    start_block: StartBlock::Latest,
                    end_block: Some(500),
                    max_reorg_depth: 50,
                    block_lag: 3,
                    block_throttle: 7,
                    contracts: vec![
                        Contract {
                            name: "Pool".to_string(),
                            addresses: vec![],
                            start_block: None
                        },
                        Contract {
                            name: "Token".to_string(),
                            addresses: vec![
                                "0xab00000000000000000000000000000000000000".to_string()
                            ],
                            start_block: None
                        },
                    ],
                    powered_by_hyper_sync: true,
                }],
                true,
                vec!["Pool".to_string(), "Token".to_string()],
                true,
                true,
                true,
                vec![137],
            )
        );
    }

    #[test]
    fn an_isolated_process_needs_every_entity_per_chain() {
        let indexer_config = IndexerConfig::parse_yaml(
            &TWO_CHAINS.replace("disable_default_cross_chain: true\n", ""),
            Some("type Counter { id: ID! }"),
            &HashMap::new(),
            &HashMap::new(),
        )
        .unwrap();
        let error = RunConfig::new(
            &indexer_config,
            &CommandFields {
                isolated_chains: Some(vec![1]),
                ..CommandFields::default()
            },
            Arc::new(test_env()),
        )
        .err()
        .map(|error| format!("{error:#}"));
        assert_eq!(
            error,
            Some(
                "Only a schema whose entities are all per-chain can be split across processes. \
                 Shared across chains: Counter."
                    .to_string()
            )
        );
    }

    #[test]
    fn an_event_selects_the_always_selected_block_fields_first() {
        let config = config_of(
            r#"
name: indexer
field_selection:
  block_fields: [nonce]
  transaction_fields: [hash]
contracts:
  - name: Pool
    events:
      - event: Swap()
      - event: Sync()
        field_selection:
          block_fields: [miner, gasUsed]
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Pool
"#,
            "",
            CommandFields::default(),
        );
        let host = serde_json::to_value(&config.host).unwrap();
        assert_eq!(
            host["contracts"][0]["events"]
                .as_array()
                .unwrap()
                .iter()
                .map(|event| (
                    event["name"].clone(),
                    event["blockFields"].clone(),
                    event["transactionFields"].clone()
                ))
                .collect::<Vec<_>>(),
            vec![
                (
                    json!("Swap"),
                    json!(["number", "timestamp", "hash", "nonce"]),
                    json!(["hash"])
                ),
                (
                    json!("Sync"),
                    json!(["number", "timestamp", "hash", "miner", "gasUsed"]),
                    json!([])
                ),
            ]
        );
    }

    #[test]
    fn a_fuel_chain_never_reorgs() {
        assert_eq!(
            (
                max_reorg_depth(Ecosystem::Fuel, Some(50)),
                max_reorg_depth(Ecosystem::Evm, None)
            ),
            (0, 199)
        );
    }
}
