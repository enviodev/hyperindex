//! Executable proofs (and counterexamples) of the invariants decoding,
//! matching, the EVM selection and delivery rely on without a type to enforce
//! them. Ids (`DD1`, `DD2`, ...) name the invariants in the audit report.
//!
//! A counterexample stays as an ignored test naming what it breaks.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use alloy_primitives::U256;
use hypersync_client::format::{Address, Hex, TransactionStatus};
use hypersync_client::simple_types::Transaction;
use proptest::prelude::*;
use serde_json::{Value, json};

use super::Dispatch;
use super::decode::evm::EvmDecoder;
use super::decoded::{DecodedEvent, DecodedEvents};
use super::deliver::{
    Column, Columns, ITEM_COLUMNS, discard, hex_quantity, hold, lay_out, svm_field_bits,
};
use super::matching::transactions::{
    OnTransactionRegistrationInput, TransactionMatcher, TransactionView, bit,
};
use super::matching::{ContractRegisters, EvmMatcher};
use super::selection::evm::{
    BuiltLogSelection, Emitters, SelectionBuilder, fold_listed_selections,
};
use super::tables::evm::LogView;
use super::walk::{Built, Item, ItemLinks};
use crate::address_store::AddressSet;
use crate::address_store::client_filtered_contracts::ClientFilteredContracts;
use crate::address_store::test_support::{evm_store, set_of};
use crate::ecosystems::evm::fields::EvmTxField;
use crate::ecosystems::evm::log_encoder::encode_log;
use crate::ecosystems::evm::registration::{
    EvmParams, OnEventRegistrationInput, ParamCell, ParamMeta, ParamSchema,
};
use crate::ecosystems::evm::topic_filter::TopicFilterInput;
use crate::ecosystems::simulated_value::PlaceholderAddresses;
use crate::js_value::JsTape;
use crate::registration_start_block::has_started;
use crate::storage::columnar::ColumnKind;

fn hex(bytes: &[u8]) -> String {
    format!("0x{}", faster_hex::hex_string(bytes))
}

// ── DD1: DecodedEvents ─────────────────────────────────────────────────────

type EventKey = (u64, bool, u64, Vec<i64>, u32);

#[derive(Clone, Debug)]
enum DecodedOp {
    Insert(EventKey, u32),
    Remove(u64, u64),
}

fn decoded_op() -> impl Strategy<Value = DecodedOp> {
    let key = (
        0u64..5,
        any::<bool>(),
        0u64..3,
        proptest::collection::vec(-1i64..2, 0..2),
        0u32..3,
    );
    prop_oneof![
        3 => (key, any::<u32>()).prop_map(|(key, tag)| DecodedOp::Insert(key, tag)),
        1 => (0u64..6, 0u64..6).prop_map(|(from, to)| DecodedOp::Remove(from, to)),
    ]
}

fn decoded_event(
    (block_number, is_block, log_index, order_path, registration): EventKey,
    tag: u32,
) -> DecodedEvent {
    DecodedEvent {
        block_number,
        is_block,
        log_index,
        order_path,
        registration,
        tape: JsTape::new(),
        transaction_index: Some(tag),
        block_from_store: false,
    }
}

fn described(events: &[DecodedEvent]) -> Vec<(EventKey, Option<u32>)> {
    events
        .iter()
        .map(|event| {
            (
                (
                    event.block_number,
                    event.is_block,
                    event.log_index,
                    event.order_path.clone(),
                    event.registration,
                ),
                event.transaction_index,
            )
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// DD1: decoded events behave as a key-ordered map whose first insert
    /// wins: `insert`/`merge` report what was new, `copy_range` and
    /// `count_range` read exactly the blocks asked for in key order,
    /// `registering_blocks` is sorted and duplicate-free (its `dedup` relies on
    /// the key order), and `remove_block_range` reports what it removed.
    #[test]
    fn decoded_events_are_a_first_insert_wins_ordered_map(
        ops in proptest::collection::vec(decoded_op(), 0..30),
        from in 0u64..6,
        to in 0u64..6,
    ) {
        let mut events = DecodedEvents::default();
        let mut model: BTreeMap<EventKey, u32> = BTreeMap::new();
        let mut reports = Vec::new();
        let mut expected_reports = Vec::new();
        for op in ops {
            match op {
                DecodedOp::Insert(key, tag) => {
                    let mut single = DecodedEvents::default();
                    single.insert(decoded_event(key.clone(), tag));
                    reports.push(events.merge(&single));
                    let new = !model.contains_key(&key);
                    model.entry(key).or_insert(tag);
                    expected_reports.push(usize::from(new));
                }
                DecodedOp::Remove(from, to) => {
                    reports.push(events.remove_block_range(from, to));
                    let before = model.len();
                    model.retain(|key, _| key.0 < from || key.0 > to);
                    expected_reports.push(before - model.len());
                }
            }
        }
        let in_range: Vec<(EventKey, Option<u32>)> = model
            .iter()
            .filter(|(key, _)| (from..=to).contains(&key.0))
            .map(|(key, tag)| (key.clone(), Some(*tag)))
            .collect();
        let mut registering: Vec<u64> = model
            .keys()
            .filter(|key| !key.1 && key.4 % 2 == 0)
            .map(|key| key.0)
            .collect();
        registering.dedup();
        prop_assert_eq!(
            (
                reports,
                described(&events.copy_range(from, to)),
                events.count_range(from, to),
                events.registering_blocks(|registration| registration % 2 == 0),
                events.first_block(),
                events.len(),
            ),
            (
                expected_reports,
                in_range.clone(),
                in_range.len(),
                registering,
                model.keys().next().map(|key| key.0),
                model.len(),
            )
        );
    }
}

// ── DD2: hex_quantity ──────────────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// DD2: `hex_quantity` spells a big-endian quantity of up to 32 bytes as
    /// JSON-RPC does: `0x`, lowercase, no leading zeros, zero as `0x0`.
    #[test]
    fn hex_quantity_is_the_rpc_quantity(
        bytes in proptest::collection::vec(prop_oneof![Just(0u8), any::<u8>()], 0..=32),
    ) {
        prop_assert_eq!(hex_quantity(&bytes), format!("{:#x}", U256::from_be_slice(&bytes)));
    }
}

// ── DD3: Columns::into_arena ───────────────────────────────────────────────

#[derive(Clone, Debug)]
enum ColumnSpecModel {
    I64(Vec<Option<i64>>),
    F64(Vec<Option<f64>>),
    Bool(Vec<Option<bool>>),
    Big(Vec<Option<[u8; 32]>>),
    Str(Vec<Option<String>>),
    StrVec(Vec<Option<Vec<String>>>),
    Nested(Vec<Option<Vec<String>>>),
}

fn cells_of<T: std::fmt::Debug + Clone + 'static>(
    strategy: BoxedStrategy<T>,
    len: usize,
) -> impl Strategy<Value = Vec<Option<T>>> {
    proptest::collection::vec(proptest::option::of(strategy), len)
}

