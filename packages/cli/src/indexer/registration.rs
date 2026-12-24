//! The handler registrations. JavaScript records each `indexer.onEvent`,
//! `contractRegister`, `onBlock` and `onTransaction` call as data, once it has
//! run the call's `where` for every chain; `Registry` validates the call
//! against the config there, so a mistake throws at the call site, and keeps
//! it. `Registry::compile` then merges, backfills raw events, drops what a
//! `where` opted out of and numbers each chain's registrations, as the chain
//! buffer and JavaScript's item dispatch both read them.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{Context, bail, ensure};
use napi_derive::napi;
use serde_json::{Map, Value};
use strum::VariantArray;

use super::config::{HostChain, HostContract, HostEvent, ParamJson, RunConfig, RunConfigHandle};
use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::deliver::svm_field_bits;
use crate::chain_buffer::matching::transactions::TransactionHandlerRegistration;
use crate::chain_buffer::schedule::BlockHandlerInput;
use crate::chain_buffer::selection::fuel::{FuelEventKind, FuelOnEventRegistrationInput};
use crate::chain_buffer::selection::svm::{
    SvmInstructionInput, SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::selection::svm_fields;
use crate::chain_buffer::tables::fuel::FuelBlockField;
use crate::chain_buffer::tables::svm::{
    SvmBlockField, SvmJoinedRowConditions, SvmTransactionField, parse_joined_row_conditions,
};
use crate::chain_buffer::{
    ChainHandlers, Dispatch, EventDispatch, EventPosition, RegistrationsInput,
};
use crate::config_parsing::human_config::svm::ArgType;
use crate::ecosystems::evm::abi_value_type::{AbiValueType, data_words};
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTransactionField, fields_in_mask};
use crate::ecosystems::evm::filterable_fields::{
    EvmJoinedRowConditions, parse_event_conditions, parse_transaction_handler_conditions,
};
use crate::ecosystems::evm::log_filter::{
    AddressParam, DataFilter, LogFilter, LogFilters, TopicFilter,
};
use crate::ecosystems::evm::registration::{OnEventRegistrationInput, ParamMeta};
use crate::ecosystems::field_conditions::{
    AllowedValues, ReferencedContracts, ValueType, contract_of_addresses,
};
use crate::ecosystems::svm::borsh_decoder::{ArgsSchema, defined_types_of};
use crate::ecosystems::svm::instruction_conditions::{
    AccountConditions, ArgumentConditions, InstructionConditions,
};
use crate::ecosystems::svm::types::discriminator_bytes;
use crate::ecosystems::value_filter::{ValueFilter, Word};
use crate::fetching::fetch_state::{BlockRegistration, EventRegistration, TransactionRegistration};

/// One chain's `where` of an `onEvent`, `onInstruction` or `contractRegister`
/// call, as JavaScript ran it.
#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct ChainWhere {
    pub chain_id: i64,
    /// A boolean or an object, with `chain.<Contract>.addresses` replaced by
    /// `{"$addressesOf": "<Contract>"}`.
    pub value: Value,
    /// The callback read `chain.<Contract>.addresses`.
    pub reads_addresses: bool,
}

#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct OnEventCall {
    pub contract_name: String,
    pub event_name: String,
    /// A `contractRegister` rather than a handler.
    pub is_contract_register: bool,
    pub is_wildcard: bool,
    /// The `fields` option as the call gave it.
    pub fields: Option<Value>,
    /// Absent without a `where`.
    pub where_by_chain: Option<Vec<ChainWhere>>,
    pub call_site: CallSite,
}

/// One chain an `onBlock` or `onSlot` `where` keeps.
#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct ChainBlockRange {
    pub chain_id: i64,
    /// The chain's start, `latest` resolved.
    pub chain_start_block: i64,
    pub start_block: Option<i64>,
    pub end_block: Option<i64>,
    pub interval: i64,
}

#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct OnBlockCall {
    pub name: String,
    pub fields: Option<Value>,
    pub ranges: Vec<ChainBlockRange>,
    pub call_site: CallSite,
}

/// One chain an `onTransaction` `where` keeps: `true` or its filter object.
#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct ChainTransactionWhere {
    pub chain_id: i64,
    pub value: Value,
}

#[derive(Clone, PartialEq)]
#[napi(object, object_to_js = false)]
pub struct OnTransactionCall {
    pub name: String,
    pub fields: Option<Value>,
    pub where_by_chain: Vec<ChainTransactionWhere>,
    pub call_site: CallSite,
}

/// The fields one registration reads, by table, in selection order.
#[derive(Clone, Debug, Default, PartialEq)]
struct FieldSelection {
    block: Vec<String>,
    transaction: Vec<String>,
    instruction: Vec<String>,
    account_activity: Vec<String>,
    log: Vec<String>,
}

impl FieldSelection {
    fn union(&self, other: &FieldSelection) -> FieldSelection {
        let union = |a: &[String], b: &[String]| {
            let mut fields = a.to_vec();
            for field in b {
                if !fields.contains(field) {
                    fields.push(field.clone());
                }
            }
            fields
        };
        FieldSelection {
            block: union(&self.block, &other.block),
            transaction: union(&self.transaction, &other.transaction),
            instruction: union(&self.instruction, &other.instruction),
            account_activity: union(&self.account_activity, &other.account_activity),
            log: union(&self.log, &other.log),
        }
    }
}

/// What a `where` narrows one registration to on its chain.
#[derive(Clone, Debug, PartialEq)]
enum EventFilter {
    Evm {
        logs: LogFilters,
        joined: EvmJoinedRowConditions,
        referenced_contracts: ReferencedContracts,
    },
    /// The `where` is `false` for the chain.
    Fuel { skipped: bool },
    Svm {
        conditions: InstructionConditions,
        joined: SvmJoinedRowConditions,
    },
    /// envio-tests' ScriptedSource delivers the items that name no event
    /// through a registration of an EVM event config.yaml doesn't declare. It
    /// selects no logs. `position` is where ScriptedSource put the event in
    /// JavaScript's `Config.chain`, whose chain the registry's config may not
    /// have.
    Scripted { position: EventPosition },
}

impl EventFilter {
    fn filter_by_addresses(&self) -> bool {
        match self {
            EventFilter::Evm { logs, .. } => logs
                .iter()
                .any(|filter| filter.contract_address_positions() > 0),
            EventFilter::Fuel { .. } | EventFilter::Svm { .. } | EventFilter::Scripted { .. } => {
                false
            }
        }
    }

    /// The `where` opts the registration out of the chain.
    fn is_dropped(&self) -> bool {
        match self {
            EventFilter::Evm { logs, .. } => logs.is_empty(),
            EventFilter::Fuel { skipped } => *skipped,
            EventFilter::Svm { .. } | EventFilter::Scripted { .. } => false,
        }
    }

    /// Two registrations a handler and a contractRegister can share.
    fn same_target(&self, other: &EventFilter) -> bool {
        match (self, other) {
            (EventFilter::Svm { .. }, EventFilter::Svm { .. }) => true,
            _ => self == other,
        }
    }
}

/// An event registration of one chain.
#[derive(Clone, Debug)]
struct EventRegistrationEntry {
    contract_name: String,
    event_name: String,
    handler_slot: Option<u32>,
    contract_register_slot: Option<u32>,
    is_wildcard: bool,
    start_block: Option<i64>,
    filter: EventFilter,
    /// Absent when the registration reads what config.yaml selects for its
    /// event.
    inline_fields: Option<FieldSelection>,
}

impl EventRegistrationEntry {
    fn depends_on_addresses(&self) -> bool {
        !self.is_wildcard || self.filter.filter_by_addresses()
    }

    fn same_event_and_filter(&self, other: &EventRegistrationEntry) -> bool {
        self.contract_name == other.contract_name
            && self.event_name == other.event_name
            && self.is_wildcard == other.is_wildcard
            && self.start_block_matters_equal(other)
            && self.filter.same_target(&other.filter)
    }

    /// EVM and Fuel compare the `where`'s start block with the filter; SVM
    /// merges whatever its `where` says.
    fn start_block_matters_equal(&self, other: &EventRegistrationEntry) -> bool {
        match self.filter {
            EventFilter::Svm { .. } => true,
            EventFilter::Evm { .. } | EventFilter::Fuel { .. } | EventFilter::Scripted { .. } => {
                self.start_block == other.start_block
            }
        }
    }

    /// `self`'s handler and place, with `other`'s contractRegister and the
    /// fields both read.
    fn merged_with(&self, other: &EventRegistrationEntry, default: &FieldSelection) -> Self {
        let inline_fields = match (&self.inline_fields, &other.inline_fields) {
            (None, None) => None,
            (a, b) => Some(
                a.as_ref()
                    .unwrap_or(default)
                    .union(b.as_ref().unwrap_or(default)),
            ),
        };
        EventRegistrationEntry {
            contract_register_slot: other.contract_register_slot,
            inline_fields,
            ..self.clone()
        }
    }
}

#[derive(Clone, Debug)]
struct BlockRegistrationEntry {
    name: String,
    slot: u32,
    start_block: Option<i64>,
    end_block: Option<i64>,
    interval: i64,
    block_field_mask: Option<u64>,
}

#[derive(Clone, Debug)]
struct TransactionRegistrationEntry {
    name: String,
    slot: u32,
    registration: TransactionHandlerRegistration,
}

/// What one chain's calls registered, in call order.
#[derive(Clone, Debug, Default)]
struct ChainCalls {
    events: Vec<EventRegistrationEntry>,
    blocks: Vec<BlockRegistrationEntry>,
    transactions: Vec<TransactionRegistrationEntry>,
}

/// Where user code made a registration call.
#[napi(object)]
#[derive(Clone, Default, PartialEq)]
pub struct CallSite {
    /// The user files on the call's stack, innermost first, relative to the
    /// working directory.
    pub files: Vec<String>,
    /// Made while envio's loader evaluated the handler files, rather than by a
    /// module something else, such as a test, imported.
    pub loaded_by_envio: bool,
}

impl CallSite {
    /// Whether `self`, made by envio's loader, repeats `earlier`, made by a
    /// module something else imported: the same file evaluated a second time,
    /// once by a test's import and once by envio. Compared by file, not line: the test
    /// runner transforms its copy, and a transform without a source map shifts
    /// its lines. A runner can add the importer's files below the file's own.
    fn repeats(&self, earlier: &CallSite) -> bool {
        let shared = self.files.len().min(earlier.files.len());
        self.loaded_by_envio
            && !earlier.loaded_by_envio
            && shared > 0
            && self.files[..shared] == earlier.files[..shared]
    }
}

/// A call's options: everything but its call site.
#[derive(Clone, PartialEq)]
enum CallOptions {
    Event(OnEventCall),
    Block(OnBlockCall),
    Transaction(OnTransactionCall),
    Rollback,
}

struct RecordedCall {
    options: CallOptions,
    call_site: CallSite,
}

/// The calls the handler files made, against the config they were made for.
#[napi]
pub struct Registry {
    config: Arc<RunConfig>,
    next_slot: u32,
    by_chain: BTreeMap<i64, ChainCalls>,
    calls: Vec<RecordedCall>,
}

fn reason(message: String) -> napi::Error {
    napi::Error::from_reason(message)
}

fn quoted_join<S: AsRef<str>>(names: &[S]) -> String {
    names
        .iter()
        .map(|name| format!("\"{}\"", name.as_ref()))
        .collect::<Vec<_>>()
        .join(", ")
}

