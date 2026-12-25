//! What `envio config view` prints: everything the stored data and the API
//! depend on, and nothing else. Envio Cloud compares the records of two commits
//! to decide whether the new one can run on the existing data.
//!
//! Its readers are written in many languages, so every list item is a flat
//! object told apart by `type` or `operator`, and a missing key means nothing
//! special is set. Lists whose order in the project means nothing are sorted, so
//! moving an item isn't a change. Fields keep the order of schema.graphql.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::{Context, Result};
use hypersync_client_solana::decode::{FieldType as SvmFieldType, NamedField as SvmNamedField};
use schemars::{JsonSchema, Schema, generate::SchemaSettings, transform::transform_subschemas};
use serde::Serialize;

use super::entity_parsing::{
    ClickHouseEntityStorage, Entity, ID_FIELD_NAME, IndexCondition, IndexFieldDirection,
    IndexLiteral, IndexOperator, UserDefinedFieldType,
};
use super::field_types::Primitive;
use super::human_config::{self, HumanConfig, StartBlock, evm::AddressFormat};
use super::indexer_config::{
    Abi, Chain, ChainIdMode, Contract, Ecosystem as ProjectEcosystem, EventKind, FuelEventKind,
    IndexerConfig, StorageBackend, is_stored_in_postgres,
};
use crate::ecosystems::fuel::abi::FuelTypeComponents;

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `skip_serializing_if` passes a reference"
)]
fn is_false(value: &bool) -> bool {
    !value
}