fn column_model(len: usize) -> impl Strategy<Value = ColumnSpecModel> {
    prop_oneof![
        cells_of((-(1i64 << 53)..(1i64 << 53)).boxed(), len).prop_map(ColumnSpecModel::I64),
        cells_of(
            any::<f64>().prop_filter("NaN", |v| !v.is_nan()).boxed(),
            len
        )
        .prop_map(ColumnSpecModel::F64),
        cells_of(any::<bool>().boxed(), len).prop_map(ColumnSpecModel::Bool),
        cells_of(any::<[u8; 32]>().boxed(), len).prop_map(ColumnSpecModel::Big),
        cells_of("[a-zé]{0,4}".boxed(), len).prop_map(ColumnSpecModel::Str),
        cells_of(proptest::collection::vec("[a-z]{0,3}", 0..3).boxed(), len)
            .prop_map(ColumnSpecModel::StrVec),
        cells_of(proptest::collection::vec("[a-z]{0,3}", 0..3).boxed(), len)
            .prop_map(ColumnSpecModel::Nested),
    ]
}

fn columns_case() -> impl Strategy<Value = (usize, Vec<ColumnSpecModel>)> {
    (0usize..5).prop_flat_map(|len| {
        (
            Just(len),
            proptest::collection::vec(column_model(len), 0..6),
        )
    })
}

/// What a row of a column reads back as, the way JavaScript reads it.
#[derive(Debug, PartialEq)]
enum CellRead {
    Null,
    Float(u64),
    Text(String),
    List(Vec<String>),
}

const COLUMN_NAMES: [&str; 6] = ["c0", "c1", "c2", "c3", "c4", "c5"];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// DD3: `into_arena` lays every flat column out with one row per cell,
    /// nulls where the cell is `None`, each list row's own elements, in column
    /// order; the nested columns travel beside it and are left out of the
    /// shape.
    #[test]
    fn into_arena_lays_each_cell_in_its_own_row((len, models) in columns_case()) {
        let mut columns = Vec::new();
        let mut expected_names = Vec::new();
        let mut expected = Vec::new();
        let mut expected_nested = None;
        for (name, model) in COLUMN_NAMES.iter().zip(&models) {
            let float = |cell: Option<f64>| cell.map_or(CellRead::Null, |v| CellRead::Float(v.to_bits()));
            let (column, reads) = match model.clone() {
                ColumnSpecModel::I64(cells) => (Column::I64(cells.clone()), cells.iter().map(|c| float(c.map(|v| v as f64))).collect()),
                ColumnSpecModel::F64(cells) => (Column::F64(cells.clone()), cells.iter().map(|c| float(*c)).collect()),
                ColumnSpecModel::Bool(cells) => (Column::Bool(cells.clone()), cells.iter().map(|c| float(c.map(|v| if v { 1.0 } else { 0.0 }))).collect()),
                ColumnSpecModel::Big(cells) => (
                    Column::Big(cells.iter().map(|c| c.map(|b| U256::from_be_bytes(b))).collect()),
                    cells.iter().map(|c| c.map_or(CellRead::Null, |b| CellRead::Text(U256::from_be_bytes(b).to_string()))).collect(),
                ),
                ColumnSpecModel::Str(cells) => (Column::Str(cells.clone()), cells.iter().map(|c| c.clone().map_or(CellRead::Null, CellRead::Text)).collect()),
                ColumnSpecModel::StrVec(cells) => (Column::StrVec(cells.clone()), cells.iter().map(|c| c.clone().map_or(CellRead::Null, CellRead::List)).collect()),
                ColumnSpecModel::Nested(cells) => {
                    expected_nested = Some(cells.iter().map(|c| c.as_ref().map(Vec::len)).collect::<Vec<_>>());
                    let lists = cells.iter().map(|c| c.as_ref().map(|names| names.iter().map(|_| crate::ecosystems::evm::format::AccessList::default()).collect())).collect();
                    columns.push((*name, Column::AccessList(lists)));
                    continue;
                }
            };
            columns.push((*name, column));
            expected_names.push((*name).to_string());
            expected.push(reads);
        }
        let (arena, rows) = Columns { len, columns }.into_arena().unwrap();
        let read: Vec<Vec<CellRead>> = arena
            .columns()
            .iter()
            .map(|column| {
                (0..len)
                    .map(|row| {
                        if column.is_null(row) {
                            return CellRead::Null;
                        }
                        if let Ok((elements, ends)) = column.list() {
                            let start = if row == 0 { 0 } else { ends[row - 1] as usize };
                            return CellRead::List(
                                (start..ends[row] as usize)
                                    .map(|element| elements.str_at(element).unwrap().to_string())
                                    .collect(),
                            );
                        }
                        match column.kind() {
                            ColumnKind::Text | ColumnKind::Bytes | ColumnKind::List => {
                                CellRead::Text(column.str_at(row).unwrap().to_string())
                            }
                            ColumnKind::F64 | ColumnKind::U64 | ColumnKind::I64 => {
                                CellRead::Float(column.u64_at(row))
                            }
                        }
                    })
                    .collect()
            })
            .collect();
        prop_assert_eq!(
            (
                rows.shape.names,
                rows.shape.rows as usize,
                arena.rows(),
                read,
                rows.access_list.map(|lists| lists.iter().map(|c| c.as_ref().map(Vec::len)).collect::<Vec<_>>()),
            ),
            (expected_names, len, len, expected, expected_nested)
        );
    }
}

