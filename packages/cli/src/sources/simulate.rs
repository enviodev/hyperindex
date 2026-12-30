//! The items a test passes to `simulate` for a chain, as the source that
//! chain fetches from. Each item becomes the raw rows a node would return for
//! it (logs, receipts or instructions with their transactions and blocks), so
//! the production matcher and decoder decide which handlers it reaches. An
//! item that reaches none is dead test input: the run fails at its end naming
//! it.

use parking_lot::Mutex;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use futures_util::future::{self, BoxFuture};
use hypersync_client_solana::simple_types as simple;
use serde_json::{Map, Value};
use strum::VariantArray;

use super::data_source::{DataSource, SourceBug};
use super::heights::feed::{HeightDone, HeightOutcome, HeightSource, HeightStream};
use super::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};
use crate::address_store::AddressSet;
use crate::chain_buffer::page::{Page, PageData};
use crate::chain_buffer::selection::fuel::RegistrationKind;
use crate::chain_buffer::simulate_evm::{
    check_simulated_field, push_simulated_block, push_simulated_transaction,
};
use crate::chain_buffer::tables::evm::{LogRow, LogView, push_log_row};
use crate::chain_buffer::tables::fuel::{ReceiptInput, ReceiptView, push_receipt};
use crate::chain_buffer::tables::svm::SvmTransactionCounts;
use crate::chain_buffer::tables::svm::{InstructionRow, InstructionView, push_instruction};
use crate::chain_buffer::tables::table::{ChunkBuilder, LAST_BLOCK, Table, make_key};
use crate::chain_buffer::tables::{fuel, svm};
use crate::chain_buffer::walk::{EventPosition, ItemMeta};
use crate::chain_buffer::{ChainBuffer, Ecosystem, RegistrationsInput, Shared};
use crate::clock::Clock;
use crate::ecosystems::evm::fields::EvmTxField;
use crate::ecosystems::evm::log_encoder::encode_log;
use crate::ecosystems::evm::log_filter::LogContent;
use crate::ecosystems::simulated_value::{
    self as value, PlaceholderAddresses, ValueError, ValueResult, at_index, at_key,
};
use crate::ecosystems::svm::base58::Pubkey;

/// A registration as `simulate` items name it.
#[derive(Clone)]
pub(crate) struct RegistrationName {
    index: u32,
    /// A contract, or an SVM program.
    contract: String,
    /// An event, or an SVM instruction.
    event: String,
    is_wildcard: bool,
}

/// The live registrations of a chain, which the items are resolved against.
pub(crate) fn registration_names(input: &RegistrationsInput) -> Vec<RegistrationName> {
    let index = |index: i64| u32::try_from(index).unwrap_or(u32::MAX);
    match input {
        RegistrationsInput::Evm { registrations } => registrations
            .iter()
            .map(|registration| RegistrationName {
                index: index(registration.index),
                contract: registration.contract_name.clone(),
                event: registration.event_name.clone(),
                is_wildcard: registration.is_wildcard,
            })
            .collect(),
        RegistrationsInput::Fuel { registrations } => registrations
            .iter()
            .map(|registration| RegistrationName {
                index: index(registration.index),
                contract: registration.contract_name.clone(),
                event: registration.event_name.clone(),
                is_wildcard: registration.is_wildcard,
            })
            .collect(),
        RegistrationsInput::Svm { programs } => programs
            .iter()
            .flat_map(|program| {
                program.instructions.iter().flat_map(move |instruction| {
                    instruction
                        .registrations
                        .iter()
                        .map(move |registration| RegistrationName {
                            index: index(registration.index),
                            contract: program.name.clone(),
                            event: instruction.name.clone(),
                            is_wildcard: registration.is_wildcard,
                        })
                })
            })
            .collect(),
    }
}

/// A contract (an SVM program) config.yaml declares.
pub(crate) struct DeclaredContract {
    pub(crate) name: String,
    /// Its first address on the simulated chain, which an item that gives no
    /// `srcAddress` comes from.
    pub(crate) first_address: Option<String>,
    pub(crate) events: Vec<DeclaredEvent>,
}

pub(crate) struct DeclaredEvent {
    pub(crate) name: String,
    /// SVM: the instruction's account slots in order, `None` for an unnamed
    /// one.
    pub(crate) account_slots: Vec<Option<String>>,
}

/// What a chain's `simulate` items are read against.
pub(crate) struct SimulateChain {
    pub(crate) chain_id: u64,
    /// The `simulate` array as JSON, a bigint spelled as its decimal string
    /// and bytes as `0x` hex.
    pub(crate) items_json: String,
    /// The block an item that names none lands on, until one names it.
    pub(crate) first_block: u64,
    /// The block the run ends at, when the test gave one: otherwise the
    /// highest block an item lands on.
    pub(crate) end_block: Option<u64>,
    /// More than one makes a missing handler's message name the chain.
    pub(crate) chain_count: usize,
    pub(crate) contracts: Vec<DeclaredContract>,
    pub(crate) registrations: Vec<RegistrationName>,
}

/// Where an item lands, as the batch that runs it reports it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum DeliveryKey {
    Event { block: u64, position: EventPosition },
    Transaction { block: u64, index: u32 },
}

impl DeliveryKey {
    fn of(meta: &ItemMeta) -> Option<DeliveryKey> {
        match (&meta.event, meta.transaction_index) {
            (Some(position), _) => Some(DeliveryKey::Event {
                block: meta.block_number,
                position: position.clone(),
            }),
            (None, Some(index)) => Some(DeliveryKey::Transaction {
                block: meta.block_number,
                index,
            }),
            (None, None) => None,
        }
    }
}

/// The items a chain was given that no batch has run yet.
pub(crate) struct SimulateDelivery {
    /// By where each lands: its index in the chain's `simulate` array.
    pending: Mutex<BTreeMap<DeliveryKey, usize>>,
}

impl SimulateDelivery {
    /// Marks the items a batch ran as reaching a handler.
    pub(crate) fn mark_delivered(&self, items: &[ItemMeta]) {
        let mut pending = self.pending.lock();
        if pending.is_empty() {
            return;
        }
        for meta in items {
            if let Some(key) = DeliveryKey::of(meta) {
                pending.remove(&key);
            }
        }
    }

    /// Ascending.
    pub(crate) fn undelivered(&self) -> Vec<usize> {
        let mut indexes: Vec<usize> = self.pending.lock().values().copied().collect();
        indexes.sort_unstable();
        indexes
    }
}

/// The failure of a run whose chains were given items no handler ran on.
pub(crate) fn undelivered_message(chains: &[(u64, Vec<usize>)]) -> Option<String> {
    let chains: Vec<&(u64, Vec<usize>)> = chains
        .iter()
        .filter(|(_, indexes)| !indexes.is_empty())
        .collect();
    if chains.is_empty() {
        return None;
    }
    let count: usize = chains.iter().map(|(_, indexes)| indexes.len()).sum();
    let noun = if count == 1 { "item" } else { "items" };
    let lines: Vec<String> = chains
        .iter()
        .map(|(chain_id, indexes)| {
            let indexes: Vec<String> = indexes.iter().map(usize::to_string).collect();
            format!("  - chain {chain_id}: {}", indexes.join(", "))
        })
        .collect();
    Some(format!(
        "simulate: {count} {noun} you passed to simulate never reached a handler, so nothing ran for them. Each was filtered out before the handler, usually by a non-wildcard srcAddress that isn't indexed for the contract, a where/block filter that excluded the event, or, for a transaction, no onTransaction filter matching the fields it gives. Unrouted items, by index in each chain's simulate array:\n{}",
        lines.join("\n")
    ))
}

/// A log, receipt or instruction, owned, so each query matches it afresh.
enum EventRow {
    Evm {
        block_number: u64,
        log_index: u64,
        transaction_index: u32,
        address: Vec<u8>,
        topics: Vec<[u8; 32]>,
        data: Vec<u8>,
    },
    Fuel {
        block_height: u64,
        receipt_index: u64,
        receipt_type: u8,
        root_contract_id: Vec<u8>,
        tx_id: String,
        payload: FuelPayload,
    },
    Svm {
        slot: u64,
        transaction_index: u32,
        path: Vec<u32>,
        program_id: Pubkey,
        accounts: Vec<Pubkey>,
        data: Vec<u8>,
        is_inner: bool,
        logs: Option<Vec<(String, String)>>,
    },
}