/// What `envio config view` prints. Every list item is a flat object: where
/// items differ, `type` or `operator` says which one it is. A missing key means
/// nothing special is set.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(title = "Envio Config Record")]
pub(crate) struct ConfigRecord {
    /// Which project this is. Skipped when comparing.
    name: String,
    /// Deprecated: raw events are going away. Skipped when comparing.
    #[serde(skip_serializing_if = "is_false")]
    raw_events: bool,
    /// The type of every chain id column: a signed integer of 32 bits, or 64 if
    /// any chain id needs more.
    chain_id_type: DataType,
    /// One per `type`.
    ecosystems: Vec<Ecosystem>,
    /// One per `type`, at least one.
    storages: Vec<Storage>,
    /// Types that fields refer to by name. One per `name`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    types: Vec<NamedDataType>,
    /// One per `name`.
    tables: Vec<Table>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Ecosystem {
    Evm(Evm),
    Fuel(Fuel),
    Svm(Svm),
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Evm {
    #[serde(skip_serializing_if = "Option::is_none")]
    address_format: Option<AddressFormat>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rollback_on_reorg: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    save_full_history: Option<bool>,
    chains: Vec<EvmChain>,
    contracts: Vec<EvmContract>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct EvmChain {
    id: u64,
    /// "latest": the latest block when the chain was first indexed.
    start_block: StartBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_block: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_reorg_depth: Option<u32>,
    /// The contracts indexed on this chain. One missing here isn't indexed on it.
    contracts: Vec<EvmChainContract>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct EvmChainContract {
    name: String,
    /// Lowercase hex. Empty: no address in the config, such as a contract a
    /// factory creates.
    addresses: Vec<String>,
    /// Missing: the start block of the chain.
    #[serde(skip_serializing_if = "Option::is_none")]
    start_block: Option<u64>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct EvmContract {
    name: String,
    events: Vec<EvmEvent>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct EvmEvent {
    name: String,
    /// As in config.yaml: "Swap(address indexed sender, int256 amount)". Ends in
    /// " anonymous" for an anonymous event.
    event: String,
}

#[derive(Debug, Serialize, JsonSchema)]
struct Fuel {
    chains: Vec<FuelChain>,
    contracts: Vec<FuelContract>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FuelChain {
    id: u64,
    /// "latest": the latest block when the chain was first indexed.
    start_block: StartBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_block: Option<u64>,
    /// The contracts indexed on this chain. One missing here isn't indexed on it.
    contracts: Vec<FuelChainContract>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FuelChainContract {
    name: String,
    /// Lowercase hex. Empty: no address in the config.
    addresses: Vec<String>,
    /// Missing: the start block of the chain.
    #[serde(skip_serializing_if = "Option::is_none")]
    start_block: Option<u64>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct FuelContract {
    name: String,
    events: Vec<FuelEvent>,
    /// Only the types its events use.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    types: Vec<FuelType>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
enum FuelEvent {
    #[serde(rename_all = "camelCase")]
    LogData {
        name: String,
        log_id: String,
        /// The name of a built-in type or of an item in `types`.
        log_type: String,
    },
    Mint {
        name: String,
    },
    Burn {
        name: String,
    },
    Transfer {
        name: String,
    },
    Call {
        name: String,
    },
}

impl FuelEvent {
    fn name(&self) -> &str {
        match self {
            Self::LogData { name, .. }
            | Self::Mint { name }
            | Self::Burn { name }
            | Self::Transfer { name }
            | Self::Call { name } => name,
        }
    }
}

/// A type of the contract's ABI, with its type arguments filled in.
#[derive(Debug, Serialize, JsonSchema)]
struct FuelType {
    name: String,
    components: Vec<FuelTypeComponent>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct FuelTypeComponent {
    name: String,
    /// The name of a built-in type or of an item in `types`.
    #[serde(rename = "type")]
    type_name: String,
}

#[derive(Debug, Serialize, JsonSchema)]
struct Svm {
    chains: Vec<SvmChain>,
    programs: Vec<SvmProgram>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SvmChain {
    id: u64,
    /// "latest": the latest slot when the chain was first indexed.
    start_slot: StartBlock,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_slot: Option<u64>,
    /// The programs indexed on this chain. One missing here isn't deployed on it.
    programs: Vec<SvmChainProgram>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SvmChainProgram {
    name: String,
    /// Base58.
    addresses: Vec<String>,
    /// Missing: the start slot of the chain. HyperIndex doesn't support it yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    start_slot: Option<u64>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct SvmProgram {
    name: String,
    instructions: Vec<SvmInstruction>,
    /// Only the types its instructions use.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    types: Vec<SvmIdlTypeDef>,
}

#[derive(Debug, Serialize, JsonSchema)]
struct SvmInstruction {
    name: String,
    /// Lowercase hex. "0x" matches every instruction.
    discriminator: String,
    /// null: every matching call, undecoded. Empty: only calls without arguments.
    args: Option<Vec<SvmIdlField>>,
}

/// As in an Anchor IDL, like every `SvmIdl` type here.
#[derive(Debug, Serialize, JsonSchema)]
struct SvmIdlField {
    name: String,
    #[serde(rename = "type")]
    idl_type: SvmIdlType,
}

#[derive(Debug, Serialize, JsonSchema)]
struct SvmIdlTypeDef {
    /// A type declared inline has no name of its own and takes the path to it,
    /// such as "swap.params".
    name: String,
    #[serde(rename = "type")]
    definition: SvmIdlTypeDefinition,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum SvmIdlTypeDefinition {
    Struct {
        fields: Vec<SvmIdlField>,
    },
    Enum {
        variants: Vec<SvmIdlEnumVariant>,
    },
    /// Another name for `alias`.
    Type {
        alias: SvmIdlType,
    },
}

#[derive(Debug, Serialize, JsonSchema)]
struct SvmIdlEnumVariant {
    name: String,
    /// Empty: the variant holds no data.
    fields: Vec<SvmIdlField>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum SvmIdlType {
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
    Option(Box<Self>),
    Vec(Box<Self>),
    Array(Box<Self>, usize),
    /// An item in the program's `types`.
    Defined {
        name: String,
    },
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum ColumnNameFormat {
    /// The names of schema.graphql.
    Original,
    SnakeCase,
}

impl From<human_config::ColumnNameFormat> for ColumnNameFormat {
    fn from(format: human_config::ColumnNameFormat) -> Self {
        match format {
            human_config::ColumnNameFormat::Original => Self::Original,
            human_config::ColumnNameFormat::SnakeCase => Self::SnakeCase,
        }
    }
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum Storage {
    Postgres {
        column_name_format: ColumnNameFormat,
    },
    ClickHouse {
        column_name_format: ColumnNameFormat,
    },
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Table {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// Stored, but not in the API.
    #[serde(skip_serializing_if = "is_false")]
    internal: bool,
    /// Rows are shared by every chain. Missing: one row per id and chain.
    #[serde(skip_serializing_if = "is_false")]
    cross_chain: bool,
    /// Stored and derived fields, in schema order.
    fields: Vec<Field>,
    /// One per backend that holds the table, at least one.
    storages: Vec<TableStorage>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Field {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// The value may be missing.
    #[serde(skip_serializing_if = "is_false")]
    optional: bool,
    /// Stored: holds the value of `field` in one row of `table`, and has the
    /// same type.
    #[serde(skip_serializing_if = "Option::is_none")]
    references: Option<TableField>,
    /// Not stored: the rows of `table` whose `field` points here. `type` is a
    /// list of their ids.
    #[serde(skip_serializing_if = "Option::is_none")]
    derived_from: Option<TableField>,
    #[serde(rename = "type")]
    data_type: DataType,
}

#[derive(Debug, Serialize, JsonSchema)]
struct TableField {
    table: String,
    field: String,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum Unbounded {
    Unbounded,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(untagged)]
enum Limit {
    Number(u32),
    Unbounded(Unbounded),
}

impl Limit {
    const UNBOUNDED: Self = Self::Unbounded(Unbounded::Unbounded);
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum TimestampUnit {
    #[expect(dead_code, reason = "announced to readers before a table can hold one")]
    Seconds,
    Milliseconds,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[expect(dead_code, reason = "announced to readers before a table can hold one")]
enum EcosystemName {
    Evm,
    Fuel,
    Svm,
}

/// The type a value is stored as, not the type handlers get.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
enum DataType {
    String {
        #[serde(rename = "enum", skip_serializing_if = "Option::is_none")]
        values: Option<Vec<String>>,
    },
    Boolean,
    Integer {
        unsigned: bool,
        /// A multiple of 8, up to 256.
        bits: Limit,
    },
    Float,
    Decimal {
        precision: Limit,
        scale: Limit,
    },
    Timestamp {
        unit: TimestampUnit,
    },
    /// Raw bytes. Bytes stored as hex text are a "string".
    Bytes {
        length: Limit,
    },
    Json,
    Array {
        items: Box<Self>,
    },
    /// An item in the `types` of the record.
    Ref {
        #[serde(rename = "ref")]
        name: String,
    },
    /// Stored as text.
    #[expect(dead_code, reason = "announced to readers before a table can hold one")]
    Address {
        ecosystem: EcosystemName,
    },
}

/// A type with a name, such as a GraphQL enum.
#[derive(Debug, Serialize, JsonSchema)]
struct NamedDataType {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(rename = "type")]
    data_type: DataType,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum TableStorage {
    Postgres {
        #[serde(skip_serializing_if = "Vec::is_empty")]
        indexes: Vec<PostgresIndex>,
    },
    ClickHouse {
        #[serde(skip_serializing_if = "Option::is_none")]
        partition_by: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        order_by: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ttl: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        skipping_indexes: Vec<ClickHouseSkippingIndex>,
    },
}

#[derive(Debug, Serialize, JsonSchema)]
struct PostgresIndex {
    fields: Vec<PostgresIndexField>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    include: Vec<String>,
    /// The conditions of a partial index. All of them must hold.
    #[serde(rename = "where", skip_serializing_if = "Vec::is_empty")]
    conditions: Vec<PostgresIndexCondition>,
}

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum Direction {
    Asc,
    Desc,
}

#[derive(Debug, Serialize, JsonSchema)]
struct PostgresIndexField {
    field: String,
    direction: Direction,
}

/// Values are always text. The type of `field` says how to read them.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(tag = "operator", rename_all = "camelCase")]
enum PostgresIndexCondition {
    Eq { field: String, value: String },
    Gt { field: String, value: String },
    Gte { field: String, value: String },
    Lt { field: String, value: String },
    Lte { field: String, value: String },
    In { field: String, values: Vec<String> },
    IsNull { field: String },
    IsNotNull { field: String },
}

#[derive(Debug, Serialize, JsonSchema)]
struct ClickHouseSkippingIndex {
    name: String,
    expr: String,
    #[serde(rename = "type")]
    index_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    granularity: Option<u32>,
}

/// The JSON Schema of the record, published as `config-record.schema.json`.
pub(crate) fn json_schema() -> Schema {
    /// schemars writes every `Option` as nullable, while the record leaves the
    /// key out instead.
    fn optional_keys_are_never_null(schema: &mut Schema) {
        let required: BTreeSet<String> = schema
            .get("required")
            .and_then(|required| required.as_array())
            .into_iter()
            .flatten()
            .filter_map(|key| key.as_str().map(str::to_string))
            .collect();
        if let Some(properties) = schema
            .get_mut("properties")
            .and_then(|properties| properties.as_object_mut())
        {
            for (key, property) in properties {
                let Some(property) = property.as_object_mut() else {
                    continue;
                };
                if required.contains(key) {
                    continue;
                }
                property.remove("default");
                if let Some(types) = property.get_mut("type").filter(|types| types.is_array()) {
                    let remaining: Vec<_> = types
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|name| *name != "null")
                        .cloned()
                        .collect();
                    if let [only] = remaining.as_slice() {
                        *types = only.clone();
                    }
                }
                if let Some(serde_json::Value::Array(members)) = property.remove("anyOf") {
                    let mut remaining: Vec<_> = members
                        .into_iter()
                        .filter(|member| member.get("type").is_none_or(|name| name != "null"))
                        .collect();
                    match (remaining.len(), remaining.pop()) {
                        (1, Some(serde_json::Value::Object(only))) => property.extend(only),
                        (_, last) => {
                            remaining.extend(last);
                            property.insert("anyOf".to_string(), remaining.into());
                        }
                    }
                }
            }
        }
        transform_subschemas(&mut optional_keys_are_never_null, schema);
    }
    let mut schema = SchemaSettings::draft2020_12()
        .for_serialize()
        .into_generator()
        .into_root_schema_for::<ConfigRecord>();
    optional_keys_are_never_null(&mut schema);
    schema
}

/// The program types its instructions reach, collected while they are read.
struct SvmTypes<'a> {
    program: &'a str,
    declared: &'a BTreeMap<String, SvmFieldType>,
    started: BTreeSet<String>,
    definitions: BTreeMap<String, SvmIdlTypeDefinition>,
}

impl SvmTypes<'_> {
    fn field(&mut self, path: &str, field: &SvmNamedField) -> Result<SvmIdlField> {
        Ok(SvmIdlField {
            name: field.name.clone(),
            idl_type: self.idl_type(&format!("{path}.{}", field.name), &field.ty)?,
        })
    }

    fn fields(&mut self, path: &str, fields: &[SvmNamedField]) -> Result<Vec<SvmIdlField>> {
        fields.iter().map(|field| self.field(path, field)).collect()
    }

    fn idl_type(&mut self, path: &str, field_type: &SvmFieldType) -> Result<SvmIdlType> {
        Ok(match field_type {
            SvmFieldType::Bool => SvmIdlType::Bool,
            SvmFieldType::U8 => SvmIdlType::U8,
            SvmFieldType::U16 => SvmIdlType::U16,
            SvmFieldType::U32 => SvmIdlType::U32,
            SvmFieldType::U64 => SvmIdlType::U64,
            SvmFieldType::U128 => SvmIdlType::U128,
            SvmFieldType::I8 => SvmIdlType::I8,
            SvmFieldType::I16 => SvmIdlType::I16,
            SvmFieldType::I32 => SvmIdlType::I32,
            SvmFieldType::I64 => SvmIdlType::I64,
            SvmFieldType::I128 => SvmIdlType::I128,
            SvmFieldType::F32 => SvmIdlType::F32,
            SvmFieldType::F64 => SvmIdlType::F64,
            SvmFieldType::String => SvmIdlType::String,
            SvmFieldType::Bytes => SvmIdlType::Bytes,
            SvmFieldType::Pubkey => SvmIdlType::Pubkey,
            SvmFieldType::Option(inner) => {
                SvmIdlType::Option(Box::new(self.idl_type(path, inner)?))
            }
            SvmFieldType::Vec(inner) => SvmIdlType::Vec(Box::new(self.idl_type(path, inner)?)),
            SvmFieldType::Array { ty, len } => {
                SvmIdlType::Array(Box::new(self.idl_type(path, ty)?), *len)
            }
            SvmFieldType::Defined(name) => {
                let declared = self.declared;
                let definition = declared.get(name).with_context(|| {
                    format!(
                        "Program {} uses the type {name}, which its IDL doesn't declare",
                        self.program
                    )
                })?;
                self.define(name, definition)?
            }
            SvmFieldType::Struct(_) | SvmFieldType::Enum(_) => self.define(path, field_type)?,
        })
    }

    /// Records the type under `name` once, however many fields use it.
    fn define(&mut self, name: &str, field_type: &SvmFieldType) -> Result<SvmIdlType> {
        if self.started.insert(name.to_string()) {
            let definition = match field_type {
                SvmFieldType::Struct(fields) => SvmIdlTypeDefinition::Struct {
                    fields: self.fields(name, fields)?,
                },
                SvmFieldType::Enum(variants) => SvmIdlTypeDefinition::Enum {
                    variants: variants
                        .iter()
                        .map(|variant| {
                            Ok(SvmIdlEnumVariant {
                                name: variant.name.clone(),
                                fields: self.fields(
                                    &format!("{name}.{}", variant.name),
                                    variant.fields.as_deref().unwrap_or_default(),
                                )?,
                            })
                        })
                        .collect::<Result<_>>()?,
                },
                SvmFieldType::Bool
                | SvmFieldType::U8
                | SvmFieldType::U16
                | SvmFieldType::U32
                | SvmFieldType::U64
                | SvmFieldType::U128
                | SvmFieldType::I8
                | SvmFieldType::I16
                | SvmFieldType::I32
                | SvmFieldType::I64
                | SvmFieldType::I128
                | SvmFieldType::F32
                | SvmFieldType::F64
                | SvmFieldType::String
                | SvmFieldType::Bytes
                | SvmFieldType::Pubkey
                | SvmFieldType::Option(_)
                | SvmFieldType::Vec(_)
                | SvmFieldType::Array { .. }
                | SvmFieldType::Defined(_) => SvmIdlTypeDefinition::Type {
                    alias: self.idl_type(name, field_type)?,
                },
            };
            self.definitions.insert(name.to_string(), definition);
        }
        Ok(SvmIdlType::Defined {
            name: name.to_string(),
        })
    }
}

/// The addresses in one order, whatever order the config lists them in.
fn sorted_addresses(addresses: &[String], is_hex: bool) -> Vec<String> {
    let addresses: BTreeSet<String> = addresses
        .iter()
        .map(|address| {
            if is_hex {
                address.to_lowercase()
            } else {
                address.clone()
            }
        })
        .collect();
    addresses.into_iter().collect()
}

fn evm_contract(contract: &Contract) -> EvmContract {
    let mut events: Vec<EvmEvent> = contract
        .events
        .iter()
        .map(|event| EvmEvent {
            name: event.name.clone(),
            event: event.event_signature.clone(),
        })
        .collect();
    events.sort_by(|a, b| a.name.cmp(&b.name));
    EvmContract {
        name: contract.name.to_string(),
        events,
    }
}

fn fuel_contract(contract: &Contract) -> Result<FuelContract> {
    let mut types: FuelTypeComponents = BTreeMap::new();
    let mut events: Vec<FuelEvent> = contract
        .events
        .iter()
        .filter_map(|event| match &event.kind {
            EventKind::Fuel(kind) => Some((event, kind)),
            EventKind::Params(_) | EventKind::Svm(_) => None,
        })
        .map(|(event, kind)| {
            let name = event.name.clone();
            Ok(match (kind, &contract.abi, &event.sighash) {
                (FuelEventKind::LogData(_), Abi::Fuel(abi), Some(log_id)) => FuelEvent::LogData {
                    name,
                    log_id: log_id.clone(),
                    log_type: abi.logged_type_name(log_id, &mut types)?,
                },
                (FuelEventKind::LogData(_), _, _) => {
                    anyhow::bail!(
                        "Event {name} of contract {} has no logged type",
                        contract.name
                    )
                }
                (FuelEventKind::Mint, _, _) => FuelEvent::Mint { name },
                (FuelEventKind::Burn, _, _) => FuelEvent::Burn { name },
                (FuelEventKind::Transfer, _, _) => FuelEvent::Transfer { name },
                (FuelEventKind::Call, _, _) => FuelEvent::Call { name },
            })
        })
        .collect::<Result<_>>()?;
    events.sort_by(|a, b| a.name().cmp(b.name()));
    Ok(FuelContract {
        name: contract.name.to_string(),
        events,
        types: types
            .into_iter()
            .map(|(name, components)| FuelType {
                name,
                components: components
                    .into_iter()
                    .map(|(name, type_name)| FuelTypeComponent { name, type_name })
                    .collect(),
            })
            .collect(),
    })
}

fn svm_program(contract: &Contract) -> Result<SvmProgram> {
    let no_types = BTreeMap::new();
    let mut types = SvmTypes {
        program: &contract.name,
        declared: match &contract.abi {
            Abi::Svm(abi) => &abi.idl.defined_types,
            Abi::Evm(_) | Abi::Fuel(_) => &no_types,
        },
        started: BTreeSet::new(),
        definitions: BTreeMap::new(),
    };
    let mut instructions: Vec<SvmInstruction> = contract
        .events
        .iter()
        .filter_map(|event| match &event.kind {
            EventKind::Svm(kind) => Some((event, kind)),
            EventKind::Params(_) | EventKind::Fuel(_) => None,
        })
        .map(|(event, kind)| {
            Ok(SvmInstruction {
                name: event.name.clone(),
                discriminator: kind.discriminator.as_deref().unwrap_or("0x").to_lowercase(),
                args: kind
                    .args
                    .as_ref()
                    .map(|args| types.fields(&event.name, args))
                    .transpose()?,
            })
        })
        .collect::<Result<_>>()?;
    instructions.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(SvmProgram {
        name: contract.name.to_string(),
        instructions,
        types: types
            .definitions
            .into_iter()
            .map(|(name, definition)| SvmIdlTypeDef { name, definition })
            .collect(),
    })
}

fn sorted_contracts<T>(
    chain: &Chain,
    is_hex: bool,
    contract: impl Fn(String, Vec<String>, Option<u64>) -> T,
) -> Vec<T> {
    let mut contracts: Vec<_> = chain.contracts.iter().collect();
    contracts.sort_by(|a, b| a.name.cmp(&b.name));
    contracts
        .into_iter()
        .map(|placed| {
            contract(
                placed.name.to_string(),
                sorted_addresses(&placed.addresses, is_hex),
                placed.start_block,
            )
        })
        .collect()
}

/// The type of a stored column, or of one element of it when it is a list.
fn data_type(stored: Primitive) -> DataType {
    match stored {
        Primitive::Boolean => DataType::Boolean,
        Primitive::String => DataType::String { values: None },
        Primitive::Bytes => DataType::Bytes {
            length: Limit::UNBOUNDED,
        },
        Primitive::Int32 => DataType::Integer {
            unsigned: false,
            bits: Limit::Number(32),
        },
        Primitive::BigInt { precision: None } => DataType::Integer {
            unsigned: false,
            bits: Limit::UNBOUNDED,
        },
        // A limit in digits is a decimal: an integer counts bits.
        Primitive::BigInt {
            precision: Some(precision),
        } => DataType::Decimal {
            precision: Limit::Number(precision.get()),
            scale: Limit::Number(0),
        },
        Primitive::BigDecimal(None) => DataType::Decimal {
            precision: Limit::UNBOUNDED,
            scale: Limit::UNBOUNDED,
        },
        Primitive::BigDecimal(Some((precision, scale))) => DataType::Decimal {
            precision: Limit::Number(precision.get()),
            scale: Limit::Number(scale.get()),
        },
        Primitive::Number => DataType::Float,
        Primitive::Json => DataType::Json,
        Primitive::Date => DataType::Timestamp {
            unit: TimestampUnit::Milliseconds,
        },
        Primitive::Enum(name) => DataType::Ref { name },
    }
}

fn list_of(items: DataType) -> DataType {
    DataType::Array {
        items: Box::new(items),
    }
}

fn index_condition(condition: &IndexCondition) -> Result<PostgresIndexCondition> {
    let field = condition.column.field_name().to_string();
    let values: Vec<String> = condition
        .values
        .iter()
        .map(|value| match value {
            IndexLiteral::Boolean(value) => value.to_string(),
            IndexLiteral::Number(value) | IndexLiteral::Text(value) => value.clone(),
        })
        .collect();
    let only_value = || {
        values
            .first()
            .cloned()
            .with_context(|| format!("The index condition on {field} has no value"))
    };
    Ok(match condition.operator {
        IndexOperator::Eq => PostgresIndexCondition::Eq {
            value: only_value()?,
            field,
        },
        IndexOperator::Gt => PostgresIndexCondition::Gt {
            value: only_value()?,
            field,
        },
        IndexOperator::Gte => PostgresIndexCondition::Gte {
            value: only_value()?,
            field,
        },
        IndexOperator::Lt => PostgresIndexCondition::Lt {
            value: only_value()?,
            field,
        },
        IndexOperator::Lte => PostgresIndexCondition::Lte {
            value: only_value()?,
            field,
        },
        IndexOperator::In => PostgresIndexCondition::In { field, values },
        IndexOperator::IsNull if only_value()? == "true" => {
            PostgresIndexCondition::IsNull { field }
        }
        IndexOperator::IsNull => PostgresIndexCondition::IsNotNull { field },
    })
}

/// The indexes the schema asks for: `@index` on a field first, then those on
/// the entity.
fn postgres_indexes(entity: &Entity) -> Result<Vec<PostgresIndex>> {
    let single = entity
        .get_fields()
        .into_iter()
        .filter(|field| field.is_indexed_field(entity))
        .map(|field| {
            Ok(PostgresIndex {
                fields: vec![PostgresIndexField {
                    field: field.name.clone(),
                    direction: Direction::Asc,
                }],
                include: vec![],
                conditions: vec![],
            })
        });
    let on_entity = entity
        .multi_field_indexes
        .iter()
        .filter(|index| !index.is_plain_single_column())
        .map(|index| {
            Ok(PostgresIndex {
                fields: index
                    .get_index_fields()
                    .iter()
                    .map(|field| PostgresIndexField {
                        field: field.column.field_name().to_string(),
                        direction: match field.direction {
                            IndexFieldDirection::Asc => Direction::Asc,
                            IndexFieldDirection::Desc => Direction::Desc,
                        },
                    })
                    .collect(),
                include: index
                    .get_included_columns()
                    .iter()
                    .map(|column| column.field_name().to_string())
                    .collect(),
                conditions: index
                    .get_conditions()
                    .iter()
                    .map(index_condition)
                    .collect::<Result<_>>()?,
            })
        });
    single.chain(on_entity).collect()
}

impl IndexerConfig {
    /// The record `envio config view` prints.
    pub(crate) fn config_record(&self) -> Result<ConfigRecord> {
        let mut storages = vec![Storage::Postgres {
            column_name_format: self.storage.postgres.column_name_format.into(),
        }];
        storages.extend(self.storage.clickhouse.map(
            |StorageBackend {
                 column_name_format, ..
             }| Storage::ClickHouse {
                column_name_format: column_name_format.into(),
            },
        ));
        Ok(ConfigRecord {
            name: self.name.clone(),
            raw_events: self.enable_raw_events,
            chain_id_type: DataType::Integer {
                unsigned: false,
                bits: Limit::Number(match self.chain_id_mode {
                    ChainIdMode::Int32 => 32,
                    ChainIdMode::Int64 => 64,
                }),
            },
            ecosystems: vec![self.ecosystem_record()?],
            storages,
            types: self
                .get_gql_enums()
                .into_iter()
                .map(|gql_enum| NamedDataType {
                    name: gql_enum.name.clone(),
                    description: gql_enum.description.clone(),
                    data_type: DataType::String {
                        values: Some(gql_enum.values.clone()),
                    },
                })
                .collect(),
            tables: self
                .get_entities()
                .into_iter()
                .map(|entity| {
                    self.table_record(entity)
                        .with_context(|| format!("Failed describing entity {}", entity.name))
                })
                .collect::<Result<_>>()?,
        })
    }

    fn ecosystem_record(&self) -> Result<Ecosystem> {
        let mut chains = self.active_chains()?;
        chains.sort_by_key(|chain| chain.id);
        let mut contracts: Vec<&Contract> = self.contracts.values().collect();
        contracts.sort_by(|a, b| a.name.cmp(&b.name));

        Ok(match self.get_ecosystem() {
            ProjectEcosystem::Evm => {
                // As written: envio's own default for a chain differs between
                // its versions.
                let (written, max_reorg_depths) = match &self.human_config {
                    HumanConfig::Evm(config) => (
                        Some(config),
                        config
                            .chains
                            .iter()
                            .map(|chain| (chain.id, chain.max_reorg_depth))
                            .collect(),
                    ),
                    HumanConfig::Fuel(_) | HumanConfig::Svm(_) => (None, HashMap::new()),
                };
                Ecosystem::Evm(Evm {
                    address_format: written.and_then(|config| config.address_format.clone()),
                    rollback_on_reorg: written.and_then(|config| config.rollback_on_reorg),
                    save_full_history: written.and_then(|config| config.save_full_history),
                    chains: chains
                        .into_iter()
                        .map(|chain| EvmChain {
                            id: chain.id,
                            start_block: chain.start_block,
                            end_block: chain.end_block,
                            max_reorg_depth: max_reorg_depths.get(&chain.id).copied().flatten(),
                            contracts: sorted_contracts(
                                chain,
                                true,
                                |name, addresses, start_block| EvmChainContract {
                                    name,
                                    addresses,
                                    start_block,
                                },
                            ),
                        })
                        .collect(),
                    contracts: contracts.into_iter().map(evm_contract).collect(),
                })
            }
            ProjectEcosystem::Fuel => Ecosystem::Fuel(Fuel {
                chains: chains
                    .into_iter()
                    .map(|chain| FuelChain {
                        id: chain.id,
                        start_block: chain.start_block,
                        end_block: chain.end_block,
                        contracts: sorted_contracts(chain, true, |name, addresses, start_block| {
                            FuelChainContract {
                                name,
                                addresses,
                                start_block,
                            }
                        }),
                    })
                    .collect(),
                contracts: contracts
                    .into_iter()
                    .map(fuel_contract)
                    .collect::<Result<_>>()?,
            }),
            ProjectEcosystem::Svm => Ecosystem::Svm(Svm {
                chains: chains
                    .into_iter()
                    .map(|chain| SvmChain {
                        id: chain.id,
                        start_slot: chain.start_block,
                        end_slot: chain.end_block,
                        programs: sorted_contracts(chain, false, |name, addresses, start_slot| {
                            SvmChainProgram {
                                name,
                                addresses,
                                start_slot,
                            }
                        }),
                    })
                    .collect(),
                programs: contracts
                    .into_iter()
                    .map(svm_program)
                    .collect::<Result<_>>()?,
            }),
        })
    }

    fn table_record(&self, entity: &Entity) -> Result<Table> {
        let mut storages = Vec::new();
        if is_stored_in_postgres(entity, self.storage) {
            storages.push(TableStorage::Postgres {
                indexes: postgres_indexes(entity)?,
            });
        }
        if let Some(clickhouse) = self.storage.clickhouse
            && entity.uses_clickhouse(clickhouse.entity_default)
        {
            let options = match &entity.clickhouse {
                Some(ClickHouseEntityStorage::Options(options)) => options.clone(),
                Some(ClickHouseEntityStorage::Enabled(_)) | None => Default::default(),
            };
            storages.push(TableStorage::ClickHouse {
                partition_by: options.partition_by,
                order_by: options.order_by.map(|columns| {
                    columns
                        .iter()
                        .map(|column| column.field_name().to_string())
                        .collect()
                }),
                ttl: options.ttl,
                skipping_indexes: options
                    .skipping_indexes
                    .unwrap_or_default()
                    .into_iter()
                    .map(|index| ClickHouseSkippingIndex {
                        name: index.name,
                        expr: index.expr,
                        index_type: index.index_type,
                        granularity: index.granularity,
                    })
                    .collect(),
            });
        }
        Ok(Table {
            name: entity.name.clone(),
            description: entity.description.clone(),
            internal: entity.internal,
            cross_chain: entity.is_cross_chain(self.default_chain_scope),
            fields: entity
                .get_fields()
                .into_iter()
                .map(|field| self.field_record(entity, field))
                .collect::<Result<_>>()?,
            storages,
        })
    }

    fn field_record(&self, entity: &Entity, field: &super::entity_parsing::Field) -> Result<Field> {
        if let Some(derived) = field.get_derived_from_field() {
            let source = self
                .schema
                .entities
                .get(&derived.derived_from_entity)
                .with_context(|| format!("Unknown entity {}", derived.derived_from_entity))?;
            let id = UserDefinedFieldType::Single(source.get_id_scalar()?)
                .to_underlying_postgres_primitive(&self.schema)?;
            return Ok(Field {
                name: derived.field_name,
                description: derived.description,
                optional: false,
                references: None,
                derived_from: Some(TableField {
                    table: derived.derived_from_entity,
                    field: derived.derived_from_field,
                }),
                data_type: list_of(data_type(id)),
            });
        }
        let stored = field
            .get_postgres_field(&self.schema, entity)?
            .with_context(|| format!("Field {} is not stored", field.name))?;
        let element = data_type(stored.field_type);
        Ok(Field {
            name: stored.field_name,
            description: stored.description,
            optional: stored.is_nullable,
            references: stored.linked_entity.map(|table| TableField {
                table,
                field: ID_FIELD_NAME.to_string(),
            }),
            derived_from: None,
            data_type: if stored.is_array {
                list_of(element)
            } else {
                element
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::json_schema;
    use crate::config_parsing::indexer_config::IndexerConfig;
    use pretty_assertions::assert_eq;
    use serde_json::{Value, json};
    use std::{collections::HashMap, path::PathBuf};

    fn record_of(yaml: &str, schema: &str, files: &[(&str, &str)]) -> Value {
        let files = files
            .iter()
            .map(|(path, content)| ((*path).to_string(), (*content).to_string()))
            .collect();
        let config =
            IndexerConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &files).unwrap();
        serde_json::to_value(config.config_record().unwrap()).unwrap()
    }

    #[test]
    fn published_json_schema_is_current() {
        let path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../envio/config-record.schema.json");
        let published: Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(
            published,
            serde_json::to_value(json_schema()).unwrap(),
            "Please run 'make update-generated-docs'"
        );
    }

    #[test]
    fn describes_every_evm_and_storage_setting() {
        let yaml = r#"
name: everything
description: Not in the record
raw_events: true
address_format: lowercase
rollback_on_reorg: false
save_full_history: true
bytes_type: uint8array
disable_default_cross_chain: true
storage:
  postgres:
    column_name_format: snake_case
  clickhouse: true
contracts:
  - name: Pool
    events:
      - event: "Swap(address indexed sender, (uint256 a, int24 b)[] legs)"
      - event: "Quiet(uint256 indexed amount) anonymous"
        name: Hidden
  - name: Factory
    events:
      - event: PoolCreated(address pool)
chains:
  - id: 4294967296
    start_block: latest
    rpc:
      url: https://secret.example.test
      for: sync
    contracts:
      - name: Pool
  - id: 1
    start_block: 5
    end_block: 10
    max_reorg_depth: 64
    contracts:
      - name: Pool
        start_block: 7
        address:
          - "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
          - "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"
      - name: Factory
  - id: 10
    skip: true
    start_block: 0
"#;
        let schema = r#"
"Which way"
enum Side { SELL BUY }
type Owner @crossChain @storage(postgres: true) {
  id: Bytes!
  pools: [Pool!]! @derivedFrom(field: "owner")
}
"A pool"
type Pool
  @storage(postgres: true)
  @index(fields: ["size", ["at", "DESC"]])
  @index(
    fields: ["at"]
    include: ["size"]
    where: { size: { _gt: "5" }, side: { _in: ["BUY", "SELL"] }, note: { _is_null: false } }
  ) {
  id: ID!
  owner: Owner! @index
  side: Side!
  "Free text"
  note: String
  size: BigInt!
  limited: BigInt! @config(precision: 76)
  price: BigDecimal @config(precision: 38, scale: 18)
  amounts: [BigDecimal!]!
  ratio: Float!
  open: Boolean!
  at: Timestamp!
  extra: Json!
}
type Trade @internal
  @storage(
    clickhouse: {
      partitionBy: "toYYYYMM(at)"
      orderBy: ["at"]
      ttl: "at + INTERVAL 1 DAY"
      skippingIndexes: [{ name: "by_at", expr: "at", type: "minmax", granularity: 2 }]
    }
  ) {
  id: Int!
  at: Timestamp!
}
"#;
        let string = || json!({ "type": "string" });
        let bytes = || json!({ "type": "bytes", "length": "unbounded" });
        let milliseconds = || json!({ "type": "timestamp", "unit": "milliseconds" });
        assert_eq!(
            record_of(yaml, schema, &[]),
            json!({
                "name": "everything",
                "rawEvents": true,
                "chainIdType": { "type": "integer", "unsigned": false, "bits": 64 },
                "ecosystems": [{
                    "type": "evm",
                    "addressFormat": "lowercase",
                    "rollbackOnReorg": false,
                    "saveFullHistory": true,
                    "chains": [
                        {
                            "id": 1,
                            "startBlock": 5,
                            "endBlock": 10,
                            "maxReorgDepth": 64,
                            "contracts": [
                                { "name": "Factory", "addresses": [] },
                                {
                                    "name": "Pool",
                                    "addresses": [
                                        "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
                                        "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3",
                                    ],
                                    "startBlock": 7,
                                },
                            ],
                        },
                        {
                            "id": 4_294_967_296_u64,
                            "startBlock": "latest",
                            "contracts": [{ "name": "Pool", "addresses": [] }],
                        },
                    ],
                    "contracts": [
                        {
                            "name": "Factory",
                            "events": [
                                { "name": "PoolCreated", "event": "PoolCreated(address pool)" },
                            ],
                        },
                        {
                            "name": "Pool",
                            "events": [
                                {
                                    "name": "Hidden",
                                    "event": "Quiet(uint256 indexed amount) anonymous",
                                },
                                {
                                    "name": "Swap",
                                    "event": "Swap(address indexed sender, (uint256,int24)[] legs)",
                                },
                            ],
                        },
                    ],
                }],
                "storages": [
                    { "type": "postgres", "columnNameFormat": "snakeCase" },
                    { "type": "clickhouse", "columnNameFormat": "original" },
                ],
                "types": [{
                    "name": "Side",
                    "description": "Which way",
                    "type": { "type": "string", "enum": ["SELL", "BUY"] },
                }],
                "tables": [
                    {
                        "name": "Owner",
                        "crossChain": true,
                        "fields": [
                            { "name": "id", "type": bytes() },
                            {
                                "name": "pools",
                                "derivedFrom": { "table": "Pool", "field": "owner" },
                                "type": { "type": "array", "items": string() },
                            },
                        ],
                        "storages": [{ "type": "postgres" }],
                    },
                    {
                        "name": "Pool",
                        "description": "A pool",
                        "fields": [
                            { "name": "id", "type": string() },
                            {
                                "name": "owner",
                                "references": { "table": "Owner", "field": "id" },
                                "type": bytes(),
                            },
                            { "name": "side", "type": { "type": "ref", "ref": "Side" } },
                            {
                                "name": "note",
                                "description": "Free text",
                                "optional": true,
                                "type": string(),
                            },
                            {
                                "name": "size",
                                "type": { "type": "integer", "unsigned": false, "bits": "unbounded" },
                            },
                            {
                                "name": "limited",
                                "type": { "type": "decimal", "precision": 76, "scale": 0 },
                            },
                            {
                                "name": "price",
                                "optional": true,
                                "type": { "type": "decimal", "precision": 38, "scale": 18 },
                            },
                            {
                                "name": "amounts",
                                "type": {
                                    "type": "array",
                                    "items": {
                                        "type": "decimal",
                                        "precision": "unbounded",
                                        "scale": "unbounded",
                                    },
                                },
                            },
                            { "name": "ratio", "type": { "type": "float" } },
                            { "name": "open", "type": { "type": "boolean" } },
                            { "name": "at", "type": milliseconds() },
                            { "name": "extra", "type": { "type": "json" } },
                        ],
                        "storages": [{
                            "type": "postgres",
                            "indexes": [
                                { "fields": [{ "field": "owner", "direction": "asc" }] },
                                {
                                    "fields": [
                                        { "field": "size", "direction": "asc" },
                                        { "field": "at", "direction": "desc" },
                                    ],
                                },
                                {
                                    "fields": [{ "field": "at", "direction": "asc" }],
                                    "include": ["size"],
                                    "where": [
                                        { "operator": "isNotNull", "field": "note" },
                                        {
                                            "operator": "in",
                                            "field": "side",
                                            "values": ["BUY", "SELL"],
                                        },
                                        { "operator": "gt", "field": "size", "value": "5" },
                                    ],
                                },
                            ],
                        }],
                    },
                    {
                        "name": "Trade",
                        "internal": true,
                        "fields": [
                            {
                                "name": "id",
                                "type": { "type": "integer", "unsigned": false, "bits": 32 },
                            },
                            { "name": "at", "type": milliseconds() },
                        ],
                        "storages": [{
                            "type": "clickhouse",
                            "partitionBy": "toYYYYMM(at)",
                            "orderBy": ["at"],
                            "ttl": "at + INTERVAL 1 DAY",
                            "skippingIndexes": [{
                                "name": "by_at",
                                "expr": "at",
                                "type": "minmax",
                                "granularity": 2,
                            }],
                        }],
                    },
                ],
            })
        );
    }

    #[test]
    fn describes_only_the_program_types_the_instructions_use() {
        let yaml = r#"
name: pool
ecosystem: svm
chains:
  - id: solana
    start_slot: 100
  - id: solana-devnet
    start_slot: latest
programs:
  - name: Pool
    program_id:
      solana: TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
      solana-devnet: _
    idl: pool.json
  - name: Memo
    program_id:
      solana: MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr
      solana-devnet: MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr
    instructions:
      - name: any
        discriminator: "0x"
      - name: note
        discriminator: "0xAB"
        args:
          - name: body
            type:
              struct:
                - name: text
                  type: string
"#;
        let idl = r#"{
  "instructions": [
    { "name": "swap", "discriminator": [1, 255], "accounts": [],
      "args": [{ "name": "legs", "type": { "vec": { "defined": "Leg" } } }] }
  ],
  "types": [
    { "name": "Leg", "type": { "kind": "struct", "fields": [
      { "name": "side", "type": { "defined": "Side" } },
      { "name": "path", "type": { "option": { "array": ["u8", 32] } } } ] } },
    { "name": "Side", "type": { "kind": "enum", "variants": [
      { "name": "Buy" },
      { "name": "Limit", "fields": [{ "name": "price", "type": "u64" }] } ] } },
    { "name": "Unused", "type": { "kind": "struct", "fields": [] } }
  ]
}"#;
        assert_eq!(
            record_of(yaml, "type A { id: ID! }", &[("pool.json", idl)])["ecosystems"],
            json!([{
                "type": "svm",
                "chains": [
                    {
                        "id": 7_565_164,
                        "startSlot": 100,
                        "programs": [
                            {
                                "name": "Memo",
                                "addresses": ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"],
                            },
                            {
                                "name": "Pool",
                                "addresses": ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"],
                            },
                        ],
                    },
                    {
                        "id": 7_565_165,
                        "startSlot": "latest",
                        "programs": [{
                            "name": "Memo",
                            "addresses": ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"],
                        }],
                    },
                ],
                "programs": [
                    {
                        "name": "Memo",
                        "instructions": [
                            { "name": "any", "discriminator": "0x", "args": null },
                            {
                                "name": "note",
                                "discriminator": "0xab",
                                "args": [{
                                    "name": "body",
                                    "type": { "defined": { "name": "note.body" } },
                                }],
                            },
                        ],
                        "types": [{
                            "name": "note.body",
                            "type": {
                                "kind": "struct",
                                "fields": [{ "name": "text", "type": "string" }],
                            },
                        }],
                    },
                    {
                        "name": "Pool",
                        "instructions": [{
                            "name": "swap",
                            "discriminator": "0x01ff",
                            "args": [{
                                "name": "legs",
                                "type": { "vec": { "defined": { "name": "Leg" } } },
                            }],
                        }],
                        "types": [
                            {
                                "name": "Leg",
                                "type": {
                                    "kind": "struct",
                                    "fields": [
                                        { "name": "side", "type": { "defined": { "name": "Side" } } },
                                        { "name": "path", "type": { "option": { "array": ["u8", 32] } } },
                                    ],
                                },
                            },
                            {
                                "name": "Side",
                                "type": {
                                    "kind": "enum",
                                    "variants": [
                                        { "name": "Buy", "fields": [] },
                                        {
                                            "name": "Limit",
                                            "fields": [{ "name": "price", "type": "u64" }],
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                ],
            }])
        );
    }

    #[test]
    fn is_the_same_however_the_config_is_written() {
        let schema = "type A { id: ID! }";
        let global = r#"
name: same
contracts:
  - name: Token
    events:
      - event: "Transfer(address indexed from, address indexed to, uint256 value)"
      - event: "Approval(address owner, uint value)"
chains:
  - id: 10
    start_block: 0
    contracts:
      - name: Token
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
  - id: 1
    start_block: 0
    rpc: https://one.example.test
    contracts:
      - name: Token
        address:
          - "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
          - "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"
"#;
        let reordered = r#"
name: same
full_batch_size: 10
contracts:
  - name: Token
    handler: src/Token.ts
    events:
      - event: "event Approval(address owner, uint256 value);"
      - event: "Transfer(address indexed from,address indexed to,uint256 value)"
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address:
          - "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984"
          - "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
  - id: 10
    start_block: 0
    contracts:
      - name: Token
        address: "0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"
"#;
        assert_eq!(
            record_of(global, schema, &[]),
            record_of(reordered, schema, &[])
        );
    }
}