// ── DD4: SVM field bits ────────────────────────────────────────────────────

const SVM_EVENT_ITEM: &str = include_str!("../../../envio/src/ecosystems/SvmEventItem.res");

/// The `("name", bit)` pairs a ReScript dict literal lists.
fn rescript_bits(source: &str, binding: &str) -> Vec<(String, u32)> {
    let start = source.find(binding).expect("binding present");
    let body = &source[start..];
    let body = &body[..body.find("->Dict.fromArray").expect("dict literal")];
    body.split("(\"")
        .skip(1)
        .map(|entry| {
            let (name, rest) = entry.split_once("\", ").expect("pair");
            let bit: String = rest.chars().take_while(char::is_ascii_digit).collect();
            (name.to_string(), bit.parse().expect("bit"))
        })
        .collect()
}

/// DD4: `svm_field_bits` sets, for every subset of the instruction and log
/// field names, exactly the bits `SvmEventItem.res` reads them at, and
/// nothing for a name it doesn't know. Exhaustive over all 2^8 subsets.
#[test]
fn svm_field_bits_agree_with_svm_event_item() {
    let instruction = rescript_bits(SVM_EVENT_ITEM, "let instructionFieldBits");
    let log = rescript_bits(SVM_EVENT_ITEM, "let logFieldBits");
    let names: Vec<(bool, &String, u32)> = instruction
        .iter()
        .map(|(name, bit)| (true, name, *bit))
        .chain(log.iter().map(|(name, bit)| (false, name, *bit)))
        .collect();
    let mut wrong = Vec::new();
    for subset in 0u32..(1 << names.len()) {
        let chosen = names
            .iter()
            .enumerate()
            .filter(|(i, _)| subset >> i & 1 == 1);
        let mut instruction_fields = vec!["unknownField".to_string()];
        let mut log_fields = vec!["programId".to_string()];
        let mut expected = 0u32;
        for (_, (is_instruction, name, bit)) in chosen {
            expected |= 1 << bit;
            if *is_instruction {
                instruction_fields.push((*name).clone());
            } else {
                log_fields.push((*name).clone());
            }
        }
        let bits = svm_field_bits(&instruction_fields, &log_fields);
        if bits != expected {
            wrong.push((subset, bits, expected));
        }
    }
    assert_eq!((names.len(), wrong), (8, Vec::new()));
}

// ── DD5-DD6: result handles ────────────────────────────────────────────────

/// DD5: a handle released twice finds nothing once its slot holds another
/// result: the stale release leaves the live result's slot taken, so no later
/// hold is given it.
#[test]
fn a_stale_release_never_frees_a_newer_result() {
    const SLOT_MASK: u32 = (1 << 16) - 1;
    let mut wrong = Vec::new();
    for _ in 0..200 {
        let first = hold(Vec::new()).unwrap();
        discard(first);
        let live = hold(Vec::new()).unwrap();
        discard(first);
        let next = hold(Vec::new()).unwrap();
        if next & SLOT_MASK == live & SLOT_MASK || next == live {
            wrong.push((first, live, next));
        }
        discard(live);
        discard(next);
    }
    assert_eq!(wrong, Vec::new());
}

/// DD6 (counterexample): a slot's generation counts 1..=65535 and wraps, so
/// after 65535 reuses of one slot `hold` hands out a handle it handed out
/// before, and a release of the old one would free the new result.
#[test]
#[ignore = "counterexample: the slot generation wraps after 65535 reuses, so a handle repeats"]
fn a_handle_is_never_handed_out_twice() {
    let first = hold(Vec::new()).unwrap();
    discard(first);
    let mut repeated_after = None;
    for reuse in 1..300_000u32 {
        let handle = hold(Vec::new()).unwrap();
        discard(handle);
        if handle == first {
            repeated_after = Some(reuse);
            break;
        }
    }
    assert_eq!(repeated_after, None);
}

// ── DD7: lay_out ───────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
enum ItemSpec {
    EvmLog(u32, bool, u64),
    Fuel(u64),
    Svm(Vec<i64>, Vec<String>, bool, bool),
    Block(bool),
    Transaction(u32),
    Decoded(bool, Option<u32>),
}

fn item_spec() -> impl Strategy<Value = ItemSpec> {
    prop_oneof![
        (0u32..3, any::<bool>(), any::<u64>()).prop_map(|(r, b, v)| ItemSpec::EvmLog(r, b, v)),
        any::<u64>().prop_map(ItemSpec::Fuel),
        (
            proptest::collection::vec(0i64..9, 0..3),
            proptest::collection::vec("[a-z]{0,3}", 0..3),
            any::<bool>(),
            any::<bool>(),
        )
            .prop_map(|(path, accounts, args, logs)| ItemSpec::Svm(path, accounts, args, logs)),
        any::<bool>().prop_map(ItemSpec::Block),
        (0u32..9).prop_map(ItemSpec::Transaction),
        (any::<bool>(), proptest::option::of(0u32..9)).prop_map(|(b, t)| ItemSpec::Decoded(b, t)),
    ]
}

fn one_number_tape(value: f64) -> JsTape {
    let mut tape = JsTape::new();
    tape.num(value);
    tape
}