fn list_or_none(names: &[&str]) -> String {
    if names.is_empty() {
        "none".to_string()
    } else {
        quoted_join(names)
    }
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

struct Nouns {
    contract: &'static str,
    event: &'static str,
    on_block_method: &'static str,
}

fn nouns(ecosystem: Ecosystem) -> Nouns {
    match ecosystem {
        Ecosystem::Svm => Nouns {
            contract: "program",
            event: "instruction",
            on_block_method: "onSlot",
        },
        Ecosystem::Evm | Ecosystem::Fuel => Nouns {
            contract: "contract",
            event: "event",
            on_block_method: "onBlock",
        },
    }
}

fn field_names<F: Copy>(variants: &[F], name: impl Fn(F) -> &'static str) -> Vec<&'static str> {
    variants.iter().map(|&field| name(field)).collect()
}

fn evm_block_fields() -> Vec<&'static str> {
    field_names(EvmBlockField::VARIANTS, EvmBlockField::name)
}

fn evm_transaction_fields() -> Vec<&'static str> {
    field_names(EvmTransactionField::VARIANTS, EvmTransactionField::name)
}

fn svm_block_fields() -> Vec<&'static str> {
    field_names(SvmBlockField::VARIANTS, SvmBlockField::name)
}

fn block_fields_of(ecosystem: Ecosystem) -> Vec<&'static str> {
    match ecosystem {
        Ecosystem::Evm => evm_block_fields(),
        Ecosystem::Svm => svm_block_fields(),
        Ecosystem::Fuel => field_names(FuelBlockField::VARIANTS, FuelBlockField::name),
    }
}

fn transaction_fields_of(ecosystem: Ecosystem) -> Vec<&'static str> {
    match ecosystem {
        Ecosystem::Evm => evm_transaction_fields(),
        Ecosystem::Svm => field_names(SvmTransactionField::VARIANTS, SvmTransactionField::name),
        Ecosystem::Fuel => vec![],
    }
}

/// A selection as the bitmask of a table whose columns are `ordered`.
fn mask(fields: &[String], ordered: &[&str]) -> u64 {
    fields
        .iter()
        .filter_map(|field| ordered.iter().position(|known| known == field))
        .fold(0, |mask, code| mask | 1 << code)
}

/// The fields of an SVM handler table a `fields` option can name.
fn svm_handler_fields(table: &[svm_fields::HandlerField]) -> Vec<&'static str> {
    table
        .iter()
        .map(|field| field.js_name)
        // Selected by naming an `accountActivity` field.
        .filter(|name| *name != "accountActivities")
        .collect()
}

/// A `fields` option, checked to be an object of the `valid_keys` tables.
fn fields_object<'a>(
    fields: &'a Value,
    registration: &str,
    valid_keys: &[&str],
    shape_noun: &str,
) -> napi::Result<&'a Map<String, Value>> {
    let object = fields.as_object().ok_or_else(|| {
        reason(format!(
            "The fields option of {registration} must be an object of {shape_noun} field names."
        ))
    })?;
    for key in object.keys() {
        if !valid_keys.contains(&key.as_str()) {
            return Err(reason(format!(
                "Invalid \"{key}\" key in the fields option of {registration}. Valid keys: {}.",
                quoted_join(valid_keys)
            )));
        }
    }
    Ok(object)
}

/// The field names one table of a `fields` option lists, each checked once.
fn parse_fields(
    fields: &Map<String, Value>,
    kind: &str,
    valid: &[&str],
    registration: &str,
    reject_empty: bool,
) -> napi::Result<Vec<String>> {
    let Some(listed) = fields.get(kind) else {
        return Ok(vec![]);
    };
    let listed = listed.as_array().ok_or_else(|| {
        reason(format!(
            "The fields.{kind} option of {registration} must be an array of field names."
        ))
    })?;
    let mut seen: Vec<String> = Vec::new();
    for name in listed {
        let name = name.as_str().unwrap_or_default();
        if !valid.contains(&name) {
            return Err(reason(format!(
                "Invalid \"{name}\" field in the fields.{kind} option of {registration}. Valid {kind} fields: {}.",
                quoted_join(valid)
            )));
        }
        if seen.iter().any(|known| known == name) {
            return Err(reason(format!(
                "Duplicate \"{name}\" field in the fields.{kind} option of {registration}."
            )));
        }
        seen.push(name.to_string());
    }
    if reject_empty && seen.is_empty() {
        return Err(reason(format!(
            "The fields.{kind} option of {registration} must list at least one field."
        )));
    }
    Ok(seen)
}

fn with_field(mut fields: Vec<String>, field: &str) -> Vec<String> {
    if !fields.iter().any(|known| known == field) {
        fields.push(field.to_string());
    }
    fields
}

/// The block and transaction fields an EVM `fields` option lists, the block's
/// key included.
fn parse_evm_fields(
    fields: &Value,
    registration: &str,
) -> napi::Result<(Vec<String>, Vec<String>)> {
    let object = fields_object(
        fields,
        registration,
        &["block", "transaction"],
        "block and transaction",
    )?;
    let block = parse_fields(object, "block", &evm_block_fields(), registration, false)?;
    let transaction = parse_fields(
        object,
        "transaction",
        &evm_transaction_fields(),
        registration,
        false,
    )?;
    Ok((with_field(block, "number"), transaction))
}

fn sighash_word(sighash: &str) -> anyhow::Result<Word> {
    crate::hex::decode_prefixed(sighash, "event signature hash")
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .with_context(|| format!("The event signature hash {sighash} is not 32 bytes of hex"))
}

fn param_meta(param: &ParamJson) -> ParamMeta {
    ParamMeta {
        name: param.name.clone(),
        abi_type: param.abi_type.clone(),
        indexed: param.indexed,
        components: param
            .components
            .as_ref()
            .map(|components| components.iter().map(param_meta).collect()),
    }
}

/// The block a `where` starts its event at. EVM and SVM also filter by a
/// block's other fields, which are read apart.
fn where_start_block(ecosystem: Ecosystem, chain_where: &Value) -> anyhow::Result<Option<i64>> {
    let Some(block) = chain_where.get("block") else {
        return Ok(None);
    };
    let key = match ecosystem {
        Ecosystem::Evm => "number",
        Ecosystem::Fuel => "height",
        Ecosystem::Svm => "slot",
    };
    let fields = block.as_object().with_context(|| {
        format!("Expected `block` to be an object, e.g. {{ {key}: {{ _gte: 100 }} }}")
    })?;
    if ecosystem == Ecosystem::Fuel
        && let Some(unknown) = fields.keys().find(|given| *given != key)
    {
        bail!("`block` takes only `{key}`, not \"{unknown}\"");
    }
    let Some(range) = fields.get(key) else {
        return Ok(None);
    };
    let takes = format!("`block.{key}` takes only `_gte`, the block the handler starts at");
    let range = range
        .as_object()
        .with_context(|| format!("{takes}, e.g. {{ block: {{ {key}: {{ _gte: 100 }} }} }}"))?;
    if let Some(operator) = range.keys().find(|operator| *operator != "_gte") {
        bail!(
            "{takes}, not \"{operator}\". Compare the block in the handler instead, or use \
             `indexer.{}`, which takes `_lte` and `_every`",
            nouns(ecosystem).on_block_method
        );
    }
    range
        .get("_gte")
        .map(|start| {
            start
                .as_i64()
                .filter(|start| *start >= 0)
                .with_context(|| format!("{takes}, and it must be a whole number from 0"))
        })
        .transpose()
}

/// What a registration's `where` compares `chain.<Contract>.addresses` with.
struct AddressComparisons<'a> {
    own_contract: &'a str,
    contracts: &'a mut ReferencedContracts,
}

/// What one entry of an EVM `where`'s `params` asks of a log.
fn evm_log_filter(
    event: &HostEvent,
    given: &Map<String, Value>,
    addresses: &mut AddressComparisons,
) -> anyhow::Result<LogFilter> {
    if let Some(key) = given
        .keys()
        .find(|key| !event.params.iter().any(|param| &param.name == *key))
    {
        let names: Vec<&str> = event
            .params
            .iter()
            .map(|param| param.name.as_str())
            .collect();
        bail!(
            "The event has no parameter \"{key}\" to filter by. Its parameters: {}",
            list_or_none(&names)
        );
    }
    let mut topics = Vec::new();
    if let Some(sighash) = &event.sighash {
        topics.push(TopicFilter::one_of([sighash_word(sighash)?]));
    }
    let mut data = Vec::new();
    let mut address_params = Vec::new();
    let mut word_index = 0;
    for param in &event.params {
        let given = given.get(&param.name);
        let unusable = || {
            format!(
                "The filter of the parameter \"{}\" can't be used",
                param.name
            )
        };
        if param.indexed {
            let position = topics.len();
            let Some(given) = given else {
                topics.push(TopicFilter::Any);
                continue;
            };
            let value_type = AbiValueType::of_topic(&param.abi_type)?;
            // The query itself follows the contract's own addresses.
            if value_type.is_address()
                && contract_of_addresses(given) == Some(addresses.own_contract)
            {
                topics.push(TopicFilter::ContractAddresses);
                continue;
            }
            let allowed = AllowedValues::parse(&value_type, given, addresses.contracts)
                .with_context(unusable)?;
            topics.push(match allowed {
                AllowedValues::Listed(ValueFilter::Word(filter)) => TopicFilter::Word(filter),
                AllowedValues::Listed(ValueFilter::BytesOneOf(_)) => {
                    unreachable!("a topic is a word")
                }
                AllowedValues::AddressesOf(contract) => {
                    address_params.push((AddressParam::Topic(position), contract));
                    TopicFilter::Any
                }
            });
            continue;
        }
        if let Some(given) = given {
            let parsed = AbiValueType::of_data(&param.abi_type)
                .and_then(|value_type| {
                    AllowedValues::parse(&value_type, given, addresses.contracts)
                })
                .with_context(unusable)?;
            match parsed {
                AllowedValues::Listed(value) => data.push(DataFilter { word_index, value }),
                AllowedValues::AddressesOf(contract) => {
                    address_params.push((AddressParam::DataWord(word_index), contract));
                }
            }
        }
        word_index += data_words(&param.abi_type)?;
    }
    // Codegen rejects an event with more topics than a log holds.
    let mut topics = topics.into_iter();
    Ok(LogFilter {
        topics: std::array::from_fn(|_| topics.next().unwrap_or(TopicFilter::Any)),
        data,
        address_params,
    })
}

/// The filter of an event registered without a `where`.
fn any_log_of(event: &HostEvent) -> anyhow::Result<LogFilters> {
    let mut addresses = AddressComparisons {
        own_contract: "",
        contracts: &mut ReferencedContracts::default(),
    };
    Ok([evm_log_filter(event, &Map::new(), &mut addresses)?].into())
}

