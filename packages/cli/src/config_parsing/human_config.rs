use crate::config_parsing::entity_parsing::DefaultChainScope;
use crate::utils::normalized_list::{NormalizedList, SingleOrList};
use schemars::{json_schema, JsonSchema, Schema, SchemaGenerator};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, fmt::Display};

impl<T: Clone + JsonSchema> JsonSchema for SingleOrList<T> {
    fn schema_name() -> Cow<'static, str> {
        "SingleOrList".into()
    }

    fn json_schema(gen: &mut SchemaGenerator) -> Schema {
        let t_schema = T::json_schema(gen);
        json_schema!({
          "anyOf": [
            t_schema,
            {
              "type": "array",
              "items": t_schema
            }
          ]
        })
    }

    fn inline_schema() -> bool {
        true
    }
}

pub(crate) type Addresses = NormalizedList<String>;

impl JsonSchema for Addresses {
    fn schema_name() -> Cow<'static, str> {
        "Addresses".into()
    }

    fn json_schema(gen: &mut SchemaGenerator) -> Schema {
        let t_schema = json_schema!({
          "anyOf": [
            String::json_schema(gen),
            usize::json_schema(gen),
          ]
        });
        json_schema!({
          "anyOf": [
            t_schema,
            {
              "type": "array",
              "items": t_schema
            }
          ]
        })
    }

    fn _schemars_private_is_option() -> bool {
        true
    }
}

type ChainId = u64;

/// A chain's configured start block: either a concrete block number or the
/// literal "latest". Config parsing never touches the network, so `Latest`
/// stays unresolved here — it's resolved once at runtime, right before the
/// indexer's first-ever persisted state is written, and never re-resolved
/// on a normal resume (see packages/envio/src/sources/StartBlockResolver.res).
/// Note: this repo's `-r`/`--restart` CLI flag wipes the DB and re-deploys
/// from scratch, so it re-resolves "latest" too — "resume" here means the
/// opposite: recovering from a crash or process restart without `-r`.
#[derive(Debug, Serialize, Clone, Copy, PartialEq, JsonSchema)]
#[serde(untagged)]
pub(crate) enum StartBlock {
    Number(u64),
    Tag(StartBlockTag),
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StartBlockTag {
    Latest,
}

impl StartBlock {
    /// The configured block number; none for "latest", resolved at runtime.
    pub(crate) fn number(self) -> Option<u64> {
        match self {
            StartBlock::Number(block) => Some(block),
            StartBlock::Tag(_) => None,
        }
    }
}

impl Default for StartBlock {
    fn default() -> Self {
        StartBlock::Number(0)
    }
}

// A hand-written impl (instead of relying on `#[derive(Deserialize)]` +
// `#[serde(untagged)]`) so an invalid value gets a specific, actionable error
// - untagged enums otherwise report only "data did not match any variant",
// losing the field path and the reason a value was rejected.
impl<'de> serde::Deserialize<'de> for StartBlock {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct StartBlockVisitor;

        impl serde::de::Visitor<'_> for StartBlockVisitor {
            type Value = StartBlock;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                write!(f, "u64 or the string \"latest\"")
            }

            fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(StartBlock::Number(v))
            }

            fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                u64::try_from(v).map(StartBlock::Number).map_err(|_| {
                    serde::de::Error::invalid_value(serde::de::Unexpected::Signed(v), &self)
                })
            }

            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                if v == "latest" {
                    Ok(StartBlock::Tag(StartBlockTag::Latest))
                } else {
                    Err(serde::de::Error::invalid_value(
                        serde::de::Unexpected::Str(v),
                        &self,
                    ))
                }
            }
        }

        deserializer.deserialize_any(StartBlockVisitor)
    }
}

/// Base configuration fields shared across all ecosystems
#[derive(Debug, Serialize, Deserialize, PartialEq, Clone, JsonSchema)]
pub(crate) struct BaseConfig {
    #[schemars(description = "Name of the project")]
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "Description of the project")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "Custom path to schema.graphql file")]
    pub schema: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Optional relative path to handlers directory for auto-loading. Defaults to \
                       'src/handlers' if not specified."
    )]
    pub handlers: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Target number of events to be processed per batch. Set it to smaller \
                       number if you have many Effect API calls which are slow to resolve and \
                       can't be batched. (Default: 5000)"
    )]
    pub full_batch_size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Where the indexer keeps entities. Postgres is always enabled and keeps \
                       them by default. Set `clickhouse: true` and mark an entity \
                       `@storage(clickhouse: true)` in the schema to keep it in ClickHouse, or \
                       set `clickhouse: {default: true}` to keep every unmarked entity there. \
                       Entities kept only in ClickHouse aren't served over GraphQL."
    )]
    pub storage: Option<StorageConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "Make entities and effect caches per-chain instead of shared across every \
                       chain (recommended). Sharing then becomes explicit — add `@crossChain` to \
                       an entity in schema.graphql or `crossChain: true` to an effect. (default: \
                       false)"
    )]
    pub disable_default_cross_chain: Option<bool>,
}

impl BaseConfig {
    /// Entities and effect caches are shared across chains unless the config
    /// opts out. Decides which entities get an appended chain-id column, so the
    /// schema parser and the validators have to agree on it.
    pub(crate) fn default_chain_scope(&self) -> DefaultChainScope {
        if self.disable_default_cross_chain.unwrap_or(false) {
            DefaultChainScope::PerChain
        } else {
            DefaultChainScope::CrossChain
        }
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct StorageConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub postgres: Option<StorageBackendConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clickhouse: Option<StorageBackendConfig>,
}

#[derive(Debug, Serialize, PartialEq, Clone)]
#[serde(untagged)]
pub(crate) enum StorageBackendConfig {
    Enabled(bool),
    // The object form implies the backend is enabled.
    Options(StorageBackendOptions),
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct StorageBackendOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_name_format: Option<ColumnNameFormat>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
pub(crate) enum ColumnNameFormat {
    #[serde(rename = "original")]
    Original,
    #[serde(rename = "snake_case")]
    SnakeCase,
}

/// How the schema.graphql `Bytes` scalar reaches handlers and storage.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq, Clone, Copy, Default, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum BytesType {
    /// `0x`-prefixed hex strings, stored as text.
    #[default]
    Hex,
    /// `Uint8Array` values, stored as raw bytes (`BYTEA` in Postgres, `String` in ClickHouse).
    Uint8Array,
}

// Hand-rolled instead of #[serde(untagged)]: the untagged derive swallows
// errors from inside the variants, so a typo like `{defautl: true}` would
// surface as "data did not match any variant" instead of the precise
// unknown-field error from StorageBackendOptions.
impl<'de> Deserialize<'de> for StorageBackendConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct BackendVisitor;

        impl<'de> serde::de::Visitor<'de> for BackendVisitor {
            type Value = StorageBackendConfig;

            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a boolean or an options object like `{default: true}`")
            }

            fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(StorageBackendConfig::Enabled(v))
            }

            fn visit_map<A>(self, map: A) -> Result<Self::Value, A::Error>
            where
                A: serde::de::MapAccess<'de>,
            {
                StorageBackendOptions::deserialize(serde::de::value::MapAccessDeserializer::new(
                    map,
                ))
                .map(StorageBackendConfig::Options)
            }
        }

        deserializer.deserialize_any(BackendVisitor)
    }
}

impl StorageBackendConfig {
    pub(crate) fn is_enabled(&self) -> bool {
        match self {
            Self::Enabled(enabled) => *enabled,
            Self::Options(_) => true,
        }
    }

    pub(crate) fn entity_default(&self) -> Option<bool> {
        match self {
            Self::Enabled(_) => None,
            Self::Options(options) => options.default,
        }
    }

    pub(crate) fn column_name_format(&self) -> Option<ColumnNameFormat> {
        match self {
            Self::Enabled(_) => None,
            Self::Options(options) => options.column_name_format,
        }
    }
}

// Hand-rolled JsonSchema so the generated YAML/JSON schema encodes the same
// constraint Storage::resolve enforces at codegen time: Postgres can't be
// disabled. Without this, an IDE validating against the schema would accept
// configs the CLI later rejects.
impl JsonSchema for StorageConfig {
    fn schema_name() -> Cow<'static, str> {
        "StorageConfig".into()
    }

    fn json_schema(_gen: &mut SchemaGenerator) -> Schema {
        let backend = |description: &str, default_description: &str| {
            serde_json::json!({
                "description": description,
                "anyOf": [
                    { "type": ["boolean", "null"] },
                    {
                        "type": "object",
                        "properties": {
                            "default": {
                                "description": default_description,
                                "type": ["boolean", "null"]
                            },
                            "column_name_format": {
                                "description": "How entity fields are reflected in the storage column names. \
                                                `original` keeps the schema.graphql field names as is, \
                                                `snake_case` converts them to snake_case in the database \
                                                while keeping the original casing in the exposed APIs. \
                                                (default: original)",
                                "type": ["string", "null"],
                                "enum": ["original", "snake_case", null]
                            }
                        },
                        "additionalProperties": false
                    }
                ]
            })
        };
        json_schema!({
            "type": "object",
            "properties": {
                "postgres": (backend(
                    "Always enabled. Accepts `true` or an options object.",
                    "Whether entities without an @storage directive are kept here (default: \
                     true, unless `clickhouse: {default: true}` is set)."
                )),
                "clickhouse": (backend(
                    "Whether to enable ClickHouse (default: false). Accepts a boolean or an \
                     options object.",
                    "Whether entities without an @storage directive are kept here (default: \
                     false). Set it together with `postgres: {default: true}` to keep them in \
                     both."
                ))
            },
            "additionalProperties": false,
            "not": {
                "properties": {
                    "postgres": { "const": false }
                },
                "required": ["postgres"]
            }
        })
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GlobalContract<T> {
    #[schemars(description = "A unique project-wide name for this contract (no spaces)")]
    pub name: String,
    #[serde(flatten)]
    pub config: T,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ChainContract<T> {
    #[schemars(
        description = "A unique project-wide name for this contract if events and handler are \
                       defined OR a reference to the name of contract defined globally at the top \
                       level"
    )]
    pub name: String,
    #[schemars(
        description = "A single address or a list of addresses to be indexed. This can be left as \
                       null in the case where this contracts addresses will be registered \
                       dynamically."
    )]
    pub address: Addresses,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(
        description = "The block at which the indexer should start ingesting data for this \
                       specific contract. If not specified, uses the chain start_block. Can be \
                       greater than the chain start_block for more specific indexing."
    )]
    pub start_block: Option<u64>,
    #[serde(flatten)]
    //If this is "None" it should be expected that
    //there is a global config for the contract
    pub config: Option<T>,
}