fn item_of(spec: &ItemSpec, schemas: &[Arc<ParamSchema>]) -> Item {
    match spec.clone() {
        ItemSpec::EvmLog(registration, flag, value) => Item::EvmLog {
            block_number: 1,
            log_index: 2,
            transaction_index: 3,
            registration,
            src_address: "0xaa".into(),
            params: EvmParams {
                cells: vec![
                    ParamCell::Text("0xbb".into()),
                    ParamCell::Text(value.to_string().into()),
                    ParamCell::Bool(flag),
                    ParamCell::Tape(one_number_tape(1.0)),
                ],
                schema: schemas[registration as usize].clone(),
            },
        },
        ItemSpec::Fuel(receipt_index) => Item::Fuel {
            block_number: 1,
            receipt_index,
            registration: 0,
            tx_id: "tx".into(),
            src_address: "src".into(),
            params: one_number_tape(2.0),
        },
        ItemSpec::Svm(path, accounts, args, logs) => Item::Svm {
            slot: 1,
            transaction_index: 0,
            path,
            registration: 0,
            program_id: "p".into(),
            accounts,
            data: vec![1, 2],
            is_inner: false,
            args: args.then(|| one_number_tape(3.0)),
            logs: logs.then(|| one_number_tape(4.0)),
        },
        ItemSpec::Block(skipped) => Item::Block {
            block_number: 1,
            registration: 0,
            skipped,
        },
        ItemSpec::Transaction(transaction_index) => Item::Transaction {
            block_number: 1,
            transaction_index,
            registration: 0,
        },
        ItemSpec::Decoded(is_block, transaction_index) => Item::Decoded {
            block_number: 1,
            log_index: 0,
            registration: 0,
            tape: one_number_tape(5.0),
            transaction_index,
            block_from_store: false,
            is_block,
            order_path: Vec::new(),
        },
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// DD7: `lay_out` gives every arena it seals the row count its items
    /// call for (the items and links one row per item, each registration's
    /// params one per log of it, fuel and svm one per such item), and one tape
    /// per tape-carrying cell, for any mix of items.
    #[test]
    fn lay_out_sizes_every_arena_by_its_items(specs in proptest::collection::vec(item_spec(), 0..12)) {
        let schemas: Vec<Arc<ParamSchema>> = (0..3)
            .map(|_| {
                Arc::new(ParamSchema::new(
                    [("a", "address"), ("b", "uint256"), ("c", "bool"), ("d", "uint8[]")]
                        .iter()
                        .map(|(name, abi_type)| ParamMeta {
                            name: (*name).into(),
                            abi_type: (*abi_type).into(),
                            indexed: false,
                            components: None,
                        })
                        .collect(),
                    false,
                ))
            })
            .collect();
        let items: Vec<Item> = specs.iter().map(|spec| item_of(spec, &schemas)).collect();
        let links = (0..items.len()).map(|_| ItemLinks::default()).collect();
        let mut logs_per_registration: BTreeMap<i64, u32> = BTreeMap::new();
        let (mut fuel, mut svm, mut tapes) = (0u32, 0u32, 0usize);
        for spec in &specs {
            match spec {
                ItemSpec::EvmLog(registration, ..) => {
                    *logs_per_registration.entry(i64::from(*registration)).or_default() += 1;
                    tapes += 1;
                }
                ItemSpec::Fuel(_) => {
                    fuel += 1;
                    tapes += 1;
                }
                ItemSpec::Svm(_, _, args, logs) => {
                    svm += 1;
                    tapes += usize::from(*args) + usize::from(*logs);
                }
                ItemSpec::Decoded(..) => tapes += 1,
                ItemSpec::Block(_) | ItemSpec::Transaction(_) => {}
            }
        }
        let built = lay_out(
            Built { items, links, transactions: None, blocks: None, last_block: None },
            &Dispatch::default(),
        )
        .unwrap();
        discard(built.handle);
        prop_assert_eq!(
            (
                built.items.names,
                built.items.rows,
                built.params.iter().map(|group| (group.group, group.shape.rows)).collect::<Vec<_>>(),
                built.fuel.rows,
                built.svm.rows,
                built.links.rows,
                built.tapes.len(),
            ),
            (
                ITEM_COLUMNS.iter().map(|(name, _)| (*name).to_string()).collect::<Vec<_>>(),
                specs.len() as u32,
                logs_per_registration.into_iter().collect::<Vec<_>>(),
                fuel,
                svm,
                specs.len() as u32,
                tapes,
            )
        );
    }
}

// ── M1, S1: EVM matching and the EVM selection ─────────────────────────────

const ADDRESS_POOL: u8 = 5;
/// Topics: the padded pool addresses 0..4, two signatures, and a word whose
/// low 20 bytes are address 0 but whose high bytes aren't zero.
const TOPIC_POOL: u8 = 8;
const CONTRACTS: [&str; 2] = ["C0", "C1"];

fn address(n: u8) -> [u8; 20] {
    let mut bytes = [0u8; 20];
    bytes[19] = 0xa0 + n;
    bytes
}

fn topic(n: u8) -> [u8; 32] {
    let mut word = [0u8; 32];
    match n {
        0..ADDRESS_POOL => word[12..].copy_from_slice(&address(n)),
        7 => {
            word[..12].fill(0xff);
            word[12..].copy_from_slice(&address(0));
        }
        _ => word.fill(0x50 + n),
    }
    word
}

#[derive(Clone, Debug)]
enum Position {
    Any,
    Values(BTreeSet<u8>),
    ContractAddresses,
}

#[derive(Clone, Debug)]
struct RegistrationSpec {
    contract: usize,
    sighash: Option<u8>,
    topic_count: usize,
    is_wildcard: bool,
    start_block: Option<i64>,
    alternatives: Vec<[Position; 4]>,
}

fn position() -> impl Strategy<Value = Position> {
    prop_oneof![
        Just(Position::Any),
        proptest::collection::btree_set(0..TOPIC_POOL, 1..3).prop_map(Position::Values),
        Just(Position::ContractAddresses),
    ]
}

fn registration_spec() -> impl Strategy<Value = RegistrationSpec> {
    (
        0..CONTRACTS.len(),
        proptest::option::of(5u8..7),
        1usize..=4,
        any::<bool>(),
        proptest::option::of(0i64..3),
        proptest::collection::vec([position(), position(), position(), position()], 0..3),
        any::<bool>(),
    )
        .prop_map(
            |(contract, sighash, topic_count, is_wildcard, start_block, mut alternatives, pin)| {
                for alternative in &mut alternatives {
                    match sighash {
                        // A signed event's filter pins topic0 to its signature, as config.yaml
                        // builds it, unless the case leaves it as generated.
                        Some(sighash) if pin => {
                            alternative[0] = Position::Values(BTreeSet::from([sighash]));
                        }
                        Some(_) => {}
                        // An anonymous event must pin topic0 to values in every alternative.
                        None => {
                            if !matches!(alternative[0], Position::Values(_)) {
                                alternative[0] = Position::Values(BTreeSet::from([5]));
                            }
                        }
                    }
                }
                RegistrationSpec {
                    contract,
                    sighash,
                    topic_count,
                    is_wildcard,
                    start_block,
                    alternatives,
                }
            },
        )
}

fn registration_input(index: usize, spec: &RegistrationSpec) -> OnEventRegistrationInput {
    let each = |position: &Position| match position {
        Position::Any => Some(Vec::new()),
        Position::Values(values) => Some(values.iter().map(|&v| hex(&topic(v))).collect()),
        Position::ContractAddresses => None,
    };
    let filters_by_addresses = spec
        .alternatives
        .iter()
        .flatten()
        .any(|p| matches!(p, Position::ContractAddresses));
    OnEventRegistrationInput {
        index: index as i64,
        sighash: spec.sighash.map(|s| hex(&topic(s))),
        topic_count: spec.topic_count as i32,
        event_name: "E".into(),
        contract_name: CONTRACTS[spec.contract].into(),
        is_wildcard: spec.is_wildcard,
        depends_on_addresses: !spec.is_wildcard || filters_by_addresses,
        start_block: spec.start_block,
        params: Vec::new(),
        topic_filters: spec
            .alternatives
            .iter()
            .map(|a| TopicFilterInput {
                topic0: each(&a[0]),
                topic1: each(&a[1]),
                topic2: each(&a[2]),
                topic3: each(&a[3]),
            })
            .collect(),
        block_fields: Vec::new(),
        transaction_fields: Vec::new(),
    }
}

#[derive(Clone, Debug)]
struct LogSpec {
    address: u8,
    topics: Vec<u8>,
    block_number: u64,
}

fn log_spec() -> impl Strategy<Value = LogSpec> {
    (
        0..ADDRESS_POOL,
        proptest::collection::vec(0..TOPIC_POOL, 1..=4),
        0u64..4,
    )
        .prop_map(|(address, topics, block_number)| LogSpec {
            address,
            topics,
            block_number,
        })
}

/// What a registration means, from config.yaml's point of view: the log has
/// its event's topic count, the registration has started, some alternative
/// holds at every position, and the emitter is one of the contract's (unless
/// wildcard).
fn reference_accepts(spec: &RegistrationSpec, owner: &[Option<usize>], log: &LogSpec) -> bool {
    let owned_by_contract = |n: u8| n < ADDRESS_POOL && owner[n as usize] == Some(spec.contract);
    log.topics.len() == spec.topic_count
        && has_started(spec.start_block, log.block_number as i64)
        && spec.alternatives.iter().any(|alternative| {
            alternative
                .iter()
                .enumerate()
                .all(|(i, position)| match position {
                    Position::Any => true,
                    Position::Values(values) => {
                        log.topics.get(i).is_some_and(|t| values.contains(t))
                    }
                    Position::ContractAddresses => {
                        log.topics.get(i).is_some_and(|&t| owned_by_contract(t))
                    }
                })
        })
        && (spec.is_wildcard || owner[log.address as usize] == Some(spec.contract))
}

/// How a source applies a selection: an empty emitter list or topic position
/// matches anything.
fn selection_fetches(selection: &BuiltLogSelection, log: &LogSpec) -> bool {
    let emitter = hex(&address(log.address));
    let addresses = selection.addresses();
    (addresses.is_empty() || addresses.iter().any(|a| a.eq_ignore_ascii_case(&emitter)))
        && selection.topics.iter().enumerate().all(|(i, values)| {
            values.is_empty()
                || log.topics.get(i).is_some_and(|&t| {
                    let word = hex(&topic(t));
                    values.iter().any(|v| v.eq_ignore_ascii_case(&word))
                })
        })
}

#[derive(Clone, Debug)]
struct MatchCase {
    registrations: Vec<RegistrationSpec>,
    owner: Vec<Option<usize>>,
    client_filtered: Vec<bool>,
    chunk: i64,
    fold_cap: usize,
    logs: Vec<LogSpec>,
}

fn match_case() -> impl Strategy<Value = MatchCase> {
    (
        proptest::collection::vec(registration_spec(), 1..5),
        proptest::collection::vec(
            proptest::option::of(0..CONTRACTS.len()),
            ADDRESS_POOL as usize - 1,
        ),
        proptest::collection::vec(any::<bool>(), CONTRACTS.len()),
        1i64..4,
        1usize..4,
        proptest::collection::vec(log_spec(), 1..8),
    )
        .prop_map(
            |(registrations, mut owner, client_filtered, chunk, fold_cap, logs)| {
                // The last pool address is never registered.
                owner.push(None);
                MatchCase {
                    registrations,
                    owner,
                    client_filtered,
                    chunk,
                    fold_cap,
                    logs,
                }
            },
        )
}

fn store_of(owner: &[Option<usize>]) -> crate::address_store::AddressStore {
    let addresses: Vec<Vec<String>> = (0..CONTRACTS.len())
        .map(|contract| {
            (0..ADDRESS_POOL)
                .filter(|&n| owner[n as usize] == Some(contract))
                .map(|n| hex(&address(n)))
                .collect()
        })
        .collect();
    let refs: Vec<Vec<&str>> = addresses
        .iter()
        .map(|list| list.iter().map(String::as_str).collect())
        .collect();
    let entries: Vec<(&str, &[&str])> = CONTRACTS
        .iter()
        .zip(&refs)
        .map(|(name, list)| (*name, list.as_slice()))
        .collect();
    evm_store(&entries)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1500))]

    /// M1: `for_each_match` yields, once each and in index order, exactly the
    /// registrations whose meaning accepts the log: the topic0 index never
    /// hides a candidate, and the matcher's own topic-filter parser agrees
    /// with config.yaml's meaning.
    /// S1: every such log is fetched by a selection some partition builds,
    /// for the registration alone and for all of them together, however the
    /// set is split into partitions, with or without client-filtered
    /// contracts, before and after folding; and a fold never carries more
    /// than its cap of addresses.
    #[test]
    fn evm_selection_fetches_every_log_matching_accepts(case in match_case()) {
        let store = store_of(&case.owner);
        let inputs: Vec<OnEventRegistrationInput> = case
            .registrations
            .iter()
            .enumerate()
            .map(|(i, spec)| registration_input(i, spec))
            .collect();
        let matcher = EvmMatcher::new(&inputs, ContractRegisters::default(), &store).unwrap();
        let builder = SelectionBuilder::from_registrations(&inputs).unwrap();
        let client_filtered = ClientFilteredContracts::from_vec(
            CONTRACTS
                .iter()
                .zip(&case.client_filtered)
                .filter(|(_, on)| **on)
                .map(|(name, _)| (*name).to_string())
                .collect(),
        );
        let full = set_of(&store, &CONTRACTS);
        let registered = case.owner.iter().flatten().count() as i64;
        let mut partitions: Vec<AddressSet> = (0..registered)
            .step_by(case.chunk as usize)
            .map(|offset| full.slice(offset, Some(case.chunk)))
            .collect();
        partitions.push(store.empty_set());
        let fetched_by = |indexes: &[i64], log: &LogSpec| -> bool {
            partitions.iter().any(|partition| {
                let built = builder.build(indexes, partition, &client_filtered).unwrap();
                let folded = fold_listed_selections(built.log_selections.clone(), case.fold_cap);
                built.log_selections.iter().any(|s| selection_fetches(s, log))
                    && folded.iter().any(|s| selection_fetches(s, log))
            })
        };
        let all: Vec<i64> = (0..inputs.len() as i64).collect();
        let mut wrong = Vec::new();
        for log in &case.logs {
            let address = address(log.address);
            let words: Vec<[u8; 32]> = log.topics.iter().map(|&t| topic(t)).collect();
            let view = LogView {
                block_number: log.block_number,
                address: &address,
                topics: std::array::from_fn(|i| words.get(i).map(<[u8; 32]>::as_slice)),
            };
            let mut matched = Vec::new();
            matcher.for_each_match(&view, &matcher.read_store(), |registration| {
                matched.push(registration.index);
            });
            let expected: Vec<u32> = case
                .registrations
                .iter()
                .enumerate()
                .filter(|(_, spec)| reference_accepts(spec, &case.owner, log))
                .map(|(i, _)| i as u32)
                .collect();
            if matched != expected {
                wrong.push(format!("matched {matched:?} for {log:?}, expected {expected:?}"));
            }
            for &index in &expected {
                // S2 below: such a registration is fetched by nothing while its contract
                // has no address.
                let spec = &case.registrations[index as usize];
                let contract_has_addresses = case.owner.contains(&Some(spec.contract));
                if registration_input(0, spec).depends_on_addresses
                    && spec.is_wildcard
                    && !contract_has_addresses
                {
                    continue;
                }
                if !fetched_by(&[i64::from(index)], log) || !fetched_by(&all, log) {
                    wrong.push(format!("registration {index} accepts {log:?} but no selection fetches it"));
                }
            }
        }
        for partition in &partitions {
            let built = builder.build(&all, partition, &client_filtered).unwrap();
            for selection in fold_listed_selections(built.log_selections, case.fold_cap) {
                if let Emitters::Folded { addresses, parts } = &selection.emitters
                    && (addresses.len() > case.fold_cap || parts.len() < 2)
                {
                    wrong.push(format!("fold of {} parts carries {} addresses", parts.len(), addresses.len()));
                }
            }
        }
        prop_assert_eq!(wrong, Vec::<String>::new());
    }
}