/// What an EVM `where` asks of a log, its transaction and its block on one
/// chain.
fn evm_filter(
    event: &HostEvent,
    call: &OnEventCall,
    chain_where: Option<&ChainWhere>,
) -> anyhow::Result<EventFilter> {
    let mut contracts = ReferencedContracts::default();
    let mut addresses = AddressComparisons {
        own_contract: &call.contract_name,
        contracts: &mut contracts,
    };
    let any_log = Map::new();
    let given = match chain_where.map(|chain_where| &chain_where.value) {
        None | Some(Value::Bool(true)) => &any_log,
        Some(Value::Bool(false)) => {
            return Ok(EventFilter::Evm {
                logs: LogFilters::default(),
                joined: EvmJoinedRowConditions::default(),
                referenced_contracts: ReferencedContracts::default(),
            });
        }
        Some(given) => given.as_object().context("Expected an object")?,
    };
    if let Some(key) = given
        .keys()
        .find(|key| !["params", "transaction", "block"].contains(&key.as_str()))
    {
        bail!(
            "Unknown field \"{key}\". A filter by the event's parameters goes under \
             `params`, by its transaction's fields under `transaction` and by its \
             block's under `block`"
        );
    }
    let logs = match given.get("params") {
        None => vec![evm_log_filter(event, &any_log, &mut addresses)?],
        Some(Value::Object(params)) => vec![evm_log_filter(event, params, &mut addresses)?],
        Some(params) => {
            let entries = params
                .as_array()
                .context("Expected `params` to be an object or an array of objects")?;
            ensure!(
                !entries.is_empty(),
                "`params` lists no filter, so no event could match it. Leave it out to \
                 match any, or return `false` from the `where` callback to skip a chain"
            );
            entries
                .iter()
                .map(|entry| {
                    let params = entry
                        .as_object()
                        .context("Each entry in `params` must be an object")?;
                    evm_log_filter(event, params, &mut addresses)
                })
                .collect::<anyhow::Result<_>>()?
        }
    };
    let joined = match chain_where {
        Some(ChainWhere {
            value: value @ Value::Object(_),
            ..
        }) => parse_event_conditions(value, &mut contracts)?,
        _ => EvmJoinedRowConditions::default(),
    };
    ensure!(
        !chain_where.is_some_and(|chain_where| chain_where.reads_addresses)
            || !contracts.names().is_empty()
            || logs
                .iter()
                .any(|filter| filter.contract_address_positions() > 0),
        "The callback reads `chain.<Contract>.addresses` but doesn't use it as a filter value. Use \
         it directly, e.g. {{ params: {{ to: chain.{}.addresses }} }}",
        call.contract_name
    );
    check_referenced_contracts(&contracts, &logs, call)?;
    // Unlike a signature, an anonymous event's topic0 can't be left open: the
    // query would fetch every log of the contract, or of the chain for a
    // wildcard.
    if event.sighash.is_none()
        && logs
            .iter()
            .any(|filter| filter.topics[0].listed().is_none())
    {
        let first_param = event
            .params
            .iter()
            .find(|param| param.indexed)
            .map(|param| param.name.as_str())
            .unwrap_or_default();
        bail!(
            "An anonymous event has no signature topic to select its logs by, so every `where` \
             filter must name values for its first indexed parameter \"{first_param}\", e.g. \
             {{ params: {{ {first_param}: [...] }} }}"
        );
    }
    Ok(EventFilter::Evm {
        logs: logs.into(),
        joined,
        referenced_contracts: contracts,
    })
}

/// Whether comparing with these contracts' addresses gives the answer the user
/// expects, beyond the topics the query itself follows.
fn check_referenced_contracts(
    contracts: &ReferencedContracts,
    logs: &[LogFilter],
    call: &OnEventCall,
) -> anyhow::Result<()> {
    let Some(contract) = contracts.names().first() else {
        return Ok(());
    };
    // It runs as soon as a log is fetched, when a contract registered in an
    // earlier block may not be known yet, and never again on that log.
    ensure!(
        !call.is_contract_register,
        "`chain.{contract}.addresses` can only filter a contractRegister by an indexed parameter, \
         as the event's own contract. Compare the address in the handler instead"
    );
    // Nothing would narrow what is fetched, unlike the own contract's addresses.
    ensure!(
        !call.is_wildcard
            || !logs.iter().any(|filter| filter
                .address_params
                .iter()
                .any(|(param, _)| matches!(param, AddressParam::Topic(_)))),
        "A wildcard event can filter an indexed parameter only by its own contract's addresses, \
         `chain.{}.addresses`: with another contract's it would fetch the event from the whole \
         chain. Remove `wildcard: true`, or compare the address in the handler",
        call.contract_name
    );
    Ok(())
}

fn fuel_filter(chain_where: Option<&ChainWhere>) -> anyhow::Result<EventFilter> {
    let chain_where = chain_where.map(|chain_where| &chain_where.value);
    if let Some(Value::Object(object)) = chain_where
        && let Some(key) = object.keys().find(|key| *key != "block")
    {
        bail!("Unknown field \"{key}\". Fuel events can only be filtered by `block`");
    }
    Ok(EventFilter::Fuel {
        skipped: matches!(chain_where, Some(Value::Bool(false))),
    })
}

/// What the SVM decoders read a program's layouts from.
fn json_of(value: &impl serde::Serialize) -> napi::Result<String> {
    serde_json::to_string(value).map_err(|error| {
        napi::Error::from_reason(format!("Failed serializing an SVM layout: {error}"))
    })
}

fn svm_filter(
    event: &HostEvent,
    defined_types: Option<&BTreeMap<String, ArgType>>,
    chain_where: Option<&ChainWhere>,
) -> anyhow::Result<EventFilter> {
    let Some(chain_where) = chain_where else {
        return Ok(EventFilter::Svm {
            conditions: InstructionConditions::default(),
            joined: SvmJoinedRowConditions::default(),
        });
    };
    let given = chain_where
        .value
        .as_object()
        .context("Expected an object")?;
    let valid_keys = ["accounts", "args", "isInner", "transaction", "block"];
    if let Some(key) = given.keys().find(|key| !valid_keys.contains(&key.as_str())) {
        bail!(
            "Unknown field \"{key}\". Valid fields: {}",
            quoted_join(&valid_keys)
        );
    }
    let svm = event.svm.as_ref();
    let arguments = match given.get("args") {
        None => ArgumentConditions::default(),
        Some(given) => {
            let args = svm.and_then(|svm| svm.args.as_ref()).context(
                "The instruction attaches no args layout in config.yaml, so there is nothing to \
                 filter by. Give it an `args` layout, or attach an IDL",
            )?;
            let prefix = discriminator_bytes(svm.and_then(|svm| svm.discriminator.as_deref()))?;
            let defined_types = Arc::new(defined_types_of(defined_types)?);
            ArgumentConditions::parse(given, &ArgsSchema::new(prefix.len(), args, defined_types)?)?
        }
    };
    let accounts = match given.get("accounts") {
        None => AccountConditions::default(),
        Some(given) => {
            let names: Vec<Option<String>> = svm
                .map(|svm| svm.accounts.iter().map(|slot| slot.name.clone()).collect())
                .unwrap_or_default();
            AccountConditions::parse(given, &names)?
        }
    };
    Ok(EventFilter::Svm {
        conditions: InstructionConditions {
            is_inner: given
                .get("isInner")
                .map(|given| given.as_bool().context("`isInner` must be a boolean"))
                .transpose()?,
            accounts,
            arguments,
        },
        joined: parse_joined_row_conditions(&chain_where.value)?,
    })
}

impl Registry {
    fn ecosystem(&self) -> Ecosystem {
        self.config.startup.ecosystem
    }

    fn chains(&self) -> &[HostChain] {
        &self.config.host.chains
    }

    fn contract(&self, name: &str) -> Option<&HostContract> {
        self.config
            .host
            .contracts
            .iter()
            .find(|contract| contract.name == name)
    }

    /// Keeps a valid call, unless a copy of its file already made it: a file
    /// evaluated twice, once by a test's import and once by envio's loader,
    /// keeps the test's copy, the one the test runner mocks. Whether it kept
    /// the call.
    fn record(&mut self, options: CallOptions, call_site: CallSite) -> bool {
        let repeated = self
            .calls
            .iter()
            .any(|recorded| recorded.options == options && call_site.repeats(&recorded.call_site));
        if !repeated {
            self.calls.push(RecordedCall { options, call_site });
        }
        !repeated
    }

    fn take_slot(&mut self) -> u32 {
        let slot = self.next_slot;
        self.next_slot += 1;
        slot
    }

    fn chain_calls(&mut self, chain_id: i64) -> &mut ChainCalls {
        self.by_chain.entry(chain_id).or_default()
    }

    /// An `onEvent` `fields` option, the same on every chain.
    fn inline_fields(&self, call: &OnEventCall) -> napi::Result<Option<FieldSelection>> {
        let Some(fields) = &call.fields else {
            return Ok(None);
        };
        let (contract, event) = (&call.contract_name, &call.event_name);
        match self.ecosystem() {
            Ecosystem::Evm => {
                let (mut block, transaction) = parse_evm_fields(
                    fields,
                    &format!("the \"{event}\" event registration on contract \"{contract}\""),
                )?;
                // `toRawEvent` reads them for the `raw_events` row's own columns.
                if self.config.host.enable_raw_events {
                    block = with_field(with_field(block, "hash"), "timestamp");
                }
                Ok(Some(FieldSelection {
                    block,
                    transaction,
                    ..FieldSelection::default()
                }))
            }
            Ecosystem::Svm => {
                let registration = format!("the \"{event}\" instruction on program \"{contract}\"");
                let object = fields_object(
                    fields,
                    &registration,
                    &[
                        "instruction",
                        "transaction",
                        "accountActivity",
                        "block",
                        "log",
                    ],
                    "instruction, transaction, accountActivity, block and log",
                )?;
                let instruction = parse_fields(
                    object,
                    "instruction",
                    &svm_handler_fields(svm_fields::INSTRUCTION),
                    &registration,
                    false,
                )?;
                let mut transaction = parse_fields(
                    object,
                    "transaction",
                    &svm_handler_fields(svm_fields::TRANSACTION),
                    &registration,
                    false,
                )?;
                let account_activity = parse_fields(
                    object,
                    "accountActivity",
                    &svm_handler_fields(svm_fields::ACCOUNT_ACTIVITY),
                    &registration,
                    object.contains_key("accountActivity"),
                )?;
                let block =
                    parse_fields(object, "block", &svm_block_fields(), &registration, false)?;
                // Counts over every transaction of a slot, which only a slot
                // handler selects for now: in an instruction's query, the
                // instruction selection narrows the transactions returned.
                if let Some(name) = SvmBlockField::VARIANTS
                    .iter()
                    .filter(|&&field| {
                        SvmBlockField::TRANSACTION_COUNTS_MASK & (1 << field as u32) != 0
                    })
                    .map(|field| field.name())
                    .find(|name| block.iter().any(|field| field == name))
                {
                    return Err(reason(format!(
                        "The \"{name}\" block field is not supported on `indexer.onInstruction` yet. Select it in an `indexer.onSlot` handler instead, or remove it from the fields.block option of {registration}."
                    )));
                }
                let log = parse_fields(
                    object,
                    "log",
                    &svm_handler_fields(svm_fields::LOG),
                    &registration,
                    object.contains_key("log"),
                )?;
                if !account_activity.is_empty() {
                    transaction = with_field(transaction, "accountActivities");
                }
                Ok(Some(FieldSelection {
                    block: with_field(block, "slot"),
                    transaction,
                    instruction,
                    account_activity,
                    log,
                }))
            }
            Ecosystem::Fuel => Err(reason(format!(
                "The fields option of the \"{event}\" event registration on contract \"{contract}\" is not supported on Fuel. Select the fields in your config instead."
            ))),
        }
    }

