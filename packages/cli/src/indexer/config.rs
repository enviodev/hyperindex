//! The project's config as the runtime reads it, decoded once when a process
//! loads it: the chains storage keeps a row for, the contract ids its address
//! rows point at, the record it checks a restart against, each chain's
//! sources, the schema, and the `HostConfig` JavaScript reads.
//!
//! Rust keeps one serialized form of the config, the `envio_info` record it
//! stores and diffs on a restart. Everything here is decoded from that record
//! in one pass, so the runtime can't read the config differently from what it
//! stored.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use napi_derive::napi;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chain_buffer::Ecosystem;
use crate::config_parsing::system_config::{SystemConfig, VERSION};
use crate::indexer_env::{IndexerEnv, Terminal};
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

impl<'de> Deserialize<'de> for StartBlock {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        if value.as_str() == Some("latest") {
            return Ok(StartBlock::Latest);
        }
        value
            .as_i64()
            .map(StartBlock::Block)
            .ok_or_else(|| serde::de::Error::custom("expected a block number or \"latest\""))
    }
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

/// One event (an SVM instruction) a contract (an SVM program) declares.
#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigEvent {
    pub name: String,
    /// SVM: the instruction's account slots, in order.
    #[serde(default)]
    pub svm: Option<ConfigSvmInstruction>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigSvmInstruction {
    #[serde(default)]
    pub accounts: Vec<ConfigAccountSlot>,
}

/// An unnamed slot is one the config skips over.
#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigAccountSlot {
    pub name: Option<String>,
}

#[derive(Debug)]
pub(crate) struct StartupConfig {
    pub ecosystem: Ecosystem,
    /// The chains this process drives: every configured one, or the ones an
    /// `envio start --chain` names.
    pub chains: Vec<Chain>,
    /// Set for an `envio start --chain` process.
    pub isolated: bool,
    /// In id order, from every configured chain: an isolated process's ids
    /// must be the ones the whole schema was stored with.
    pub contract_names: Vec<String>,
    /// Each declared contract's events, by capitalized contract name.
    pub contract_events: BTreeMap<String, Vec<ConfigEvent>>,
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
pub struct CommandFields {
    /// The chains an `envio start --chain` process drives. Absent drives
    /// every configured chain.
    pub isolated_chains: Option<Vec<i64>>,
    /// `envio dev`.
    pub is_dev: Option<bool>,
    /// The operator's `-d` / `--config` flags.
    pub project_flags: Option<String>,
}

/// Where a process finds its project's config.
#[napi(object)]
#[derive(Default)]
pub struct LoadConfigOptions {
    /// The project root. Defaults to the working directory.
    pub directory: Option<String>,
    /// Relative to `directory`. Defaults to `ENVIO_CONFIG`, else
    /// `config.yaml`.
    pub config_path: Option<String>,
    pub command: Option<CommandFields>,
}

/// `fromUserApi`'s options.
#[napi(object)]
#[derive(Default)]
pub struct FromUserApiOptions {
    pub schema: Option<String>,
    pub env: Option<HashMap<String, String>>,
    pub files: Option<HashMap<String, String>>,
    /// Also generate the `.envio/types.d.ts` contents, so a caller can
    /// type-check handlers against the config's generated `indexer` surface.
    pub with_indexer_types: Option<bool>,
    pub command: Option<CommandFields>,
}

/// The config a process runs, as Rust decoded it.
pub(crate) struct IndexerConfig {
    pub startup: StartupConfig,
    pub schema: Arc<Schema>,
    /// The sources config.yaml names, by chain id, for every chain this
    /// process drives.
    pub sources: HashMap<i64, ChainSourcesConfig>,
    pub host: HostConfig,
}

/// The project's config, loaded once per process: what JavaScript reads it
/// through, and what makes an indexer.
#[napi]
pub struct ProjectConfig {
    pub(crate) inner: Arc<IndexerConfig>,
    /// What `inner` was decoded from, for `isolate`.
    record: Arc<Value>,
    command: CommandFields,
    env: Arc<IndexerEnv>,
    indexer_types: Option<String>,
}

fn to_napi(error: anyhow::Error) -> napi::Error {
    napi::Error::from_reason(format!("{error:#}"))
}

fn read_env() -> napi::Result<IndexerEnv> {
    use std::io::IsTerminal;
    IndexerEnv::read(
        &crate::env::var,
        Terminal {
            stdout_is_tty: std::io::stdout().is_terminal(),
        },
    )
    .map_err(napi::Error::from_reason)
}

#[napi]
impl ProjectConfig {
    /// Parses the project's files the way every command does.
    #[napi(factory)]
    pub fn load(options: Option<LoadConfigOptions>) -> napi::Result<ProjectConfig> {
        let options = options.unwrap_or_default();
        let project_root = options.directory.unwrap_or_else(|| ".".to_string());
        let config_path = options
            .config_path
            .or_else(|| crate::env::var("ENVIO_CONFIG"))
            .unwrap_or_else(|| "config.yaml".to_string());
        let project_paths =
            crate::project_paths::ParsedProjectPaths::new(&project_root, &config_path).map_err(
                |e| napi::Error::from_reason(format!("Failed parsing project paths: {e}")),
            )?;
        let system = SystemConfig::parse_from_project_files(&project_paths).map_err(to_napi)?;
        ProjectConfig::new(&system, options.command.unwrap_or_default(), None)
    }

