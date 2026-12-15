use super::{
    entity_parsing, field_types,
    human_config::{self, ColumnNameFormat, evm::For, svm::AccountSlot},
    numeric::Precision,
    system_config::{
        self, Abi, ChainIdMode, Ecosystem, EventKind, FuelEventKind, SvmAbi, SvmSchemaSource,
        SystemConfig, field_type_to_arg_type, named_field_to_arg_def,
    },
};
use crate::{config_parsing::chain_helpers::Network, utils::text::Capitalize};
use anyhow::{Result, anyhow};
use serde::Serialize;
use std::collections::BTreeMap;

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `skip_serializing_if` passes a reference"
)]
fn is_true(v: &bool) -> bool {
    *v
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `skip_serializing_if` passes a reference"
)]
fn is_false(v: &bool) -> bool {
    !v
}

// Int32 is what every config predating the field implies, so omitting it keeps
// the JSON (and therefore the persisted envio_info fingerprint) byte-identical
// for small-id projects.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `skip_serializing_if` passes a reference"
)]
fn is_default_chain_id_mode(v: &ChainIdMode) -> bool {
    matches!(v, ChainIdMode::Int32)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicConfigJson<'a> {
    pub(crate) version: &'a str,
    pub(crate) name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) handlers: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) full_batch_size: Option<u64>,
    #[serde(skip_serializing_if = "is_true")]
    pub(crate) rollback_on_reorg: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) save_full_history: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) raw_events: bool,
    #[serde(skip_serializing_if = "is_default_chain_id_mode")]
    pub(crate) chain_id_mode: ChainIdMode,
    // Omitted while true, which is what every config predating per-chain
    // entities implies, so those projects keep producing the same JSON and
    // the compat check doesn't ask them to reindex.
    #[serde(skip_serializing_if = "is_true")]
    pub(crate) default_cross_chain: bool,
    pub(crate) storage: StorageConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) evm: Option<EvmConfig<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fuel: Option<FuelConfig<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) svm: Option<SvmConfig<'a>>,
    pub(crate) enums: BTreeMap<String, Vec<String>>,
    pub(crate) entities: Vec<EntityJson>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageConfig {
    pub(crate) postgres: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) clickhouse: bool,
    // How each backend spells appended internal columns (currently only the
    // per-chain chain-id column). Omitted when the backend is disabled or
    // keeps the default `original` format.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) postgres_column_name_format: Option<ColumnNameFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) clickhouse_column_name_format: Option<ColumnNameFormat>,
}

fn non_default_format(backend: system_config::StorageBackend) -> Option<ColumnNameFormat> {
    match backend.column_name_format {
        ColumnNameFormat::Original => None,
        format @ ColumnNameFormat::SnakeCase => Some(format),
    }
}

impl From<&system_config::Storage> for StorageConfig {
    fn from(s: &system_config::Storage) -> Self {
        Self {
            postgres: true,
            clickhouse: s.clickhouse.is_some(),
            postgres_column_name_format: non_default_format(s.postgres),
            clickhouse_column_name_format: s.clickhouse.and_then(non_default_format),
        }
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EntityJson {
    pub(crate) name: String,
    // Emitted only when the entity's resolved scope differs from
    // `defaultCrossChain`, which the runtime falls back to. Repeating the
    // default would diff against every project that predates the field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cross_chain: Option<bool>,
    // Mirrors the user's `@storage(...)` directive verbatim: only the args
    // they wrote are emitted. Without a directive the entity gets the
    // backends marked `default` in config.yaml, stamped here, except when
    // they coincide with the enabled backends: then the field is omitted
    // and the ReScript side falls back to the global storage, keeping the
    // JSON byte-identical for projects predating per-backend `default`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) storage: Option<EntityStorageJson>,
    // `@internal`: stored but never exposed through the GraphQL API. Omitted
    // while false so projects predating the directive keep the same JSON.
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) internal: bool,
    pub(crate) properties: Vec<PropertyJson>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) derived_fields: Vec<DerivedFieldJson>,
    // The JSON key is frozen: this config is persisted to `envio_info` and
    // diffed against the running config on resume, so renaming it would make
    // every deployed indexer with a composite index demand a reset.
    #[serde(rename = "compositeIndices", skip_serializing_if = "Vec::is_empty")]
    pub(crate) composite_indexes: Vec<Vec<CompositeIndexJson>>,
    // Apart from `compositeIndices` rather than a new shape for it, so a
    // project with no `include` keeps producing the JSON it always has.
    #[serde(rename = "coveringIndices", skip_serializing_if = "Vec::is_empty")]
    pub(crate) covering_indexes: Vec<CoveringIndexJson>,
    // A key of its own for the same reason: a project with no `where` keeps
    // the JSON it has, covering indexes included.
    #[serde(rename = "partialIndices", skip_serializing_if = "Vec::is_empty")]
    pub(crate) partial_indexes: Vec<PartialIndexJson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
}