    /// The registration no chain could dispatch, named with what is
    /// configured instead.
    fn not_configured(&self, contract_name: &str, event_name: &str) -> napi::Error {
        let mut contract_names: Vec<&str> = Vec::new();
        let mut event_names: Vec<&str> = Vec::new();
        for chain in self.chains() {
            for chain_contract in &chain.contracts {
                contract_names.push(&chain_contract.name);
                if chain_contract.name == contract_name
                    && let Some(contract) = self.contract(contract_name)
                {
                    event_names.extend(contract.events.iter().map(|event| event.name.as_str()));
                }
            }
        }
        for names in [&mut contract_names, &mut event_names] {
            names.sort_unstable();
            names.dedup();
        }
        let nouns = nouns(self.ecosystem());
        if event_names.is_empty() {
            reason(format!(
                "{} \"{contract_name}\" is not configured on any chain, so its handler for \"{event_name}\" would never run. Add it to your config, or remove the registration. Configured {}s: {}.",
                capitalize(nouns.contract),
                nouns.contract,
                list_or_none(&contract_names)
            ))
        } else {
            reason(format!(
                "{} \"{event_name}\" is not configured on {} \"{contract_name}\", so its handler would never run. Add it to your config, or remove the registration. Configured {}s on \"{contract_name}\": {}.",
                capitalize(nouns.event),
                nouns.contract,
                nouns.event,
                list_or_none(&event_names)
            ))
        }
    }

    fn resolve_on_event(
        &self,
        call: &OnEventCall,
        slot: u32,
    ) -> napi::Result<Vec<(i64, EventRegistrationEntry)>> {
        let inline_fields = self.inline_fields(call)?;
        let event = self.contract(&call.contract_name).and_then(|contract| {
            contract
                .events
                .iter()
                .find(|event| event.name == call.event_name)
        });
        let mut resolved = Vec::new();
        for chain in self.chains() {
            let Some(chain_contract) = chain
                .contracts
                .iter()
                .find(|contract| contract.name == call.contract_name)
            else {
                continue;
            };
            let Some(event) = event else { continue };
            if let (Ecosystem::Svm, Some(fields)) = (self.ecosystem(), &inline_fields) {
                let declares_args = event.svm.as_ref().is_some_and(|svm| svm.args.is_some());
                if fields.instruction.iter().any(|field| field == "args") && !declares_args {
                    return Err(reason(format!(
                        "Invalid \"args\" field in the fields.instruction option of the \"{}\" instruction on program \"{}\". The instruction attaches no args layout in config.yaml, so there is nothing to decode. Remove \"args\" from the selection, or give the instruction an `args` layout (`args: []` if it takes none).",
                        call.event_name, call.contract_name
                    )));
                }
            }
            let chain_where = call.where_by_chain.as_ref().and_then(|by_chain| {
                by_chain
                    .iter()
                    .find(|chain_where| chain_where.chain_id == chain.id)
            });
            let ecosystem = self.ecosystem();
            let invalid = |error: anyhow::Error| {
                let nouns = nouns(ecosystem);
                reason(format!(
                    "Invalid where configuration for the \"{}\" {} on {} \"{}\". {error:#}.",
                    call.event_name, nouns.event, nouns.contract, call.contract_name
                ))
            };
            let filter = match ecosystem {
                Ecosystem::Evm => evm_filter(event, call, chain_where).map_err(invalid)?,
                Ecosystem::Fuel => fuel_filter(chain_where).map_err(invalid)?,
                Ecosystem::Svm => {
                    let defined_types = self
                        .contract(&call.contract_name)
                        .and_then(|contract| contract.svm_defined_types.as_ref());
                    svm_filter(event, defined_types, chain_where).map_err(invalid)?
                }
            };
            // `where.block._gte` wins over config.yaml's start.
            let start_block = chain_where
                .map(|chain_where| where_start_block(ecosystem, &chain_where.value))
                .transpose()
                .map_err(invalid)?
                .flatten()
                .or(chain_contract.start_block);
            resolved.push((
                chain.id,
                EventRegistrationEntry {
                    contract_name: call.contract_name.clone(),
                    event_name: call.event_name.clone(),
                    handler_slot: (!call.is_contract_register).then_some(slot),
                    contract_register_slot: call.is_contract_register.then_some(slot),
                    is_wildcard: call.is_wildcard,
                    start_block,
                    filter,
                    inline_fields: inline_fields.clone(),
                },
            ));
        }
        if resolved.is_empty() {
            return Err(self.not_configured(&call.contract_name, &call.event_name));
        }
        Ok(resolved)
    }

    fn on_block_mask(&self, name: &str, fields: Option<&Value>) -> napi::Result<Option<u64>> {
        let Some(fields) = fields else {
            return Ok(None);
        };
        let ecosystem = self.ecosystem();
        let registration = format!("`indexer.{}(\"{name}\")`", nouns(ecosystem).on_block_method);
        let key_field = match ecosystem {
            Ecosystem::Fuel => {
                return Err(reason(format!(
                    "Fuel block handlers can't select block fields. Remove the fields option of {registration}."
                )));
            }
            Ecosystem::Evm => "number",
            Ecosystem::Svm => "slot",
        };
        let valid = block_fields_of(ecosystem);
        let object = fields_object(fields, &registration, &["block"], "block")?;
        let block: Vec<String> = parse_fields(object, "block", &valid, &registration, false)?
            .into_iter()
            .filter(|field| field != key_field)
            .collect();
        if block.is_empty() {
            return Ok(None);
        }
        Ok(Some(mask(&with_field(block, key_field), &valid)))
    }
}

#[napi]
impl Registry {
    /// Records the calls of handler files written for `config`'s chains.
    #[napi(factory)]
    pub fn of(config: &RunConfigHandle) -> Self {
        Registry {
            config: config.inner.clone(),
            next_slot: 0,
            by_chain: BTreeMap::new(),
            calls: Vec::new(),
        }
    }

    /// An `onEvent`, `onInstruction` or `contractRegister` call. Returns the
    /// slot its callback is found by, or nothing for a call a test's copy of
    /// its file already made.
    #[napi]
    pub fn on_event(&mut self, mut call: OnEventCall) -> napi::Result<Option<u32>> {
        let call_site = std::mem::take(&mut call.call_site);
        let slot = self.next_slot;
        let resolved = self.resolve_on_event(&call, slot)?;
        if !self.record(CallOptions::Event(call), call_site) {
            return Ok(None);
        }
        self.take_slot();
        for (chain_id, registration) in resolved {
            self.chain_calls(chain_id).events.push(registration);
        }
        Ok(Some(slot))
    }

    /// An `onBlock` or `onSlot` call: its slot, as `on_event`'s.
    #[napi]
    pub fn on_block(&mut self, mut call: OnBlockCall) -> napi::Result<Option<u32>> {
        let call_site = std::mem::take(&mut call.call_site);
        let block_field_mask = self.on_block_mask(&call.name, call.fields.as_ref())?;
        let name = &call.name;
        for range in &call.ranges {
            if range.start_block.unwrap_or(range.chain_start_block) < range.chain_start_block {
                return Err(reason(format!(
                    "The start block for onBlock handler \"{name}\" is less than the chain start block ({}). This is not supported yet.",
                    range.chain_start_block
                )));
            }
            let chain_end_block = self
                .chains()
                .iter()
                .find(|chain| chain.id == range.chain_id)
                .and_then(|chain| chain.end_block);
            if let Some(chain_end_block) = chain_end_block
                && range.end_block.unwrap_or(chain_end_block) > chain_end_block
            {
                return Err(reason(format!(
                    "The end block for onBlock handler \"{name}\" is greater than the chain end block ({chain_end_block}). This is not supported yet."
                )));
            }
        }
        if !self.record(CallOptions::Block(call.clone()), call_site) {
            return Ok(None);
        }
        let slot = self.take_slot();
        for range in call.ranges {
            self.chain_calls(range.chain_id)
                .blocks
                .push(BlockRegistrationEntry {
                    name: call.name.clone(),
                    slot,
                    start_block: range.start_block,
                    end_block: range.end_block,
                    interval: range.interval,
                    block_field_mask,
                });
        }
        Ok(Some(slot))
    }

    /// An `onTransaction` call: its slot, as `on_event`'s.
    #[napi]
    pub fn on_transaction(&mut self, mut call: OnTransactionCall) -> napi::Result<Option<u32>> {
        let call_site = std::mem::take(&mut call.call_site);
        let (block, transaction) = match &call.fields {
            None => (vec!["number".to_string()], vec![]),
            Some(fields) => parse_evm_fields(
                fields,
                &format!("`indexer.onTransaction(\"{}\")`", call.name),
            )?,
        };
        let transaction_fields_for_handler = mask(&transaction, &evm_transaction_fields());
        let block_fields_for_handler = mask(&block, &evm_block_fields());
        let registrations = call
            .where_by_chain
            .iter()
            .map(|chain_where| {
                let conditions =
                    parse_transaction_handler_conditions(&chain_where.value).map_err(|error| {
                        reason(format!(
                            "`indexer.onTransaction(\"{}\")` `where` returned an invalid filter for chain {}: {error:#}.",
                            call.name, chain_where.chain_id
                        ))
                    })?;
                Ok((
                    chain_where.chain_id,
                    TransactionHandlerRegistration {
                        conditions,
                        transaction_fields_for_handler,
                        block_fields_for_handler,
                    },
                ))
            })
            .collect::<napi::Result<Vec<_>>>()?;
        if !self.record(CallOptions::Transaction(call.clone()), call_site) {
            return Ok(None);
        }
        let slot = self.take_slot();
        for (chain_id, registration) in registrations {
            self.chain_calls(chain_id)
                .transactions
                .push(TransactionRegistrationEntry {
                    name: call.name.clone(),
                    slot,
                    registration,
                });
        }
        Ok(Some(slot))
    }

    /// An `onRollback` call: whether to keep its handler, as `on_event`
    /// decides.
    #[napi]
    pub fn on_rollback(&mut self, call_site: CallSite) -> bool {
        self.record(CallOptions::Rollback, call_site)
    }