#[derive(Deserialize)]
pub(crate) struct ConfigDiscriminant {
    pub ecosystem: Option<String>,
}

/// `serde_yaml::to_string` emits hex strings unquoted. yaml-language-server
/// and Prettier then resolve the unquoted scalar as a YAML 1.1 hex integer
/// and round-trip through f64 on save — silently truncating the address.
/// Subsequent runs query HyperSync for a contract that doesn't exist and
/// every event is dropped.
///
/// Must only run on the init write path — `Display` feeds the persisted
/// `config_hash` and quoting there would force a spurious re-migration
/// on every existing user.
pub(crate) fn quote_known_addresses(
    yaml: String,
    addresses: impl IntoIterator<Item = String>,
) -> String {
    let mut unique: Vec<String> = addresses.into_iter().collect();
    unique.sort();
    unique.dedup();

    let mut out = yaml;
    for addr in &unique {
        out = replace_address_at_scalar_boundary(&out, addr);
    }
    out
}

fn replace_address_at_scalar_boundary(yaml: &str, addr: &str) -> String {
    let bytes = yaml.as_bytes();
    let quoted = format!("\"{addr}\"");
    let mut result = String::with_capacity(yaml.len());
    let mut last = 0;
    while let Some(rel) = yaml[last..].find(addr) {
        let start = last + rel;
        let end = start + addr.len();
        let before_ok = start == 0 || matches!(bytes[start - 1], b' ' | b'\t');
        let after_ok =
            end == bytes.len() || matches!(bytes[end], b'\n' | b'\r' | b' ' | b'\t' | b'#');
        if before_ok && after_ok {
            result.push_str(&yaml[last..start]);
            result.push_str(&quoted);
        } else {
            result.push_str(&yaml[last..end]);
        }
        last = end;
    }
    result.push_str(&yaml[last..]);
    result
}

#[derive(Debug)]
pub(crate) enum HumanConfig {
    Evm(evm::HumanConfig),
    Fuel(fuel::HumanConfig),
    Svm(svm::HumanConfig),
}

impl HumanConfig {
    pub(crate) fn get_base_config(&self) -> &BaseConfig {
        match &self {
            HumanConfig::Evm(human_config) => &human_config.base,
            HumanConfig::Fuel(human_config) => &human_config.base,
            HumanConfig::Svm(human_config) => &human_config.base,
        }
    }

    /// Only EVM and Fuel can pick: their existing projects predate raw bytes and
    /// keep hex strings unless they opt in. SVM shipped with `Uint8Array` and has
    /// nothing to keep compatible with.
    pub(crate) fn bytes_type(&self) -> BytesType {
        match &self {
            HumanConfig::Evm(human_config) => human_config.bytes_type.unwrap_or_default(),
            HumanConfig::Fuel(human_config) => human_config.bytes_type.unwrap_or_default(),
            HumanConfig::Svm(_) => BytesType::Uint8Array,
        }
    }

    pub(crate) fn strict_hex_type(&self) -> bool {
        match &self {
            HumanConfig::Evm(human_config) => human_config.strict_hex_type.unwrap_or_default(),
            HumanConfig::Fuel(human_config) => human_config.strict_hex_type.unwrap_or_default(),
            HumanConfig::Svm(_) => false,
        }
    }
}

impl Display for HumanConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}",
            match self {
                HumanConfig::Evm(config) => config.to_string(),
                HumanConfig::Fuel(config) => config.to_string(),
                HumanConfig::Svm(config) => config.to_string(),
            }
        )
    }
}