#[derive(Serialize, Debug)]
pub(crate) struct CoveringIndexJson {
    pub(crate) fields: Vec<CompositeIndexJson>,
    pub(crate) include: Vec<String>,
}

#[derive(Serialize, Debug)]
pub(crate) struct PartialIndexJson {
    pub(crate) fields: Vec<CompositeIndexJson>,
    pub(crate) include: Vec<String>,
    #[serde(rename = "where")]
    pub(crate) conditions: Vec<IndexConditionJson>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IndexConditionJson {
    pub(crate) field_name: String,
    pub(crate) operator: entity_parsing::IndexOperator,
    pub(crate) values: Vec<entity_parsing::IndexLiteral>,
}

#[derive(Serialize, Debug)]
pub(crate) struct EntityStorageJson {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) postgres: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) clickhouse: Option<EntityClickHouseStorageJson>,
}

// Mirrors the two forms of the directive's `clickhouse` arg: a boolean or a
// table options object (implying the backend is enabled).
#[derive(Serialize, Debug)]
#[serde(untagged)]
pub(crate) enum EntityClickHouseStorageJson {
    Enabled(bool),
    Options(EntityClickHouseOptionsJson),
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EntityClickHouseOptionsJson {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) partition_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) order_by: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ttl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) skipping_indexes: Option<Vec<EntityClickHouseSkippingIndexJson>>,
}

#[derive(Serialize, Debug)]
pub(crate) struct EntityClickHouseSkippingIndexJson {
    pub(crate) name: String,
    pub(crate) expr: String,
    #[serde(rename = "type")]
    pub(crate) index_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) granularity: Option<u32>,
}

impl From<&entity_parsing::ClickHouseEntityStorage> for EntityClickHouseStorageJson {
    fn from(storage: &entity_parsing::ClickHouseEntityStorage) -> Self {
        match storage {
            entity_parsing::ClickHouseEntityStorage::Enabled(enabled) => Self::Enabled(*enabled),
            entity_parsing::ClickHouseEntityStorage::Options(options) => {
                Self::Options(EntityClickHouseOptionsJson {
                    partition_by: options.partition_by.clone(),
                    order_by: options.order_by.as_ref().map(|columns| {
                        columns
                            .iter()
                            .map(|column| column.field_name().to_string())
                            .collect()
                    }),
                    ttl: options.ttl.clone(),
                    skipping_indexes: options.skipping_indexes.as_ref().map(|indices| {
                        indices
                            .iter()
                            .map(|index| EntityClickHouseSkippingIndexJson {
                                name: index.name.clone(),
                                expr: index.expr.clone(),
                                index_type: index.index_type.clone(),
                                granularity: index.granularity,
                            })
                            .collect()
                    }),
                })
            }
        }
    }
}

#[derive(Debug)]
pub(crate) struct PropertyJson {
    pub(crate) name: String,
    // Per-backend database column names; each is `Some` only when it differs
    // from the default naming the runtime derives from `name` (`name` plus an
    // `_id` suffix for entity references). They can diverge when the backends
    // configure different `column_name_format`s.
    pub(crate) postgres_db_name: Option<String>,
    pub(crate) clickhouse_db_name: Option<String>,
    pub(crate) field_type: field_types::Primitive,
    pub(crate) is_nullable: bool,
    pub(crate) is_array: bool,
    pub(crate) is_index: bool,
    pub(crate) linked_entity: Option<String>,
    pub(crate) description: Option<String>,
}

// The stored shape of a property: its type flattened to a name, with the
// enum it names and the `@config` precision and scale as keys of their own.
// The key order and the type names are frozen: this config is persisted to
// `envio_info` and diffed against the running config on resume.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PropertyRecord<'a> {
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    postgres_db_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clickhouse_db_name: Option<&'a str>,
    #[serde(rename = "type")]
    field_type: PropertyTypeName,
    #[serde(skip_serializing_if = "is_false")]
    is_nullable: bool,
    #[serde(skip_serializing_if = "is_false")]
    is_array: bool,
    #[serde(skip_serializing_if = "is_false")]
    is_index: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    linked_entity: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(rename = "enum")]
    enum_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    precision: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scale: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum PropertyTypeName {
    Boolean,
    String,
    Bytes,
    Int,
    BigInt,
    BigDecimal,
    Float,
    Json,
    Date,
    Enum,
}