    /// Each of `chain_ids`' registrations, as indexing runs them.
    #[napi]
    pub fn compile(&self, chain_ids: Vec<i64>) -> CompiledRegistrations {
        let config = &self.config;
        let ecosystem = self.ecosystem();
        let mut skipped: Vec<(String, Vec<String>)> = Vec::new();
        let mut by_chain = BTreeMap::new();
        for chain in self
            .chains()
            .iter()
            .filter(|chain| chain_ids.contains(&chain.id))
        {
            let calls = self.by_chain.get(&chain.id).cloned().unwrap_or_default();
            let merged = merge(calls.events, |entry| {
                default_fields(config, ecosystem, &entry.contract_name, &entry.event_name)
            });
            // An event no call registered is fetched only for raw events. A
            // `where: false` one still counts as registered: its handler opted
            // out of the chain.
            let mut raw_events = Vec::new();
            for chain_contract in &chain.contracts {
                let Some(contract) = config
                    .host
                    .contracts
                    .iter()
                    .find(|contract| contract.name == chain_contract.name)
                else {
                    continue;
                };
                for event in &contract.events {
                    let registered = merged.iter().any(|entry| {
                        entry.contract_name == contract.name && entry.event_name == event.name
                    });
                    if registered {
                        continue;
                    }
                    let is_anonymous = ecosystem == Ecosystem::Evm && event.sighash.is_none();
                    if config.host.enable_raw_events && !is_anonymous {
                        raw_events.push(EventRegistrationEntry {
                            contract_name: contract.name.clone(),
                            event_name: event.name.clone(),
                            handler_slot: None,
                            contract_register_slot: None,
                            is_wildcard: false,
                            start_block: chain_contract.start_block,
                            filter: match ecosystem {
                                Ecosystem::Evm => EventFilter::Evm {
                                    logs: any_log_of(event).unwrap_or_default(),
                                    joined: EvmJoinedRowConditions::default(),
                                    referenced_contracts: ReferencedContracts::default(),
                                },
                                Ecosystem::Fuel => EventFilter::Fuel { skipped: false },
                                Ecosystem::Svm => EventFilter::Svm {
                                    conditions: InstructionConditions::default(),
                                    joined: SvmJoinedRowConditions::default(),
                                },
                            },
                            inline_fields: None,
                        });
                    } else {
                        match skipped.iter_mut().find(|(name, _)| *name == contract.name) {
                            Some((_, events)) => {
                                if !events.contains(&event.name) {
                                    events.push(event.name.clone())
                                }
                            }
                            None => skipped.push((contract.name.clone(), vec![event.name.clone()])),
                        }
                    }
                }
            }
            let events = merged
                .into_iter()
                .chain(raw_events)
                .filter(|entry| !entry.filter.is_dropped())
                .collect();
            by_chain.insert(
                chain.id,
                CompiledChain {
                    events,
                    blocks: calls.blocks,
                    transactions: calls.transactions,
                },
            );
        }
        // A chain the calls were recorded without, as when a test registers
        // once and runs a config that adds a chain, has none of them.
        for chain_id in chain_ids {
            by_chain.entry(chain_id).or_default();
        }
        let skipped_events_message = (!skipped.is_empty()).then(|| {
            let groups = skipped
                .iter()
                .map(|(contract, events)| format!("{contract} ({})", events.join(", ")))
                .collect::<Vec<_>>()
                .join(", ");
            format!("Events without a handler, skipped for indexing: {groups}")
        });
        CompiledRegistrations {
            config: self.config.clone(),
            by_chain,
            skipped_events_message,
        }
    }
}

/// Each contractRegister merged into a handler registration of the same event
/// and filter, whichever came first, taking the handler's place. Two handlers,
/// or two contractRegisters, of one event never merge.
fn merge(
    entries: Vec<EventRegistrationEntry>,
    default_fields: impl Fn(&EventRegistrationEntry) -> FieldSelection,
) -> Vec<EventRegistrationEntry> {
    let mut merged: Vec<EventRegistrationEntry> = Vec::new();
    for entry in entries {
        if entry.handler_slot.is_some() {
            match merged.iter().position(|other| {
                other.handler_slot.is_none()
                    && other.contract_register_slot.is_some()
                    && other.same_event_and_filter(&entry)
            }) {
                None => merged.push(entry),
                Some(position) => {
                    let other = merged.remove(position);
                    let combined = entry.merged_with(&other, &default_fields(&entry));
                    merged.push(combined);
                }
            }
        } else {
            match merged.iter().position(|other| {
                other.handler_slot.is_some()
                    && other.contract_register_slot.is_none()
                    && other.same_event_and_filter(&entry)
            }) {
                None => merged.push(entry),
                Some(position) => {
                    let combined = merged[position].merged_with(&entry, &default_fields(&entry));
                    merged[position] = combined;
                }
            }
        }
    }
    merged
}

fn host_event<'a>(
    config: &'a RunConfig,
    contract_name: &str,
    event_name: &str,
) -> Option<(&'a HostContract, &'a HostEvent)> {
    let contract = config
        .host
        .contracts
        .iter()
        .find(|contract| contract.name == contract_name)?;
    let event = contract
        .events
        .iter()
        .find(|event| event.name == event_name)?;
    Some((contract, event))
}

/// What a registration that names no fields reads: config.yaml's selection.
fn default_fields(
    config: &RunConfig,
    ecosystem: Ecosystem,
    contract_name: &str,
    event_name: &str,
) -> FieldSelection {
    match ecosystem {
        Ecosystem::Evm => host_event(config, contract_name, event_name)
            .map(|(_, event)| FieldSelection {
                block: event.block_fields.clone(),
                transaction: event.transaction_fields.clone(),
                ..FieldSelection::default()
            })
            .unwrap_or_default(),
        Ecosystem::Svm => FieldSelection {
            block: vec!["slot".to_string()],
            ..FieldSelection::default()
        },
        Ecosystem::Fuel => FieldSelection {
            block: block_fields_of(Ecosystem::Fuel)
                .into_iter()
                .map(str::to_string)
                .collect(),
            ..FieldSelection::default()
        },
    }
}

#[derive(Clone, Debug, Default)]
struct CompiledChain {
    /// By registration index.
    events: Vec<EventRegistrationEntry>,
    blocks: Vec<BlockRegistrationEntry>,
    transactions: Vec<TransactionRegistrationEntry>,
}

/// Every chain's registrations, numbered: what the chain buffer matches and
/// JavaScript dispatches by.
/// What a chain's buffer matches, and what its fetch state queries.
pub(crate) struct ChainInputs {
    pub(crate) handlers: ChainHandlers,
    pub(crate) events: Vec<EventRegistration>,
    pub(crate) blocks: Vec<BlockRegistration>,
    pub(crate) transactions: Vec<TransactionRegistration>,
}

#[napi]
pub struct CompiledRegistrations {
    config: Arc<RunConfig>,
    by_chain: BTreeMap<i64, CompiledChain>,
    skipped_events_message: Option<String>,
}

/// The event a scripted source's items that name no event are delivered as.
const SCRIPTED_EVENT_NAME: &str = "ScriptedEvent";

/// A chain's event registration, as a scripted source routes items to it.
#[derive(Clone)]
pub(crate) struct EventName {
    pub(crate) contract_name: String,
    pub(crate) event_name: String,
    pub(crate) depends_on_addresses: bool,
    /// One of the chain's scripted events, which `registers` contracts or
    /// not.
    pub(crate) is_scripted: bool,
    pub(crate) registers: bool,
}

/// A chain's registrations by index, named as a scripted source's test reads
/// them.
#[derive(Clone)]
pub(crate) struct RegistrationNames {
    pub(crate) chain_id: i64,
    pub(crate) events: Vec<EventName>,
    pub(crate) blocks: Vec<String>,
    pub(crate) transactions: Vec<String>,
}

impl CompiledRegistrations {
    fn ecosystem(&self) -> Ecosystem {
        self.config.startup.ecosystem
    }

    fn fields_of(&self, entry: &EventRegistrationEntry) -> FieldSelection {
        entry.inline_fields.clone().unwrap_or_else(|| {
            default_fields(
                &self.config,
                self.ecosystem(),
                &entry.contract_name,
                &entry.event_name,
            )
        })
    }

    fn masks_of(&self, fields: &FieldSelection) -> (u64, u64) {
        let ecosystem = self.ecosystem();
        (
            mask(&fields.block, &block_fields_of(ecosystem)),
            mask(&fields.transaction, &transaction_fields_of(ecosystem)),
        )
    }

    /// What the chain buffer of `chain_id` matches, and what its fetch state
    /// queries.
    pub(crate) fn chain_handlers(&self, chain_id: i64) -> napi::Result<ChainInputs> {
        let empty = CompiledChain::default();
        let chain = self.by_chain.get(&chain_id).unwrap_or(&empty);
        let host_chain = self
            .config
            .host
            .chains
            .iter()
            .find(|chain| chain.id == chain_id);
        let ecosystem = self.ecosystem();
        let mut evm = Vec::new();
        let mut fuel = Vec::new();
        let mut programs: Vec<SvmProgramInput> = Vec::new();
        let mut transaction_masks = Vec::new();
        let mut event_block_masks = Vec::new();
        let mut event_dispatch = Vec::with_capacity(chain.events.len());
        for (index, entry) in (0u32..).zip(&chain.events) {
            let fields = self.fields_of(entry);
            let (block_mask, transaction_mask) = self.masks_of(&fields);
            transaction_masks.push(transaction_mask);
            event_block_masks.push(block_mask);
            event_dispatch.push(EventDispatch {
                handler_slot: entry.handler_slot,
                contract_register_slot: entry.contract_register_slot,
                event: self.event_position(host_chain, entry)?,
                svm_fields: svm_field_bits(&fields.instruction, &fields.log),
            });
            if matches!(entry.filter, EventFilter::Scripted { .. }) {
                evm.push(OnEventRegistrationInput {
                    index: i64::from(index),
                    sighash: Some(format!("0x{}", "0".repeat(64))),
                    topic_count: 1,
                    event_name: entry.event_name.clone(),
                    contract_name: entry.contract_name.clone(),
                    is_wildcard: entry.is_wildcard,
                    depends_on_addresses: entry.depends_on_addresses(),
                    start_block: entry.start_block,
                    params: vec![],
                    log_filters: LogFilters::default(),
                    joined_row_conditions: EvmJoinedRowConditions::default(),
                    referenced_contracts: ReferencedContracts::default(),
                    block_fields: vec![],
                    transaction_fields: vec![],
                });
                continue;
            }
            let Some((contract, event)) =
                host_event(&self.config, &entry.contract_name, &entry.event_name)
            else {
                return Err(reason(format!(
                    "No event \"{}\" on contract \"{}\" in config.yaml",
                    entry.event_name, entry.contract_name
                )));
            };
            match &entry.filter {
                EventFilter::Scripted { .. } => {
                    unreachable!("a scripted registration has no event to look up")
                }
                EventFilter::Evm {
                    logs,
                    joined,
                    referenced_contracts,
                } => evm.push(OnEventRegistrationInput {
                    index: i64::from(index),
                    sighash: event.sighash.clone(),
                    topic_count: i32::try_from(
                        usize::from(event.sighash.is_some())
                            + event.params.iter().filter(|param| param.indexed).count(),
                    )
                    .map_err(|_| {
                        reason(format!(
                            "Too many indexed params on event \"{}\"",
                            entry.event_name
                        ))
                    })?,
                    event_name: entry.event_name.clone(),
                    contract_name: entry.contract_name.clone(),
                    is_wildcard: entry.is_wildcard,
                    depends_on_addresses: entry.depends_on_addresses(),
                    start_block: entry.start_block,
                    params: event.params.iter().map(param_meta).collect(),
                    log_filters: logs.clone(),
                    joined_row_conditions: joined.clone(),
                    referenced_contracts: referenced_contracts.clone(),
                    // Filtering reads fields without selecting them: a handler
                    // sees only those it lists.
                    block_fields: fields_in_mask(
                        block_mask
                            | joined
                                .block
                                .fields()
                                .fold(0, |mask, field| mask | field.bit()),
                    ),
                    transaction_fields: fields_in_mask(
                        transaction_mask
                            | joined
                                .transaction
                                .fields()
                                .fold(0, |mask, field| mask | field.bit()),
                    ),
                }),
                EventFilter::Fuel { .. } => {
                    let kind = event.kind.clone().unwrap_or_default();
                    let is_log_data = kind == "logData";
                    fuel.push(FuelOnEventRegistrationInput {
                        index: i64::from(index),
                        event_name: entry.event_name.clone(),
                        contract_name: entry.contract_name.clone(),
                        is_wildcard: entry.is_wildcard,
                        start_block: entry.start_block,
                        kind: match kind.as_str() {
                            "mint" => FuelEventKind::Mint,
                            "burn" => FuelEventKind::Burn,
                            "transfer" => FuelEventKind::Transfer,
                            "call" => FuelEventKind::Call,
                            _ => FuelEventKind::LogData,
                        },
                        log_id: is_log_data.then(|| event.sighash.clone()).flatten(),
                        abi: is_log_data.then(|| contract.abi.clone()),
                    })
                }
                EventFilter::Svm { conditions, joined } => {
                    let program_index = match programs
                        .iter()
                        .position(|program| program.name == entry.contract_name)
                    {
                        Some(position) => position,
                        None => {
                            programs.push(SvmProgramInput {
                                name: entry.contract_name.clone(),
                                program_id: host_chain
                                    .and_then(|chain| {
                                        chain
                                            .contracts
                                            .iter()
                                            .find(|contract| contract.name == entry.contract_name)
                                    })
                                    .and_then(|contract| contract.addresses.first().cloned())
                                    .unwrap_or_default(),
                                defined_types_json: contract
                                    .svm_defined_types
                                    .as_ref()
                                    .map(json_of)
                                    .transpose()?,
                                instructions: vec![],
                            });
                            programs.len() - 1
                        }
                    };
                    let program = &mut programs[program_index];
                    let instruction_index = match program
                        .instructions
                        .iter()
                        .position(|instruction| instruction.name == entry.event_name)
                    {
                        Some(position) => position,
                        None => {
                            let svm = event.svm.as_ref();
                            program.instructions.push(SvmInstructionInput {
                                name: entry.event_name.clone(),
                                discriminator: svm.and_then(|svm| svm.discriminator.clone()),
                                args_json: svm
                                    .and_then(|svm| svm.args.as_ref())
                                    .map(json_of)
                                    .transpose()?,
                                registrations: vec![],
                            });
                            program.instructions.len() - 1
                        }
                    };
                    program.instructions[instruction_index].registrations.push(
                        SvmOnEventRegistrationInput {
                            index: i64::from(index),
                            is_wildcard: entry.is_wildcard,
                            start_block: entry.start_block,
                            conditions: conditions.clone(),
                            joined_row_conditions: joined.clone(),
                            transaction_fields: fields.transaction.clone(),
                            block_fields: fields.block.clone(),
                            account_activity_fields: fields.account_activity.clone(),
                            log_fields: fields.log.clone(),
                            instruction_fields: fields.instruction,
                        },
                    );
                }
            }
        }
        let registrations = match ecosystem {
            Ecosystem::Evm => RegistrationsInput::Evm { registrations: evm },
            Ecosystem::Fuel => RegistrationsInput::Fuel {
                registrations: fuel,
            },
            Ecosystem::Svm => RegistrationsInput::Svm { programs },
        };
        let handlers = ChainHandlers {
            registrations,
            contract_register_indexes: (0u32..)
                .zip(&chain.events)
                .filter(|(_, entry)| entry.contract_register_slot.is_some())
                .map(|(index, _)| i64::from(index))
                .collect(),
            block_handlers: (0u32..)
                .zip(&chain.blocks)
                .map(|(index, entry)| BlockHandlerInput {
                    index: i64::from(index),
                    start_block: entry.start_block,
                    end_block: entry.end_block,
                    interval: entry.interval,
                    block_field_mask: entry.block_field_mask,
                })
                .collect(),
            transaction_masks,
            event_block_masks,
            transaction_registrations: chain
                .transactions
                .iter()
                .map(|entry| entry.registration.clone())
                .collect(),
            dispatch: Dispatch {
                events: event_dispatch,
                block_slots: chain.blocks.iter().map(|entry| entry.slot).collect(),
                transaction_slots: chain.transactions.iter().map(|entry| entry.slot).collect(),
            },
        };
        let events = (0u32..)
            .zip(&chain.events)
            .map(|(index, entry)| EventRegistration {
                index,
                contract_name: entry.contract_name.clone(),
                depends_on_addresses: entry.depends_on_addresses(),
                start_block: entry.start_block,
            })
            .collect();
        let blocks = (0u32..)
            .zip(&chain.blocks)
            .map(|(index, entry)| BlockRegistration {
                index,
                start_block: entry.start_block,
                is_fetched: entry.block_field_mask.is_some(),
            })
            .collect();
        let transactions = (0u32..)
            .zip(&chain.transactions)
            .map(|(index, _)| TransactionRegistration { index })
            .collect();
        Ok(ChainInputs {
            handlers,
            events,
            blocks,
            transactions,
        })
    }