pub(crate) mod evm {
    use super::{ChainContract, ChainId, GlobalContract, StartBlock};
    use crate::config_parsing::human_config::{BaseConfig, BytesType};
    use schemars::JsonSchema;
    use serde::{Deserialize, Serialize};
    use std::fmt::Display;
    use strum::Display;

    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[schemars(
        title = "Envio Config Schema",
        description = "Schema for a YAML config for an envio indexer"
    )]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HumanConfig {
        #[serde(flatten)]
        pub base: BaseConfig,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Ecosystem of the project.")]
        pub ecosystem: Option<EcosystemTag>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Global contract definitions that must contain all definitions except \
                           addresses. You can share a single handler/abi/event definitions for \
                           contracts across multiple chains."
        )]
        pub contracts: Option<Vec<GlobalContract<ContractConfig>>>,
        #[schemars(
            description = "Configuration of the blockchain chains that the project is deployed on."
        )]
        pub chains: Vec<Chain>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "A flag to indicate if the indexer should rollback to the last known \
                           valid block on a reorg. This currently incurs a performance hit on \
                           historical sync and is recommended to turn this off while developing \
                           (default: true)"
        )]
        pub rollback_on_reorg: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "A flag to indicate if the indexer should save the full history of \
                           events. This is useful for debugging but will increase the size of the \
                           database (default: false)"
        )]
        pub save_full_history: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Select the block and transaction fields to include in all events \
                           globally"
        )]
        pub field_selection: Option<FieldSelection>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "If true, the indexer will store the raw event data in the database. \
                           This is useful for debugging, but will increase the size of the \
                           database and the amount of time it takes to process events (default: \
                           false)"
        )]
        pub raw_events: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Address format for Ethereum addresses: 'checksum' or \
                                  'lowercase' (default: checksum)")]
        pub address_format: Option<AddressFormat>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "How the `Bytes` scalar in schema.graphql is represented. `hex` keeps \
                           0x-prefixed hex strings stored as text, `uint8array` exposes \
                           `Uint8Array` values in handlers and stores raw bytes (BYTEA in \
                           Postgres, String in ClickHouse). (default: hex)"
        )]
        pub bytes_type: Option<BytesType>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "If true, the `Hex` type of bytes params, block and transaction hashes \
                           and `Bytes` fields is `0x${string}` instead of `string` (default: \
                           false)"
        )]
        pub strict_hex_type: Option<bool>,
    }

    #[derive(Debug, Serialize, Deserialize, PartialEq, Clone, JsonSchema)]
    #[serde(rename_all = "lowercase")]
    pub(crate) enum AddressFormat {
        Checksum,
        Lowercase,
    }

    impl Display for HumanConfig {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                f,
                "# yaml-language-server: $schema=./node_modules/envio/evm.schema.json\n{}",
                serde_yaml::to_string(self).expect("Failed to serialize config")
            )
        }
    }

    #[derive(Debug, Serialize, Deserialize, PartialEq, Clone, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct FieldSelection {
        #[schemars(
            description = "The transaction fields to include in the event, or in all events if \
                           applied globally"
        )]
        pub transaction_fields: Option<Vec<TransactionField>>,
        #[schemars(
            description = "The block fields to include in the event, or in all events if applied \
                           globally"
        )]
        pub block_fields: Option<Vec<BlockField>>,
    }

    #[derive(
        Debug,
        Serialize,
        Deserialize,
        PartialEq,
        Eq,
        Hash,
        Clone,
        Display,
        JsonSchema,
        strum::EnumIter,
    )]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    #[strum(serialize_all = "camelCase")]
    pub(crate) enum TransactionField {
        TransactionIndex,
        Hash,
        From,
        To,
        Gas,
        GasPrice,
        MaxPriorityFeePerGas,
        MaxFeePerGas,
        CumulativeGasUsed,
        EffectiveGasPrice,
        GasUsed,
        Input,
        Nonce,
        Value,
        V,
        R,
        S,
        ContractAddress,
        LogsBloom,
        Root,
        Status,
        YParity,
        AccessList,
        MaxFeePerBlobGas,
        BlobVersionedHashes,
        Type,
        L1Fee,
        L1GasPrice,
        L1GasUsed,
        L1FeeScalar,
        GasUsedForL1,
        AuthorizationList,
        // We want to encourage the use of context.chain.id instead
        // ChainId,
        //These values are available by default on the block
        //so no need to allow users to configure these values
        // BlockHash,
        // BlockNumber,
    }

    #[derive(
        Debug,
        Serialize,
        Deserialize,
        PartialEq,
        Eq,
        Hash,
        Clone,
        Display,
        JsonSchema,
        strum::EnumIter,
    )]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    #[strum(serialize_all = "camelCase")]
    pub(crate) enum BlockField {
        ParentHash,
        Nonce,
        Sha3Uncles,
        LogsBloom,
        TransactionsRoot,
        StateRoot,
        ReceiptsRoot,
        Miner,
        Difficulty,
        TotalDifficulty,
        ExtraData,
        Size,
        GasLimit,
        GasUsed,
        Uncles,
        BaseFeePerGas,
        BlobGasUsed,
        ExcessBlobGas,
        ParentBeaconBlockRoot,
        WithdrawalsRoot,
        // Withdrawals, //TODO: allow this field to be selectable (contains an array of rescript record type)
        L1BlockNumber,
        SendCount,
        SendRoot,
        MixHash,
    }

    // Workaround for https://github.com/serde-rs/serde/issues/2231
    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[serde(rename_all = "lowercase", deny_unknown_fields)]
    pub(crate) enum EcosystemTag {
        Evm,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HypersyncConfig {
        #[serde(alias = "endpoint_url")] // TODO: Remove the alias in v3
        #[schemars(
            description = "URL of the HyperSync endpoint (default: The most performant HyperSync \
                           endpoint for the network)"
        )]
        pub url: String,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(rename_all = "lowercase")]
    pub(crate) enum For {
        #[schemars(
            description = "Use RPC as the main data-source for both historical sync and real-time \
                           chain indexing."
        )]
        Sync,
        #[schemars(
            description = "Use RPC as a backup for the main data-source. Currently, it acts as a \
                           fallback when real-time indexing stalls, with potential for more cases \
                           in the future."
        )]
        Fallback,
        #[schemars(
            description = "Use RPC for real-time indexing only. HyperSync will be used for \
                           historical sync, then automatically switch to this RPC once synced for \
                           lower latency."
        )]
        Realtime,
    }

    // `url: ${RPC_URL:-}` with the variable unset leaves an empty YAML value,
    // which is null rather than an empty string. Accept it so the entry can be
    // dropped during resolution instead of failing to deserialize.
    fn deserialize_null_as_empty<'de, D>(deserializer: D) -> Result<String, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        Option::<String>::deserialize(deserializer).map(Option::unwrap_or_default)
    }

    // The runtime reads this through rescript-schema's int, which is an int32.
    // A larger value would pass the u32 field here and then fail at config load
    // with a message that names neither the key nor the chain, so refuse it now
    // where the error can point at the key.
    fn deserialize_min_polling_interval<'de, D>(deserializer: D) -> Result<Option<u32>, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        match Option::<u32>::deserialize(deserializer)? {
            Some(value) if value > i32::MAX as u32 => {
                Err(<D::Error as serde::de::Error>::custom(format!(
                    "min_polling_interval is {value} ms. The maximum is {} ms, which is the \
                     runtime timer range.",
                    i32::MAX
                )))
            }
            value => Ok(value),
        }
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Rpc {
        #[schemars(
            description = "The RPC endpoint URL. An entry whose url is empty, for example \
                           `${RPC_URL:-}` with the variable unset, is ignored."
        )]
        #[serde(deserialize_with = "deserialize_null_as_empty")]
        pub url: String,
        #[schemars(
            description = "Determines if this RPC is for historical sync, real-time chain \
                           indexing, or as a fallback. If not specified, defaults to \"fallback\" \
                           when HyperSync is available for the chain, or \"sync\" otherwise."
        )]
        #[serde(rename = "for", skip_serializing_if = "Option::is_none")]
        pub source_for: Option<For>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Optional WebSocket endpoint URL (wss:// or ws://) for \
                                  real-time block header notifications via \
                                  eth_subscribe(\"newHeads\"). Provides lower latency than HTTP \
                                  polling for detecting new blocks.")]
        pub ws: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Optional HTTP headers sent with every request to this RPC endpoint, \
                           e.g. an Authorization bearer token for gated endpoints. Values support \
                           ${ENV_VAR} interpolation."
        )]
        pub headers: Option<std::collections::BTreeMap<String, String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "The starting interval in range of blocks per query")]
        pub initial_block_interval: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "After an RPC error, how much to scale back the number of blocks \
                           requested at once"
        )]
        pub backoff_multiplicative: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Without RPC errors or timeouts, how much to increase the number of \
                           blocks requested by for the next batch"
        )]
        pub acceleration_additive: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Do not further increase the block interval past this limit")]
        pub interval_ceiling: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "After an error, how long to wait before retrying")]
        pub backoff_millis: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "If a fallback RPC is provided, the amount of time in ms to wait before \
                           kicking off the next provider"
        )]
        pub fallback_stall_timeout: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "How long to wait before cancelling an RPC request")]
        pub query_timeout_millis: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "How frequently (in milliseconds) to check for new blocks in realtime. \
                           Default is 1000ms. Note: Setting this higher than block time does not \
                           reduce RPC usage as every block is still fetched to check for reorgs."
        )]
        pub polling_interval: Option<u32>,
        #[serde(
            skip_serializing_if = "Option::is_none",
            default,
            deserialize_with = "deserialize_min_polling_interval"
        )]
        #[schemars(
            description = "The minimum time in milliseconds between the start of one height poll \
                           request and the start of the next on one RPC source. The default is 0. \
                           A value of 0 lets a new wait poll at once. The maximum is 2147483647, \
                           which is the runtime timer range. The floor applies to every polling \
                           waiter on the source, including a waiter after a rollback. The floor \
                           lengthens the gap that a backoff, a stalled cadence, or a reduced \
                           cadence already sets. It never shortens that gap. The floor does not \
                           apply to a reconnect catch-up poll, which happens at once and sets the \
                           time of the last request. The floor does not apply to the start block \
                           resolution at startup."
        )]
        pub min_polling_interval: Option<u32>,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(untagged)]
    pub(crate) enum RpcSelection {
        Url(String),
        Single(Rpc),
        List(Vec<Rpc>),
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Chain {
        #[schemars(description = "The public blockchain chain ID.")]
        pub id: ChainId,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Excludes the chain from indexing and migrations. Code \
                                  generation is unaffected. For testing, prefer using a test \
                                  framework instead.")]
        pub skip: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "RPC configuration for your indexer. If not specified \
                                  otherwise, for chains supported by HyperSync, RPC serves as a \
                                  fallback for added reliability. For others, it acts as the \
                                  primary data-source. HyperSync offers significant performance \
                                  improvements, up to 2000x faster than traditional RPC.")]
        pub rpc: Option<RpcSelection>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Optional HyperSync Config for additional fine-tuning")]
        pub hypersync_config: Option<HypersyncConfig>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "The number of blocks from the head that the indexer should account for \
                           in case of reorgs."
        )]
        pub max_reorg_depth: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "The number of blocks behind the chain head that the indexer should \
                           lag. Useful for avoiding reorg issues by indexing slightly behind the \
                           tip."
        )]
        pub block_lag: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Once caught up, wait for this many new blocks before fetching them. \
                           Delays new events by up to as many blocks."
        )]
        pub block_throttle: Option<u32>,
        #[schemars(
            description = "The block at which the indexer should start ingesting data, or \
                           \"latest\" to start from the chain's current head block when the \
                           indexer is first deployed. Once resolved, the concrete block is \
                           persisted and reused every time the indexer resumes normally (for \
                           example recovering from a crash), so downtime is backfilled instead \
                           of skipped. Running `envio start`/`dev` with -r (--restart) resets \
                           this like any other config change: \"latest\" resolves again, \
                           against the head at that time."
        )]
        pub start_block: StartBlock,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "The block at which the indexer should terminate.")]
        pub end_block: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "All the contracts that should be indexed on the given chain")]
        pub contracts: Option<Vec<ChainContract<ContractConfig>>>,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct ContractConfig {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Relative path (from config) to a json abi. If this is used then each \
                           configured event should simply be referenced by its name"
        )]
        pub abi_file_path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Optional relative path to a file where handlers are \
                                  registered for the given contract. If not provided, handlers \
                                  can be auto-loaded from src directory.")]
        pub handler: Option<String>,
        #[schemars(description = "A list of events that should be indexed on this contract")]
        pub events: Vec<EventConfig>,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct EventConfig {
        #[schemars(description = "The human readable signature of an event 'eg. \
                                  Transfer(address indexed from, address indexed to, uint256 \
                                  value)' OR a reference to the name of an event in a json ABI \
                                  file defined in your contract config. A provided signature \
                                  will take precedence over what is defined in the json ABI")]
        pub event: String,
        #[schemars(
            description = "Name of the event in the generated types. When ommitted, the \
                           event field will be used. Should be unique per contract"
        )]
        #[serde(skip_serializing_if = "Option::is_none")]
        pub name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Select the block and transaction fields to include in the specific \
                           event"
        )]
        pub field_selection: Option<FieldSelection>,
    }
}

pub(crate) mod fuel {
    use std::fmt::Display;

    use crate::config_parsing::human_config::{BaseConfig, BytesType};