impl Serialize for PropertyJson {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use field_types::Primitive;
        let (field_type, enum_name, precision, scale) = match &self.field_type {
            Primitive::Boolean => (PropertyTypeName::Boolean, None, None, None),
            Primitive::String => (PropertyTypeName::String, None, None, None),
            Primitive::Bytes => (PropertyTypeName::Bytes, None, None, None),
            Primitive::Int32 => (PropertyTypeName::Int, None, None, None),
            Primitive::BigInt { precision } => (
                PropertyTypeName::BigInt,
                None,
                precision.map(Precision::get),
                None,
            ),
            Primitive::BigDecimal(config) => (
                PropertyTypeName::BigDecimal,
                None,
                config.map(|(precision, _)| precision.get()),
                config.map(|(_, scale)| scale.get()),
            ),
            Primitive::Number => (PropertyTypeName::Float, None, None, None),
            Primitive::Json => (PropertyTypeName::Json, None, None, None),
            Primitive::Date => (PropertyTypeName::Date, None, None, None),
            Primitive::Enum(name) => (PropertyTypeName::Enum, Some(name.as_str()), None, None),
        };
        PropertyRecord {
            name: &self.name,
            postgres_db_name: self.postgres_db_name.as_deref(),
            clickhouse_db_name: self.clickhouse_db_name.as_deref(),
            field_type,
            is_nullable: self.is_nullable,
            is_array: self.is_array,
            is_index: self.is_index,
            linked_entity: self.linked_entity.as_deref(),
            enum_name,
            precision,
            scale,
            description: self.description.as_deref(),
        }
        .serialize(serializer)
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DerivedFieldJson {
    pub(crate) field_name: String,
    pub(crate) derived_from_entity: String,
    pub(crate) derived_from_field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompositeIndexJson {
    pub(crate) field_name: String,
    #[serde(serialize_with = "serialize_pascal_direction")]
    pub(crate) direction: entity_parsing::IndexFieldDirection,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `serialize_with` passes the field by reference"
)]
fn serialize_pascal_direction<S: serde::Serializer>(
    direction: &entity_parsing::IndexFieldDirection,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(direction.as_pascal_str())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvmConfig<'a> {
    pub(crate) chains: Vec<ChainConfig>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) contracts: BTreeMap<&'a str, ContractConfig>,
    pub(crate) address_format: &'a str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) global_block_fields: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) global_transaction_fields: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FuelConfig<'a> {
    pub(crate) chains: Vec<ChainConfig>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) contracts: BTreeMap<&'a str, ContractConfig>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SvmConfig<'a> {
    pub(crate) chains: Vec<ChainConfig>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) programs: BTreeMap<&'a str, ContractConfig>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RpcConfig {
    pub(crate) url: String,
    #[serde(rename = "for")]
    pub(crate) source_for: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ws: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) headers: Option<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) initial_block_interval: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) backoff_multiplicative: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) acceleration_additive: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) interval_ceiling: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) backoff_millis: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) fallback_stall_timeout: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) query_timeout_millis: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) polling_interval: Option<u32>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChainConfig {
    pub(crate) name: String,
    pub(crate) id: u64,
    pub(crate) start_block: human_config::StartBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) end_block: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) max_reorg_depth: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) block_lag: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) block_throttle: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) hypersync: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) rpcs: Vec<RpcConfig>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) contracts: BTreeMap<String, ChainContractConfig>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChainContractConfig {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) addresses: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_block: Option<u64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EventParam {
    pub(crate) name: String,
    pub(crate) abi_type: String,
    #[serde(skip_serializing_if = "is_false")]
    pub(crate) indexed: bool,
    /// Recursive tuple component metadata. Present only when the top-level type is a
    /// struct / array of structs / nested tuple. Runtime uses this to rebuild named
    /// record shapes from positional decoder output.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) components: Option<Vec<EventParamComponent>>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EventParamComponent {
    /// Component name from the ABI. For unnamed slots in mixed-name tuples the
    /// CLI fills in the positional index (`"0"`, `"1"`, ...) so the runtime
    /// always has a valid record key that matches the codegen'd type.
    pub(crate) name: String,
    pub(crate) abi_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) components: Option<Vec<EventParamComponent>>,
}