    /// The chain's registrations by name, for a scripted source.
    pub(crate) fn registration_names(&self, chain_id: i64) -> RegistrationNames {
        let empty = CompiledChain::default();
        let chain = self.by_chain.get(&chain_id).unwrap_or(&empty);
        RegistrationNames {
            chain_id,
            events: chain
                .events
                .iter()
                .map(|entry| EventName {
                    contract_name: entry.contract_name.clone(),
                    event_name: entry.event_name.clone(),
                    depends_on_addresses: entry.depends_on_addresses(),
                    is_scripted: matches!(entry.filter, EventFilter::Scripted { .. }),
                    registers: entry.contract_register_slot.is_some(),
                })
                .collect(),
            blocks: chain
                .blocks
                .iter()
                .map(|entry| entry.name.clone())
                .collect(),
            transactions: chain
                .transactions
                .iter()
                .map(|entry| entry.name.clone())
                .collect(),
        }
    }
}

#[napi]
impl CompiledRegistrations {
    /// Where `entry`'s event sits in `Config.chain`, which lists the chain's
    /// contracts as `host_chain` does and each contract's events as the
    /// config's contract does.
    fn event_position(
        &self,
        host_chain: Option<&HostChain>,
        entry: &EventRegistrationEntry,
    ) -> napi::Result<EventPosition> {
        if let EventFilter::Scripted { position } = entry.filter {
            return Ok(position);
        }
        let missing = || {
            reason(format!(
                "No event \"{}\" on contract \"{}\" of this chain in config.yaml",
                entry.event_name, entry.contract_name
            ))
        };
        let contract = host_chain
            .and_then(|chain| {
                chain
                    .contracts
                    .iter()
                    .position(|contract| contract.name == entry.contract_name)
            })
            .ok_or_else(missing)?;
        let event = self
            .config
            .host
            .contracts
            .iter()
            .find(|contract| contract.name == entry.contract_name)
            .and_then(|contract| {
                contract
                    .events
                    .iter()
                    .position(|event| event.name == entry.event_name)
            })
            .ok_or_else(missing)?;
        let to_u32 = |position: usize| u32::try_from(position).map_err(|_| missing());
        Ok(EventPosition {
            contract: to_u32(contract)?,
            event: to_u32(event)?,
        })
    }

    /// Names the events no call registered, once for the whole indexer.
    #[napi(getter)]
    pub fn skipped_events_message(&self) -> Option<String> {
        self.skipped_events_message.clone()
    }
}

/// The registration envio-tests' ScriptedSource delivers the items that name
/// no event through.
#[napi(object)]
pub(crate) struct ScriptedEvent {
    pub contract_name: String,
    /// Where ScriptedSource put the event in `Config.chain`.
    pub contract_index: u32,
    pub event_index: u32,
    pub is_wildcard: bool,
    /// The callbacks ScriptedSource keeps.
    pub handler_slot: u32,
    pub contract_register_slot: Option<u32>,
}