/// What a Fuel receipt carries beyond its place: a log its id and data, a
/// mint or burn its sub id and value, a transfer or call its recipient, asset
/// and amount.
#[derive(Default)]
struct FuelPayload {
    rb: Option<u64>,
    data: Option<Vec<u8>>,
    val: Option<u64>,
    sub_id: Option<String>,
    amount: Option<u64>,
    asset_id: Option<String>,
    to: Option<String>,
}

impl EventRow {
    fn block_number(&self) -> u64 {
        match self {
            EventRow::Evm { block_number, .. } => *block_number,
            EventRow::Fuel { block_height, .. } => *block_height,
            EventRow::Svm { slot, .. } => *slot,
        }
    }

    /// The address the store keys its emitter by.
    fn emitter(&self) -> String {
        match self {
            EventRow::Evm { address, .. } => crate::hex::to_hex(address),
            EventRow::Fuel {
                root_contract_id, ..
            } => crate::hex::to_hex(root_contract_id),
            EventRow::Svm { program_id, .. } => {
                crate::ecosystems::svm::base58::encode_32(program_id)
            }
        }
    }

    fn push(&self, rows: &mut ChunkBuilder) -> anyhow::Result<()> {
        match self {
            EventRow::Evm {
                block_number,
                log_index,
                transaction_index,
                address,
                topics,
                data,
            } => {
                push_log_row(
                    rows,
                    &LogRow {
                        block_number: *block_number,
                        log_index: *log_index,
                        transaction_index: *transaction_index,
                        address,
                        topics: std::array::from_fn(|position| {
                            topics.get(position).map(|topic| topic.as_slice())
                        }),
                        data,
                    },
                );
                Ok(())
            }
            EventRow::Fuel {
                block_height,
                receipt_index,
                receipt_type,
                root_contract_id,
                tx_id,
                payload,
            } => push_receipt(
                rows,
                &ReceiptInput {
                    block_height: *block_height,
                    receipt_index: *receipt_index,
                    receipt_type: *receipt_type,
                    root_contract_id,
                    tx_id,
                    rb: payload.rb,
                    data: payload.data.as_deref(),
                    val: payload.val,
                    sub_id: payload.sub_id.as_deref(),
                    amount: payload.amount,
                    asset_id: payload.asset_id.as_deref(),
                    to: payload.to.as_deref(),
                    to_address: None,
                },
            ),
            EventRow::Svm {
                slot,
                transaction_index,
                path,
                program_id,
                accounts,
                data,
                is_inner,
                logs,
            } => push_instruction(
                rows,
                &InstructionRow {
                    slot: *slot,
                    transaction_index: *transaction_index,
                    path,
                    program_id,
                    accounts: Some(accounts),
                    data,
                    is_inner: *is_inner,
                    logs: logs.as_deref(),
                },
            ),
        }
    }
}

/// The registrations the production matcher hands a row to, by index.
fn matched_registrations(shared: &Shared, row: &EventRow) -> anyhow::Result<Vec<u32>> {
    Ok(match row {
        EventRow::Evm {
            block_number,
            address,
            topics,
            data,
            ..
        } => {
            let evm = shared.evm()?;
            let view = LogView {
                block_number: *block_number,
                address,
                content: LogContent {
                    topics: std::array::from_fn(|position| {
                        topics.get(position).map(|topic| topic.as_slice())
                    }),
                    data,
                },
            };
            let mut matched = Vec::new();
            evm.matcher
                .for_each_match(&view, &evm.matcher.read_store(), |registration| {
                    matched.push(registration.index);
                });
            matched
        }
        EventRow::Fuel {
            block_height,
            receipt_index,
            receipt_type,
            root_contract_id,
            tx_id,
            payload,
        } => {
            let fuel = shared.fuel()?;
            let view = ReceiptView {
                block_height: *block_height,
                receipt_index: *receipt_index,
                receipt_type: *receipt_type,
                root_contract_id,
                tx_id: tx_id.as_bytes(),
                rb: payload.rb,
                data: payload.data.as_deref(),
                val: payload.val,
                sub_id: payload.sub_id.as_deref().map(str::as_bytes),
                amount: payload.amount,
                asset_id: payload.asset_id.as_deref().map(str::as_bytes),
                to: payload.to.as_deref().map(str::as_bytes),
                to_address: None,
            };
            let mut matched = Vec::new();
            fuel.matcher
                .for_each_match(&view, &fuel.matcher.read_store(), |registration| {
                    matched.push(registration.index());
                });
            matched
        }
        EventRow::Svm {
            slot,
            transaction_index,
            program_id,
            accounts,
            data,
            is_inner,
            ..
        } => {
            let svm = shared.svm()?;
            let view = InstructionView {
                slot: *slot,
                transaction_index: *transaction_index,
                path: 0,
                program_id,
                accounts,
                data,
                is_inner: *is_inner,
                logs: None,
            };
            let store = svm.matcher.read_store();
            svm.matcher
                .matches(&view, &store)
                .into_iter()
                .map(|(_, registration)| registration.index)
                .collect()
        }
    })
}

struct Rows {
    /// The highest block an item lands on, `first_block` with none.
    highest_block: u64,
    events: Vec<EventRow>,
    transactions: Table,
    blocks: Table,
    delivery: BTreeMap<DeliveryKey, usize>,
    placeholders: PlaceholderAddresses,
}

/// An error in item `index`, as the test reads it.
fn item_error(chain_id: u64, index: usize, error: ValueError) -> String {
    error.describe(&format!("chains.{chain_id}.simulate[{index}]"))
}

fn hex_quantity(value: u64) -> Value {
    Value::String(format!("0x{value:x}"))
}

/// A simulated value as a JSON-RPC node spells it: quantities in hex, the one
/// decimal field as a number, nothing for a value the test left empty. A
/// block's nonce is 8 bytes of data rather than a quantity, so it keeps its
/// leading zeros.
fn rpc_value(key: &str, value: &Value, is_block: bool) -> ValueResult<Option<Value>> {
    let quantity = |value: &Value| -> ValueResult<Value> {
        let magnitude = value::unsigned(value, 256)?;
        Ok(Value::String(if is_block && key == "nonce" {
            format!("0x{magnitude:016x}")
        } else {
            format!("0x{magnitude:x}")
        }))
    };
    Ok(match value {
        Value::Null | Value::Bool(_) => None,
        Value::String(text) if text.is_empty() => None,
        Value::Number(_) if key == "l1FeeScalar" => Some(value.clone()),
        Value::Number(_) => Some(quantity(value)?),
        // A forwarded bigint.
        Value::String(text) if text.bytes().all(|byte| byte.is_ascii_digit()) => {
            Some(quantity(value)?)
        }
        Value::String(_) | Value::Array(_) | Value::Object(_) => Some(value.clone()),
    })
}

/// The fields an EVM block a test left out reads as, its hash made from its
/// number.
fn evm_block_defaults(number: u64) -> [(&'static str, Value); 6] {
    [
        ("timestamp", hex_quantity(0)),
        ("miner", Value::String(format!("0x{}", "0".repeat(40)))),
        ("size", hex_quantity(0)),
        ("gasLimit", hex_quantity(0)),
        ("gasUsed", hex_quantity(0)),
        ("hash", Value::String(format!("0x{number:064x}"))),
    ]
}

fn rpc_object(fields: &Map<String, Value>, is_block: bool) -> ValueResult<Map<String, Value>> {
    let mut object = Map::new();
    for (key, value) in fields {
        let value = at_key(key, || {
            let value = rpc_value(key, value, is_block)?;
            if let Some(value) = &value {
                check_simulated_field(key, value, is_block)
                    .map_err(|error| ValueError::new(error.root_cause().to_string()))?;
            }
            Ok(value)
        })?;
        if let Some(value) = value {
            object.insert(key.clone(), value);
        }
    }
    Ok(object)
}

/// A block number a test gave, `None` for none or 0, which reads as unset.
fn block_number_in(fields: Option<&Map<String, Value>>, key: &str) -> ValueResult<Option<u64>> {
    match fields.and_then(|fields| fields.get(key)) {
        None | Some(Value::Null) => Ok(None),
        Some(number) => at_key(key, || value::unsigned_u64(number))
            .map(|number| (number != 0).then_some(number)),
    }
}

fn optional_object<'v>(
    item: &'v Map<String, Value>,
    key: &str,
) -> ValueResult<Option<&'v Map<String, Value>>> {
    match item.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(object) => at_key(key, || value::object(object)).map(Some),
    }
}