/// Walk an `AbiType` to produce the `components` tree that the runtime needs to
/// rebuild named records. Every tuple (Solidity struct, mixed-name, or fully
/// anonymous) emits components so the runtime can remap positional decoder
/// output into a keyed object: unnamed components use their positional index
/// as the key (`"0"`, `"1"`, …).
fn abi_type_to_components(
    ty: &crate::config_parsing::abi_compat::AbiType,
) -> Option<Vec<EventParamComponent>> {
    use crate::config_parsing::abi_compat::AbiType;
    match ty {
        // `AbiTupleField` constructors normalise empty source names to `None`,
        // so `Some(_)` always carries a non-empty identifier.
        AbiType::Tuple(fields) => Some(
            fields
                .iter()
                .enumerate()
                .map(|(i, f)| EventParamComponent {
                    name: f.name.clone().unwrap_or_else(|| i.to_string()),
                    abi_type: f.kind.to_signature_string(),
                    components: abi_type_to_components(&f.kind),
                })
                .collect(),
        ),
        // For arrays, descend into the element type so struct arrays still surface
        // component metadata under the param.
        AbiType::Array(inner) | AbiType::FixedArray(inner, _) => abi_type_to_components(inner),
        AbiType::Bool
        | AbiType::Uint(_)
        | AbiType::Int(_)
        | AbiType::Address
        | AbiType::String
        | AbiType::Bytes
        | AbiType::FixedBytes(_)
        | AbiType::Function => None,
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContractEventItem {
    pub(crate) name: String,
    /// Absent for an anonymous EVM event.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) sighash: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) params: Vec<EventParam>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) block_fields: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) transaction_fields: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) svm: Option<SvmEventItem>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SvmEventItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) discriminator: Option<String>,
    /// Positional account slots, in the order the on-chain program expects.
    /// `[]` means the runtime won't expose `decoded.accounts.<name>`; the
    /// raw `instruction.accounts[i]` array is still available.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) accounts: Vec<SvmAccountSlotItem>,
    /// Borsh args layout. Absent means no decoder is attached, so the runtime
    /// won't expose `decoded.args` and every matched call is delivered with
    /// the raw `instruction.data` hex. Present attaches one, `[]` included:
    /// a call whose data the layout rejects never reaches a handler.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) args: Option<Vec<human_config::svm::ArgDef>>,
}

/// One account slot. An unnamed slot carries neither key, so it reaches the
/// runtime as `{}`: a position to skip over.
#[derive(Serialize, Debug)]
pub(crate) struct SvmAccountSlotItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) name: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) optional: bool,
}

impl From<&AccountSlot> for SvmAccountSlotItem {
    fn from(slot: &AccountSlot) -> Self {
        Self {
            name: slot.name().map(str::to_string),
            optional: slot.is_optional(),
        }
    }
}

/// Program-level Borsh schema metadata. Emitted onto `ContractConfig.svm_abi`
/// when at least one instruction in the program has a resolved schema.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SvmAbiJson {
    /// Nominal-type registry referenced by `ArgComposite::Defined`. The
    /// runtime resolves these once per program at startup.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(crate) defined_types: std::collections::BTreeMap<String, human_config::svm::ArgType>,
    /// `"anchorIdl"` or `"inline"`. Carried for diagnostics; the runtime treats
    /// both identically.
    pub(crate) source: &'static str,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContractConfig {
    pub(crate) abi: Box<serde_json::value::RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) handler: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) events: Vec<ContractEventItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) svm_abi: Option<SvmAbiJson>,
}

fn chain_id_to_name(chain_id: u64, ecosystem: &Ecosystem) -> String {
    use convert_case::{Case, Casing};
    match ecosystem {
        Ecosystem::Evm => Network::from_repr(chain_id)
            .map(|n| n.to_string().to_case(Case::Camel))
            .unwrap_or_else(|| chain_id.to_string()),
        Ecosystem::Fuel | Ecosystem::Svm => chain_id.to_string(),
    }
}

impl SystemConfig {
    /// The config as `envio_info` records it, chains included.
    #[cfg(test)]
    pub(crate) fn to_public_config_json(&self) -> Result<String> {
        Ok(serde_json::to_string_pretty(&self.public_config()?)? + "\n")
    }