/// Adds `event` to the chain's registrations and returns its index.
#[napi(namespace = "testing")]
pub(crate) fn add_scripted_event(
    registrations: &mut CompiledRegistrations,
    chain_id: i64,
    event: ScriptedEvent,
) -> napi::Result<u32> {
    if registrations.ecosystem() != Ecosystem::Evm {
        return Err(reason("Scripted events are EVM only".to_string()));
    }
    let chain = registrations
        .by_chain
        .get_mut(&chain_id)
        .ok_or_else(|| reason(format!("No registrations for chain {chain_id}")))?;
    chain.events.push(EventRegistrationEntry {
        contract_name: event.contract_name,
        event_name: SCRIPTED_EVENT_NAME.to_string(),
        handler_slot: Some(event.handler_slot),
        contract_register_slot: event.contract_register_slot,
        is_wildcard: event.is_wildcard,
        start_block: None,
        filter: EventFilter::Scripted {
            position: EventPosition {
                contract: event.contract_index,
                event: event.event_index,
            },
        },
        inline_fields: Some(FieldSelection::default()),
    });
    u32::try_from(chain.events.len() - 1)
        .map_err(|_| reason("Too many event registrations".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecosystems::evm::log_filter::test_support::topics;
    use crate::ecosystems::svm::instruction_conditions::AccountCondition;
    use crate::indexer::config::tests::config_of;
    use serde_json::json;

    fn registry(yaml: &str) -> Registry {
        Registry {
            config: Arc::new(config_of(yaml, "type A { id: ID! }", |_| {})),
            next_slot: 0,
            by_chain: BTreeMap::new(),
            calls: Vec::new(),
        }
    }

    const TWO_CHAINS: &str = r#"
name: registration
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 137
    start_block: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000002"
"#;

    fn on_event(
        is_contract_register: bool,
        where_by_chain: Option<Vec<ChainWhere>>,
    ) -> OnEventCall {
        OnEventCall {
            contract_name: "Token".to_string(),
            event_name: "Transfer".to_string(),
            is_contract_register,
            is_wildcard: false,
            fields: None,
            where_by_chain,
            call_site: CallSite::default(),
        }
    }

    fn called_at(files: &[&str], loaded_by_envio: bool, call: OnEventCall) -> OnEventCall {
        OnEventCall {
            call_site: CallSite {
                files: files.iter().map(|file| file.to_string()).collect(),
                loaded_by_envio,
            },
            ..call
        }
    }

    fn chain_where(chain_id: i64, value: Value) -> ChainWhere {
        ChainWhere {
            chain_id,
            value,
            reads_addresses: false,
        }
    }

    fn events_of(compiled: &CompiledRegistrations, chain_id: i64) -> &[EventRegistrationEntry] {
        compiled
            .by_chain
            .get(&chain_id)
            .map_or(&[], |chain| chain.events.as_slice())
    }

    #[test]
    fn a_contract_register_merges_into_the_handler_of_its_event_and_filter() {
        let mut registry = registry(TWO_CHAINS);
        registry.on_event(on_event(true, None)).unwrap();
        registry.on_event(on_event(false, None)).unwrap();
        let compiled = registry.compile(vec![1]);
        let slots: Vec<(&str, Option<u32>, Option<u32>)> = events_of(&compiled, 1)
            .iter()
            .map(|event| {
                (
                    event.event_name.as_str(),
                    event.handler_slot,
                    event.contract_register_slot,
                )
            })
            .collect();
        assert_eq!(
            (slots, compiled.skipped_events_message()),
            (
                vec![("Transfer", Some(1), Some(0))],
                Some(
                    "Events without a handler, skipped for indexing: Token (Approval)".to_string()
                )
            )
        );
    }

    #[test]
    fn a_where_false_drops_the_registration_on_that_chain_only() {
        let mut registry = registry(TWO_CHAINS);
        registry
            .on_event(on_event(
                false,
                Some(vec![
                    chain_where(1, json!(false)),
                    chain_where(137, json!(true)),
                ]),
            ))
            .unwrap();
        let compiled = registry.compile(vec![1, 137]);
        assert_eq!(
            (
                events_of(&compiled, 1).len(),
                events_of(&compiled, 137).len()
            ),
            (0, 1)
        );
    }

    #[test]
    fn an_indexed_param_filter_resolves_to_topics_and_the_addresses_marker() {
        let mut registry = registry(TWO_CHAINS);
        registry
            .on_event(on_event(
                false,
                Some(vec![ChainWhere {
                    chain_id: 1,
                    value: json!({
                        "params": {
                            "from": "0x0000000000000000000000000000000000000001",
                            "to": {"$addressesOf": "Token"},
                        },
                        "block": {"number": {"_gte": 10}}
                    }),
                    reads_addresses: true,
                }]),
            ))
            .unwrap();
        let compiled = registry.compile(vec![1]);
        let entry = &compiled.by_chain[&1].events[0];
        assert_eq!(
            (
                entry.filter.clone(),
                entry.start_block,
                entry.filter.filter_by_addresses()
            ),
            (
                EventFilter::Evm {
                    logs: [topics([
                        Some(vec![
                            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
                                .to_string()
                        ]),
                        Some(vec![
                            "0x0000000000000000000000000000000000000000000000000000000000000001"
                                .to_string()
                        ]),
                        None,
                        Some(vec![]),
                    ])]
                    .into(),
                    joined: EvmJoinedRowConditions::default(),
                    referenced_contracts: ReferencedContracts::default(),
                },
                Some(10),
                true
            )
        );
    }

    #[test]
    fn a_file_a_test_imported_registers_nothing_when_envio_loads_it_again() {
        let mut registry = registry(TWO_CHAINS);
        // The test runner's copy reports its importer below it.
        let slots = [
            called_at(
                &["src/handlers/Totals.ts", "test/indexer.test.ts"],
                false,
                on_event(false, None),
            ),
            called_at(&["src/handlers/Totals.ts"], true, on_event(false, None)),
        ]
        .map(|call| registry.on_event(call).unwrap());
        assert_eq!(slots, [Some(0), None]);
    }

    #[test]
    fn an_on_rollback_a_test_imported_is_not_kept_again_when_envio_loads_its_file() {
        let mut registry = registry(TWO_CHAINS);
        let site = |files: &[&str], loaded_by_envio| CallSite {
            files: files.iter().map(|file| file.to_string()).collect(),
            loaded_by_envio,
        };
        let kept = [
            site(&["src/handlers/Totals.ts", "test/indexer.test.ts"], false),
            site(&["src/handlers/Totals.ts"], true),
            site(&["src/handlers/Other.ts"], true),
        ]
        .map(|call_site| registry.on_rollback(call_site));
        assert_eq!(kept, [true, false, true]);
    }

    #[test]
    fn the_same_options_twice_from_one_load_or_from_a_test_through_a_helper_are_kept() {
        let mut registry = registry(TWO_CHAINS);
        let accepted = [
            // Two handlers of one event in one handler file.
            called_at(&["src/handlers/Totals.ts"], true, on_event(false, None)),
            called_at(&["src/handlers/Totals.ts"], true, on_event(false, None)),
            // A test registers through a helper the handler files use too.
            called_at(
                &["src/helpers.ts", "test/indexer.test.ts"],
                false,
                on_event(true, None),
            ),
            called_at(
                &["src/helpers.ts", "src/handlers/Totals.ts"],
                true,
                on_event(true, None),
            ),
        ]
        .map(|call| registry.on_event(call).unwrap());
        assert_eq!(accepted, [Some(0), Some(1), Some(2), Some(3)]);
    }

    #[test]
    fn a_registration_no_chain_configures_is_refused_naming_what_is() {
        let mut registry = registry(TWO_CHAINS);
        let messages = [
            OnEventCall {
                contract_name: "Nft".to_string(),
                ..on_event(false, None)
            },
            OnEventCall {
                event_name: "Mint".to_string(),
                ..on_event(false, None)
            },
        ]
        .map(|call| registry.on_event(call).unwrap_err().reason.clone());
        assert_eq!(
            messages,
            [
                "Contract \"Nft\" is not configured on any chain, so its handler for \"Transfer\" would never run. Add it to your config, or remove the registration. Configured contracts: \"Token\".",
                "Event \"Mint\" is not configured on contract \"Token\", so its handler would never run. Add it to your config, or remove the registration. Configured events on \"Token\": \"Approval\", \"Transfer\".",
            ]
        );
    }

    const SVM: &str = r#"
name: svm-where
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swap
        discriminator: "0x09"
        args: []
        accounts:
          - payer
          - ?authority
          - _
          - mint
"#;

    const SOLANA: i64 = 7565164;

    #[test]
    fn an_instruction_where_resolves_account_names_to_positions() {
        let source = "So11111111111111111111111111111111111111112";
        let dest = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
        let mut registry = registry(SVM);
        let wheres = [
            None,
            Some(
                json!({"isInner": false, "accounts": {"payer": source, "authority": [dest, source]}}),
            ),
            Some(json!({"accounts": [{"payer": [source]}, {"mint": [dest]}]})),
            Some(json!({"isInner": true})),
            Some(json!({"accounts": [{}, {"payer": [source]}]})),
        ];
        for value in wheres {
            registry
                .on_event(OnEventCall {
                    contract_name: "Swapper".to_string(),
                    event_name: "swap".to_string(),
                    is_contract_register: false,
                    is_wildcard: false,
                    fields: None,
                    where_by_chain: value.map(|value| vec![chain_where(SOLANA, value)]),
                    call_site: CallSite::default(),
                })
                .unwrap();
        }
        let compiled = registry.compile(vec![SOLANA]);
        let ChainInputs { handlers, .. } = compiled.chain_handlers(SOLANA).unwrap();
        let RegistrationsInput::Svm { programs } = handlers.registrations else {
            panic!("an SVM chain has SVM registrations");
        };
        let resolved: Vec<(Option<bool>, AccountConditions)> = programs[0].instructions[0]
            .registrations
            .iter()
            .map(|registration| {
                (
                    registration.conditions.is_inner,
                    registration.conditions.accounts.clone(),
                )
            })
            .collect();
        let account = |account_position, pubkeys: &[&str]| AccountCondition {
            account_position,
            allowed_pubkeys: pubkeys.iter().map(|pubkey| pubkey.to_string()).collect(),
        };
        use AccountConditions::{AnyAccounts, MatchingOneGroup};
        assert_eq!(
            resolved,
            [
                (None, AnyAccounts),
                (
                    Some(false),
                    MatchingOneGroup(vec![vec![
                        account(0, &[source]),
                        account(1, &[dest, source])
                    ]])
                ),
                (
                    None,
                    MatchingOneGroup(vec![vec![account(0, &[source])], vec![account(3, &[dest])]])
                ),
                (Some(true), AnyAccounts),
                // An empty group matches every instruction, so the OR is vacuous.
                (None, AnyAccounts),
            ]
        );
    }

    #[test]
    fn instruction_registrations_group_under_their_program_and_instruction() {
        let yaml = SVM.replace(
            "          - mint\n",
            "          - mint\n      - name: other\n        discriminator: \"0x0f\"\n",
        );
        let mut registry = registry(&yaml);
        for event_name in ["swap", "other", "swap"] {
            registry
                .on_event(OnEventCall {
                    contract_name: "Swapper".to_string(),
                    event_name: event_name.to_string(),
                    is_contract_register: false,
                    is_wildcard: false,
                    fields: None,
                    where_by_chain: None,
                    call_site: CallSite::default(),
                })
                .unwrap();
        }
        let compiled = registry.compile(vec![SOLANA]);
        let ChainInputs { handlers, .. } = compiled.chain_handlers(SOLANA).unwrap();
        let RegistrationsInput::Svm { programs } = handlers.registrations else {
            panic!("an SVM chain has SVM registrations");
        };
        let grouped: Vec<Value> = programs
            .iter()
            .map(|program| {
                let instructions: Vec<Value> = program
                    .instructions
                    .iter()
                    .map(|instruction| {
                        let indexes: Vec<i64> = instruction
                            .registrations
                            .iter()
                            .map(|registration| registration.index)
                            .collect();
                        json!([
                            instruction.name,
                            instruction.discriminator,
                            instruction.args_json,
                            indexes
                        ])
                    })
                    .collect();
                json!([program.name, program.program_id, instructions])
            })
            .collect();
        assert_eq!(
            grouped,
            [json!([
                "Swapper",
                "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
                [["swap", "0x09", "[]", [0, 2]], ["other", "0x0f", null, [1]]]
            ])]
        );
    }

    const HANDLER_REGISTER: &str = r#"
name: handler-register
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: ERC721
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
      - name: ERC721
        address: "0x2222222222222222222222222222222222222222"
  - id: 137
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
"#;

    /// An `onEvent` (or `contractRegister`) on `contract`'s `event`.
    fn call(
        contract_name: &str,
        event_name: &str,
        is_contract_register: bool,
        is_wildcard: bool,
        fields: Option<Value>,
    ) -> OnEventCall {
        OnEventCall {
            contract_name: contract_name.to_string(),
            event_name: event_name.to_string(),
            is_contract_register,
            is_wildcard,
            fields,
            where_by_chain: None,
            call_site: CallSite::default(),
        }
    }

    /// Each registration of a chain as `(contract, handler slot,
    /// contractRegister slot, wildcard)`.
    fn slots_of(
        compiled: &CompiledRegistrations,
        chain_id: i64,
    ) -> Vec<(&str, Option<u32>, Option<u32>, bool)> {
        events_of(compiled, chain_id)
            .iter()
            .map(|event| {
                (
                    event.contract_name.as_str(),
                    event.handler_slot,
                    event.contract_register_slot,
                    event.is_wildcard,
                )
            })
            .collect()
    }

    fn registered(
        yaml: &str,
        calls: Vec<OnEventCall>,
        chain_ids: Vec<i64>,
    ) -> CompiledRegistrations {
        let mut registry = registry(yaml);
        for call in calls {
            registry.on_event(call).unwrap();
        }
        registry.compile(chain_ids)
    }

    #[test]
    fn two_handlers_on_one_event_stay_two_registrations_in_call_order() {
        let compiled = registered(
            HANDLER_REGISTER,
            vec![
                call("ERC20", "Transfer", false, false, None),
                call("ERC20", "Transfer", false, false, None),
            ],
            vec![1],
        );
        assert_eq!(
            slots_of(&compiled, 1),
            [
                ("ERC20", Some(0), None, false),
                ("ERC20", Some(1), None, false)
            ]
        );
    }

    #[test]
    fn a_contract_register_after_its_handler_merges_into_it() {
        let compiled = registered(
            HANDLER_REGISTER,
            vec![
                call("ERC20", "Transfer", false, false, None),
                call("ERC20", "Transfer", true, false, None),
            ],
            vec![1],
        );
        assert_eq!(slots_of(&compiled, 1), [("ERC20", Some(0), Some(1), false)]);
    }

    #[test]
    fn a_wildcard_handler_and_a_contract_register_stay_apart() {
        let compiled = registered(
            HANDLER_REGISTER,
            vec![
                call("ERC20", "Transfer", false, true, None),
                call("ERC20", "Transfer", true, false, None),
            ],
            vec![1],
        );
        assert_eq!(
            slots_of(&compiled, 1),
            [
                ("ERC20", Some(0), None, true),
                ("ERC20", None, Some(1), false)
            ]
        );
    }

    #[test]
    fn wildcard_handlers_of_two_contracts_sharing_a_signature_are_both_kept() {
        let compiled = registered(
            HANDLER_REGISTER,
            vec![
                call("ERC20", "Transfer", false, true, None),
                call("ERC721", "Transfer", false, true, None),
            ],
            vec![1],
        );
        assert_eq!(
            slots_of(&compiled, 1),
            [
                ("ERC20", Some(0), None, true),
                ("ERC721", Some(1), None, true)
            ]
        );
    }

    #[test]
    fn one_registry_compiles_its_registration_for_each_chain_alone() {
        let mut registry = registry(HANDLER_REGISTER);
        registry
            .on_event(call("ERC20", "Transfer", false, false, None))
            .unwrap();
        let chain_1 = registry.compile(vec![1]);
        let chain_137 = registry.compile(vec![137]);
        assert_eq!(
            (slots_of(&chain_1, 1), slots_of(&chain_137, 137)),
            (
                vec![("ERC20", Some(0), None, false)],
                vec![("ERC20", Some(0), None, false)]
            )
        );
    }

    /// Each registration's block and transaction fields, sorted: its inline
    /// ones, or else what config.yaml selects for its event.
    fn evm_selections(
        compiled: &CompiledRegistrations,
        chain_id: i64,
    ) -> Vec<(Vec<String>, Vec<String>)> {
        let sorted = |mut names: Vec<String>| {
            names.sort();
            names
        };
        events_of(compiled, chain_id)
            .iter()
            .map(|entry| {
                let fields = compiled.fields_of(entry);
                (sorted(fields.block), sorted(fields.transaction))
            })
            .collect()
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    const TOKEN_ON_CHAIN_1: &str = r#"
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
"#;

    #[test]
    fn an_inline_selection_replaces_the_config_one_and_a_merge_unions_both() {
        let yaml = format!(
            "name: inline-field-selection\nfield_selection:\n  block_fields:\n    - miner\n  transaction_fields:\n    - hash\n{TOKEN_ON_CHAIN_1}"
        );
        let compiled = registered(
            &yaml,
            vec![
                call(
                    "Token",
                    "Transfer",
                    false,
                    false,
                    Some(json!({"block": ["parentHash"], "transaction": ["to"]})),
                ),
                call("Token", "Transfer", false, false, None),
                call(
                    "Token",
                    "Approval",
                    false,
                    false,
                    Some(json!({"block": ["stateRoot"]})),
                ),
                call(
                    "Token",
                    "Approval",
                    true,
                    false,
                    Some(json!({"transaction": ["gasUsed"]})),
                ),
            ],
            vec![1],
        );
        assert_eq!(
            evm_selections(&compiled, 1),
            [
                (names(&["number", "parentHash"]), names(&["to"])),
                (
                    names(&["hash", "miner", "number", "timestamp"]),
                    names(&["hash"])
                ),
                (names(&["number", "stateRoot"]), names(&["gasUsed"])),
            ]
        );
    }

    // `toRawEvent` reads block.hash/block.timestamp off the payload for the
    // `raw_events` row's own columns.
    #[test]
    fn an_inline_selection_keeps_block_hash_and_timestamp_when_raw_events_are_stored() {
        // Without a handler, Approval would be kept for its raw events.
        let yaml = format!(
            "name: inline-field-selection-raw\nraw_events: true\n{}",
            TOKEN_ON_CHAIN_1.replace(
                "      - event: Approval(address indexed owner, address indexed spender, uint256 value)\n",
                ""
            )
        );
        let compiled = registered(
            &yaml,
            vec![call(
                "Token",
                "Transfer",
                false,
                false,
                Some(json!({"block": ["parentHash"]})),
            )],
            vec![1],
        );
        assert_eq!(
            evm_selections(&compiled, 1),
            [(
                names(&["hash", "number", "parentHash", "timestamp"]),
                vec![]
            )]
        );
    }

    // The RPC source reads every transaction field the store holds.
    #[test]
    fn an_inline_selection_takes_array_shaped_transaction_fields_on_a_chain_with_an_rpc() {
        let yaml = TOKEN_ON_CHAIN_1.replace(
            "    start_block: 0\n",
            "    start_block: 0\n    rpc:\n      url: \"https://rpc.example.test\"\n      for: fallback\n",
        );
        let compiled = registered(
            &format!("name: inline-field-selection-rpc\n{yaml}"),
            vec![call(
                "Token",
                "Transfer",
                false,
                false,
                Some(json!({"transaction": ["accessList", "authorizationList"]})),
            )],
            vec![1],
        );
        assert_eq!(
            evm_selections(&compiled, 1),
            [(
                names(&["number"]),
                names(&["accessList", "authorizationList"])
            )]
        );
    }

    const TOKEN_ON_TWO_CHAINS: &str = r#"
name: inline-field-selection-multichain
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Token
        address: "0x2222222222222222222222222222222222222222"
"#;

    fn only_on_chain_1() -> Vec<ChainWhere> {
        vec![chain_where(1, json!(true)), chain_where(137, json!(false))]
    }

    // A `where` can opt a registration out of a chain the others still cover.
    #[test]
    fn every_chain_gets_the_selections_of_the_registrations_it_kept() {
        let compiled = registered(
            TOKEN_ON_TWO_CHAINS,
            vec![
                OnEventCall {
                    where_by_chain: Some(only_on_chain_1()),
                    ..call(
                        "Token",
                        "Transfer",
                        false,
                        false,
                        Some(json!({"transaction": ["to"]})),
                    )
                },
                call(
                    "Token",
                    "Transfer",
                    false,
                    false,
                    Some(json!({"block": ["miner"]})),
                ),
            ],
            vec![1, 137],
        );
        assert_eq!(
            (evm_selections(&compiled, 1), evm_selections(&compiled, 137)),
            (
                vec![
                    (names(&["number"]), names(&["to"])),
                    (names(&["miner", "number"]), vec![]),
                ],
                vec![(names(&["miner", "number"]), vec![])]
            )
        );
    }

    // Every chain's registration shares one inline selection, so a merge has
    // to build a new one rather than widen the shared one in place.
    #[test]
    fn a_merge_on_one_chain_leaves_the_same_registration_on_another_as_it_was() {
        let compiled = registered(
            TOKEN_ON_TWO_CHAINS,
            vec![
                call(
                    "Token",
                    "Transfer",
                    false,
                    false,
                    Some(json!({"block": ["parentHash"]})),
                ),
                OnEventCall {
                    where_by_chain: Some(only_on_chain_1()),
                    ..call(
                        "Token",
                        "Transfer",
                        true,
                        false,
                        Some(json!({"transaction": ["gasUsed"]})),
                    )
                },
            ],
            vec![1, 137],
        );
        assert_eq!(
            (evm_selections(&compiled, 1), evm_selections(&compiled, 137)),
            (
                vec![(names(&["number", "parentHash"]), names(&["gasUsed"]))],
                vec![(names(&["number", "parentHash"]), vec![])]
            )
        );
    }

    #[test]
    fn a_registration_whose_where_opts_out_of_the_chain_keeps_no_selection() {
        let compiled = registered(
            TOKEN_ON_TWO_CHAINS,
            vec![OnEventCall {
                where_by_chain: Some(vec![
                    chain_where(1, json!(false)),
                    chain_where(137, json!(false)),
                ]),
                ..call(
                    "Token",
                    "Transfer",
                    false,
                    false,
                    Some(json!({"transaction": ["accessList"]})),
                )
            }],
            vec![1],
        );
        assert_eq!(evm_selections(&compiled, 1), []);
    }

    #[test]
    fn an_instruction_registration_keeps_its_nested_selection_of_every_table() {
        let compiled = registered(
            SVM,
            vec![call(
                "Swapper",
                "swap",
                false,
                false,
                Some(json!({
                    "instruction": ["args", "accounts", "accountArguments", "programId", "data", "path", "isInner"],
                    "transaction": ["signature", "accountKeys"],
                    "accountActivity": [
                        "transactionAccountIndex",
                        "lamports.pre",
                        "lamports.post",
                        "token.mint",
                        "token.owner",
                        "token.decimals",
                        "token.preAmount",
                        "token.postAmount",
                    ],
                    "block": ["hash", "time"],
                    "log": ["kind", "message"],
                })),
            )],
            vec![SOLANA],
        );
        let sorted = |mut names: Vec<String>| {
            names.sort();
            names
        };
        let selections: Vec<[Vec<String>; 5]> = events_of(&compiled, SOLANA)
            .iter()
            .map(|entry| {
                let fields = compiled.fields_of(entry);
                [
                    sorted(fields.instruction),
                    sorted(fields.transaction),
                    sorted(fields.account_activity),
                    sorted(fields.block),
                    sorted(fields.log),
                ]
            })
            .collect();
        assert_eq!(
            selections,
            [[
                names(&[
                    "accountArguments",
                    "accounts",
                    "args",
                    "data",
                    "isInner",
                    "path",
                    "programId",
                ]),
                names(&["accountActivities", "accountKeys", "signature"]),
                names(&[
                    "lamports.post",
                    "lamports.pre",
                    "token.decimals",
                    "token.mint",
                    "token.owner",
                    "token.postAmount",
                    "token.preAmount",
                    "transactionAccountIndex",
                ]),
                names(&["hash", "slot", "time"]),
                names(&["kind", "message"]),
            ]]
        );
    }

    // SPL Memo dispatches on nothing; Serum v3 on a 5-byte prefix; an Anchor
    // upgrade keeps the discriminator while changing the args. None of them is
    // a config error.
    #[test]
    fn every_instruction_registers_whatever_its_prefix() {
        let yaml = r#"
name: svm-instruction-shapes
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Memo
    program_id: MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr
    instructions:
      - name: memo
        discriminator: "0x"
        accounts: []
        args:
          - { name: text, type: string }
  - name: Serum
    program_id: 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin
    instructions:
      - name: newOrderV3
        discriminator: "0x000a000000"
        accounts:
          - market
        args:
          - { name: side, type: u32 }
          - { name: ratio, type: f64 }
  - name: Swapper
    program_id: 675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8
    instructions:
      - name: swapV1
        discriminator: "0x09"
        accounts:
          - source
        args:
          - { name: amountIn, type: u64 }
      - name: swapV2
        discriminator: "0x09"
        accounts:
          - source
        args:
          - { name: amountIn, type: u64 }
          - { name: minAmountOut, type: u64 }
      - name: any
        discriminator: "0x"
      - name: anyAgain
        discriminator: "0x"
"#;
        let compiled = registered(
            yaml,
            [
                ("Memo", "memo"),
                ("Serum", "newOrderV3"),
                ("Swapper", "swapV1"),
                ("Swapper", "swapV2"),
                ("Swapper", "any"),
                ("Swapper", "anyAgain"),
            ]
            .into_iter()
            .map(|(program, instruction)| call(program, instruction, false, false, None))
            .collect(),
            vec![SOLANA],
        );
        let ChainInputs { handlers, .. } = compiled.chain_handlers(SOLANA).unwrap();
        let RegistrationsInput::Svm { programs } = handlers.registrations else {
            panic!("an SVM chain has SVM registrations");
        };
        let shapes: Vec<Value> = programs
            .iter()
            .flat_map(|program| {
                program.instructions.iter().map(|instruction| {
                    json!([program.name, instruction.name, instruction.discriminator])
                })
            })
            .collect();
        assert_eq!(
            shapes,
            [
                json!(["Memo", "memo", null]),
                json!(["Serum", "newOrderV3", "0x000a000000"]),
                json!(["Swapper", "swapV1", "0x09"]),
                json!(["Swapper", "swapV2", "0x09"]),
                json!(["Swapper", "any", null]),
                json!(["Swapper", "anyAgain", null]),
            ]
        );
    }
}