/// The items read in order, each defaulting what it leaves out from those
/// before it.
struct Reader<'a> {
    chain: &'a SimulateChain,
    shared: &'a Shared,
    current_block: u64,
    highest_block: u64,
    /// The next logIndex an item that leaves it out takes, or `None` once every
    /// automatic logIndex is used up.
    next_log_index: Option<u64>,
    events: Vec<EventRow>,
    /// Where each item lands, which no two items share.
    delivery: BTreeMap<DeliveryKey, usize>,
    /// EVM: per block, its transactions' fields by index, as RPC values.
    evm_transactions: BTreeMap<u64, BTreeMap<u32, Map<String, Value>>>,
    simulated_transactions: HashSet<(u64, u32)>,
    /// Per block, the fields the items on it gave, as they gave them.
    blocks: BTreeMap<u64, Map<String, Value>>,
    own_blocks: HashSet<u64>,
    svm_transactions: BTreeMap<(u64, u32), (simple::Transaction, Vec<simple::AccountActivity>)>,
    /// SVM: per `(slot, transaction)`, its instructions' paths to the item.
    svm_paths: HashMap<(u64, u32), BTreeMap<Vec<u32>, usize>>,
    placeholders: PlaceholderAddresses,
}

/// An error the test reads, marked as about its `simulate` items.
fn simulate_error(message: String) -> String {
    format!("simulate: {message}")
}