    /// The config the runtime reads, chains included: what `envio_info`
    /// records, typed.
    pub(crate) fn public_config(&self) -> Result<PublicConfigJson<'_>> {
        let cfg = self;

        // An array rather than a map keyed by name: JS iterates numeric keys
        // ascending, whatever order they were written in, and the run splits
        // chains across workers in config.yaml order.
        let active_chains: Vec<_> = cfg.chains.values().filter(|c| !c.skip).collect();

        if active_chains.is_empty() {
            return Err(anyhow!(
                "All chains are skipped. At least one chain must be active to run the indexer."
            ));
        }

        let chains: Vec<ChainConfig> = active_chains
            .into_iter()
            .map(|network| {
                let chain_name = chain_id_to_name(network.id, &cfg.get_ecosystem());

                let (hypersync, rpcs) = match &network.sync_source {
                    system_config::DataSource::Evm { main, rpcs } => {
                        let hypersync_url = match main {
                            system_config::MainEvmDataSource::HyperSync {
                                hypersync_endpoint_url,
                            } => Some(hypersync_endpoint_url.clone()),
                            system_config::MainEvmDataSource::Rpc(_) => None,
                        };
                        let rpc_configs: Vec<RpcConfig> = rpcs
                            .iter()
                            .map(|rpc| RpcConfig {
                                url: rpc.url.clone(),
                                source_for: match rpc.source_for {
                                    Some(For::Sync) => "sync",
                                    Some(For::Fallback) => "fallback",
                                    Some(For::Realtime) => "realtime",
                                    None => unreachable!(
                                        "source_for should be resolved by from_evm_network_config"
                                    ),
                                },
                                ws: rpc.ws.clone(),
                                headers: rpc.headers.clone(),
                                initial_block_interval: rpc.initial_block_interval,
                                backoff_multiplicative: rpc.backoff_multiplicative,
                                acceleration_additive: rpc.acceleration_additive,
                                interval_ceiling: rpc.interval_ceiling,
                                backoff_millis: rpc.backoff_millis,
                                fallback_stall_timeout: rpc.fallback_stall_timeout,
                                query_timeout_millis: rpc.query_timeout_millis,
                                polling_interval: rpc.polling_interval,
                            })
                            .collect();
                        (hypersync_url, rpc_configs)
                    }
                    system_config::DataSource::Fuel {
                        hypersync_endpoint_url,
                    } => (Some(hypersync_endpoint_url.clone()), vec![]),
                    system_config::DataSource::Svm {
                        hypersync_endpoint_url,
                    } => (Some(hypersync_endpoint_url.clone()), vec![]),
                };

                let chain_contracts: BTreeMap<String, ChainContractConfig> = network
                    .contracts
                    .iter()
                    .map(|nc| {
                        (
                            nc.name.capitalize(),
                            ChainContractConfig {
                                addresses: nc.addresses.clone(),
                                start_block: nc.start_block,
                            },
                        )
                    })
                    .collect();

                ChainConfig {
                    name: chain_name,
                    id: network.id,
                    start_block: network.start_block,
                    end_block: network.end_block,
                    max_reorg_depth: network.max_reorg_depth,
                    block_lag: network.block_lag,
                    block_throttle: network.block_throttle,
                    hypersync,
                    rpcs,
                    contracts: chain_contracts,
                }
            })
            .collect();