/// M2: `ContractRegisters::has` is membership in the indexes it was built
/// from, exhaustively over every subset of 0..6 and probes 0..8.
#[test]
fn contract_registers_are_the_indexes_given() {
    let mut wrong = Vec::new();
    for subset in 0u32..(1 << 6) {
        let indexes: Vec<i64> = (0..6).filter(|i| subset >> i & 1 == 1).collect();
        let registers = ContractRegisters::from_indexes(&indexes).unwrap();
        for probe in 0u32..8 {
            if registers.has(probe) != indexes.contains(&i64::from(probe)) {
                wrong.push((subset, probe));
            }
        }
    }
    assert_eq!(
        (wrong, ContractRegisters::from_indexes(&[-1]).is_err()),
        (Vec::new(), true)
    );
}

// ── X1-X2: a matched log decodes ───────────────────────────────────────────

const FLAT_TYPES: [&str; 6] = ["address", "uint256", "int8", "bool", "bytes32", "string"];

fn flat_value(ty: usize, seed: u64) -> (Value, ParamCell) {
    match FLAT_TYPES[ty] {
        "address" => {
            let mut bytes = [0u8; 20];
            bytes[12..].copy_from_slice(&seed.to_be_bytes());
            let text = hex(&bytes);
            (json!(text), ParamCell::Text(text.into()))
        }
        "uint256" => (
            json!(seed.to_string()),
            ParamCell::Text(seed.to_string().into()),
        ),
        "int8" => {
            let value = i64::from(seed as u8 as i8);
            (
                json!(value.to_string()),
                ParamCell::Text(value.to_string().into()),
            )
        }
        "bool" => (json!(seed % 2 == 1), ParamCell::Bool(seed % 2 == 1)),
        "bytes32" => {
            let word = [seed as u8; 32];
            (json!(hex(&word)), ParamCell::Text(hex(&word).into()))
        }
        _ => {
            let text = format!("s{seed}");
            (json!(text), ParamCell::Text(text.into()))
        }
    }
}