impl<'a> Reader<'a> {
    fn registrations_of(&self, contract: &str, event: &str) -> Vec<&'a RegistrationName> {
        self.chain
            .registrations
            .iter()
            .filter(|registration| registration.contract == contract && registration.event == event)
            .collect()
    }

    fn declared(
        &self,
        contract: &str,
        event: &str,
    ) -> Option<(&'a DeclaredContract, &'a DeclaredEvent)> {
        let declared = self
            .chain
            .contracts
            .iter()
            .find(|declared| declared.name == contract)?;
        let event = declared
            .events
            .iter()
            .find(|declared| declared.name == event)?;
        Some((declared, event))
    }

    fn read(&mut self, index: usize, item: &Value) -> Result<(), String> {
        let chain_id = self.chain.chain_id;
        let ecosystem = self.shared.ecosystem;
        let item = value::object(item).map_err(|error| item_error(chain_id, index, error))?;
        let has = |key: &str| item.get(key).is_some_and(|value| !value.is_null());
        match ecosystem {
            Ecosystem::Svm if has("program") || has("instruction") => {
                self.read_instruction(index, item)
            }
            Ecosystem::Svm if has("block") => self.read_own_block(index, item),
            Ecosystem::Svm => Err(simulate_error(
                "Invalid item. Each item must have \"program\" and \"instruction\" fields, or be a \"block\" on its own.".to_string(),
            )),
            Ecosystem::Evm if !has("contract") && !has("event") && has("transaction") => {
                self.read_transaction(index, item)
            }
            Ecosystem::Evm if !has("contract") && !has("event") && has("block") => {
                self.read_own_block(index, item)
            }
            Ecosystem::Evm | Ecosystem::Fuel => self.read_event(index, item),
        }
    }

    /// The block the item being read, and each after it that names none,
    /// lands on.
    fn land_on(&mut self, number: u64) {
        self.current_block = number;
        self.highest_block = self.highest_block.max(number);
    }

    /// The block an item lands on, its fields read and the block made
    /// current. One that gives no number and disagrees with the current block
    /// lands on the next block it agrees with.
    fn read_block(&mut self, block: Option<&Map<String, Value>>) -> ValueResult<u64> {
        let (number_key, number) = match self.shared.ecosystem {
            Ecosystem::Evm => ("number", block_number_in(block, "number")?),
            Ecosystem::Fuel => ("height", block_number_in(block, "height")?),
            Ecosystem::Svm => (
                "slot",
                match block.and_then(|block| block.get("slot")) {
                    None | Some(Value::Null) => None,
                    Some(slot) => Some(at_key("block", || {
                        at_key("slot", || value::unsigned_u64(slot))
                    })?),
                },
            ),
        };
        // A 0 reads as no number, but the test still chose the block.
        let is_number_given = block
            .and_then(|block| block.get(number_key))
            .is_some_and(|given| !given.is_null());
        let mut number = number.unwrap_or(self.current_block);
        let fields: Map<String, Value> = block
            .into_iter()
            .flatten()
            .filter(|(key, value)| {
                *key != number_key && !value.is_null() && value.as_str() != Some("")
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        at_key("block", || {
            loop {
                let held = self.blocks.entry(number).or_default();
                match merge_block(self.shared.ecosystem, number, held, &fields)? {
                    BlockMerge::Merged(merged) => {
                        *held = merged;
                        return Ok(());
                    }
                    BlockMerge::Conflict { .. } if !is_number_given && number < u64::MAX => {
                        number += 1;
                    }
                    BlockMerge::Conflict { key, held, given } => {
                        return Err(ValueError::new(format!(
                            "the block at {number_key} {number} already has {}, got {}. Items on one block share its fields. Give this item another block.{number_key}, or leave it out to take the next block.",
                            value::shown(&held),
                            value::shown(&given),
                        ))
                        .at_key(&key));
                    }
                }
            }
        })?;
        self.land_on(number);
        Ok(number)
    }

    fn read_own_block(&mut self, index: usize, item: &Map<String, Value>) -> Result<(), String> {
        let chain_id = self.chain.chain_id;
        let block =
            optional_object(item, "block").map_err(|error| item_error(chain_id, index, error))?;
        let number = self
            .read_block(block)
            .map_err(|error| item_error(chain_id, index, error))?;
        if !self.own_blocks.insert(number) {
            let error = ValueError::new(format!(
                "another item is already block {number}. Give each block's fields in one item."
            ));
            return Err(item_error(chain_id, index, error.at_key("block")));
        }
        Ok(())
    }

    /// An EVM transaction's own fields, checked, and its index: the one it
    /// gives, or `next_free` when it leaves `transactionIndex` out. `next_free`
    /// is evaluated only then, so an explicit index never depends on there
    /// being room left to auto-increment.
    fn transaction_index(
        fields: &Map<String, Value>,
        next_free: impl FnOnce() -> ValueResult<u32>,
    ) -> ValueResult<u32> {
        for key in fields.keys() {
            if !EvmTxField::VARIANTS.iter().any(|field| field.name() == key) {
                return Err(
                    ValueError::new(format!("unknown transaction field \"{key}\"")).at_key(key),
                );
            }
        }
        match fields.get("transactionIndex") {
            None | Some(Value::Null) => next_free(),
            Some(index) => index
                .as_u64()
                .and_then(|index| u32::try_from(index).ok())
                .ok_or_else(|| {
                    ValueError::new(format!("expected a non-negative integer, got {index}"))
                        .at_key("transactionIndex")
                }),
        }
    }

    fn add_transaction_fields(
        &mut self,
        fields: &Map<String, Value>,
        block: u64,
        transaction_index: u32,
    ) -> ValueResult<()> {
        let mut fields = fields.clone();
        for key in ["from", "to"] {
            if let Some(given) = fields
                .get_mut(key)
                .filter(|given| given.as_str().is_some_and(|text| !text.is_empty()))
            {
                let address = at_key(key, || self.placeholders.address(given, 20))?;
                *given = Value::String(format!("0x{}", faster_hex::hex_string(&address)));
            }
        }
        let incoming = rpc_object(&fields, false)?;
        let held = self
            .evm_transactions
            .entry(block)
            .or_default()
            .entry(transaction_index)
            .or_default();
        for (key, value) in incoming {
            match held.get(&key) {
                None => {
                    held.insert(key, value);
                }
                Some(kept) if is_same_rpc_value(kept, &value) => {}
                Some(_) => {
                    return Err(ValueError::new(format!(
                        "block {block} already has a transaction at index {transaction_index} with another \"{key}\""
                    ))
                    .at_key(&key));
                }
            }
        }
        Ok(())
    }

    fn read_transaction(&mut self, index: usize, item: &Map<String, Value>) -> Result<(), String> {
        let chain_id = self.chain.chain_id;
        let in_transaction =
            |error: ValueError| item_error(chain_id, index, error.at_key("transaction"));
        let block =
            optional_object(item, "block").map_err(|error| item_error(chain_id, index, error))?;
        let block = self
            .read_block(block)
            .map_err(|error| item_error(chain_id, index, error))?;
        let fields = optional_object(item, "transaction")
            .map_err(|error| item_error(chain_id, index, error))?
            .cloned()
            .unwrap_or_default();
        let transaction_index = Self::transaction_index(&fields, || {
            match self
                .evm_transactions
                .get(&block)
                .and_then(|transactions| transactions.keys().next_back())
            {
                Some(highest) => highest.checked_add(1).ok_or_else(|| {
                    ValueError::new(format!(
                        "block {block} already holds a transaction at index {highest}, the highest a transactionIndex can take. Give this transaction an explicit transactionIndex."
                    ))
                }),
                None => Ok(0),
            }
        })
        .map_err(in_transaction)?;
        if !self
            .simulated_transactions
            .insert((block, transaction_index))
        {
            return Err(in_transaction(ValueError::new(format!(
                "block {block} already has a transaction at index {transaction_index}. Give each one a distinct transactionIndex (or omit it to take the next free one)."
            ))));
        }
        self.add_transaction_fields(&fields, block, transaction_index)
            .map_err(in_transaction)?;
        self.delivery.insert(
            DeliveryKey::Transaction {
                block,
                index: transaction_index,
            },
            index,
        );
        Ok(())
    }

    fn read_event(&mut self, index: usize, item: &Map<String, Value>) -> Result<(), String> {
        let chain_id = self.chain.chain_id;
        let ecosystem = self.shared.ecosystem;
        let (Some(contract), Some(event)) = (
            item.get("contract").and_then(Value::as_str),
            item.get("event").and_then(Value::as_str),
        ) else {
            let or_block = if ecosystem == Ecosystem::Evm {
                ", or be a \"block\" on its own"
            } else {
                ""
            };
            return Err(simulate_error(format!(
                "Invalid item. Each item must have \"contract\" and \"event\" fields{or_block}."
            )));
        };
        let Some((declared, _)) = self.declared(contract, event) else {
            return Err(simulate_error(format!(
                "Event \"{event}\" not found on contract \"{contract}\". Check that the contract and event names match your config.yaml."
            )));
        };
        let registrations = self.registrations_of(contract, event);
        if registrations.is_empty() {
            let on_chain = if self.chain.chain_count > 1 {
                format!(" on chain {chain_id}")
            } else {
                String::new()
            };
            return Err(simulate_error(format!(
                "no handler runs for event \"{event}\" on contract \"{contract}\"{on_chain}. Register a handler with indexer.onEvent (and check any `where` filter isn't excluding this chain) before simulating it."
            )));
        }
        let in_item = |error: ValueError| item_error(chain_id, index, error);

        let log_index = match item.get("logIndex") {
            None | Some(Value::Null) => {
                let log_index = self.next_log_index.ok_or_else(|| {
                    simulate_error(
                        "every automatic logIndex on this chain is used up. Give this event an explicit logIndex.".to_string(),
                    )
                })?;
                self.next_log_index = log_index.checked_add(1);
                log_index
            }
            Some(given) => {
                let log_index =
                    at_key("logIndex", || value::unsigned_u64(given)).map_err(in_item)?;
                // Keep the auto cursor ahead of every index handed out, and let
                // it run out (None) once an index reaches the maximum. An
                // already-exhausted cursor stays exhausted.
                if let Some(next) = self.next_log_index
                    && log_index >= next
                {
                    self.next_log_index = log_index.checked_add(1);
                }
                log_index
            }
        };
        let is_wildcard = registrations
            .iter()
            .any(|registration| registration.is_wildcard);
        let address_len = if ecosystem == Ecosystem::Fuel { 32 } else { 20 };
        let src_address = match item.get("srcAddress") {
            Some(given) if !given.is_null() => at_key("srcAddress", || {
                self.placeholders.address(given, address_len)
            })
            .map_err(in_item)?,
            _ => match (&declared.first_address, is_wildcard) {
                (Some(address), false) => {
                    value::fixed_bytes(&Value::String(address.clone()), address_len)
                        .map_err(|error| in_item(error.at_key("srcAddress")))?
                }
                _ => vec![0; address_len],
            },
        };
        let block = optional_object(item, "block").map_err(in_item)?;
        let transaction = optional_object(item, "transaction").map_err(in_item)?;
        let block = self.read_block(block).map_err(in_item)?;
        let params = item.get("params").cloned().unwrap_or(Value::Null);
        let registration = registrations[0].index;
        let (row, position) = match ecosystem {
            Ecosystem::Evm => {
                let fields = transaction.cloned().unwrap_or_default();
                let transaction_index = at_key("transaction", || {
                    let transaction_index = Self::transaction_index(&fields, || Ok(0))?;
                    self.add_transaction_fields(&fields, block, transaction_index)?;
                    Ok(transaction_index)
                })
                .map_err(in_item)?;
                let evm = self.shared.evm().map_err(|error| format!("{error:#}"))?;
                let input = evm
                    .inputs
                    .iter()
                    .find(|input| input.index == i64::from(registration))
                    .ok_or_else(|| format!("registration {registration} is not on the chain"))?;
                let sighash = input
                    .sighash
                    .as_deref()
                    .map(|sighash| value::fixed_bytes(&Value::String(sighash.to_string()), 32))
                    .transpose()
                    .map_err(in_item)?
                    .map(|sighash| <[u8; 32]>::try_from(sighash).unwrap_or_default());
                let log = at_key("params", || {
                    encode_log(sighash, &input.params, &params, &mut self.placeholders)
                })
                .map_err(in_item)?;
                let row = EventRow::Evm {
                    block_number: block,
                    log_index,
                    transaction_index,
                    address: src_address,
                    topics: log.topics,
                    data: log.data,
                };
                let position = EventPosition::Log {
                    transaction_index,
                    log_index,
                };
                (row, position)
            }
            Ecosystem::Fuel => {
                let tx_id = transaction
                    .and_then(|transaction| transaction.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let fuel = self.shared.fuel().map_err(|error| format!("{error:#}"))?;
                let kind = &fuel
                    .matcher
                    .registration(registration)
                    .ok_or_else(|| format!("registration {registration} is not on the chain"))?
                    .registration
                    .kind;
                let field = |key: &str| {
                    at_key("params", || {
                        let params = match &params {
                            Value::Null => None,
                            params @ (Value::Bool(_)
                            | Value::Number(_)
                            | Value::String(_)
                            | Value::Array(_)
                            | Value::Object(_)) => Some(value::object(params)?),
                        };
                        Ok(params
                            .and_then(|params| params.get(key))
                            .filter(|value| !value.is_null()))
                    })
                };
                let text = |key: &str| -> ValueResult<Option<String>> {
                    field(key)?
                        .map(|value| {
                            at_key("params", || {
                                at_key(key, || value::text(value).map(str::to_string))
                            })
                        })
                        .transpose()
                };
                let amount = |key: &str| -> ValueResult<Option<u64>> {
                    field(key)?
                        .map(|value| {
                            at_key("params", || at_key(key, || value::unsigned_u64(value)))
                        })
                        .transpose()
                };
                let payload = match kind {
                    RegistrationKind::LogData {
                        rb: log_id,
                        decoder,
                    } => FuelPayload {
                        rb: Some(*log_id),
                        data: Some(at_key("params", || decoder.encode(&params)).map_err(in_item)?),
                        ..FuelPayload::default()
                    },
                    RegistrationKind::Mint | RegistrationKind::Burn => FuelPayload {
                        val: Some(amount("amount").map_err(in_item)?.unwrap_or(0)),
                        sub_id: Some(text("subId").map_err(in_item)?.unwrap_or_default()),
                        ..FuelPayload::default()
                    },
                    RegistrationKind::Transfer | RegistrationKind::Call => FuelPayload {
                        amount: Some(amount("amount").map_err(in_item)?.unwrap_or(0)),
                        asset_id: Some(text("assetId").map_err(in_item)?.unwrap_or_default()),
                        to: Some(text("to").map_err(in_item)?.unwrap_or_default()),
                        ..FuelPayload::default()
                    },
                };
                let row = EventRow::Fuel {
                    block_height: block,
                    receipt_index: log_index,
                    receipt_type: kind.receipt_type(),
                    root_contract_id: src_address,
                    tx_id,
                    payload,
                };
                let position = EventPosition::Receipt {
                    receipt_index: log_index,
                };
                (row, position)
            }
            Ecosystem::Svm => unreachable!("an SVM item is an instruction"),
        };
        let key = DeliveryKey::Event { block, position };
        if let Some(first) = self.delivery.get(&key) {
            return Err(in_item(ValueError::new(format!(
                "resolves to block {block}, logIndex {log_index}, the same as simulate[{first}]. Give each item a distinct logIndex (or omit logIndex so they auto-increment)."
            ))));
        }
        self.delivery.insert(key, index);
        self.events.push(row);
        Ok(())
    }

    fn read_instruction(&mut self, index: usize, item: &Map<String, Value>) -> Result<(), String> {
        let chain_id = self.chain.chain_id;
        let in_item = |error: ValueError| item_error(chain_id, index, error);
        let program = item
            .get("program")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let instruction = item
            .get("instruction")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let Some((_, declared)) = self.declared(program, instruction) else {
            return Err(simulate_error(format!(
                "Instruction \"{instruction}\" not found on program \"{program}\". Check that the program and instruction names match your config.yaml."
            )));
        };
        let registrations = self.registrations_of(program, instruction);
        let Some(registration) = registrations.first() else {
            return Err(simulate_error(format!(
                "no handler runs for instruction \"{instruction}\" on program \"{program}\". Register a handler with indexer.onInstruction before simulating it."
            )));
        };
        let svm_registrations = self.shared.svm().map_err(|error| format!("{error:#}"))?;
        let config = svm_registrations
            .selection
            .instruction_of(i64::from(registration.index))
            .ok_or_else(|| format!("registration {} is not on the chain", registration.index))?;

        let field = |key: &str| item.get(key).filter(|value| !value.is_null());
        let block = optional_object(item, "block").map_err(in_item)?;
        let slot = match field("slot") {
            Some(slot) => Some(at_key("slot", || value::unsigned_u64(slot)).map_err(in_item)?),
            None => None,
        };
        let block_slot = match block.and_then(|block| block.get("slot")) {
            None | Some(Value::Null) => None,
            Some(given) => Some(
                at_key("block", || at_key("slot", || value::unsigned_u64(given)))
                    .map_err(in_item)?,
            ),
        };
        if let (Some(slot), Some(block_slot)) = (slot, block_slot)
            && slot != block_slot
        {
            let error = ValueError::new(format!(
                "is {slot} but block.slot is {block_slot}. Give the slot once."
            ));
            return Err(in_item(error.at_key("slot")));
        }
        let mut block = block.cloned().unwrap_or_default();
        if let Some(slot) = slot {
            block.insert("slot".to_string(), Value::from(slot));
        }
        let slot = self.read_block(Some(&block)).map_err(in_item)?;

        let transaction = optional_object(item, "transaction").map_err(in_item)?;
        let transaction_index = match transaction
            .and_then(|transaction| transaction.get("transactionIndex"))
        {
            None | Some(Value::Null) => 0,
            Some(given) => at_key("transaction", || {
                at_key("transactionIndex", || {
                    let index = value::unsigned_u64(given)?;
                    u32::try_from(index)
                        .map_err(|_| ValueError::new(format!("{index} does not fit in 32 bits")))
                })
            })
            .map_err(in_item)?,
        };
        let paths = self.svm_paths.entry((slot, transaction_index)).or_default();
        let path: Vec<u32> = match field("path") {
            Some(path) => at_key("path", || {
                value::array(path)?
                    .iter()
                    .enumerate()
                    .map(|(position, step)| {
                        at_index(position, || {
                            let step = value::unsigned_u64(step)?;
                            u32::try_from(step).map_err(|_| {
                                ValueError::new(format!("{step} does not fit in 32 bits"))
                            })
                        })
                    })
                    .collect::<ValueResult<Vec<u32>>>()
            })
            .map_err(in_item)?,
            // The transaction's next top-level instruction: paths sort by
            // their first step, so the last one holds the highest.
            None => {
                let next = match paths.last_key_value().and_then(|(path, _)| path.first()) {
                    Some(highest) => highest.checked_add(1).ok_or_else(|| {
                        in_item(ValueError::new(format!(
                            "the transaction already holds an instruction at top-level index {highest}, the highest a path step can take. Give this instruction an explicit path."
                        )))
                    })?,
                    None => 0,
                };
                vec![next]
            }
        };
        if let Some(first) = paths.get(&path) {
            return Err(in_item(ValueError::new(format!(
                "resolves to slot {slot}, transaction {transaction_index}, path {path:?}, the same as simulate[{first}]. Give each item a distinct path (or omit path to take the transaction's next one)."
            ))));
        }
        paths.insert(path.clone(), index);

        let program_id = match field("programId") {
            Some(given) => at_key("programId", || pubkey(given)).map_err(in_item)?,
            None => config
                .program_key
                .ok_or_else(|| format!("program {program} is not on the chain"))?,
        };
        // `accountArguments` is the list the call carries, so it stands as
        // written. Named accounts go back onto their declared slots, a slot
        // the item leaves out carrying the program id: chain's own stand-in
        // for an absent account.
        let accounts: Vec<Pubkey> = match (field("accountArguments"), field("accounts")) {
            (Some(given), _) => at_key("accountArguments", || {
                value::array(given)?
                    .iter()
                    .enumerate()
                    .map(|(position, account)| at_index(position, || pubkey(account)))
                    .collect::<ValueResult<Vec<_>>>()
            })
            .map_err(in_item)?,
            (None, Some(named)) => {
                let named = at_key("accounts", || value::object(named)).map_err(in_item)?;
                declared
                    .account_slots
                    .iter()
                    .map(|slot| {
                        let Some(name) = slot else {
                            return Ok(program_id);
                        };
                        match named.get(name).filter(|value| !value.is_null()) {
                            None => Ok(program_id),
                            Some(account) => at_key("accounts", || {
                                at_key(name, || {
                                    let address = value::object(account)?
                                        .get("address")
                                        .unwrap_or(&Value::Null);
                                    at_key("address", || pubkey(address))
                                })
                            }),
                        }
                    })
                    .collect::<ValueResult<Vec<_>>>()
                    .map_err(in_item)?
            }
            (None, None) => Vec::new(),
        };
        let data = match field("data") {
            Some(data) => at_key("data", || value::bytes(data)).map_err(in_item)?,
            None => {
                let mut data = config.prefix.clone();
                if let Some(args) = &config.args {
                    let given = field("args").cloned().unwrap_or(Value::Null);
                    data.extend(at_key("args", || args.encode(&given)).map_err(in_item)?);
                }
                data
            }
        };
        let is_inner = match field("isInner") {
            Some(given) => at_key("isInner", || value::boolean(given)).map_err(in_item)?,
            None => false,
        };
        let logs = match field("logs") {
            Some(logs) => Some(
                at_key("logs", || {
                    value::array(logs)?
                        .iter()
                        .enumerate()
                        .map(|(position, log)| {
                            at_index(position, || {
                                let log = value::object(log)?;
                                let text = |key: &str| match log.get(key) {
                                    None | Some(Value::Null) => Ok(String::new()),
                                    Some(given) => {
                                        at_key(key, || value::text(given).map(str::to_string))
                                    }
                                };
                                Ok((text("kind")?, text("message")?))
                            })
                        })
                        .collect::<ValueResult<Vec<_>>>()
                })
                .map_err(in_item)?,
            ),
            None => None,
        };
        let (transaction_row, activities) = at_key("transaction", || {
            svm_transaction(slot, transaction_index, transaction)
        })
        .map_err(in_item)?;
        match self.svm_transactions.entry((slot, transaction_index)) {
            std::collections::btree_map::Entry::Vacant(entry) => {
                entry.insert((transaction_row, activities));
            }
            std::collections::btree_map::Entry::Occupied(mut entry) => {
                let (held, held_activities) = entry.get_mut();
                if let Some(field) = merge_svm_transaction(held, transaction_row) {
                    return Err(in_item(ValueError::new(format!(
                        "slot {slot} already has a transaction at index {transaction_index} with another \"{field}\". Give this item its own transaction.transactionIndex (0 when left out) or the same {field}."
                    )).at_key("transaction")));
                }
                held_activities.extend(activities);
            }
        }
        self.delivery.insert(
            DeliveryKey::Event {
                block: slot,
                position: EventPosition::Instruction {
                    transaction_index,
                    path: path.iter().map(|step| i64::from(*step)).collect(),
                },
            },
            index,
        );
        self.events.push(EventRow::Svm {
            slot,
            transaction_index,
            path,
            program_id,
            accounts,
            data,
            is_inner,
            logs,
        });
        Ok(())
    }

    fn finish(mut self) -> Result<Rows, String> {
        // A failed transaction's instructions had their state changes rolled
        // back, so production hands none of them to a handler. Each stays
        // undelivered, and the run reports it.
        let svm_transactions = &self.svm_transactions;
        self.events.retain(|row| match row {
            EventRow::Svm {
                slot,
                transaction_index,
                ..
            } => svm_transactions
                .get(&(*slot, *transaction_index))
                .is_none_or(|(transaction, _)| transaction.success != Some(false)),
            EventRow::Evm { .. } | EventRow::Fuel { .. } => true,
        });
        let ecosystem = self.shared.ecosystem;
        let [_, transactions_schema, blocks_schema] = ecosystem.schemas();
        let mut transactions = Table::new(transactions_schema);
        let mut blocks = Table::new(blocks_schema);
        let mut transaction_rows = transactions.builder();
        let mut block_rows = blocks.builder();
        let fail = |error: anyhow::Error| format!("simulate: {error:#}");
        let block_error = |error: ValueError| simulate_error(error.describe("block"));
        match ecosystem {
            Ecosystem::Evm => {
                for (block, by_index) in &self.evm_transactions {
                    for (index, fields) in by_index {
                        let mut row = fields.clone();
                        row.insert("blockNumber".to_string(), hex_quantity(*block));
                        row.insert(
                            "transactionIndex".to_string(),
                            hex_quantity(u64::from(*index)),
                        );
                        row.entry("hash").or_insert_with(|| {
                            Value::String(format!("0x{block:032x}{index:032x}"))
                        });
                        row.entry("status").or_insert_with(|| hex_quantity(1));
                        push_simulated_transaction(&mut transaction_rows, &row).map_err(fail)?;
                    }
                }
                for (number, given) in &self.blocks {
                    let fields = evm_block(*number, given).map_err(block_error)?;
                    push_simulated_block(&mut block_rows, &fields).map_err(fail)?;
                }
            }
            Ecosystem::Fuel => {
                for (height, given) in &self.blocks {
                    let (id, time) = fuel_block(given).map_err(block_error)?;
                    fuel::push_block(&mut block_rows, *height, id.as_deref(), Some(time));
                }
            }
            Ecosystem::Svm => {
                for (transaction, activities) in self.svm_transactions.values() {
                    let touched: Vec<&simple::AccountActivity> = activities.iter().collect();
                    svm::push_transaction(&mut transaction_rows, transaction, Some(&touched));
                }
                for (slot, given) in &self.blocks {
                    let (block, counts) = svm_block(*slot, given).map_err(block_error)?;
                    svm::push_block(&mut block_rows, &block, counts).map_err(fail)?;
                }
            }
        }
        transactions.merge(transaction_rows.finish());
        blocks.merge(block_rows.finish());
        // Pushed once here, so a row a buffer can't hold fails the run at its
        // start rather than at the query that reaches it.
        let mut events = Table::new(ecosystem.schemas()[0].clone()).builder();
        for row in &self.events {
            row.push(&mut events).map_err(fail)?;
        }
        Ok(Rows {
            highest_block: self.highest_block,
            events: self.events,
            transactions,
            blocks,
            delivery: self.delivery,
            placeholders: self.placeholders,
        })
    }
}

/// RPC values are hex, which reads the same in either case.
fn is_same_rpc_value(one: &Value, other: &Value) -> bool {
    one.to_string().eq_ignore_ascii_case(&other.to_string())
}

/// Whether the fields given for a block read as the same block, however they
/// are spelled: `7n` is `"0x7"`.
fn is_same_block(
    ecosystem: Ecosystem,
    number: u64,
    one: &Map<String, Value>,
    other: &Map<String, Value>,
) -> ValueResult<bool> {
    Ok(match ecosystem {
        Ecosystem::Evm => is_same_rpc_value(
            &Value::Object(evm_block(number, one)?),
            &Value::Object(evm_block(number, other)?),
        ),
        Ecosystem::Fuel => fuel_block(one)? == fuel_block(other)?,
        Ecosystem::Svm => svm_block(number, one)? == svm_block(number, other)?,
    })
}

enum BlockMerge {
    Merged(Map<String, Value>),
    /// The first field that already has another value.
    Conflict {
        key: String,
        held: Value,
        given: Value,
    },
}

/// The held block's fields with an item's added. Reads each one, so a bad value
/// names the item.
fn merge_block(
    ecosystem: Ecosystem,
    number: u64,
    held: &Map<String, Value>,
    fields: &Map<String, Value>,
) -> ValueResult<BlockMerge> {
    let mut merged = held.clone();
    for (key, given) in fields {
        let before = merged.clone();
        let kept = merged.insert(key.clone(), given.clone());
        let is_same = is_same_block(ecosystem, number, &before, &merged)?;
        if let Some(kept) = kept
            && !is_same
        {
            return Ok(BlockMerge::Conflict {
                key: key.clone(),
                held: kept,
                given: given.clone(),
            });
        }
    }
    Ok(BlockMerge::Merged(merged))
}

/// A block as a JSON-RPC node returns it: the fields the items gave, and a
/// default for each other one every block has.
fn evm_block(number: u64, given: &Map<String, Value>) -> ValueResult<Map<String, Value>> {
    let mut block = rpc_object(given, true)?;
    block.insert("number".to_string(), hex_quantity(number));
    for (key, default) in evm_block_defaults(number) {
        block.entry(key).or_insert(default);
    }
    Ok(block)
}

/// A Fuel block's id, `None` for one no item gave, and its time.
fn fuel_block(given: &Map<String, Value>) -> ValueResult<(Option<Vec<u8>>, u64)> {
    let id = given
        .get("id")
        .map(|id| at_key("id", || value::fixed_bytes(id, 32)))
        .transpose()?;
    let time = given
        .get("time")
        .map(|time| at_key("time", || value::unsigned_u64(time)))
        .transpose()?
        .unwrap_or(0);
    Ok((id, time))
}

/// A slot's block. Its transaction counts, which a source tallies from the
/// slot's transactions, are taken as given.
fn svm_block(
    slot: u64,
    given: &Map<String, Value>,
) -> ValueResult<(simple::Block, Option<SvmTransactionCounts>)> {
    let number = |key: &str| {
        given
            .get(key)
            .map(|given| at_key(key, || value::unsigned_u64(given)))
            .transpose()
    };
    let hash = |key: &str| {
        given
            .get(key)
            .map(|given| at_key(key, || base58(value::text(given)?)))
            .transpose()
    };
    for key in given.keys() {
        if ![
            "time",
            "hash",
            "height",
            "parentSlot",
            "parentHash",
            "transactionCount",
            "failedTransactionCount",
        ]
        .contains(&key.as_str())
        {
            return Err(ValueError::new(format!("unknown block field \"{key}\"")));
        }
    }
    let total = number("transactionCount")?;
    let failed = number("failedTransactionCount")?;
    let counts = (total.is_some() || failed.is_some()).then(|| SvmTransactionCounts {
        total: total.unwrap_or(0),
        failed: failed.unwrap_or(0),
    });
    Ok((
        simple::Block {
            slot: Some(slot),
            blockhash: hash("hash")?,
            parent_slot: number("parentSlot")?,
            parent_blockhash: hash("parentHash")?,
            block_time: number("time")?
                .map(|time| i64::try_from(time).map_err(|_| ValueError::new("time is past i64")))
                .transpose()?,
            block_height: number("height")?,
        },
        counts,
    ))
}

/// An address, a hash or a signature a test wrote.
fn base58<T: std::str::FromStr>(text: &str) -> ValueResult<T> {
    text.parse().map_err(|_| {
        ValueError::new(format!(
            "expected base58 text of {} bytes, got {text:?}",
            size_of::<T>()
        ))
    })
}

fn pubkey(given: &Value) -> ValueResult<Pubkey> {
    base58::<simple::Address>(value::text(given)?).map(|address| address.0)
}

fn keyed_field<T: std::str::FromStr>(given: Option<&Value>, key: &str) -> ValueResult<Option<T>> {
    given
        .map(|given| at_key(key, || base58(value::text(given)?)))
        .transpose()
}

fn keyed_list_field<T: std::str::FromStr>(
    given: Option<&Value>,
    key: &str,
) -> ValueResult<Option<Vec<T>>> {
    given
        .map(|given| {
            at_key(key, || {
                value::array(given)?
                    .iter()
                    .enumerate()
                    .map(|(position, item)| at_index(position, || base58(value::text(item)?)))
                    .collect::<ValueResult<Vec<_>>>()
            })
        })
        .transpose()
}

fn svm_transaction(
    slot: u64,
    transaction_index: u32,
    fields: Option<&Map<String, Value>>,
) -> ValueResult<(simple::Transaction, Vec<simple::AccountActivity>)> {
    let field = |key: &str| {
        fields
            .and_then(|fields| fields.get(key))
            .filter(|value| !value.is_null())
    };
    let text = |key: &str| {
        field(key)
            .map(|given| at_key(key, || value::text(given).map(str::to_string)))
            .transpose()
    };
    let number = |key: &str| {
        field(key)
            .map(|given| at_key(key, || value::unsigned_u64(given)))
            .transpose()
    };
    const KNOWN: [&str; 12] = [
        "transactionIndex",
        "signature",
        "allSignatures",
        "feePayer",
        "success",
        "err",
        "fee",
        "computeUnitsConsumed",
        "accountKeys",
        "recentBlockhash",
        "version",
        "accountActivities",
    ];
    if let Some(fields) = fields {
        for key in fields.keys() {
            if !KNOWN.contains(&key.as_str()) {
                return Err(ValueError::new(format!(
                    "unknown transaction field \"{key}\""
                )));
            }
        }
    }
    let transaction = simple::Transaction {
        slot: Some(slot),
        transaction_index: Some(transaction_index),
        transaction_id: keyed_field(field("signature"), "signature")?,
        signatures: keyed_list_field(field("allSignatures"), "allSignatures")?,
        fee_payer: keyed_field(field("feePayer"), "feePayer")?,
        success: field("success")
            .map(|given| at_key("success", || value::boolean(given)))
            .transpose()?,
        err: text("err")?,
        fee: number("fee")?,
        compute_units_consumed: number("computeUnitsConsumed")?,
        account_keys: keyed_list_field(field("accountKeys"), "accountKeys")?,
        recent_blockhash: keyed_field(field("recentBlockhash"), "recentBlockhash")?,
        version: text("version")?,
        ..Default::default()
    };
    let activities = match field("accountActivities") {
        None => Vec::new(),
        Some(given) => at_key("accountActivities", || {
            value::array(given)?
                .iter()
                .enumerate()
                .map(|(position, activity)| {
                    at_index(position, || svm_activity(slot, transaction_index, activity))
                })
                .collect::<ValueResult<Vec<_>>>()
        })?,
    };
    Ok((transaction, activities))
}

fn svm_activity(
    slot: u64,
    transaction_index: u32,
    activity: &Value,
) -> ValueResult<simple::AccountActivity> {
    let activity = value::object(activity)?;
    let within = |object: Option<&Value>, key: &str| -> ValueResult<Option<Value>> {
        match object.filter(|value| !value.is_null()) {
            None => Ok(None),
            Some(object) => Ok(value::object(object)?
                .get(key)
                .filter(|value| !value.is_null())
                .cloned()),
        }
    };
    let lamports = activity.get("lamports");
    let token = activity.get("token");
    let number = |object: Option<&Value>, outer: &str, key: &str| -> ValueResult<Option<u64>> {
        at_key(outer, || {
            within(object, key)?
                .map(|given| at_key(key, || value::unsigned_u64(&given)))
                .transpose()
        })
    };
    let keyed = |object: Option<&Value>, outer: &str, key: &str| {
        at_key(outer, || {
            within(object, key)?
                .map(|given| at_key(key, || base58(value::text(&given)?)))
                .transpose()
        })
    };
    let flag = |key: &str| {
        activity
            .get(key)
            .filter(|value| !value.is_null())
            .map(|given| at_key(key, || value::boolean(given)))
            .transpose()
    };
    let address = activity.get("address").unwrap_or(&Value::Null);
    let owner = keyed(token, "token", "owner")?;
    Ok(simple::AccountActivity {
        slot: Some(slot),
        transaction_index: Some(transaction_index),
        account: Some(at_key("address", || base58(value::text(address)?))?),
        account_index: activity
            .get("transactionAccountIndex")
            .filter(|value| !value.is_null())
            .map(|given| {
                at_key("transactionAccountIndex", || {
                    let index = value::unsigned_u64(given)?;
                    u32::try_from(index)
                        .map_err(|_| ValueError::new(format!("{index} does not fit in 32 bits")))
                })
            })
            .transpose()?,
        is_signer: flag("isSigner")?,
        is_writable: flag("isWritable")?,
        pre_balance: number(lamports, "lamports", "pre")?,
        post_balance: number(lamports, "lamports", "post")?,
        mint: keyed(token, "token", "mint")?,
        pre_owner: owner,
        post_owner: owner,
        token_decimals: number(token, "token", "decimals")?
            .map(|decimals| {
                u8::try_from(decimals)
                    .map_err(|_| ValueError::new(format!("{decimals} does not fit in 8 bits")))
            })
            .transpose()?,
        pre_token_balance: number(token, "token", "preAmount")?,
        post_token_balance: number(token, "token", "postAmount")?,
        ..Default::default()
    })
}

/// Fills what the held transaction lacks from another instruction's view of
/// it. Gives the first field the two disagree on.
fn merge_svm_transaction(
    held: &mut simple::Transaction,
    other: simple::Transaction,
) -> Option<&'static str> {
    macro_rules! fill {
        ($($field:ident: $name:literal),* $(,)?) => {
            $(match (&held.$field, other.$field) {
                (None, given) => held.$field = given,
                (Some(kept), Some(given)) if *kept != given => return Some($name),
                (Some(_), _) => {}
            })*
        };
    }
    fill!(
        transaction_id: "signature",
        signatures: "allSignatures",
        fee_payer: "feePayer",
        success: "success",
        err: "err",
        fee: "fee",
        compute_units_consumed: "computeUnitsConsumed",
        account_keys: "accountKeys",
        recent_blockhash: "recentBlockhash",
        version: "version",
    );
    None
}

/// Reads the chain's items into the rows a node would return for them.
fn read_rows(chain: &SimulateChain, shared: &Shared) -> Result<Rows, String> {
    let items: Value = serde_json::from_str(&chain.items_json)
        .map_err(|error| format!("simulate: the items aren't JSON: {error}"))?;
    let items = value::array(&items)
        .map_err(|error| error.describe(&format!("chains.{}.simulate", chain.chain_id)))?;
    let mut reader = Reader {
        chain,
        shared,
        current_block: chain.first_block,
        highest_block: chain.first_block,
        next_log_index: Some(0),
        events: Vec::new(),
        delivery: BTreeMap::new(),
        evm_transactions: BTreeMap::new(),
        simulated_transactions: HashSet::new(),
        blocks: BTreeMap::new(),
        own_blocks: HashSet::new(),
        svm_transactions: BTreeMap::new(),
        svm_paths: HashMap::new(),
        placeholders: PlaceholderAddresses::default(),
    };
    for (index, item) in items.iter().enumerate() {
        reader.read(index, item)?;
    }
    reader.finish()
}

/// A block a handler that selects block fields runs on gets the defaults an
/// event's block gets. An SVM slot nothing gave a block has none: the chain
/// skipped it.
fn default_block(ecosystem: Ecosystem, number: u64, rows: &mut ChunkBuilder) -> anyhow::Result<()> {
    match ecosystem {
        Ecosystem::Evm => {
            let mut block: Map<String, Value> = evm_block_defaults(number)
                .into_iter()
                .map(|(key, default)| (key.to_string(), default))
                .collect();
            block.insert("number".to_string(), hex_quantity(number));
            push_simulated_block(rows, &block)
        }
        Ecosystem::Fuel => {
            fuel::push_block(rows, number, None, Some(0));
            Ok(())
        }
        Ecosystem::Svm => Ok(()),
    }
}

struct Inner {
    shared: Arc<Shared>,
    rows: Rows,
    height: u64,
    registrations: HashMap<u32, RegistrationName>,
}

/// A chain's `simulate` items as its one source.
pub(crate) struct SimulateSource {
    end_block: u64,
    inner: Arc<Inner>,
    delivery: Arc<SimulateDelivery>,
}

impl SimulateSource {
    /// Reads `chain`'s items, failing with the message the test reads for
    /// one that doesn't fit its chain.
    pub(crate) fn new(chain: &SimulateChain, buffer: &ChainBuffer) -> Result<Self, String> {
        let shared = buffer.shared();
        let mut rows = read_rows(chain, &shared)?;
        buffer.restore_placeholders(std::mem::take(&mut rows.placeholders));
        let delivery = Arc::new(SimulateDelivery {
            pending: Mutex::new(std::mem::take(&mut rows.delivery)),
        });
        let end_block = chain.end_block.unwrap_or(rows.highest_block);
        Ok(SimulateSource {
            end_block,
            inner: Arc::new(Inner {
                shared,
                rows,
                // At least 1, so the chain doesn't read a height of 0 as no
                // blocks yet.
                height: end_block.max(1),
                registrations: chain
                    .registrations
                    .iter()
                    .map(|registration| (registration.index, registration.clone()))
                    .collect(),
            }),
            delivery,
        })
    }

    /// Where the chain's run ends.
    pub(crate) fn end_block(&self) -> u64 {
        self.end_block
    }

    pub(crate) fn delivery(&self) -> Arc<SimulateDelivery> {
        self.delivery.clone()
    }
}

/// `table`'s rows of blocks `[from_block, to_block]`.
fn rows_in(table: &Table, from_block: u64, to_block: u64) -> Table {
    let mut kept = Table::new((**table.schema()).clone());
    kept.merge_table(table);
    if from_block > 0 {
        kept.remove_block_range(0, from_block - 1);
    }
    kept.remove_block_range(to_block.saturating_add(1), LAST_BLOCK);
    kept
}

impl Inner {
    /// The page a backend answers `query` with: the rows a registration it
    /// selects is handed, from an address in `address_set` unless the
    /// registration is a wildcard or its contract is fetched address-free.
    fn page(&self, query: &ItemsQuery, address_set: &AddressSet) -> anyhow::Result<PageData> {
        let from_block = u64::from(query.from_block);
        let to_block = u64::from(query.to_block.unwrap_or_else(|| self.height_u32()));
        let ecosystem = self.shared.ecosystem;
        let mut page = PageData::new(ecosystem);
        let mut rows = page.events.builder();
        let mut registering_blocks = Vec::new();
        for row in &self.rows.events {
            let block = row.block_number();
            if block < from_block || block > to_block {
                continue;
            }
            let selected: Vec<u32> = matched_registrations(&self.shared, row)?
                .into_iter()
                .filter(|index| query.on_event_registration_indexes.contains(index))
                .filter(|index| {
                    let Some(registration) = self.registrations.get(index) else {
                        return false;
                    };
                    registration.is_wildcard
                        || query
                            .client_filtered_contracts
                            .as_ref()
                            .is_some_and(|contracts| contracts.contains(&registration.contract))
                        || address_set.contains_at(
                            row.emitter(),
                            registration.contract.clone(),
                            i64::try_from(block).unwrap_or(i64::MAX),
                        )
                })
                .collect();
            if selected.is_empty() {
                continue;
            }
            let registers = selected
                .iter()
                .any(|index| self.shared.has_contract_register(*index));
            if registers {
                registering_blocks.push(block);
            }
            row.push(&mut rows)?;
        }
        page.add_events(rows.finish());
        page.add_registering_blocks(registering_blocks);
        page.transactions = rows_in(&self.rows.transactions, from_block, to_block);
        let mut blocks = rows_in(&self.rows.blocks, from_block, to_block);
        let mut defaults = blocks.builder();
        let mut block = self.shared.schedule.first_from(from_block);
        while let Some(number) = block.filter(|number| *number <= to_block) {
            let selects_fields = self
                .shared
                .schedule
                .handlers_on(number)
                .any(|handler| handler.block_field_mask.is_some());
            if selects_fields && blocks.find(make_key(number, 0), 0).is_none() {
                default_block(ecosystem, number, &mut defaults)?;
            }
            block = self.shared.schedule.first_from(number + 1);
        }
        blocks.merge(defaults.finish());
        page.blocks = blocks;
        Ok(page)
    }

    fn height_u32(&self) -> u32 {
        u32::try_from(self.height).unwrap_or(u32::MAX)
    }
}

impl HeightSource for Inner {
    fn name(&self) -> &str {
        "SimulateSource"
    }

    fn polling_interval_millis(&self) -> u32 {
        0
    }

    fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
        done(Ok(HeightOutcome {
            result: Ok(self.height),
            request_stats: Vec::new(),
        }));
    }

    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        None
    }
}