        // Build contracts map
        let contracts: BTreeMap<&str, ContractConfig> =
            cfg.contracts
                .values()
                .map(|contract| -> Result<(&str, ContractConfig)> {
                    let abi_raw = match &contract.abi {
                        Abi::Evm(abi) => {
                            let abi_value: serde_json::Value = serde_json::from_str(&abi.raw)?;
                            let abi_compact = serde_json::to_string(&abi_value)?;
                            serde_json::value::RawValue::from_string(abi_compact)?
                        }
                        Abi::Fuel(abi) => {
                            let abi_value: serde_json::Value = serde_json::from_str(&abi.raw)?;
                            let abi_compact = serde_json::to_string(&abi_value)?;
                            serde_json::value::RawValue::from_string(abi_compact)?
                        }
                        Abi::Svm(_) => serde_json::value::RawValue::from_string("null".into())?,
                    };

                    let events: Vec<ContractEventItem> = contract
                        .events
                        .iter()
                        .map(|e| {
                            let (params, kind, svm) = match &e.kind {
                                EventKind::Params(event_params) => {
                                    let params = event_params
                                        .iter()
                                        .map(|p| EventParam {
                                            name: p.name.clone(),
                                            abi_type: p.kind.to_signature_string(),
                                            indexed: p.indexed,
                                            // Indexed structs/tuples are delivered as keccak256
                                            // topic hashes, not decoded tuples, so the runtime
                                            // can't rebuild a named record from them. Skip the
                                            // component metadata so the decoder takes the legacy
                                            // path and leaves the value as the raw hash.
                                            components: if p.indexed {
                                                None
                                            } else {
                                                abi_type_to_components(&p.kind)
                                            },
                                        })
                                        .collect();
                                    (params, None, None)
                                }
                                EventKind::Fuel(fuel_kind) => {
                                    let kind_str = match fuel_kind {
                                        FuelEventKind::LogData(_) => "logData",
                                        FuelEventKind::Mint => "mint",
                                        FuelEventKind::Burn => "burn",
                                        FuelEventKind::Transfer => "transfer",
                                        FuelEventKind::Call => "call",
                                    };
                                    (vec![], Some(kind_str.to_string()), None)
                                }
                                EventKind::Svm(svm_kind) => {
                                    let svm_item = SvmEventItem {
                                        discriminator: svm_kind.discriminator.clone(),
                                        accounts: svm_kind
                                            .accounts
                                            .iter()
                                            .map(SvmAccountSlotItem::from)
                                            .collect(),
                                        args: svm_kind.args.as_ref().map(|args| {
                                            args.iter().map(named_field_to_arg_def).collect()
                                        }),
                                    };
                                    (vec![], Some("svmInstruction".to_string()), Some(svm_item))
                                }
                            };
                            ContractEventItem {
                                name: e.name.clone(),
                                sighash: e.sighash.clone(),
                                params,
                                kind,
                                block_fields: e.field_selection.as_ref().map(|fs| {
                                    fs.block_fields.iter().map(|f| f.name.clone()).collect()
                                }),
                                transaction_fields: e.field_selection.as_ref().map(|fs| {
                                    fs.transaction_fields
                                        .iter()
                                        .map(|f| f.name.clone())
                                        .collect()
                                }),
                                svm,
                            }
                        })
                        .collect();
                    let svm_abi = match &contract.abi {
                        Abi::Svm(SvmAbi { idl, source }) => Some(SvmAbiJson {
                            defined_types: idl
                                .defined_types
                                .iter()
                                .map(|(name, ty)| (name.clone(), field_type_to_arg_type(ty)))
                                .collect(),
                            source: match source {
                                SvmSchemaSource::AnchorIdl { .. } => "anchorIdl",
                                SvmSchemaSource::Inline => "inline",
                            },
                        }),
                        Abi::Evm(_) | Abi::Fuel(_) => None,
                    };

                    Ok((
                        contract.name.as_str(),
                        ContractConfig {
                            abi: abi_raw,
                            handler: contract.handler_path.clone(),
                            events,
                            svm_abi,
                        },
                    ))
                })
                .collect::<Result<_>>()?;

        // Build ecosystem config
        let (evm, fuel, svm) = match cfg.get_ecosystem() {
            Ecosystem::Evm => (
                Some(EvmConfig {
                    chains,
                    contracts,
                    address_format: if cfg.lowercase_addresses {
                        "lowercase"
                    } else {
                        "checksum"
                    },
                    global_block_fields: cfg
                        .field_selection
                        .block_fields
                        .iter()
                        .map(|f| f.name.clone())
                        .collect(),
                    global_transaction_fields: cfg
                        .field_selection
                        .transaction_fields
                        .iter()
                        .map(|f| f.name.clone())
                        .collect(),
                }),
                None,
                None,
            ),
            Ecosystem::Fuel => (None, Some(FuelConfig { chains, contracts }), None),
            Ecosystem::Svm => (
                None,
                None,
                Some(SvmConfig {
                    chains,
                    programs: contracts,
                }),
            ),
        };

        let enums_json: BTreeMap<String, Vec<String>> = cfg
            .get_gql_enums()
            .iter()
            .map(|e| (e.name.clone(), e.values.clone()))
            .collect();