    use super::{ChainContract, ChainId, GlobalContract, StartBlock};
    use schemars::JsonSchema;
    use serde::{Deserialize, Serialize};
    use strum::Display;

    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[schemars(
        title = "Envio Config Schema",
        description = "Schema for a YAML config for an envio indexer"
    )]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HumanConfig {
        #[serde(flatten)]
        pub base: BaseConfig,
        #[schemars(description = "Ecosystem of the project.")]
        pub ecosystem: EcosystemTag,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Global contract definitions that must contain all definitions except \
                           addresses. You can share a single handler/abi/event definitions for \
                           contracts across multiple chains."
        )]
        pub contracts: Option<Vec<GlobalContract<ContractConfig>>>,
        #[schemars(
            description = "Configuration of the blockchain chains that the project is deployed on."
        )]
        pub chains: Vec<Chain>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "If true, the indexer will store the raw event data in the database. \
                           This is useful for debugging, but will increase the size of the \
                           database and the amount of time it takes to process events (default: \
                           false)"
        )]
        pub raw_events: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "How the `Bytes` scalar in schema.graphql is represented. `hex` keeps \
                           0x-prefixed hex strings stored as text, `uint8array` exposes \
                           `Uint8Array` values in handlers and stores raw bytes (BYTEA in \
                           Postgres, String in ClickHouse). (default: hex)"
        )]
        pub bytes_type: Option<BytesType>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "If true, the `Hex` type of bytes params, block and transaction hashes \
                           and `Bytes` fields is `0x${string}` instead of `string` (default: \
                           false)"
        )]
        pub strict_hex_type: Option<bool>,
    }

    impl Display for HumanConfig {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                f,
                "# yaml-language-server: $schema=./node_modules/envio/fuel.schema.json\n{}",
                serde_yaml::to_string(self).expect("Failed to serialize config")
            )
        }
    }

    // Workaround for https://github.com/serde-rs/serde/issues/2231
    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[serde(rename_all = "lowercase", deny_unknown_fields)]
    pub(crate) enum EcosystemTag {
        Fuel,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HyperfuelConfig {
        #[schemars(
            description = "URL of the HyperFuel endpoint (default: The most stable HyperFuel \
                           endpoint for the network)"
        )]
        pub url: String,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Chain {
        #[schemars(description = "Public chain id")]
        pub id: ChainId,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Excludes the chain from indexing and migrations. Code \
                                  generation is unaffected. For testing, prefer using a test \
                                  framework instead.")]
        pub skip: Option<bool>,
        #[schemars(
            description = "The block at which the indexer should start ingesting data, or \
                           \"latest\" to start from the chain's current head block when the \
                           indexer is first deployed. Once resolved, the concrete block is \
                           persisted and reused every time the indexer resumes normally (for \
                           example recovering from a crash), so downtime is backfilled instead \
                           of skipped. Running `envio start`/`dev` with -r (--restart) resets \
                           this like any other config change: \"latest\" resolves again, \
                           against the head at that time."
        )]
        pub start_block: StartBlock,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "The block at which the indexer should terminate.")]
        pub end_block: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Optional HyperFuel Config for additional fine-tuning")]
        pub hyperfuel_config: Option<HyperfuelConfig>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "The number of blocks from the head that the indexer should account for \
                           in case of reorgs."
        )]
        pub max_reorg_depth: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "The number of blocks behind the chain head that the indexer should \
                           lag. Useful for avoiding reorg issues by indexing slightly behind the \
                           tip."
        )]
        pub block_lag: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Once caught up, wait for this many new blocks before fetching them. \
                           Delays new events by up to as many blocks."
        )]
        pub block_throttle: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "All the contracts that should be indexed on the given chain")]
        pub contracts: Option<Vec<ChainContract<ContractConfig>>>,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct ContractConfig {
        #[schemars(description = "Relative path (from config) to a json abi.")]
        pub abi_file_path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Optional relative path to a file where handlers are \
                                  registered for the given contract. If not provided, handlers \
                                  can be auto-loaded from src directory.")]
        pub handler: Option<String>,
        #[schemars(description = "A list of events that should be indexed on this contract")]
        pub events: Vec<EventConfig>,
    }

    #[derive(Debug, Serialize, Clone, Deserialize, PartialEq, JsonSchema, Display)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub(crate) enum EventType {
        LogData,
        Mint,
        Burn,
        Transfer,
        Call,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub(crate) struct EventConfig {
        #[schemars(description = "Name of the event in the generated types")]
        pub name: String,
        #[serde(rename = "type")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Explicitly set the event type you want to index. It's derived from the \
                           event name and fallbacks to LogData."
        )]
        pub type_: Option<EventType>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "An identifier of a logged type from ABI. Used for indexing LogData \
                           receipts. The option can be omitted when the event name matches the \
                           logged struct/enum name."
        )]
        pub log_id: Option<String>,
    }
}

pub(crate) mod svm {
    use std::borrow::Cow;
    use std::fmt::Display;