impl DataSource for SimulateSource {
    fn name(&self) -> &str {
        "SimulateSource"
    }

    fn source_for(&self) -> SourceFor {
        SourceFor::Sync
    }

    fn powered_by_hyper_sync(&self) -> bool {
        false
    }

    fn can_read_block_hashes(&self) -> bool {
        true
    }

    fn on_reorg(&self) {}

    fn get_items(
        &self,
        query: ItemsQuery,
        address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        let inner = &self.inner;
        let height = inner.height_u32();
        let to_block = query.to_block.unwrap_or(height);
        let answer = inner
            .page(&query, &address_set)
            .map(|page| ItemsAnswer::Fetched {
                page: Page::from_data(page),
                latest_fetched_block_number: to_block,
                known_height: Some(height),
                request_stats: Vec::new(),
            })
            .map_err(|error| format!("{error:#}"));
        Box::pin(future::ready(answer))
    }

    fn get_block_hashes(
        &self,
        _block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        Box::pin(future::ready(Ok(BlockHashesAnswer::Hashes {
            page: Page::from_data(PageData::new(self.inner.shared.ecosystem)),
            request_stats: Vec::new(),
        })))
    }

    fn height_source(&self) -> Arc<dyn HeightSource> {
        self.inner.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_each_chain_items_no_handler_ran_on() {
        assert_eq!(
            (
                undelivered_message(&[(1, vec![]), (10, vec![])]),
                undelivered_message(&[(1, vec![0, 3]), (7565164, vec![]), (10, vec![2])]),
            ),
            (
                None,
                Some(
                    "simulate: 3 items you passed to simulate never reached a handler, so nothing ran for them. Each was filtered out before the handler, usually by a non-wildcard srcAddress that isn't indexed for the contract, a where/block filter that excluded the event, or, for a transaction, no onTransaction filter matching the fields it gives. Unrouted items, by index in each chain's simulate array:\n  - chain 1: 0, 3\n  - chain 10: 2"
                        .to_string()
                )
            )
        );
    }

    #[test]
    fn an_explicit_transaction_index_never_consults_the_auto_increment() {
        let mut fields = Map::new();
        fields.insert("transactionIndex".to_string(), Value::from(7u32));
        // The regression: an explicit index must not depend on there being room
        // left to auto-increment, so a `next_free` that errors is never reached.
        assert_eq!(
            Reader::transaction_index(&fields, || Err(ValueError::new("next_free consulted"))),
            Ok(7)
        );
    }

    #[test]
    fn an_omitted_transaction_index_takes_the_next_free() {
        assert_eq!(Reader::transaction_index(&Map::new(), || Ok(4)), Ok(4));
    }
}