        let entities_json: Vec<EntityJson> = cfg
            .get_entities()
            .iter()
            .map(|entity| {
                let postgres_fields: Vec<field_types::Field> = entity
                    .get_fields()
                    .iter()
                    .map(|gql_field| gql_field.get_postgres_field(&cfg.schema, entity))
                    .collect::<Result<Vec<_>>>()?
                    .into_iter()
                    .flatten()
                    .collect();

                let properties = postgres_fields
                    .iter()
                    .map(|f| {
                        let db_name_for = |backend: system_config::StorageBackend| match backend
                            .column_name_format
                        {
                            ColumnNameFormat::Original => None,
                            ColumnNameFormat::SnakeCase => {
                                let db_name = f.db_column_name(ColumnNameFormat::SnakeCase);
                                if db_name == f.db_column_name(ColumnNameFormat::Original) {
                                    None
                                } else {
                                    Some(db_name)
                                }
                            }
                        };
                        PropertyJson {
                            name: f.field_name.clone(),
                            postgres_db_name: db_name_for(cfg.storage.postgres),
                            clickhouse_db_name: cfg.storage.clickhouse.and_then(db_name_for),
                            field_type: f.field_type.clone(),
                            is_nullable: f.is_nullable,
                            is_array: f.is_array,
                            is_index: f.is_index,
                            linked_entity: f.linked_entity.clone(),
                            description: f.description.clone(),
                        }
                    })
                    .collect();

                let derived_fields = entity
                    .get_fields()
                    .iter()
                    .filter_map(|gql_field| {
                        gql_field
                            .get_derived_from_field()
                            .map(|df| DerivedFieldJson {
                                field_name: df.field_name,
                                derived_from_entity: df.derived_from_entity,
                                derived_from_field: df.derived_from_field,
                                description: df.description,
                            })
                    })
                    .collect();

                let index_fields = |fields: &[entity_parsing::IndexField]| {
                    fields
                        .iter()
                        .map(|f| CompositeIndexJson {
                            field_name: f.column.field_name().to_string(),
                            direction: f.direction,
                        })
                        .collect::<Vec<_>>()
                };
                let composite_indexes = entity
                    .get_composite_indexes()
                    .iter()
                    .map(|fields| index_fields(fields))
                    .collect();
                let included = |index: &entity_parsing::MultiFieldIndex| {
                    index
                        .get_included_columns()
                        .iter()
                        .map(|column| column.field_name().to_string())
                        .collect::<Vec<_>>()
                };
                let covering_indexes = entity
                    .get_covering_indexes()
                    .into_iter()
                    .map(|index| CoveringIndexJson {
                        fields: index_fields(index.get_index_fields()),
                        include: included(index),
                    })
                    .collect();
                let partial_indexes = entity
                    .get_partial_indexes()
                    .into_iter()
                    .map(|index| PartialIndexJson {
                        fields: index_fields(index.get_index_fields()),
                        include: included(index),
                        conditions: index
                            .get_conditions()
                            .iter()
                            .map(|condition| IndexConditionJson {
                                field_name: condition.column.field_name().to_string(),
                                operator: condition.operator,
                                values: condition.values.clone(),
                            })
                            .collect(),
                    })
                    .collect();

                let storage = if entity.has_storage_directive() {
                    Some(EntityStorageJson {
                        postgres: entity.postgres,
                        clickhouse: entity.clickhouse.as_ref().map(Into::into),
                    })
                } else {
                    let postgres_default = cfg.storage.postgres.entity_default;
                    let clickhouse_default =
                        cfg.storage.clickhouse.is_some_and(|b| b.entity_default);
                    if (postgres_default, clickhouse_default)
                        == (true, cfg.storage.clickhouse.is_some())
                    {
                        None
                    } else {
                        // Emitted in the same shape a positive @storage directive
                        // would produce, so switching an entity between the
                        // directive and a config-level default doesn't diff.
                        Some(EntityStorageJson {
                            postgres: postgres_default.then_some(true),
                            clickhouse: clickhouse_default
                                .then_some(EntityClickHouseStorageJson::Enabled(true)),
                        })
                    }
                };

                Ok(EntityJson {
                    name: entity.name.clone(),
                    cross_chain: Some(entity.is_cross_chain(cfg.default_chain_scope)).filter(
                        |cross_chain| {
                            *cross_chain != cfg.default_chain_scope.is_cross_chain_by_default()
                        },
                    ),
                    storage,
                    internal: entity.internal,
                    properties,
                    derived_fields,
                    composite_indexes,
                    covering_indexes,
                    partial_indexes,
                    description: entity.description.clone(),
                })
            })
            .collect::<Result<_>>()?;