/// An event's signature, if not anonymous, and each param's type, whether
/// it is indexed, and the seed of its value.
type EventCase = (Option<[u8; 32]>, Vec<(usize, bool, u64)>);

fn event_case() -> impl Strategy<Value = EventCase> {
    (
        proptest::option::of(any::<[u8; 32]>()),
        proptest::collection::vec((0..FLAT_TYPES.len(), any::<bool>(), any::<u64>()), 0..6),
    )
        .prop_filter("an event has at most 3 indexed params, 4 when anonymous, and an anonymous one at least 1", |(sighash, params)| {
            // An indexed string is a hash of itself, not a value to read back.
            let indexed = params.iter().filter(|(_, indexed, _)| *indexed).count();
            if params.iter().any(|(ty, indexed, _)| *indexed && FLAT_TYPES[*ty] == "string") {
                return false;
            }
            match sighash {
                Some(_) => indexed <= 3,
                None => (1..=4).contains(&indexed),
            }
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// X1: the log `encode_log` writes for an event has exactly the topic
    /// count `indexer/registration.rs` gives the registration (signature
    /// plus indexed params), so `EvmMatcher` accepts it with a filter on
    /// its topic0, and `EvmDecoder`, read through the registration's hex
    /// sighash, decodes it to one cell per param, in declaration order.
    #[test]
    fn a_log_of_the_event_matches_and_decodes_to_its_params((sighash, params) in event_case()) {
        let metas: Vec<ParamMeta> = params
            .iter()
            .enumerate()
            .map(|(i, (ty, indexed, _))| ParamMeta {
                name: format!("p{i}"),
                abi_type: FLAT_TYPES[*ty].into(),
                indexed: *indexed,
                components: None,
            })
            .collect();
        let (values, cells): (serde_json::Map<String, Value>, Vec<ParamCell>) = params
            .iter()
            .enumerate()
            .map(|(i, (ty, _, seed))| {
                let (json, cell) = flat_value(*ty, *seed);
                ((format!("p{i}"), json), cell)
            })
            .unzip();
        let log = encode_log(sighash, &metas, &Value::Object(values), &mut PlaceholderAddresses::default())
            .map_err(|e| TestCaseError::fail(e.describe("params")))?;
        let topic_count = usize::from(sighash.is_some()) + metas.iter().filter(|m| m.indexed).count();
        let input = OnEventRegistrationInput {
            index: 0,
            sighash: sighash.map(|s| hex(&s)),
            topic_count: topic_count as i32,
            event_name: "E".into(),
            contract_name: "C0".into(),
            is_wildcard: true,
            depends_on_addresses: false,
            start_block: None,
            params: metas,
            topic_filters: vec![TopicFilterInput {
                topic0: Some(vec![hex(&log.topics[0])]),
                topic1: Some(vec![]),
                topic2: Some(vec![]),
                topic3: Some(vec![]),
            }],
            block_fields: Vec::new(),
            transaction_fields: Vec::new(),
        };
        let store = evm_store(&[("C0", &[])]);
        let matcher = EvmMatcher::new(std::slice::from_ref(&input), ContractRegisters::default(), &store).unwrap();
        let decoder = EvmDecoder::new(std::slice::from_ref(&input), false).unwrap();
        let emitter = address(0);
        let view = LogView {
            block_number: 0,
            address: &emitter,
            topics: std::array::from_fn(|i| log.topics.get(i).map(<[u8; 32]>::as_slice)),
        };
        let mut matched = Vec::new();
        matcher.for_each_match(&view, &matcher.read_store(), |r| matched.push(r.index));
        let decoded = decoder.decode(0, &view.topics, &log.data).map(|p| p.cells);
        prop_assert_eq!(
            (log.topics.len(), matched, decoded),
            (topic_count, vec![0], Some(cells))
        );
    }
}

/// X2 (counterexample): matching counts a log's topics up to its last
/// present one (`LogView::topic_count`), decoding up to its first missing one
/// (`EvmDecoder::decode`'s `map_while`), so a log with a hole among its topics
/// matches a registration and then doesn't decode under it.
#[test]
#[ignore = "counterexample: a topic hole makes matching count 3 topics and decoding read 1"]
fn matching_and_decoding_count_topics_alike() {
    let metas = vec![
        ParamMeta {
            name: "a".into(),
            abi_type: "uint256".into(),
            indexed: true,
            components: None,
        },
        ParamMeta {
            name: "b".into(),
            abi_type: "uint256".into(),
            indexed: true,
            components: None,
        },
    ];
    let sighash = topic(5);
    let input = OnEventRegistrationInput {
        index: 0,
        sighash: Some(hex(&sighash)),
        topic_count: 3,
        event_name: "E".into(),
        contract_name: "C0".into(),
        is_wildcard: true,
        depends_on_addresses: false,
        start_block: None,
        params: metas,
        topic_filters: vec![TopicFilterInput {
            topic0: Some(vec![hex(&sighash)]),
            topic1: Some(vec![]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }],
        block_fields: Vec::new(),
        transaction_fields: Vec::new(),
    };
    let store = evm_store(&[("C0", &[])]);
    let matcher = EvmMatcher::new(
        std::slice::from_ref(&input),
        ContractRegisters::default(),
        &store,
    )
    .unwrap();
    let decoder = EvmDecoder::new(std::slice::from_ref(&input), false).unwrap();
    let emitter = address(0);
    let word = [0u8; 32];
    let view = LogView {
        block_number: 0,
        address: &emitter,
        topics: [Some(&sighash), None, Some(&word), None],
    };
    let mut matched = Vec::new();
    matcher.for_each_match(&view, &matcher.read_store(), |r| matched.push(r.index));
    let decodes = decoder.decode(0, &view.topics, &[]).is_some();
    // Agreement: every log matching keeps decodes.
    assert_eq!((matched, decodes), (vec![0], true));
}

// ── T1-T2: transaction matching ────────────────────────────────────────────

#[derive(Clone, Debug)]
struct TransactionFilterSpec {
    from: Option<BTreeSet<u8>>,
    to: Option<BTreeSet<u8>>,
    status: Option<i64>,
}

fn transaction_filter_spec() -> impl Strategy<Value = TransactionFilterSpec> {
    let addresses = proptest::option::of(proptest::collection::btree_set(0u8..3, 1..3));
    (addresses.clone(), addresses, proptest::option::of(0i64..2))
        .prop_map(|(from, to, status)| TransactionFilterSpec { from, to, status })
}

#[derive(Clone, Debug)]
struct TransactionSpec {
    from: Option<u8>,
    to: Option<u8>,
    status: Option<bool>,
    fetched: u64,
}

fn transaction_spec() -> impl Strategy<Value = TransactionSpec> {
    let fields = bit(EvmTxField::From) | bit(EvmTxField::To) | bit(EvmTxField::Status);
    (
        proptest::option::of(0u8..4),
        proptest::option::of(0u8..4),
        proptest::option::of(any::<bool>()),
        (0u64..8).prop_map(move |pick| {
            [EvmTxField::From, EvmTxField::To, EvmTxField::Status]
                .iter()
                .enumerate()
                .filter(|(i, _)| pick >> i & 1 == 1)
                .fold(0, |mask, (_, field)| mask | bit(*field))
                & fields
        }),
    )
        .prop_map(|(from, to, status, fetched)| TransactionSpec {
            from,
            to,
            status,
            fetched,
        })
}

fn transaction_of(spec: &TransactionSpec) -> Transaction {
    let address_of = |n: u8| Address::decode_hex(&hex(&address(n))).unwrap();
    Transaction {
        from: spec.from.map(address_of),
        to: spec.to.map(address_of),
        status: spec.status.map(|ok| {
            if ok {
                TransactionStatus::Success
            } else {
                TransactionStatus::Failure
            }
        }),
        ..Default::default()
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// T1: a transaction belongs to a registration iff every field it filters
    /// was fetched, is present, and is one of the listed values (status 1 for
    /// success); `for_each_match` lists those in index order and
    /// `registration(i)` is the registration of index `i`.
    /// T2: fetching `fields_read` is enough: a transaction read with any mask
    /// covering it matches as it does read with every field.
    #[test]
    fn transaction_matching_is_the_filter_semantics(
        filters in proptest::collection::vec(transaction_filter_spec(), 1..4),
        transaction in transaction_spec(),
    ) {
        let addresses = |set: &Option<BTreeSet<u8>>| set.as_ref().map(|set| set.iter().map(|&n| hex(&address(n))).collect());
        let inputs: Vec<OnTransactionRegistrationInput> = filters
            .iter()
            .enumerate()
            .rev()
            .map(|(i, filter)| OnTransactionRegistrationInput {
                index: i as i64,
                from: addresses(&filter.from),
                to: addresses(&filter.to),
                status: filter.status,
                transaction_field_mask: 0.0,
                block_field_mask: 0.0,
            })
            .collect();
        let matcher = TransactionMatcher::new(&inputs).unwrap();
        let fetched = |field: EvmTxField| transaction.fetched & bit(field) != 0;
        let field_matches = |filter: &Option<BTreeSet<u8>>, value: Option<u8>, field: EvmTxField| {
            filter.as_ref().is_none_or(|set| fetched(field) && value.is_some_and(|v| set.contains(&v)))
        };
        let expected: Vec<u32> = filters
            .iter()
            .enumerate()
            .filter(|(_, f)| {
                field_matches(&f.from, transaction.from, EvmTxField::From)
                    && field_matches(&f.to, transaction.to, EvmTxField::To)
                    && f.status.is_none_or(|s| fetched(EvmTxField::Status) && transaction.status.map(i64::from) == Some(s))
            })
            .map(|(i, _)| i as u32)
            .collect();
        let tx = transaction_of(&transaction);
        let view = TransactionView::of_transaction(&tx, transaction.fetched);
        let mut matched = Vec::new();
        matcher.for_each_match(&view, |r| matched.push(r.index));
        let all = TransactionView::of_transaction(&tx, u64::MAX);
        let mut sufficiency = Vec::new();
        for (i, registration) in matcher.registrations().into_iter().enumerate() {
            let covering = TransactionView::of_transaction(&tx, registration.filter.fields_read());
            sufficiency.push((registration.index == i as u32, registration.filter.matches(&covering) == registration.filter.matches(&all)));
        }
        prop_assert_eq!(
            (
                matched,
                matcher.matches_any(&view),
                (0..filters.len() as u32).map(|i| matcher.registration(i).map(|r| r.index)).collect::<Vec<_>>(),
                sufficiency,
            ),
            (
                expected.clone(),
                !expected.is_empty(),
                (0..filters.len() as u32).map(Some).collect(),
                vec![(true, true); filters.len()],
            )
        );
    }
}

/// S2 (counterexample): a wildcard registration whose `where` ORs an
/// alternative naming `chain.<Contract>.addresses` with one that doesn't
/// depends on addresses as a whole, so while its contract has none no
/// partition builds a selection for it, and the logs its address-free
/// alternative means, which matching accepts, are never fetched.
#[test]
#[ignore = "counterexample: a wildcard's address-free alternative is fetched by nothing while its contract has no address"]
fn a_wildcard_alternative_without_addresses_is_fetched_without_them() {
    let spec = RegistrationSpec {
        contract: 0,
        sighash: Some(5),
        topic_count: 2,
        is_wildcard: true,
        start_block: None,
        alternatives: vec![
            [
                Position::Values(BTreeSet::from([5])),
                Position::ContractAddresses,
                Position::Any,
                Position::Any,
            ],
            [
                Position::Values(BTreeSet::from([5])),
                Position::Values(BTreeSet::from([4])),
                Position::Any,
                Position::Any,
            ],
        ],
    };
    let owner = vec![None; ADDRESS_POOL as usize];
    let store = store_of(&owner);
    let inputs = vec![registration_input(0, &spec)];
    let matcher = EvmMatcher::new(&inputs, ContractRegisters::default(), &store).unwrap();
    let builder = SelectionBuilder::from_registrations(&inputs).unwrap();
    let log = LogSpec {
        address: 3,
        topics: vec![5, 4],
        block_number: 0,
    };
    let emitter = address(log.address);
    let words: Vec<[u8; 32]> = log.topics.iter().map(|&t| topic(t)).collect();
    let view = LogView {
        block_number: 0,
        address: &emitter,
        topics: std::array::from_fn(|i| words.get(i).map(<[u8; 32]>::as_slice)),
    };
    let mut matched = Vec::new();
    matcher.for_each_match(&view, &matcher.read_store(), |r| matched.push(r.index));
    let fetched = [set_of(&store, &CONTRACTS), store.empty_set()]
        .iter()
        .any(|partition| {
            builder
                .build(&[0], partition, &ClientFilteredContracts::default())
                .unwrap()
                .log_selections
                .iter()
                .any(|selection| selection_fetches(selection, &log))
        });
    assert_eq!((matched, fetched), (vec![0], true));
}