    /// Parses an inline config the way a user's project would, without the
    /// filesystem or the process environment: the schema, interpolation
    /// variables and ABI/IDL file bodies are given.
    #[napi(factory)]
    pub fn from_user_api(
        yaml: String,
        options: Option<FromUserApiOptions>,
    ) -> napi::Result<ProjectConfig> {
        let options = options.unwrap_or_default();
        let system = SystemConfig::parse_yaml(
            &yaml,
            options.schema.as_deref(),
            &options.env.unwrap_or_default(),
            &options.files.unwrap_or_default(),
        )
        .map_err(to_napi)?;
        let indexer_types = if options.with_indexer_types.unwrap_or(false) {
            let template = crate::codegen::codegen_templates::ProjectTemplate::from_config(&system)
                .map_err(|e| {
                    napi::Error::from_reason(format!("Failed generating indexer types: {e:#}"))
                })?;
            Some(template.indexer_types_dts().to_string())
        } else {
            None
        };
        ProjectConfig::new(&system, options.command.unwrap_or_default(), indexer_types)
    }

    /// The same config, driving only `chainIds`: what an `envio start
    /// --chain` process loads.
    #[napi]
    pub fn isolate(&self, chain_ids: Vec<i64>) -> napi::Result<ProjectConfig> {
        let command = CommandFields {
            isolated_chains: Some(chain_ids),
            ..self.command.clone()
        };
        let inner = IndexerConfig::from_record((*self.record).clone(), &command, &self.env)
            .map_err(to_napi)?;
        Ok(ProjectConfig {
            inner: Arc::new(inner),
            record: self.record.clone(),
            command,
            env: self.env.clone(),
            indexer_types: self.indexer_types.clone(),
        })
    }

    /// What JavaScript reads off the config.
    #[napi]
    pub fn host(&self) -> napi::Result<Value> {
        serde_json::to_value(&self.inner.host)
            .map_err(|error| napi::Error::from_reason(format!("{error}")))
    }