    use super::{BaseConfig, StartBlock};
    use schemars::{json_schema, JsonSchema, Schema, SchemaGenerator};
    use serde::{de, Deserialize, Serialize};

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HypersyncConfig {
        #[schemars(
            description = "URL of the HyperSync endpoint (defaults to the public endpoint of the \
                           chain id: https://solana.hypersync.xyz for `solana`, \
                           https://solana-devnet.hypersync.xyz for `solana-devnet`)"
        )]
        pub url: String,
    }

    /// Svm clusters have no native numeric chain id, so Envio assigns its own.
    /// These are the ids HyperSync already stamps onto usage rows (HOS-1682);
    /// they are Envio-internal, not a cross-vendor standard.
    pub(crate) const SOLANA_MAINNET_CHAIN_ID: u64 = 7565164;
    pub(crate) const SOLANA_DEVNET_CHAIN_ID: u64 = 7565165;

    /// The chain id of an Svm chain: either a known cluster label or an
    /// explicit number (for private chains, rollups, or custom clusters).
    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(untagged)]
    pub(crate) enum ChainId {
        Label(ChainLabel),
        // The ceiling matches ChainIdMode::resolve: chain ids live in JS
        // numbers downstream, so anything above MAX_SAFE_INTEGER is rejected.
        Id(#[schemars(range(max = 9_007_199_254_740_991u64))] u64),
    }

    #[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, JsonSchema)]
    #[serde(rename_all = "kebab-case")]
    pub(crate) enum ChainLabel {
        Solana,
        SolanaDevnet,
    }

    impl ChainId {
        /// Reads the token a `program_id` mapping key carries. Mirrors the
        /// `id` grammar: a cluster label, or a plain number.
        pub(crate) fn parse(token: &str) -> Option<Self> {
            match token {
                "solana" => Some(Self::Label(ChainLabel::Solana)),
                "solana-devnet" => Some(Self::Label(ChainLabel::SolanaDevnet)),
                _ => token.parse::<u64>().ok().map(Self::Id),
            }
        }

        /// How this chain is named back to the user: the label they can write,
        /// or the number.
        pub(crate) fn token(&self) -> String {
            match self {
                Self::Label(ChainLabel::Solana) => "solana".to_string(),
                Self::Label(ChainLabel::SolanaDevnet) => "solana-devnet".to_string(),
                Self::Id(id) => id.to_string(),
            }
        }

        pub(crate) fn to_u64(&self) -> u64 {
            match self {
                ChainId::Label(ChainLabel::Solana) => SOLANA_MAINNET_CHAIN_ID,
                ChainId::Label(ChainLabel::SolanaDevnet) => SOLANA_DEVNET_CHAIN_ID,
                ChainId::Id(id) => *id,
            }
        }
    }

    /// The public HyperSync endpoint for a cluster Envio knows by id, so
    /// `hypersync_config` can be omitted for Solana mainnet and devnet.
    pub(crate) fn default_hypersync_endpoint(chain_id: u64) -> Option<String> {
        match chain_id {
            SOLANA_MAINNET_CHAIN_ID => Some("https://solana.hypersync.xyz".to_string()),
            SOLANA_DEVNET_CHAIN_ID => Some("https://solana-devnet.hypersync.xyz".to_string()),
            _ => None,
        }
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Chain {
        #[schemars(
            description = "Identifies the Svm cluster: the label \"solana\" (7565164) or \
                           \"solana-devnet\" (7565165), or an explicit number of your choosing \
                           for other clusters (up to Number.MAX_SAFE_INTEGER). Svm has no native \
                           numeric chain id, so the label ids are assigned by Envio and match the \
                           ids used for HyperSync usage attribution."
        )]
        pub id: ChainId,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "Excludes the chain from indexing and migrations. Code \
                                  generation is unaffected. For testing, prefer using a test \
                                  framework instead.")]
        pub skip: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "RPC endpoint URL for the Svm cluster. Accepted but unused: instruction \
                           sync is served by HyperSync."
        )]
        pub rpc: Option<String>,
        #[schemars(
            description = "The slot at which the indexer should start ingesting data, or \
                           \"latest\" to start from the chain's current slot when the indexer \
                           is first deployed. Once resolved, the concrete slot is persisted and \
                           reused every time the indexer resumes normally (for example \
                           recovering from a crash), so downtime is backfilled instead of \
                           skipped. Running `envio start`/`dev` with -r (--restart) resets this \
                           like any other config change: \"latest\" resolves again, against the \
                           head at that time."
        )]
        pub start_slot: StartBlock,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(description = "The slot at which the indexer should terminate.")]
        pub end_slot: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "The number of blocks behind the chain head that the indexer should \
                           lag. Useful for avoiding reorg issues by indexing slightly behind the \
                           tip."
        )]
        pub block_lag: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Once caught up, wait for this many new slots before fetching them. \
                           Delays new instructions by up to as many slots."
        )]
        pub block_throttle: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "HyperSync Config for fetching historical instructions on this chain. \
                           Optional for the `solana` and `solana-devnet` chain ids, which default \
                           to their public HyperSync endpoints; required for any other chain id."
        )]
        pub hypersync_config: Option<HypersyncConfig>,
    }

    /// The program id of one chain: a base58 pubkey, or `_` for a chain the
    /// program is not deployed on.
    #[derive(Debug, Clone, PartialEq)]
    pub(crate) enum ChainProgramId {
        NotDeployed,
        Address(String),
    }

    impl Display for ChainProgramId {
        fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            match self {
                Self::NotDeployed => f.write_str("_"),
                Self::Address(address) => f.write_str(address),
            }
        }
    }

    impl Serialize for ChainProgramId {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            serializer.collect_str(self)
        }
    }

    impl<'de> Deserialize<'de> for ChainProgramId {
        fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            let value = String::deserialize(deserializer)?;
            Ok(match value.as_str() {
                "_" => Self::NotDeployed,
                _ => Self::Address(value),
            })
        }
    }

    /// A program id as written in YAML: one pubkey shared by the only chain, or
    /// one entry per chain. `BTreeMap` orders the entries by chain id token,
    /// which is not the `chains` order — resolution walks `chains` instead, so
    /// diagnostics keep the order the user wrote their chains in.
    #[derive(Debug, Clone, PartialEq)]
    pub(crate) enum ProgramId {
        Single(String),
        PerChain(std::collections::BTreeMap<String, ChainProgramId>),
    }

    impl Serialize for ProgramId {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            match self {
                Self::Single(address) => serializer.serialize_str(address),
                Self::PerChain(map) => map.serialize(serializer),
            }
        }
    }

    impl<'de> Deserialize<'de> for ProgramId {
        fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct ProgramIdVisitor;

            impl<'de> de::Visitor<'de> for ProgramIdVisitor {
                type Value = ProgramId;

                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("a base58 program id, or a mapping of chain id to program id")
                }

                fn visit_str<E: de::Error>(self, value: &str) -> Result<ProgramId, E> {
                    if value == "_" {
                        return Err(de::Error::custom(
                            "`_` marks a chain the program is not deployed on, so it is only \
                             meaningful inside a per-chain `program_id` mapping",
                        ));
                    }
                    Ok(ProgramId::Single(value.to_string()))
                }

                /// A pubkey of nothing but digits is a YAML integer, and one
                /// of nothing but `0`/`1` past a leading digit still has to
                /// reach the base58 check that names it rather than dying as a
                /// type error.
                fn visit_u64<E: de::Error>(self, value: u64) -> Result<ProgramId, E> {
                    self.visit_str(&value.to_string())
                }

                fn visit_i64<E: de::Error>(self, value: i64) -> Result<ProgramId, E> {
                    self.visit_str(&value.to_string())
                }

                fn visit_u128<E: de::Error>(self, value: u128) -> Result<ProgramId, E> {
                    self.visit_str(&value.to_string())
                }

                fn visit_i128<E: de::Error>(self, value: i128) -> Result<ProgramId, E> {
                    self.visit_str(&value.to_string())
                }

                fn visit_map<A: de::MapAccess<'de>>(
                    self,
                    mut map: A,
                ) -> Result<ProgramId, A::Error> {
                    let mut entries = std::collections::BTreeMap::new();
                    while let Some((chain, program_id)) =
                        map.next_entry::<String, ChainProgramId>()?
                    {
                        if entries.insert(chain.clone(), program_id).is_some() {
                            return Err(de::Error::custom(format!(
                                "chain {chain:?} is listed more than once"
                            )));
                        }
                    }
                    Ok(ProgramId::PerChain(entries))
                }
            }

            deserializer.deserialize_any(ProgramIdVisitor)
        }
    }

    impl JsonSchema for ProgramId {
        fn schema_name() -> Cow<'static, str> {
            "SvmProgramId".into()
        }

        fn json_schema(_: &mut SchemaGenerator) -> Schema {
            json_schema!({
                "title": "Program id",
                "description": "Base58-encoded program id (32 bytes).\n\
                    A single value is allowed only when the config defines one chain.\n\
                    With several chains, give a mapping keyed by chain id that names every \
                    one of them; write `_` for a chain the program is not deployed on.",
                "anyOf": [
                    { "type": "string" },
                    {
                        "type": "object",
                        "additionalProperties": { "type": "string" },
                    },
                ],
                "examples": [
                    "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
                    { "solana": "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s", "solana-devnet": "_" },
                ],
            })
        }
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Program {
        #[schemars(
            description = "A unique project-wide name for this program (used in the generated types)."
        )]
        pub name: String,
        #[schemars(
            description = "Base58-encoded program id (32 bytes). A single value is allowed only \
                           when the config defines one chain; with several, give a mapping keyed \
                           by chain id that names every one of them, writing `_` for a chain the \
                           program is not deployed on."
        )]
        pub program_id: ProgramId,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Optional path (relative to config.yaml) to an IDL JSON file (Anchor \
                           0.30+, legacy Anchor, Shank, or Codama). When present, every usable \
                           instruction is in the catalog and `onInstruction` selects by name. \
                           Omit YAML `instructions` to take that catalog as-is. A YAML row \
                           overwrites the IDL instruction of the same name, or adds a name the \
                           IDL did not declare."
        )]
        pub idl: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[schemars(
            description = "Instructions to index. With `idl:`, omit this list to take the full \
                           usable IDL catalog. A row whose name the IDL declares replaces that \
                           instruction, and must spell out `accounts` and `args`; every other row \
                           adds one. Give `accounts` where you want the slots named — an empty \
                           list names none, the same as leaving it out. `args` is not the same \
                           shape: setting it attaches a decoder that also filters, so leaving it \
                           out and setting it to `[]` are different asks."
        )]
        pub instructions: Vec<Instruction>,
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Instruction {
        #[schemars(
            description = "Name of the instruction in the generated types. Should be \
                           unique per program."
        )]
        pub name: String,
        #[schemars(
            description = "0x-prefixed hex instruction-data prefix to dispatch on, of any whole \
                           number of bytes; an 8-byte value matches the standard Anchor \
                           discriminator. The empty prefix, written \"0x\", is carried by every \
                           call, so it is how a row matches every instruction of the program. \
                           This is the form `instruction.discriminator` reads back, so a config \
                           value and a handler comparison are the same string. Every instruction \
                           whose prefix an on-chain call carries \
                           receives it, so a program-wide entry fires alongside a keyed one, and \
                           two entries may share a prefix (say, the layouts before and after a \
                           program upgrade): each decodes with its own `args`, and one whose \
                           layout rejects the data is skipped for that call."
        )]
        pub discriminator: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Optional positional account slots, in the order the program expects \
                           them. The Nth entry names account slot N on the dispatched \
                           instruction; named slots surface as `instruction.accounts.<name>` \
                           when `fields.instruction` includes `accounts`. The raw slots are \
                           available either way, so this only adds the names. Required on a row \
                           that replaces an instruction the IDL declares."
        )]
        pub accounts: Option<Vec<AccountSlot>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(
            description = "Borsh argument schema. Each entry names one arg and gives its type; \
                           the decoder walks the instruction data after the discriminator in \
                           declared order, and a call whose data the layout rejects is skipped. \
                           Setting it is therefore also a filter: `[]` says the instruction takes \
                           no arguments, so only calls carrying nothing past the discriminator \
                           are indexed. Omit it instead to attach no decoder at all — every \
                           matched call is indexed and the payload stays raw, reachable as \
                           `instruction.data`. An `idl` always declares the layout of the \
                           instructions it names, empty included. Required on a row that replaces \
                           an instruction the IDL declares."
        )]
        pub args: Option<Vec<ArgDef>>,
    }

    /// One positional account slot of an instruction.
    #[derive(Debug, Clone, PartialEq)]
    pub(crate) enum AccountSlot {
        /// Holds a position without naming it: never surfaced to a handler,
        /// never filterable. The slots after it keep their positions.
        Unnamed,
        Required(String),
        /// Absent when the call carries no such slot, or fills it with the id
        /// of the program being invoked — the convention Anchor and Codama
        /// both use.
        Optional(String),
    }

    impl AccountSlot {
        pub(crate) fn name(&self) -> Option<&str> {
            match self {
                Self::Unnamed => None,
                Self::Required(name) | Self::Optional(name) => Some(name),
            }
        }

        pub(crate) fn is_optional(&self) -> bool {
            matches!(self, Self::Optional(_))
        }

        /// The YAML slot grammar: `payer`, `?authority`, `_`.
        fn parse(token: &str) -> Result<Self, String> {
            let name = |name: &str| {
                let readable = name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    && name.chars().any(|c| c.is_ascii_alphabetic());
                if readable {
                    Ok(name.to_string())
                } else {
                    Err(format!(
                        "account slot '{token}' is not a name: expected letters, digits and \
                         underscores, at least one of them a letter. Prefix a name with '?' to \
                         mark the slot optional, or write '_' to hold a position without naming \
                         it."
                    ))
                }
            };
            match token {
                "_" => Ok(Self::Unnamed),
                "?_" => Err(
                    "account slot '?_' marks an unnamed slot optional, which nothing can \
                     observe. Write '_' to hold the position, or name the slot."
                        .to_string(),
                ),
                _ => match token.strip_prefix('?') {
                    Some(optional) => Ok(Self::Optional(name(optional)?)),
                    None => Ok(Self::Required(name(token)?)),
                },
            }
        }
    }

    impl Display for AccountSlot {
        fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            match self {
                Self::Unnamed => f.write_str("_"),
                Self::Required(name) => f.write_str(name),
                Self::Optional(name) => write!(f, "?{name}"),
            }
        }
    }

    impl Serialize for AccountSlot {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            serializer.collect_str(self)
        }
    }

    impl<'de> Deserialize<'de> for AccountSlot {
        fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            struct SlotVisitor;

            impl<'de> de::Visitor<'de> for SlotVisitor {
                type Value = AccountSlot;

                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("an account name, `?name` for an optional slot, or `_`")
                }

                fn visit_str<E: de::Error>(self, value: &str) -> Result<AccountSlot, E> {
                    AccountSlot::parse(value).map_err(de::Error::custom)
                }

                /// `- ? authority` and the flow-style `[?authority]` are YAML's
                /// explicit-key syntax, which parses as a one-entry mapping with
                /// no value rather than as the string a reader sees.
                fn visit_map<A: de::MapAccess<'de>>(
                    self,
                    mut map: A,
                ) -> Result<AccountSlot, A::Error> {
                    let Some((name, value)) = map.next_entry::<String, Option<de::IgnoredAny>>()?
                    else {
                        return Err(de::Error::custom(
                            "expected an account name, got an empty mapping",
                        ));
                    };
                    if value.is_some() || map.next_key::<de::IgnoredAny>()?.is_some() {
                        return Err(de::Error::custom(format!(
                            "expected an account name, got a mapping. To mark '{name}' optional, \
                             write \"?{name}\"."
                        )));
                    }
                    AccountSlot::parse(&format!("?{name}")).map_err(de::Error::custom)
                }
            }

            deserializer.deserialize_any(SlotVisitor)
        }
    }

    impl JsonSchema for AccountSlot {
        fn schema_name() -> Cow<'static, str> {
            "SvmAccountSlot".into()
        }

        fn json_schema(_: &mut SchemaGenerator) -> Schema {
            json_schema!({
                "title": "Account slot",
                "description": "One positional account slot of the instruction.\n\
                    - `payer` names a slot the call always carries; it surfaces as \
                    `instruction.accounts.payer`.\n\
                    - `?authority` names an optional slot: the key is absent from \
                    `instruction.accounts` when the call leaves the slot out or fills it with \
                    the program id.\n\
                    - `_` holds a position without naming it, so the slots after it keep \
                    theirs. It is never surfaced and never filterable, and the list may not \
                    end with one.",
                "type": "string",
                "pattern": "^(?:_|\\??[A-Za-z0-9_]*[A-Za-z][A-Za-z0-9_]*)$",
                "examples": ["payer", "?authority", "_"],
            })
        }
    }

    /// One named argument of an instruction. Mirrors
    /// `hypersync_client_solana::decode::NamedField`.
    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct ArgDef {
        #[schemars(description = "Field name as it appears on the decoded args object.")]
        pub name: String,
        #[serde(rename = "type")]
        #[schemars(description = "Borsh type of this field.")]
        pub ty: ArgType,
    }

    /// Elements an `array` may declare. The decoder preallocates from this
    /// length rather than from the bytes on the wire, so an unbounded one is an
    /// out-of-memory abort on every matched instruction, not a decode failure.
    pub(crate) const MAX_ARRAY_LEN: usize = 65_536;

    /// Borsh selects an enum variant with a one-byte tag, so a variant past
    /// this many is unreachable.
    pub(crate) const MAX_ENUM_VARIANTS: usize = 256;

    /// The names a bare string may take, in the order they are offered back
    /// when one is misspelled.
    const PRIMITIVE_NAMES: &str = "bool, u8, u16, u32, u64, u128, i8, i16, i32, i64, i128, f32, \
                                   f64, string, bytes, pubkey, publicKey";
    /// The keys a one-key mapping may take. `defined` is deliberately absent;
    /// see `ArgComposite::Defined`.
    const COMPOSITE_NAMES: &str = "option, vec, array, struct, enum";

    /// User-facing Borsh type grammar. Mirrors
    /// `hypersync_client_solana::decode::FieldType`. The YAML accepts either:
    /// - A bare string for a primitive (`u64`, `pubkey`, `bool`, ...).
    /// - A one-key mapping for a composite (`{ vec: u8 }`, `{ option: pubkey }`,
    ///   `{ array: [u8, 32] }`, `{ struct: [...] }`, `{ enum: [...] }`).
    ///
    /// A nominal type is declared inline with `struct` / `enum` at the field
    /// that uses it. There is no way to name one and refer to it: attach an
    /// `idl` to the program when its types are shared between instructions.
    #[derive(Debug, Serialize, Clone, PartialEq, JsonSchema)]
    #[serde(untagged)]
    pub(crate) enum ArgType {
        Primitive(ArgPrimitive),
        Composite(ArgComposite),
    }

    /// Hand-written so a misspelled type is answered with the names it could
    /// have been. `#[serde(untagged)]` would report only that the value
    /// matched no variant, naming neither the type nor the alternatives.
    impl<'de> Deserialize<'de> for ArgType {
        fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            deserializer.deserialize_any(ArgTypeVisitor)
        }
    }

    struct ArgTypeVisitor;

    impl<'de> serde::de::Visitor<'de> for ArgTypeVisitor {
        type Value = ArgType;

        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            write!(f, "a Borsh type")
        }

        fn visit_str<E: serde::de::Error>(self, name: &str) -> Result<ArgType, E> {
            let as_primitive: serde::de::value::StrDeserializer<E> =
                serde::de::IntoDeserializer::into_deserializer(name);
            ArgPrimitive::deserialize(as_primitive)
                .map(ArgType::Primitive)
                .map_err(|_: E| {
                    E::custom(format!(
                        "unknown type '{name}', expected one of {PRIMITIVE_NAMES}, or a composite \
                         such as {{vec: u8}}, {{option: pubkey}}, {{array: [u8, 32]}}, {{struct: \
                         [...]}}, {{enum: [...]}}"
                    ))
                })
        }

        fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<ArgType, A::Error> {
            use serde::de::Error;
            let Some(key) = map.next_key::<String>()? else {
                return Err(A::Error::custom(format!(
                    "a composite type needs exactly one of {COMPOSITE_NAMES}"
                )));
            };
            let composite = match key.as_str() {
                "option" => ArgComposite::Option(map.next_value()?),
                "vec" => ArgComposite::Vec(map.next_value()?),
                "array" => {
                    let (ty, len) = map.next_value::<(Box<ArgType>, usize)>()?;
                    ArgComposite::Array(ty, len)
                }
                "struct" => ArgComposite::Struct(map.next_value()?),
                "enum" => ArgComposite::Enum(map.next_value()?),
                "defined" => ArgComposite::Defined(map.next_value()?),
                other => {
                    return Err(A::Error::custom(format!(
                        "unknown composite type '{other}', expected one of {COMPOSITE_NAMES}"
                    )))
                }
            };
            if let Some(extra) = map.next_key::<String>()? {
                return Err(A::Error::custom(format!(
                    "a composite type takes exactly one of {COMPOSITE_NAMES}, got both '{key}' \
                     and '{extra}'"
                )));
            }
            Ok(ArgType::Composite(composite))
        }
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(rename_all = "lowercase")]
    pub(crate) enum ArgPrimitive {
        Bool,
        U8,
        U16,
        U32,
        U64,
        U128,
        I8,
        I16,
        I32,
        I64,
        I128,
        F32,
        F64,
        String,
        Bytes,
        Pubkey,
        #[serde(rename = "publicKey")]
        PublicKey,
    }

    // Deserialized through `ArgTypeVisitor` rather than by serde, so the
    // variant names here only drive serialization and the JSON schema.
    #[derive(Debug, Serialize, Clone, PartialEq, JsonSchema)]
    pub(crate) enum ArgComposite {
        #[serde(rename = "option")]
        Option(Box<ArgType>),
        #[serde(rename = "vec")]
        Vec(Box<ArgType>),
        /// `[ <element type>, <length> ]` — same shape Anchor IDLs use.
        #[serde(rename = "array")]
        Array(Box<ArgType>, usize),
        /// Reference into the program-level `defined_types` registry, which
        /// only an IDL's `types` block ever populates. It exists to carry an
        /// IDL's nominal types through `internal_config.json`, not as part of
        /// the config.yaml grammar, so it stays out of the published JSON
        /// schema and a config naming one is refused.
        #[serde(rename = "defined")]
        #[schemars(skip)]
        Defined(String),
        /// A struct, declared inline at the field that uses it or held in the
        /// `defined_types` registry.
        #[serde(rename = "struct")]
        Struct(Vec<ArgDef>),
        /// An enum, declared inline at the field that uses it or held in the
        /// `defined_types` registry. Borsh selects a variant by its position
        /// here, with a one-byte tag.
        #[serde(rename = "enum")]
        Enum(Vec<ArgEnumVariant>),
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq, JsonSchema)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct ArgEnumVariant {
        pub name: String,
        /// `None` for unit variants; `Some([])` for struct variants with no
        /// fields. The Borsh wire format is identical in both cases (the
        /// 1-byte tag), but the distinction is preserved for round-tripping.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub fields: Option<Vec<ArgDef>>,
    }

    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[schemars(
        title = "Envio Svm Config Schema",
        description = "Schema for a YAML config for an envio Svm indexer"
    )]
    #[serde(deny_unknown_fields)]
    pub(crate) struct HumanConfig {
        #[serde(flatten)]
        pub base: BaseConfig,
        #[schemars(description = "Ecosystem of the project.")]
        pub ecosystem: EcosystemTag,
        #[schemars(
            description = "Configuration of the blockchain chains that the project is deployed on."
        )]
        pub chains: Vec<Chain>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[schemars(
            description = "Solana programs to index. Programs are defined once for the whole \
                           project; `program_id` says where each one lives on every chain."
        )]
        pub programs: Vec<Program>,
    }

    impl Display for HumanConfig {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                f,
                "# yaml-language-server: $schema=./node_modules/envio/svm.schema.json\n{}",
                serde_yaml::to_string(self).expect("Failed to serialize config")
            )
        }
    }

    // Workaround for https://github.com/serde-rs/serde/issues/2231
    #[derive(Debug, Serialize, Deserialize, PartialEq, JsonSchema)]
    #[serde(rename_all = "lowercase", deny_unknown_fields)]
    pub(crate) enum EcosystemTag {
        Svm,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        evm::{ContractConfig, HumanConfig},
        ChainContract, StartBlock,
    };
    use crate::{
        config_parsing::human_config::{fuel, BaseConfig},
        utils::normalized_list::NormalizedList,
    };
    use pretty_assertions::assert_eq;
    use schemars::{schema_for, Schema};
    use std::path::PathBuf;

    #[test]
    fn test_evm_config_schema() {
        let config_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../envio/evm.schema.json");
        let npm_schema: Schema =
            serde_json::from_str(&std::fs::read_to_string(config_path).unwrap()).unwrap();

        let actual_schema = schema_for!(HumanConfig);

        assert_eq!(
            npm_schema, actual_schema,
            "Please run 'make update-generated-docs'"
        );
    }

    #[test]
    fn min_polling_interval_rejects_a_value_above_the_timer_range() {
        // Parsed rather than constructed, so this pins that the key is accepted
        // in the first place, and that a value past the runtime's int32 fails at
        // parse time with a message that names the key.
        let parse = |value: u64| {
            serde_yaml::from_str::<super::evm::Rpc>(&format!(
                "url: https://rpc.example.test\nmin_polling_interval: {value}"
            ))
        };

        assert_eq!(
            (
                parse(2_147_483_647).is_ok(),
                parse(2_147_483_648)
                    .unwrap_err()
                    .to_string()
                    .contains("min_polling_interval"),
            ),
            (true, true)
        );
    }

    /// The slot text is the config's own surface, so what a writer emits has
    /// to read back as the same slots.
    #[test]
    fn svm_account_slots_round_trip_through_yaml() {
        use super::svm::AccountSlot;

        let slots = vec![
            AccountSlot::Required("payer".to_string()),
            AccountSlot::Optional("authority".to_string()),
            AccountSlot::Unnamed,
        ];
        let yaml = serde_yaml::to_string(&slots).unwrap();

        assert_eq!(
            (
                yaml.as_str(),
                serde_yaml::from_str::<Vec<AccountSlot>>(&yaml).unwrap()
            ),
            ("- payer\n- ?authority\n- _\n", slots)
        );
    }

    #[test]
    fn test_fuel_config_schema() {
        let config_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../envio/fuel.schema.json");
        let npm_schema: Schema =
            serde_json::from_str(&std::fs::read_to_string(config_path).unwrap()).unwrap();

        let actual_schema = schema_for!(fuel::HumanConfig);

        assert_eq!(
            npm_schema, actual_schema,
            "Please run 'make update-generated-docs'"
        );
    }

    #[test]
    fn test_svm_config_schema() {
        let config_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../envio/svm.schema.json");
        let npm_schema: Schema =
            serde_json::from_str(&std::fs::read_to_string(config_path).unwrap()).unwrap();

        let actual_schema = schema_for!(super::svm::HumanConfig);

        assert_eq!(
            npm_schema, actual_schema,
            "Please run 'make update-generated-docs'"
        );
    }

    #[test]
    fn bytes_type_is_hex_unless_evm_or_fuel_opt_in_and_always_raw_on_svm() {
        let evm = |extra: &str| {
            super::HumanConfig::Evm(
                serde_yaml::from_str::<HumanConfig>(&format!("name: t\nchains: []\n{extra}"))
                    .unwrap(),
            )
        };
        let fuel = |extra: &str| {
            super::HumanConfig::Fuel(
                serde_yaml::from_str::<fuel::HumanConfig>(&format!(
                    "name: t\necosystem: fuel\nchains: []\n{extra}"
                ))
                .unwrap(),
            )
        };
        let svm = |extra: &str| {
            serde_yaml::from_str::<super::svm::HumanConfig>(&format!(
                "name: t\necosystem: svm\nchains: []\n{extra}"
            ))
            .map(super::HumanConfig::Svm)
            .map(|config: super::HumanConfig| config.bytes_type())
            .map_err(|error: serde_yaml::Error| error.to_string())
        };
        assert_eq!(
            (
                evm("").bytes_type(),
                evm("bytes_type: hex").bytes_type(),
                evm("bytes_type: uint8array").bytes_type(),
                fuel("").bytes_type(),
                fuel("bytes_type: uint8array").bytes_type(),
                svm(""),
                svm("bytes_type: hex"),
                serde_yaml::from_str::<HumanConfig>("name: t\nchains: []\nbytes_type: raw")
                    .map(|_| ())
                    .map_err(|error: serde_yaml::Error| error.to_string()),
            ),
            (
                super::BytesType::Hex,
                super::BytesType::Hex,
                super::BytesType::Uint8Array,
                super::BytesType::Hex,
                super::BytesType::Uint8Array,
                Ok(super::BytesType::Uint8Array),
                Err("unknown field `bytes_type`".to_string()),
                Err(
                    "bytes_type: unknown variant `raw`, expected `hex` or `uint8array` at line 3 \
                     column 13"
                        .to_string()
                ),
            )
        );
    }

    #[test]
    fn strict_hex_type_is_off_unless_evm_or_fuel_opt_in() {
        let evm = |extra: &str| {
            serde_yaml::from_str::<HumanConfig>(&format!("name: t\nchains: []\n{extra}"))
                .map(super::HumanConfig::Evm)
                .map(|config| config.strict_hex_type())
                .map_err(|error| error.to_string())
        };
        let fuel = |extra: &str| {
            serde_yaml::from_str::<fuel::HumanConfig>(&format!(
                "name: t\necosystem: fuel\nchains: []\n{extra}"
            ))
            .map(super::HumanConfig::Fuel)
            .map(|config| config.strict_hex_type())
            .map_err(|error| error.to_string())
        };
        let svm = |extra: &str| {
            serde_yaml::from_str::<super::svm::HumanConfig>(&format!(
                "name: t\necosystem: svm\nchains: []\n{extra}"
            ))
            .map(super::HumanConfig::Svm)
            .map(|config| config.strict_hex_type())
            .map_err(|error| error.to_string())
        };
        assert_eq!(
            [
                evm(""),
                evm("strict_hex_type: false"),
                evm("strict_hex_type: true"),
                fuel(""),
                fuel("strict_hex_type: true"),
                svm(""),
                svm("strict_hex_type: true"),
            ],
            [
                Ok(false),
                Ok(false),
                Ok(true),
                Ok(false),
                Ok(true),
                Ok(false),
                Err("unknown field `strict_hex_type`".to_string()),
            ]
        );
    }

    #[test]
    fn test_flatten_deserialize_local_contract() {
        let yaml = r#"
name: Contract1
handler: ./src/EventHandler.js
address: ["0x2E645469f354BB4F5c8a05B3b30A929361cf77eC"]
events: []
    "#;

        let deserialized: ChainContract<ContractConfig> = serde_yaml::from_str(yaml).unwrap();
        let expected = ChainContract {
            name: "Contract1".to_string(),
            address: NormalizedList::from(vec![
                "0x2E645469f354BB4F5c8a05B3b30A929361cf77eC".to_string()
            ]),
            start_block: None,
            config: Some(ContractConfig {
                abi_file_path: None,
                handler: Some("./src/EventHandler.js".to_string()),
                events: vec![],
            }),
        };

        assert_eq!(expected, deserialized);
    }

    #[test]
    fn test_flatten_deserialize_local_contract_with_no_address() {
        let yaml = r#"
name: Contract1
handler: ./src/EventHandler.js
events: []
    "#;

        let deserialized: ChainContract<ContractConfig> = serde_yaml::from_str(yaml).unwrap();
        let expected = ChainContract {
            name: "Contract1".to_string(),
            address: vec![].into(),
            start_block: None,
            config: Some(ContractConfig {
                abi_file_path: None,
                handler: Some("./src/EventHandler.js".to_string()),
                events: vec![],
            }),
        };

        assert_eq!(expected, deserialized);
    }

    #[test]
    fn test_flatten_deserialize_local_contract_with_single_address() {
        let yaml = r#"
name: Contract1
handler: ./src/EventHandler.js
address: "0x2E645469f354BB4F5c8a05B3b30A929361cf77eC"
events: []
    "#;

        let deserialized: ChainContract<ContractConfig> = serde_yaml::from_str(yaml).unwrap();
        let expected = ChainContract {
            name: "Contract1".to_string(),
            address: vec!["0x2E645469f354BB4F5c8a05B3b30A929361cf77eC".to_string()].into(),
            start_block: None,
            config: Some(ContractConfig {
                abi_file_path: None,
                handler: Some("./src/EventHandler.js".to_string()),
                events: vec![],
            }),
        };

        assert_eq!(expected, deserialized);
    }

    #[test]
    fn test_flatten_deserialize_global_contract() {
        let yaml = r#"
name: Contract1
address: ["0x2E645469f354BB4F5c8a05B3b30A929361cf77eC"]
    "#;

        let deserialized: ChainContract<ContractConfig> = serde_yaml::from_str(yaml).unwrap();
        let expected = ChainContract {
            name: "Contract1".to_string(),
            address: NormalizedList::from(vec![
                "0x2E645469f354BB4F5c8a05B3b30A929361cf77eC".to_string()
            ]),
            start_block: None,
            config: None,
        };

        assert_eq!(expected, deserialized);
    }

    #[test]
    fn deserialize_address() {
        let no_address = r#"null"#;
        let deserialized: NormalizedList<String> = serde_json::from_str(no_address).unwrap();
        assert_eq!(deserialized, NormalizedList::from(vec![]));

        let single_address = r#""0x123""#;
        let deserialized: NormalizedList<String> = serde_json::from_str(single_address).unwrap();
        assert_eq!(
            deserialized,
            NormalizedList::from(vec!["0x123".to_string()])
        );

        let multi_address = r#"["0x123", "0x456"]"#;
        let deserialized: NormalizedList<String> = serde_json::from_str(multi_address).unwrap();
        assert_eq!(
            deserialized,
            NormalizedList::from(vec!["0x123".to_string(), "0x456".to_string()])
        );
    }

    #[test]
    fn quote_known_addresses_quotes_each_occurrence() {
        let a = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984".to_string();
        let b = "0x4537e328Bf7e4eFA29D05CAeA260D7fE26af9D74".to_string();
        let yaml = format!("address:\n- {a}\nsingle: {b}\n");
        let out = super::quote_known_addresses(yaml, [a.clone(), b.clone()]);
        assert_eq!(out, format!("address:\n- \"{a}\"\nsingle: \"{b}\"\n"));
    }

    #[test]
    fn quote_known_addresses_dedups_repeats() {
        let a = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984".to_string();
        let yaml = format!("address: {a}\n");
        let out = super::quote_known_addresses(yaml, [a.clone(), a.clone()]);
        assert_eq!(out, format!("address: \"{a}\"\n"));
    }

    #[test]
    fn quote_known_addresses_is_idempotent() {
        let a = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984".to_string();
        let yaml = format!("address: {a}\n");
        let once = super::quote_known_addresses(yaml, [a.clone()]);
        let twice = super::quote_known_addresses(once.clone(), [a.clone()]);
        assert_eq!(once, twice);
    }

    #[test]
    fn quote_known_addresses_skips_substring_matches() {
        let a = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984".to_string();
        let yaml = format!("description: see {a}-deployed\naddress: {a}\n");
        let out = super::quote_known_addresses(yaml, [a.clone()]);
        assert_eq!(
            out,
            format!("description: see {a}-deployed\naddress: \"{a}\"\n")
        );
    }

    // Display feeds PersistedState::config_hash; any drift from raw
    // serde_yaml output flips the hash for every existing user on
    // upgrade and triggers a spurious re-migration.
    #[test]
    fn evm_human_config_display_does_not_alter_serde_yaml_output() {
        let yaml = "name: t\nschema: ./s.graphql\ncontracts:\n  - name: C\n    handler: ./h.js\n    events:\n      - event: E\nchains:\n  - id: 1\n    rpc:\n      url: https://x\n    start_block: 0\n    contracts:\n      - name: C\n        address: \"0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984\"\n";
        let cfg: super::evm::HumanConfig = serde_yaml::from_str(yaml).unwrap();
        let out = cfg.to_string();
        let raw = serde_yaml::to_string(&cfg).unwrap();
        let expected =
            format!("# yaml-language-server: $schema=./node_modules/envio/evm.schema.json\n{raw}");
        assert_eq!(
            out, expected,
            "Display output must remain byte-identical for config_hash stability — header and \
             body both."
        );
    }

    #[test]
    fn evm_human_config_display_does_not_alter_serde_yaml_output_for_latest_start_block() {
        let yaml = "name: t\nschema: ./s.graphql\ncontracts:\n  - name: C\n    handler: ./h.js\n    events:\n      - event: E\nchains:\n  - id: 1\n    rpc:\n      url: https://x\n    start_block: latest\n    contracts:\n      - name: C\n        address: \"0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984\"\n";
        let cfg: super::evm::HumanConfig = serde_yaml::from_str(yaml).unwrap();
        let out = cfg.to_string();
        let raw = serde_yaml::to_string(&cfg).unwrap();
        let expected =
            format!("# yaml-language-server: $schema=./node_modules/envio/evm.schema.json\n{raw}");
        assert_eq!(
            out, expected,
            "Display output must remain byte-identical for config_hash stability with a \
             `latest` start block too."
        );
    }

    #[test]
    fn deserializes_fuel_config() {
        let config_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("test/configs/fuel-config.yaml");

        let file_str = std::fs::read_to_string(config_path).unwrap();

        let cfg: fuel::HumanConfig = serde_yaml::from_str(&file_str).unwrap();

        let expected_cfg = fuel::HumanConfig {
            base: BaseConfig {
                name: "Fuel indexer".to_string(),
                description: None,
                schema: None,
                handlers: None,
                full_batch_size: None,
                storage: None,
                disable_default_cross_chain: None,
            },
            ecosystem: fuel::EcosystemTag::Fuel,
            contracts: None,
            raw_events: None,
            bytes_type: None,
            strict_hex_type: None,
            chains: vec![fuel::Chain {
                id: 0,
                skip: None,
                start_block: StartBlock::Number(0),
                end_block: None,
                hyperfuel_config: None,
                max_reorg_depth: None,
                block_lag: None,
                block_throttle: None,
                contracts: Some(vec![ChainContract {
                    name: "Greeter".to_string(),
                    address: "0x4a2ce054e3e94155f7092f7365b212f7f45105b74819c623744ebcc5d065c6ac"
                        .to_string()
                        .into(),
                    start_block: None,
                    config: Some(fuel::ContractConfig {
                        abi_file_path: "../abis/greeter-abi.json".to_string(),
                        handler: Some("./src/EventHandlers.js".to_string()),
                        events: vec![
                            fuel::EventConfig {
                                name: "NewGreeting".to_string(),
                                log_id: None,
                                type_: None,
                            },
                            fuel::EventConfig {
                                name: "ClearGreeting".to_string(),
                                log_id: None,
                                type_: None,
                            },
                        ],
                    }),
                }]),
            }],
        };

        // deserializes fuel config
        assert_eq!(cfg, expected_cfg);
    }

    #[test]
    fn serializes_fuel_config() {
        let cfg = fuel::HumanConfig {
            base: BaseConfig {
                name: "Fuel indexer".to_string(),
                description: None,
                schema: None,
                handlers: None,
                full_batch_size: None,
                storage: None,
                disable_default_cross_chain: None,
            },
            ecosystem: fuel::EcosystemTag::Fuel,
            contracts: None,
            raw_events: None,
            bytes_type: None,
            strict_hex_type: None,
            chains: vec![],
        };

        assert_eq!(
            serde_yaml::to_string(&cfg).unwrap(),
            "name: Fuel indexer\necosystem: fuel\nchains: []\n"
        );
    }

    mod svm_yaml {
        use crate::config_parsing::human_config::svm::*;
        use pretty_assertions::assert_eq;

        const METAPLEX_YAML: &str = r#"
name: metaplex-token-metadata
ecosystem: svm
chains:
  - id: solana
    start_slot: 200000000
    hypersync_config:
      url: https://solana.hypersync.xyz
programs:
  - name: TokenMetadata
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions:
      - name: CreateMetadataAccountV3
        discriminator: "0x21"
      - name: UpdateMetadataAccountV2
        discriminator: "0x0f"
"#;

        #[test]
        fn chain_id_accepts_labels_and_numbers_and_round_trips() {
            let parse_chain = |id_yaml: &str| -> Chain {
                let yaml = format!(
                    "name: x\necosystem: svm\nchains:\n  - id: {id_yaml}\n    start_slot: 0\n"
                );
                let mut cfg: HumanConfig = serde_yaml::from_str(&yaml).unwrap();
                cfg.chains.remove(0)
            };

            let cases = [
                (
                    "solana",
                    ChainId::Label(ChainLabel::Solana),
                    SOLANA_MAINNET_CHAIN_ID,
                ),
                (
                    "solana-devnet",
                    ChainId::Label(ChainLabel::SolanaDevnet),
                    SOLANA_DEVNET_CHAIN_ID,
                ),
                ("42", ChainId::Id(42), 42),
            ];
            for (id_yaml, expected, expected_u64) in cases {
                let chain = parse_chain(id_yaml);
                assert_eq!(chain.id, expected, "parsing id: {id_yaml}");
                assert_eq!(chain.id.to_u64(), expected_u64, "resolving id: {id_yaml}");
                // Round trip: serialization preserves the label-vs-number form.
                let reparsed: Chain =
                    serde_yaml::from_str(&serde_yaml::to_string(&chain).unwrap()).unwrap();
                assert_eq!(reparsed, chain, "round trip for id: {id_yaml}");
            }

            // `id` is required: omitting it is a parse error.
            let missing: Result<HumanConfig, _> =
                serde_yaml::from_str("name: x\necosystem: svm\nchains:\n  - start_slot: 0\n");
            assert!(missing.is_err(), "config without chain id must be rejected");
        }

        #[test]
        fn deserialize_metaplex_yaml() {
            let cfg: HumanConfig = serde_yaml::from_str(METAPLEX_YAML).unwrap();
            assert_eq!(cfg.chains.len(), 1);
            let chain = &cfg.chains[0];
            assert_eq!(
                chain.hypersync_config.as_ref().unwrap().url.as_str(),
                "https://solana.hypersync.xyz"
            );
            assert_eq!(cfg.programs.len(), 1);
            let program = &cfg.programs[0];
            assert_eq!(
                program,
                &Program {
                    name: "TokenMetadata".to_string(),
                    program_id: ProgramId::Single(
                        "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s".to_string()
                    ),
                    idl: None,
                    instructions: vec![
                        Instruction {
                            name: "CreateMetadataAccountV3".to_string(),
                            discriminator: "0x21".to_string(),
                            accounts: None,
                            args: None,
                        },
                        Instruction {
                            name: "UpdateMetadataAccountV2".to_string(),
                            discriminator: "0x0f".to_string(),
                            accounts: None,
                            args: None,
                        },
                    ],
                }
            );
        }
    }

    mod start_block_yaml {
        use super::super::{evm, fuel, svm, StartBlock, StartBlockTag};
        use pretty_assertions::assert_eq;

        #[test]
        fn evm_start_block_accepts_number_and_latest_and_round_trips() {
            let parse = |sb_yaml: &str| -> StartBlock {
                let yaml = format!("name: x\nchains:\n  - id: 1\n    start_block: {sb_yaml}\n");
                let mut cfg: evm::HumanConfig = serde_yaml::from_str(&yaml).unwrap();
                cfg.chains.remove(0).start_block
            };

            assert_eq!(parse("12345"), StartBlock::Number(12345));
            assert_eq!(parse("latest"), StartBlock::Tag(StartBlockTag::Latest));

            for start_block in [
                StartBlock::Number(12345),
                StartBlock::Tag(StartBlockTag::Latest),
            ] {
                let reparsed: StartBlock =
                    serde_yaml::from_str(&serde_yaml::to_string(&start_block).unwrap()).unwrap();
                assert_eq!(reparsed, start_block, "round trip for {start_block:?}");
            }
        }

        #[test]
        fn evm_start_block_rejects_unknown_tag() {
            let yaml = "name: x\nchains:\n  - id: 1\n    start_block: lastest\n";
            let result: Result<evm::HumanConfig, _> = serde_yaml::from_str(yaml);
            assert!(result.is_err(), "a typo'd start_block tag must be rejected");
        }

        #[test]
        fn fuel_start_block_accepts_number_and_latest() {
            let parse = |sb_yaml: &str| -> StartBlock {
                let yaml = format!(
                    "name: x\necosystem: fuel\nchains:\n  - id: 0\n    start_block: {sb_yaml}\n"
                );
                let mut cfg: fuel::HumanConfig = serde_yaml::from_str(&yaml).unwrap();
                cfg.chains.remove(0).start_block
            };

            assert_eq!(parse("12345"), StartBlock::Number(12345));
            assert_eq!(parse("latest"), StartBlock::Tag(StartBlockTag::Latest));
        }

        #[test]
        fn svm_start_slot_accepts_number_and_latest() {
            let parse = |sb_yaml: &str| -> StartBlock {
                let yaml = format!(
                    "name: x\necosystem: svm\nchains:\n  - id: 42\n    start_slot: {sb_yaml}\n"
                );
                let mut cfg: svm::HumanConfig = serde_yaml::from_str(&yaml).unwrap();
                cfg.chains.remove(0).start_slot
            };

            assert_eq!(parse("12345"), StartBlock::Number(12345));
            assert_eq!(parse("latest"), StartBlock::Tag(StartBlockTag::Latest));
        }
    }
}