        let config = PublicConfigJson {
            version: system_config::VERSION,
            name: &cfg.name,
            description: cfg.human_config.get_base_config().description.as_deref(),
            handlers: cfg.handlers.as_deref(),
            full_batch_size: cfg.human_config.get_base_config().full_batch_size,
            rollback_on_reorg: cfg.rollback_on_reorg,
            save_full_history: cfg.save_full_history,
            raw_events: cfg.enable_raw_events,
            chain_id_mode: cfg.chain_id_mode,
            default_cross_chain: cfg.default_chain_scope.is_cross_chain_by_default(),
            storage: (&cfg.storage).into(),
            evm,
            fuel,
            svm,
            enums: enums_json,
            entities: entities_json,
        };

        Ok(config)
    }

    pub(crate) fn to_view_json(&self) -> Result<String> {
        let view = ConfigView {
            version: system_config::VERSION,
            storage: ViewStorageConfig {
                postgres: true,
                clickhouse: self.storage.clickhouse.is_some(),
            },
        };
        Ok(serde_json::to_string_pretty(&view)?)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigView<'a> {
    version: &'a str,
    storage: ViewStorageConfig,
}

// `envio config view` reports which backends are enabled, nothing more. Kept
// separate from the internal config's `StorageConfig` so a field the runtime
// needs doesn't silently become part of this command's output.
#[derive(Serialize)]
struct ViewStorageConfig {
    postgres: bool,
    #[serde(skip_serializing_if = "is_false")]
    clickhouse: bool,
}

#[cfg(test)]
mod tests {
    use crate::config_parsing::system_config::SystemConfig;
    use serde_json::{Value, json};
    use std::collections::HashMap;

    // `envio_info` is diffed path by path against the record stored on the last
    // successful init, so a field that only ever repeats a default would force
    // every project predating it to reset and reindex.
    fn record_of(yaml: &str, schema: &str) -> Value {
        SystemConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &HashMap::new())
            .unwrap()
            .public_config()
            .map(|config| serde_json::to_value(config).unwrap())
            .unwrap()
    }

    fn chain_id_mode_of(chain_id: &str) -> Option<Value> {
        let yaml = format!(
            "name: raw-json\nchains:\n  - id: {chain_id}\n    rpc:\n      url: https://rpc.example.test\n      for: sync\n    start_block: 0\n    contracts:\n      - name: Token\n        address: \"0x0000000000000000000000000000000000000001\"\n        events:\n          - event: Transfer(address indexed from, address indexed to, uint256 value)\n"
        );
        record_of(&yaml, "type A { id: ID! }")
            .get("chainIdMode")
            .cloned()
    }

    #[test]
    fn the_record_omits_an_int32_chain_id_mode() {
        assert_eq!(
            (
                chain_id_mode_of("2147483647"),
                chain_id_mode_of("2147483648")
            ),
            (None, Some(json!("int64")))
        );
    }

    fn cross_chain_scopes_of(
        disable_default_cross_chain: bool,
        schema: &str,
    ) -> Vec<Option<Value>> {
        let yaml = format!(
            "name: cross-chain\n{}\ncontracts:\n  - name: Counters\n    events:\n      - event: Bumped(uint256 amount)\nchains:\n  - id: 1\n    start_block: 0\n    contracts:\n      - name: Counters\n        address: \"0x1111111111111111111111111111111111111111\"\n",
            if disable_default_cross_chain {
                "disable_default_cross_chain: true"
            } else {
                ""
            }
        );
        let record = record_of(&yaml, schema);
        let mut scopes = vec![record.get("defaultCrossChain").cloned()];
        scopes.extend(
            record["entities"]
                .as_array()
                .unwrap()
                .iter()
                .map(|entity| entity.get("crossChain").cloned()),
        );
        scopes
    }

    #[test]
    fn the_record_holds_only_the_cross_chain_scopes_that_differ_from_the_default() {
        let counter = "type Counter { id: ID! count: BigInt! }";
        let with_global_counter =
            format!("{counter}\ntype GlobalCounter @crossChain {{ id: ID! count: BigInt! }}");
        assert_eq!(
            (
                cross_chain_scopes_of(false, counter),
                cross_chain_scopes_of(true, &with_global_counter)
            ),
            (
                vec![None, None],
                vec![Some(json!(false)), None, Some(json!(true))]
            )
        );
    }
}