    /// The generated `.envio/types.d.ts`, when `fromUserApi` asked for it.
    #[napi(getter)]
    pub fn indexer_types(&self) -> Option<String> {
        self.indexer_types.clone()
    }
}

impl ProjectConfig {
    fn new(
        system: &SystemConfig,
        command: CommandFields,
        indexer_types: Option<String>,
    ) -> napi::Result<ProjectConfig> {
        let record = system
            .public_config_value()
            .map_err(|e| napi::Error::from_reason(format!("Failed serializing config: {e}")))?;
        let env = read_env()?;
        let inner = IndexerConfig::from_record(record.clone(), &command, &env).map_err(to_napi)?;
        Ok(ProjectConfig {
            inner: Arc::new(inner),
            record: Arc::new(record),
            command,
            env: Arc::new(env),
            indexer_types,
        })
    }
}

// --- The stored record's shape, as the runtime reads it. ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicConfig {
    name: String,
    description: Option<String>,
    handlers: Option<String>,
    full_batch_size: Option<u32>,
    rollback_on_reorg: Option<bool>,
    #[serde(default)]
    save_full_history: bool,
    #[serde(default)]
    raw_events: bool,
    chain_id_mode: Option<Value>,
    default_cross_chain: Option<bool>,
    storage: StorageJson,
    evm: Option<EcosystemJson>,
    fuel: Option<EcosystemJson>,
    svm: Option<EcosystemJson>,
    #[serde(default)]
    enums: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    entities: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageJson {
    postgres: bool,
    #[serde(default)]
    clickhouse: bool,
    postgres_column_name_format: Option<String>,
    clickhouse_column_name_format: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EcosystemJson {
    chains: Vec<ChainJson>,
    #[serde(default)]
    contracts: BTreeMap<String, ContractJson>,
    /// SVM's name for its contracts.
    #[serde(default)]
    programs: BTreeMap<String, ContractJson>,
    address_format: Option<String>,
    #[serde(default)]
    global_block_fields: Vec<String>,
    #[serde(default)]
    global_transaction_fields: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChainJson {
    name: String,
    id: i64,
    start_block: StartBlock,
    end_block: Option<i64>,
    max_reorg_depth: Option<i64>,
    #[serde(default)]
    block_lag: i64,
    #[serde(default)]
    block_throttle: i64,
    hypersync: Option<String>,
    #[serde(default)]
    rpcs: Vec<RpcJson>,
    #[serde(default)]
    contracts: BTreeMap<String, ChainContractJson>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcJson {
    url: String,
    #[serde(rename = "for")]
    source_for: String,
    ws: Option<String>,
    headers: Option<HashMap<String, String>>,
    initial_block_interval: Option<u32>,
    backoff_multiplicative: Option<f64>,
    acceleration_additive: Option<u32>,
    interval_ceiling: Option<u32>,
    backoff_millis: Option<u32>,
    fallback_stall_timeout: Option<u32>,
    query_timeout_millis: Option<u32>,
    polling_interval: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChainContractJson {
    #[serde(default)]
    addresses: Vec<String>,
    start_block: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContractJson {
    abi: Value,
    handler: Option<String>,
    #[serde(default)]
    events: Vec<EventJson>,
    svm_abi: Option<SvmAbiJson>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SvmAbiJson {
    #[serde(default)]
    defined_types: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventJson {
    name: String,
    sighash: Option<String>,
    #[serde(default)]
    params: Vec<ParamJson>,
    kind: Option<String>,
    block_fields: Option<Vec<String>>,
    transaction_fields: Option<Vec<String>>,
    svm: Option<Value>,
}

/// An EVM event param, `indexed` and `components` spelled out.
#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ParamJson {
    pub(crate) name: String,
    pub(crate) abi_type: String,
    #[serde(default)]
    pub(crate) indexed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) components: Option<Vec<ParamJson>>,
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
    pub(crate) should_rollback_on_reorg: bool,
    pub(crate) should_save_full_history: bool,
    pub(crate) enable_raw_events: bool,
    /// False when `disable_default_cross_chain: true`: the default for
    /// effects that don't state their own.
    pub(crate) default_cross_chain: bool,
    pub(crate) batch_size: u32,
    pub(crate) chain_id_mode: Value,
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
    pub(crate) entities: Vec<Value>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct HostStorage {
    postgres: bool,
    clickhouse: bool,
    postgres_column_name_format: String,
    clickhouse_column_name_format: String,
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
    pub(crate) svm_defined_types: Option<Value>,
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
    pub(crate) svm: Option<Value>,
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
    sources: HostSources,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostChainContract {
    pub(crate) name: String,
    pub(crate) addresses: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_block: Option<i64>,
}

/// The sources config.yaml names for a chain, as Rust makes them.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct HostSources {
    #[serde(skip_serializing_if = "Option::is_none")]
    hyper_sync: Option<String>,
    rpcs: Vec<HostRpc>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct HostRpc {
    url: String,
    source_for: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    ws: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    headers: Option<BTreeMap<String, String>>,
    /// With the environment's overrides applied.
    sync_config: HostRpcSync,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct HostRpcSync {
    #[serde(skip_serializing_if = "Option::is_none")]
    initial_block_interval: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backoff_multiplicative: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    acceleration_additive: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interval_ceiling: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backoff_millis: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    query_timeout_millis: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fallback_stall_timeout: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    polling_interval: Option<u32>,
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

impl IndexerConfig {
    #[cfg(test)]
    pub(crate) fn new(
        system: &SystemConfig,
        command: &CommandFields,
        env: &IndexerEnv,
    ) -> Result<Self> {
        Self::from_record(system.public_config_value()?, command, env)
    }

    /// Decodes the `envio_info` record, chains included.
    fn from_record(record: Value, command: &CommandFields, env: &IndexerEnv) -> Result<Self> {
        let schema = Schema::from_config_value(&record)?;
        let config: PublicConfig =
            serde_json::from_value(record.clone()).context("Invalid indexer config")?;
        let (ecosystem, ecosystem_json) = match (config.evm, config.fuel, config.svm) {
            (Some(evm), None, None) => (Ecosystem::Evm, evm),
            (None, Some(fuel), None) => (Ecosystem::Fuel, fuel),
            (None, None, Some(svm)) => (Ecosystem::Svm, svm),
            _ => bail!("Invalid indexer config: expected exactly one of evm, fuel or svm"),
        };
        let lowercase_addresses = ecosystem_json.address_format.as_deref() == Some("lowercase");
        let declared = match ecosystem {
            Ecosystem::Svm => &ecosystem_json.programs,
            Ecosystem::Evm | Ecosystem::Fuel => &ecosystem_json.contracts,
        };
        let declared_names: Vec<String> = declared.keys().map(|name| name.capitalize()).collect();
        let contract_events = declared
            .iter()
            .map(|(name, contract)| {
                let events = contract
                    .events
                    .iter()
                    .map(|event| {
                        Ok(ConfigEvent {
                            name: event.name.clone(),
                            svm: event
                                .svm
                                .clone()
                                .map(serde_json::from_value)
                                .transpose()
                                .with_context(|| {
                                    format!("Invalid indexer config: {name}.{}", event.name)
                                })?,
                        })
                    })
                    .collect::<Result<Vec<_>>>()?;
                Ok((name.capitalize(), events))
            })
            .collect::<Result<BTreeMap<_, _>>>()?;

        let all_chains: Vec<Chain> = ecosystem_json
            .chains
            .iter()
            .map(|chain| Chain {
                id: chain.id,
                start_block: chain.start_block,
                end_block: chain.end_block,
                max_reorg_depth: max_reorg_depth(ecosystem, chain.max_reorg_depth),
                block_lag: chain.block_lag,
                block_throttle: chain.block_throttle,
                // Fuel and SVM chains are only ever fetched from HyperSync.
                powered_by_hyper_sync: ecosystem != Ecosystem::Evm || chain.hypersync.is_some(),
                contracts: declared_names
                    .iter()
                    // An SVM program the config left off a chain has nothing
                    // to index there, and no dynamic registration can add it
                    // later.
                    .filter(|name| {
                        ecosystem != Ecosystem::Svm || chain.contracts.contains_key(*name)
                    })
                    .map(|name| {
                        let on_chain = chain.contracts.get(name);
                        Contract {
                            name: name.clone(),
                            addresses: on_chain
                                .map(|contract| contract.addresses.clone())
                                .unwrap_or_default(),
                            start_block: on_chain.and_then(|contract| contract.start_block),
                        }
                    })
                    .collect(),
            })
            .collect();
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
        // In config order, so a repeated `--chain` collapses.
        let chains: Vec<Chain> = all_chains
            .into_iter()
            .filter(|chain| is_driven(chain.id))
            .collect();

        let sources: HashMap<i64, ChainSourcesConfig> = ecosystem_json
            .chains
            .iter()
            .filter(|chain| is_driven(chain.id))
            .map(|chain| {
                Ok((
                    chain.id,
                    chain_sources(chain, ecosystem, env, env.max_partition_size)?,
                ))
            })
            .collect::<Result<_>>()?;

        let (global_block_fields, global_transaction_fields) = (
            &ecosystem_json.global_block_fields,
            &ecosystem_json.global_transaction_fields,
        );
        let contracts: Vec<HostContract> = declared
            .iter()
            .map(|(name, contract)| HostContract {
                name: name.capitalize(),
                abi: contract.abi.clone(),
                handler: contract.handler.clone(),
                events: contract
                    .events
                    .iter()
                    .map(|event| HostEvent {
                        name: event.name.clone(),
                        sighash: event.sighash.clone(),
                        params: event.params.clone(),
                        kind: event.kind.clone(),
                        block_fields: match ecosystem {
                            Ecosystem::Evm => ordered_set(
                                ALWAYS_SELECTED_BLOCK_FIELDS.into_iter().chain(
                                    event
                                        .block_fields
                                        .as_ref()
                                        .unwrap_or(global_block_fields)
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
                                    .unwrap_or(global_transaction_fields)
                                    .iter()
                                    .map(String::as_str),
                            ),
                            Ecosystem::Fuel | Ecosystem::Svm => vec![],
                        },
                        svm: event.svm.clone(),
                    })
                    .collect(),
                svm_defined_types: contract
                    .svm_abi
                    .as_ref()
                    .map(|svm_abi| svm_abi.defined_types.clone()),
            })
            .collect();

        let host_chains: Vec<HostChain> = ecosystem_json
            .chains
            .iter()
            .filter(|chain| is_driven(chain.id))
            .map(|chain| {
                let config_chain = chains
                    .iter()
                    .find(|config_chain| config_chain.id == chain.id)
                    .expect("every driven chain is decoded");
                HostChain {
                    id: chain.id,
                    name: chain.name.clone(),
                    start_block: chain.start_block,
                    end_block: chain.end_block,
                    contracts: config_chain
                        .contracts
                        .iter()
                        .map(|contract| HostChainContract {
                            name: contract.name.clone(),
                            addresses: contract.addresses.clone(),
                            start_block: contract.start_block,
                        })
                        .collect(),
                    sources: host_sources(chain, env),
                }
            })
            .collect();

        let format =
            |format: &Option<String>| format.clone().unwrap_or_else(|| "original".to_string());
        let host = HostConfig {
            name: config.name,
            description: config.description,
            handlers: config
                .handlers
                .unwrap_or_else(|| "src/handlers".to_string()),
            ecosystem: ecosystem_name(ecosystem),
            is_dev: command.is_dev.unwrap_or(false),
            isolated,
            should_rollback_on_reorg: config.rollback_on_reorg.unwrap_or(true),
            should_save_full_history: config.save_full_history,
            enable_raw_events: config.raw_events,
            default_cross_chain: config.default_cross_chain.unwrap_or(true),
            batch_size: config.full_batch_size.unwrap_or(5000),
            chain_id_mode: config
                .chain_id_mode
                .unwrap_or(Value::String("int32".to_string())),
            lowercase_addresses,
            storage: HostStorage {
                postgres: config.storage.postgres,
                clickhouse: config.storage.clickhouse,
                postgres_column_name_format: format(&config.storage.postgres_column_name_format),
                clickhouse_column_name_format: format(
                    &config.storage.clickhouse_column_name_format,
                ),
            },
            contracts,
            contract_names: contract_names.clone(),
            chains: host_chains,
            enums: config.enums,
            entities: config.entities,
        };

        Ok(IndexerConfig {
            startup: StartupConfig {
                ecosystem,
                chains,
                isolated,
                contract_names,
                contract_events,
                envio_info: envio_info_of(record),
                lowercase_addresses,
                has_clickhouse: config.storage.clickhouse,
                project_flags: command.project_flags.clone().unwrap_or_default(),
            },
            schema: Arc::new(schema),
            sources,
            host,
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
fn rpc_sync(rpc: &RpcJson, env: &IndexerEnv) -> HostRpcSync {
    HostRpcSync {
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
        fallback_stall_timeout: rpc.fallback_stall_timeout,
        polling_interval: rpc.polling_interval,
    }
}

fn host_sources(chain: &ChainJson, env: &IndexerEnv) -> HostSources {
    HostSources {
        hyper_sync: chain.hypersync.clone(),
        rpcs: chain
            .rpcs
            .iter()
            .map(|rpc| HostRpc {
                url: rpc.url.clone(),
                source_for: match rpc.source_for.as_str() {
                    "fallback" => "Fallback",
                    "realtime" => "Realtime",
                    _ => "Sync",
                },
                ws: rpc.ws.clone(),
                headers: rpc
                    .headers
                    .as_ref()
                    .map(|headers| headers.clone().into_iter().collect()),
                sync_config: rpc_sync(rpc, env),
            })
            .collect(),
    }
}

/// The sources Rust makes for a chain, `maxAddressesPerRequest` per
/// `eth_getLogs`.
fn chain_sources(
    chain: &ChainJson,
    ecosystem: Ecosystem,
    env: &IndexerEnv,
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
            let sync = rpc_sync(rpc, env);
            Ok(RpcOptions {
                url: rpc.url.clone(),
                source_for: source_for(&rpc.source_for)?,
                ws: rpc.ws.clone(),
                headers: rpc.headers.clone(),
                sync_config: RpcSyncOptions {
                    initial_block_interval: sync.initial_block_interval,
                    backoff_multiplicative: sync.backoff_multiplicative,
                    acceleration_additive: sync.acceleration_additive,
                    interval_ceiling: sync.interval_ceiling,
                    backoff_millis: sync.backoff_millis,
                    query_timeout_millis: sync.query_timeout_millis,
                    polling_interval: sync.polling_interval,
                },
            })
        })
        .collect::<Result<_>>()?;
    Ok(ChainSourcesConfig {
        chain_id: chain.id,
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
    use serde_json::json;

    pub(crate) fn test_env() -> IndexerEnv {
        IndexerEnv::read(
            &|_| None,
            Terminal {
                stdout_is_tty: false,
            },
        )
        .unwrap()
    }

    pub(crate) fn config_of(yaml: &str, schema: &str, command: CommandFields) -> IndexerConfig {
        let system =
            SystemConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &HashMap::new()).unwrap();
        IndexerConfig::new(&system, &command, &test_env()).unwrap()
    }

    /// What starting reads off `yaml`, with no schema and no command flags.
    pub(crate) fn startup_of(yaml: &str) -> StartupConfig {
        config_of(yaml, "", CommandFields::default()).startup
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
        let system = SystemConfig::parse_yaml(
            &TWO_CHAINS.replace("disable_default_cross_chain: true\n", ""),
            Some("type Counter { id: ID! }"),
            &HashMap::new(),
            &HashMap::new(),
        )
        .unwrap();
        let error = IndexerConfig::new(
            &system,
            &CommandFields {
                isolated_chains: Some(vec![1]),
                ..CommandFields::default()
            },
            &test_env(),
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
