//! Executable proofs (and counterexamples) of the invariants the EVM
//! ecosystem layer relies on without a type to enforce them: field codes and
//! selection masks, the RPC field carriers, topic encoding and topic filters,
//! the simulated-log encoder against the decoder, address spellings, and ABI
//! reading. Ids (`E1`, `E2`, ...) name the invariants in the audit report.
//!
//! A counterexample stays as an ignored test naming what it breaks.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use alloy_dyn_abi::{DynSolEvent, DynSolType, DynSolValue};
use alloy_primitives::{Address as AlloyAddress, B256, I256, U256, keccak256};
use hypersync_client::format::{self, Quantity};
use hypersync_client::simple_types::{Block, Transaction};
use proptest::prelude::*;
use serde_json::{Value, json};
use strum::VariantArray;

use super::abi::{AbiOrNestedAbi, parse as parse_abi};
use super::address::Address;
use super::fields::{
    BlockField, EvmBlockField, EvmTxField, TransactionField, block_field_missing,
    transaction_field_missing,
};
use super::format::{Authorization, encode_address, map_i64};
use super::log_encoder::encode_log;
use super::registration::{EvmParams, OnEventRegistrationInput, ParamCell, ParamMeta, ParamSchema};
use super::rpc_fields::{
    BLOCK_OBSERVATION_MASK, Carrier, TX_EAGER_EXCLUDED_MASK, parse_hex_u64, set_block_field,
    set_tx_field, tx_carrier, tx_field_column, tx_fields_in, tx_mask, tx_mask_of,
};
use super::topic_encoding::{encode_indexed_topic_value, topic_of};
use super::topic_filter::{TopicFilterInput, TopicFilters};
use crate::ecosystems::simulated_value::{
    PlaceholderAddresses, WrittenAddress, bytes, integer, signed, unsigned, written_address,
};

fn hex(bytes: &[u8]) -> String {
    format!("0x{}", faster_hex::hex_string(bytes))
}

// ── E1-E4: field codes and selection masks ────────────────────────────────

/// E1: a store field's ordinal is its index in `VARIANTS` (the column of its
/// table) and fits a `u64` mask; E2: `name()` is unique per enum.
#[test]
fn store_field_ordinals_are_their_columns_and_names_are_unique() {
    let block_ordinals: Vec<i32> = EvmBlockField::VARIANTS.iter().map(|&f| f as i32).collect();
    let tx_ordinals: Vec<i32> = EvmTxField::VARIANTS.iter().map(|&f| f as i32).collect();
    let block_names: BTreeSet<&str> = EvmBlockField::VARIANTS.iter().map(|f| f.name()).collect();
    let tx_names: BTreeSet<&str> = EvmTxField::VARIANTS.iter().map(|f| f.name()).collect();
    assert_eq!(
        (
            block_ordinals,
            tx_ordinals,
            block_names.len(),
            tx_names.len(),
            EvmBlockField::VARIANTS.len() <= 64 && EvmTxField::VARIANTS.len() <= 64,
        ),
        (
            (0..EvmBlockField::VARIANTS.len() as i32).collect::<Vec<_>>(),
            (0..EvmTxField::VARIANTS.len() as i32).collect::<Vec<_>>(),
            EvmBlockField::VARIANTS.len(),
            EvmTxField::VARIANTS.len(),
            true,
        )
    );
}

/// E3: `store_column` and `tx_field_column` are injective, so a mask bit
/// stands for at most one requested field.
#[test]
fn requested_to_store_field_maps_are_injective() {
    let block_columns: Vec<EvmBlockField> = BlockField::VARIANTS
        .iter()
        .filter_map(|f| f.store_column())
        .collect();
    let tx_columns: Vec<EvmTxField> = TransactionField::VARIANTS
        .iter()
        .filter_map(|&f| tx_field_column(f))
        .collect();
    let distinct_blocks: BTreeSet<i32> = block_columns.iter().map(|&f| f as i32).collect();
    let distinct_txs: BTreeSet<i32> = tx_columns.iter().map(|&f| f as i32).collect();
    assert_eq!(
        (distinct_blocks.len(), distinct_txs.len()),
        (block_columns.len(), tx_columns.len())
    );
}

fn valid_block_bits() -> u64 {
    BlockField::store_mask(BlockField::VARIANTS)
}

fn valid_tx_bits() -> u64 {
    tx_mask(TransactionField::VARIANTS)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E4: `in_store_mask` / `tx_fields_in` invert `store_mask` / `tx_mask`:
    /// fields → mask → fields is the mapped fields, deduplicated in variant
    /// order; mask → fields → mask is the mask restricted to store columns.
    #[test]
    fn selection_masks_round_trip(
        block_picks in proptest::collection::vec(0..BlockField::VARIANTS.len(), 0..40),
        tx_picks in proptest::collection::vec(0..TransactionField::VARIANTS.len(), 0..60),
        block_mask in any::<u64>(),
        tx_mask_bits in any::<u64>(),
    ) {
        let blocks: Vec<BlockField> = block_picks.iter().map(|&i| BlockField::VARIANTS[i]).collect();
        let txs: Vec<TransactionField> =
            tx_picks.iter().map(|&i| TransactionField::VARIANTS[i]).collect();
        let expected_blocks: Vec<BlockField> = blocks
            .iter()
            .copied()
            .filter(|f| f.store_column().is_some())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let expected_txs: Vec<TransactionField> = txs
            .iter()
            .copied()
            .filter(|&f| tx_field_column(f).is_some())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        prop_assert_eq!(
            (
                BlockField::in_store_mask(BlockField::store_mask(&blocks)),
                tx_fields_in(tx_mask(&txs)),
                BlockField::store_mask(&BlockField::in_store_mask(block_mask)),
                tx_mask(&tx_fields_in(tx_mask_bits)),
            ),
            (
                expected_blocks,
                expected_txs,
                block_mask & valid_block_bits(),
                tx_mask_bits & valid_tx_bits(),
            )
        );
    }
}

/// E5: the carriers partition the transaction fields, `Log` carries exactly
/// the two fields a log references a transaction by, and the fixed masks name
/// only store columns.
#[test]
fn carrier_masks_partition_the_transaction_fields() {
    let masks: Vec<u64> = Carrier::VARIANTS.iter().map(|&c| tx_mask_of(c)).collect();
    let pairwise_disjoint = masks
        .iter()
        .enumerate()
        .all(|(i, a)| masks[i + 1..].iter().all(|b| a & b == 0));
    let union = masks.iter().fold(0, |acc, m| acc | m);
    let every_field = EvmTxField::VARIANTS
        .iter()
        .fold(0u64, |acc, &f| acc | 1 << (f as u32));
    let log_fields: Vec<EvmTxField> = EvmTxField::VARIANTS
        .iter()
        .copied()
        .filter(|&f| tx_carrier(f) == Carrier::Log)
        .collect();
    assert_eq!(
        (
            pairwise_disjoint,
            union,
            log_fields,
            BLOCK_OBSERVATION_MASK & !valid_block_bits(),
            TX_EAGER_EXCLUDED_MASK & !valid_tx_bits(),
        ),
        (
            true,
            every_field,
            vec![EvmTxField::TransactionIndex, EvmTxField::Hash],
            0,
            0
        )
    );
}

// ── E6-E7: RPC field decoding agrees with the nullability rules ─────────────

/// Candidate response values, tried in order until one decodes.
fn sample_values() -> Vec<Value> {
    vec![
        json!("0x1"),
        json!(hex(&[1u8; 8])),
        json!(hex(&[1u8; 20])),
        json!(hex(&[1u8; 32])),
        json!(hex(&[1u8; 256])),
        json!([hex(&[1u8; 32])]),
        json!(1.5),
        json!([]),
    ]
}

/// E6: every block field `set_block_field` assigns is the field
/// `block_field_missing` reads, and the name a missing field is reported by
/// is the JSON-RPC key `build_block` reads it under.
#[test]
fn set_block_field_fills_what_block_field_missing_reads() {
    let mismatches: Vec<String> = BlockField::VARIANTS
        .iter()
        .filter_map(|&requested| {
            let column = requested.store_column()?;
            let empty_says = block_field_missing(&Block::default(), requested);
            let mut block = Block::default();
            let decoded = sample_values()
                .iter()
                .any(|raw| set_block_field(&mut block, column, raw).is_ok());
            let filled_says = block_field_missing(&block, requested);
            let name_agrees = empty_says.is_none_or(|name| name == column.name());
            (!decoded || filled_says.is_some() || !name_agrees).then(|| {
                format!("{requested:?}: decoded {decoded}, {empty_says:?}/{filled_says:?}")
            })
        })
        .collect();
    assert_eq!(mismatches, Vec::<String>::new());
}

/// E7: the same for transaction fields: a decoded field is never reported
/// missing, and a non-nullable missing one is reported by its response key.
#[test]
fn set_tx_field_fills_what_transaction_field_missing_reads() {
    let mismatches: Vec<String> = TransactionField::VARIANTS
        .iter()
        .filter_map(|&requested| {
            let column = tx_field_column(requested)?;
            let empty_says = transaction_field_missing(&Transaction::default(), requested);
            let mut tx = Transaction::default();
            let decoded = sample_values()
                .iter()
                .any(|raw| set_tx_field(&mut tx, column, raw).is_ok());
            let filled_says = transaction_field_missing(&tx, requested);
            let name_agrees = empty_says.is_none_or(|name| name == column.name());
            (!decoded || filled_says.is_some() || !name_agrees).then(|| {
                format!("{requested:?}: decoded {decoded}, {empty_says:?}/{filled_says:?}")
            })
        })
        .collect();
    assert_eq!(mismatches, Vec::<String>::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E8: `parse_hex_u64` reads every `0x` quantity a node writes, in either
    /// letter case, with or without leading zeros.
    #[test]
    fn parse_hex_u64_reads_every_quantity(n in any::<u64>(), upper in any::<bool>(), zeros in 0usize..3) {
        let digits = format!("{}{n:x}", "0".repeat(zeros));
        let text = if upper { format!("0X{}", digits.to_uppercase()) } else { format!("0x{digits}") };
        prop_assert_eq!(parse_hex_u64(&text).ok(), Some(n));
    }
}

/// E8 (counterexample): `parse_hex_u64` is documented to take a `0x` hex
/// quantity, but `u64::from_str_radix` also takes a leading `+`.
#[test]
#[ignore = "counterexample: parse_hex_u64 accepts \"0x+1\" as 1"]
fn parse_hex_u64_rejects_a_sign() {
    assert!(parse_hex_u64("0x+1").is_err());
}

// ── E9-E11: topic encoding ──────────────────────────────────────────────────

/// The topic Solidity logs for an indexed `int<bits>`/`uint<bits>` holding
/// `value`: the value sign-extended to 256 bits.
fn sign_extended_topic(value: i128) -> String {
    let word = if value < 0 {
        I256::try_from(value).unwrap().into_raw()
    } else {
        U256::from(value as u128)
    };
    hex(&word.to_be_bytes::<32>())
}

/// E9: an indexed integer filter value encodes to the topic a log holding
/// that value carries, over the whole int8 and uint8 domains.
#[test]
fn an_in_range_integer_filter_encodes_to_its_topic() {
    let wrong: Vec<String> = (-128i128..=127)
        .map(|v| ("int8", v))
        .chain((0i128..=255).map(|v| ("uint8", v)))
        .filter(|&(ty, v)| {
            [json!(v), json!(v.to_string())].into_iter().any(|given| {
                encode_indexed_topic_value(ty, given).ok() != Some(sign_extended_topic(v))
            })
        })
        .map(|(ty, v)| format!("{ty} {v}"))
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E9 for every width: an in-range value encodes sign-extended.
    #[test]
    fn an_in_range_integer_filter_encodes_to_its_topic_at_every_width(
        bytes_wide in 1u32..=15,
        raw in any::<i128>(),
        is_signed in any::<bool>(),
    ) {
        let bits = bytes_wide * 8;
        let value = if is_signed {
            raw >> (128 - bits)
        } else {
            (raw as u128 >> (128 - bits)) as i128
        };
        let ty = format!("{}int{bits}", if is_signed { "" } else { "u" });
        prop_assert_eq!(
            encode_indexed_topic_value(&ty, json!(value.to_string())).ok(),
            Some(sign_extended_topic(value))
        );
    }
}

/// E10 (counterexample): a filter value below an `int<N>`'s range is not
/// rejected. alloy's string coercion bounds the magnitude by N bits, not N-1,
/// so `-129` for `int8` encodes to `0xff..ff7f`, a topic no int8 log carries:
/// the `where` silently matches nothing.
#[test]
#[ignore = "counterexample: int8 filter value -129 encodes to an int8-impossible topic instead of erroring"]
fn an_out_of_range_integer_filter_is_rejected() {
    let accepted: Vec<i128> = (-300i128..=300)
        .filter(|v| !(-128..=127).contains(v))
        .filter(|&v| encode_indexed_topic_value("int8", json!(v)).is_ok())
        .collect();
    assert_eq!(accepted, Vec::<i128>::new());
}

/// A static ABI type and a value of it, for the topic-preimage model.
fn static_value() -> impl Strategy<Value = DynSolValue> {
    let leaf = prop_oneof![
        any::<u64>().prop_map(|v| DynSolValue::Uint(U256::from(v), 256)),
        any::<i64>().prop_map(|v| DynSolValue::Int(I256::try_from(v).unwrap(), 64)),
        any::<bool>().prop_map(DynSolValue::Bool),
        any::<[u8; 20]>().prop_map(|a| DynSolValue::Address(AlloyAddress::from(a))),
        any::<[u8; 4]>().prop_map(|b| {
            let mut word = [0u8; 32];
            word[..4].copy_from_slice(&b);
            DynSolValue::FixedBytes(B256::from(word), 4)
        }),
    ];
    leaf.prop_recursive(3, 12, 3, |inner| {
        prop_oneof![
            proptest::collection::vec(inner.clone(), 1..4).prop_map(DynSolValue::Tuple),
            // A fixed array's elements share a type: repeat one element.
            (inner, 1usize..4).prop_map(|(v, n)| DynSolValue::FixedArray(vec![v; n])),
        ]
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// E11: for a container of static members the indexed topic is the
    /// keccak256 of the members' head encoding, which for all-static members
    /// is the plain ABI encoding (no offsets, no lengths); a dynamic array of
    /// them hashes the same words as the fixed array of the same elements;
    /// `string`/`bytes` hash their raw bytes.
    #[test]
    fn container_topics_hash_the_solidity_preimage(
        value in static_value(),
        len in 0usize..4,
        text in ".{0,70}",
        raw in proptest::collection::vec(any::<u8>(), 0..70),
    ) {
        let ty = value.as_type().unwrap();
        let fixed = DynSolValue::FixedArray(vec![value.clone(); len]);
        let dynamic = DynSolValue::Array(vec![value.clone(); len]);
        let array_ty = DynSolType::Array(Box::new(ty.clone()));
        prop_assert_eq!(
            (
                topic_of(&ty, value.clone(), "").unwrap(),
                topic_of(&array_ty, dynamic, "").unwrap(),
                topic_of(&DynSolType::String, DynSolValue::String(text.clone()), "").unwrap(),
                topic_of(&DynSolType::Bytes, DynSolValue::Bytes(raw.clone()), "").unwrap(),
            ),
            (
                match ty {
                    DynSolType::Tuple(_) | DynSolType::FixedArray(..) =>
                        keccak256(value.abi_encode()).to_vec(),
                    DynSolType::Bool
                    | DynSolType::Int(_)
                    | DynSolType::Uint(_)
                    | DynSolType::FixedBytes(_)
                    | DynSolType::Address
                    | DynSolType::Function
                    | DynSolType::Bytes
                    | DynSolType::String
                    | DynSolType::Array(_) => value.abi_encode(),
                },
                keccak256(fixed.abi_encode()).to_vec(),
                keccak256(text.as_bytes()).to_vec(),
                keccak256(&raw).to_vec(),
            )
        );
    }
}

// ── E12-E13: the simulated-log encoder against the decoder ─────────────────

/// A generated param: its ABI type, the value, and the JSON a test writes.
#[derive(Clone, Debug)]
struct Generated {
    ty: DynSolType,
    value: DynSolValue,
    json: Value,
}

fn uint_strategy() -> impl Strategy<Value = Generated> {
    (1usize..=32, any::<[u8; 32]>()).prop_map(|(width, raw)| {
        let bits = width * 8;
        let value = U256::from_be_bytes(raw) >> (256 - bits);
        Generated {
            ty: DynSolType::Uint(bits),
            value: DynSolValue::Uint(value, bits),
            json: json!(value.to_string()),
        }
    })
}

fn int_strategy() -> impl Strategy<Value = Generated> {
    (1usize..=32, any::<[u8; 32]>()).prop_map(|(width, raw)| {
        let bits = width * 8;
        // An arithmetic shift sign-extends the top `bits` bits.
        let value = I256::from_raw(U256::from_be_bytes(raw)).asr(256 - bits);
        Generated {
            ty: DynSolType::Int(bits),
            value: DynSolValue::Int(value, bits),
            json: json!(value.to_string()),
        }
    })
}

/// A value type: what an indexed param may be without being hashed.
fn value_type_strategy() -> BoxedStrategy<Generated> {
    prop_oneof![
        uint_strategy(),
        int_strategy(),
        any::<bool>().prop_map(|b| Generated {
            ty: DynSolType::Bool,
            value: DynSolValue::Bool(b),
            json: json!(b),
        }),
        any::<[u8; 20]>().prop_map(|a| Generated {
            ty: DynSolType::Address,
            value: DynSolValue::Address(AlloyAddress::from(a)),
            json: json!(hex(&a)),
        }),
        (1usize..=32, any::<[u8; 32]>()).prop_map(|(len, raw)| {
            let mut word = [0u8; 32];
            word[..len].copy_from_slice(&raw[..len]);
            Generated {
                ty: DynSolType::FixedBytes(len),
                value: DynSolValue::FixedBytes(B256::from(word), len),
                json: json!(hex(&raw[..len])),
            }
        }),
    ]
    .boxed()
}

fn any_type_strategy() -> BoxedStrategy<Generated> {
    let leaf = prop_oneof![
        value_type_strategy(),
        ".{0,40}".prop_map(|s| Generated {
            ty: DynSolType::String,
            value: DynSolValue::String(s.clone()),
            json: json!(s),
        }),
        proptest::collection::vec(any::<u8>(), 0..50).prop_map(|b| Generated {
            ty: DynSolType::Bytes,
            value: DynSolValue::Bytes(b.clone()),
            json: json!(hex(&b)),
        }),
    ];
    leaf.prop_recursive(3, 16, 3, |inner| {
        prop_oneof![
            proptest::collection::vec(inner.clone(), 1..4).prop_map(|items| Generated {
                ty: DynSolType::Tuple(items.iter().map(|g| g.ty.clone()).collect()),
                value: DynSolValue::Tuple(items.iter().map(|g| g.value.clone()).collect()),
                json: Value::Array(items.iter().map(|g| g.json.clone()).collect()),
            }),
            // Elements of one type: repeat the generated one.
            (inner.clone(), 0usize..3).prop_map(|(g, n)| Generated {
                ty: DynSolType::Array(Box::new(g.ty.clone())),
                value: DynSolValue::Array(vec![g.value.clone(); n]),
                json: Value::Array(vec![g.json; n]),
            }),
            (inner, 1usize..3).prop_map(|(g, n)| Generated {
                ty: DynSolType::FixedArray(Box::new(g.ty.clone()), n),
                value: DynSolValue::FixedArray(vec![g.value.clone(); n]),
                json: Value::Array(vec![g.json; n]),
            }),
        ]
    })
    .boxed()
}

/// An event: up to three indexed value-type params and up to four body params
/// of any type, interleaved in declaration order.
fn event_strategy() -> impl Strategy<Value = Vec<(Generated, bool)>> {
    (
        proptest::collection::vec(value_type_strategy(), 0..=3),
        proptest::collection::vec(any_type_strategy(), 0..=4),
        any::<u64>(),
    )
        .prop_map(|(indexed, body, seed)| {
            let mut params: Vec<(Generated, bool)> = Vec::new();
            let mut indexed = indexed.into_iter();
            let mut body = body.into_iter();
            let mut bits = seed;
            loop {
                let take_indexed = bits & 1 == 1;
                bits = bits.rotate_right(1);
                match (take_indexed, indexed.len(), body.len()) {
                    (_, 0, 0) => break,
                    (true, 1.., _) | (false, 1.., 0) => {
                        params.push((indexed.next().unwrap(), true));
                    }
                    _ => params.push((body.next().unwrap(), false)),
                }
            }
            params
        })
}

/// The cell `EvmParams` should hold for a flat param, per `param_read_kind`.
fn expected_cell(value: &DynSolValue, checksummed: bool) -> Option<ParamCell> {
    let text = |s: String| Some(ParamCell::Text(s.into()));
    match value {
        DynSolValue::Bool(b) => Some(ParamCell::Bool(*b)),
        DynSolValue::Uint(v, _) => text(v.to_string()),
        DynSolValue::Int(v, _) => text(v.to_string()),
        DynSolValue::Address(a) if checksummed => text(a.to_checksum(None)),
        DynSolValue::Address(a) => text(hex(a.as_slice())),
        DynSolValue::FixedBytes(w, n) => text(hex(&w[..*n])),
        DynSolValue::Bytes(b) => text(hex(b)),
        DynSolValue::String(s) => text(s.clone()),
        DynSolValue::Tuple(_) | DynSolValue::Array(_) | DynSolValue::FixedArray(_) => None,
        DynSolValue::Function(_) => unreachable!("not generated"),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// E12: `encode_log` inverts the decoder the chain buffer builds from the
    /// same params (`build_event_decoder`): the log decodes back to the
    /// values written, indexed ones from topics and the rest from data, and
    /// carries one topic per indexed param after topic0.
    /// E13: `EvmParams::from_decoded` never rejects what that decoder
    /// produces (`param_read_kind` agrees with the decoded shapes), and each
    /// flat cell is the value's handler spelling.
    #[test]
    fn a_simulated_log_decodes_back_to_its_params(
        params in event_strategy(),
        sighash in any::<[u8; 32]>(),
        checksummed in any::<bool>(),
    ) {
        let metas: Vec<ParamMeta> = params
            .iter()
            .enumerate()
            .map(|(i, (g, indexed))| ParamMeta {
                name: format!("p{i}"),
                abi_type: g.ty.sol_type_name().into_owned(),
                indexed: *indexed,
                components: None,
            })
            .collect();
        let values: serde_json::Map<String, Value> = params
            .iter()
            .enumerate()
            .map(|(i, (g, _))| (format!("p{i}"), g.json.clone()))
            .collect();
        let log = encode_log(
            Some(sighash),
            &metas,
            &Value::Object(values),
            &mut PlaceholderAddresses::default(),
        )
        .map_err(|e| TestCaseError::fail(e.describe("params")))?;

        let indexed_types: Vec<DynSolType> = metas
            .iter()
            .filter(|m| m.indexed)
            .map(|m| DynSolType::parse(&m.abi_type).unwrap())
            .collect();
        let body_types: Vec<DynSolType> = metas
            .iter()
            .filter(|m| !m.indexed)
            .map(|m| DynSolType::parse(&m.abi_type).unwrap())
            .collect();
        let decoder = DynSolEvent::new(
            Some(B256::from(sighash)),
            indexed_types,
            DynSolType::Tuple(body_types),
        )
        .unwrap();
        let topics = || log.topics.iter().map(|t| B256::from(*t));
        let decoded = decoder.decode_log_parts(topics(), &log.data).unwrap();
        let schema = Arc::new(ParamSchema::new(metas, checksummed));
        let cells = EvmParams::from_decoded(
            decoder.decode_log_parts(topics(), &log.data).unwrap(),
            &schema,
        )
        .map(|p| {
            p.cells
                .into_iter()
                .map(|c| match c {
                    ParamCell::Tape(_) => None,
                    flat @ (ParamCell::Bool(_) | ParamCell::Text(_)) => Some(flat),
                })
                .collect::<Vec<_>>()
        });

        let expected_indexed: Vec<DynSolValue> =
            params.iter().filter(|(_, i)| *i).map(|(g, _)| g.value.clone()).collect();
        let expected_body: Vec<DynSolValue> =
            params.iter().filter(|(_, i)| !*i).map(|(g, _)| g.value.clone()).collect();
        prop_assert_eq!(
            (log.topics.len(), decoded.indexed, decoded.body, cells),
            (
                1 + expected_indexed.len(),
                expected_indexed,
                expected_body,
                Some(params.iter().map(|(g, _)| expected_cell(&g.value, checksummed)).collect()),
            )
        );
    }
}

/// E14: the simulate encoder accepts an integer iff it fits the param's type,
/// over the whole int8 and uint8 domains and past them.
#[test]
fn the_simulate_encoder_accepts_exactly_the_in_range_integers() {
    let accepts = |ty: &str, v: i64| {
        encode_log(
            None,
            &[ParamMeta {
                name: "v".into(),
                abi_type: ty.into(),
                indexed: false,
                components: None,
            }],
            &json!({ "v": v }),
            &mut PlaceholderAddresses::default(),
        )
        .is_ok()
    };
    let wrong: Vec<String> = (-400i64..=400)
        .flat_map(|v| [("int8", v), ("uint8", v)])
        .filter(|&(ty, v)| {
            let fits = if ty == "int8" {
                (-128..=127).contains(&v)
            } else {
                (0..=255).contains(&v)
            };
            accepts(ty, v) != fits
                || signed(&json!(v), 8).is_ok() != (-128..=127).contains(&v)
                || unsigned(&json!(v), 8).is_ok() != (0..=255).contains(&v)
        })
        .map(|(ty, v)| format!("{ty} {v}"))
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

// ── E15-E17: reading what a test wrote ─────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E15: `integer` reads one value the same in every spelling JavaScript
    /// forwards: a number, a decimal string, and `0x` hex.
    #[test]
    fn integer_reads_every_spelling_alike(v in any::<i64>()) {
        let magnitude = U256::from(v.unsigned_abs());
        let sign = if v < 0 { "-" } else { "" };
        prop_assert_eq!(
            (
                integer(&json!(v)),
                integer(&json!(v.to_string())),
                integer(&json!(format!("{sign}0x{:x}", v.unsigned_abs()))),
            ),
            (Ok((v < 0, magnitude)), Ok((v < 0, magnitude)), Ok((v < 0, magnitude)))
        );
    }

    /// E16: `bytes` inverts `0x` hex encoding, either prefix case.
    #[test]
    fn bytes_reads_hex_back(raw in proptest::collection::vec(any::<u8>(), 0..80), upper in any::<bool>()) {
        let text = if upper {
            format!("0X{}", faster_hex::hex_string(&raw).to_uppercase())
        } else {
            hex(&raw)
        };
        prop_assert_eq!(bytes(&json!(text)), Ok(raw));
    }

    /// E17: a hex address of at most 20 bytes reads left-padded; a
    /// placeholder stands in as an address that, rendered in any case, maps
    /// back to the placeholder.
    #[test]
    fn addresses_and_placeholders_read_back(
        digits in "[0-9a-f]{0,40}",
        name in "[g-z][a-z]{0,8}",
        checksum in any::<bool>(),
    ) {
        let padded = format!("{digits:0>40}");
        let hex_read = match written_address(&json!(format!("0x{digits}")), 20) {
            Ok(WrittenAddress::Hex(address)) => Some(hex(&address)),
            Ok(WrittenAddress::Placeholder(_)) | Err(_) => None,
        };
        let mut placeholders = PlaceholderAddresses::default();
        let placeholder = format!("0x{name}");
        let stand_in = placeholders.address(&json!(placeholder), 20).unwrap();
        let rendered = if checksum {
            AlloyAddress::from_slice(&stand_in).to_checksum(None)
        } else {
            hex(&stand_in)
        };
        prop_assert_eq!(
            (hex_read, placeholders.placeholder_of(&rendered).cloned()),
            (Some(format!("0x{padded}")), Some(placeholder))
        );
    }
}

// ── E18-E20: address and quantity spellings ────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E18: an address reads back from its checksummed spelling, its
    /// lowercase spelling and its serde JSON, and `encode_address` spells it
    /// the two ways the handler sees.
    #[test]
    fn an_address_reads_back_from_every_spelling(raw in any::<[u8; 20]>()) {
        let address = Address::from(AlloyAddress::from(raw));
        let checksummed = address.to_string();
        let lower = hex(&raw);
        let serialized = serde_json::to_string(&address).unwrap();
        let fixed = format::FixedSizeData::<20>::from(raw);
        prop_assert_eq!(
            (
                checksummed.parse::<Address>().ok(),
                lower.parse::<Address>().ok(),
                serde_json::from_str::<Address>(&serialized).ok(),
                checksummed.to_lowercase(),
                encode_address(&fixed, true),
                encode_address(&fixed, false),
            ),
            (
                Some(address.clone()),
                Some(address.clone()),
                Some(address),
                lower.clone(),
                checksummed,
                lower,
            )
        );
    }
}

/// A quantity's canonical big-endian bytes: no leading zero but for zero.
fn quantity_bytes(value: u64) -> Vec<u8> {
    let bytes = value.to_be_bytes();
    let first = bytes.iter().position(|b| *b != 0).unwrap_or(7);
    bytes[first..].to_vec()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// E19: `map_i64` reads every quantity up to `i64::MAX` and refuses the
    /// rest rather than wrapping.
    #[test]
    fn map_i64_reads_quantities_up_to_i64_max(v in any::<u64>()) {
        prop_assert_eq!(
            map_i64(Some(&quantity_bytes(v))).ok().flatten(),
            i64::try_from(v).ok()
        );
    }

    /// E20: an authorization's `nonce` (a uint64) crosses as itself.
    #[test]
    fn an_authorization_nonce_crosses_as_itself(nonce in 0u64..=i64::MAX as u64) {
        prop_assert_eq!(authorization_with_nonce(nonce).map(|a| a.nonce).ok(), Some(nonce as i64));
    }
}

/// E19 (counterexample): `map_i64` is documented to fail with an error, but
/// `U256::from_be_slice` panics on a quantity past 32 bytes.
#[test]
#[ignore = "counterexample: map_i64 panics, rather than errs, on a 33-byte quantity"]
fn map_i64_refuses_an_oversized_quantity() {
    let outcome = std::panic::catch_unwind(|| map_i64(Some(&vec![1u8; 33])).is_err());
    assert_eq!(outcome.ok(), Some(true));
}

fn authorization_with_nonce(nonce: u64) -> anyhow::Result<Authorization> {
    Authorization::try_from(&format::Authorization {
        chain_id: Quantity::from(1u64),
        address: format::Address::default(),
        nonce: Quantity::from(nonce),
        y_parity: Quantity::from(0u64),
        r: Quantity::from(1u64),
        s: Quantity::from(1u64),
    })
}

/// E20 (counterexample): a uint64 nonce at or past 2^63 reads as a negative
/// i64 instead of failing or crossing exactly.
#[test]
#[ignore = "counterexample: authorization nonce 2^64-1 crosses as -1"]
fn an_authorization_nonce_past_i64_does_not_turn_negative() {
    let nonce = authorization_with_nonce(u64::MAX).map(|a| a.nonce).ok();
    assert!(nonce.is_none_or(|n| n >= 0), "{nonce:?}");
}

// ── E21-E23: topic filters ──────────────────────────────────────────────────

const ADDRESS_POOL: u8 = 4;
/// Topics a log may carry: the padded pool addresses, then two others.
const TOPIC_POOL: u8 = ADDRESS_POOL + 2;

fn topic(n: u8) -> String {
    if n < ADDRESS_POOL {
        format!("0x{}{n:02x}", "0".repeat(62))
    } else {
        format!("0x{}", format!("{n:02x}").repeat(32))
    }
}

/// One position of a filter: open, a set of pool topics, or the contract's
/// addresses.
#[derive(Clone, Debug)]
enum Position {
    Any,
    Values(BTreeSet<u8>),
    ContractAddresses,
}

fn position_strategy() -> impl Strategy<Value = Position> {
    prop_oneof![
        Just(Position::Any),
        proptest::collection::btree_set(0..TOPIC_POOL, 1..3).prop_map(Position::Values),
        Just(Position::ContractAddresses),
    ]
}

fn input_of(positions: &[Position; 4]) -> TopicFilterInput {
    let each = |p: &Position| match p {
        Position::Any => Some(Vec::new()),
        Position::Values(values) => Some(values.iter().map(|&v| topic(v)).collect()),
        Position::ContractAddresses => None,
    };
    TopicFilterInput {
        topic0: each(&positions[0]),
        topic1: each(&positions[1]),
        topic2: each(&positions[2]),
        topic3: each(&positions[3]),
    }
}

fn registration(
    alternatives: Vec<TopicFilterInput>,
    sighash: Option<String>,
) -> OnEventRegistrationInput {
    OnEventRegistrationInput {
        index: 0,
        sighash,
        topic_count: 4,
        event_name: "E".into(),
        contract_name: "C".into(),
        is_wildcard: false,
        depends_on_addresses: true,
        start_block: None,
        params: Vec::new(),
        topic_filters: alternatives,
        block_fields: Vec::new(),
        transaction_fields: Vec::new(),
    }
}

/// How a source applies a query's topics: an empty position matches any.
fn query_matches(query: &[Vec<String>; 4], log: [u8; 4]) -> bool {
    query
        .iter()
        .zip(log)
        .all(|(values, t)| values.is_empty() || values.contains(&topic(t)))
}

/// The filter's meaning against the contract's addresses.
fn filter_matches(positions: &[Position; 4], addresses: &BTreeSet<u8>, log: [u8; 4]) -> bool {
    positions.iter().zip(log).all(|(p, t)| match p {
        Position::Any => true,
        Position::Values(values) => values.contains(&t),
        Position::ContractAddresses => addresses.contains(&t),
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// E21: with every address of the contract, `materialize` asks for
    /// exactly the logs the filter means; `contract_addresses_open` for a
    /// superset; and a filter value crosses as lowercase `0x` hex.
    /// E22: split across partitions, every log the filter means is fetched
    /// by some partition's `keyed_by_each_contract_address` alternative, and
    /// a filter with no address position yields no alternative.
    #[test]
    fn topic_filter_queries_fetch_what_the_filter_means(
        positions in [position_strategy(), position_strategy(), position_strategy(), position_strategy()],
        partition_of in proptest::collection::btree_map(0..ADDRESS_POOL, 0u8..3, 1..=ADDRESS_POOL as usize),
        log in [0..TOPIC_POOL, 0..TOPIC_POOL, 0..TOPIC_POOL, 0..TOPIC_POOL],
    ) {
        let filters = TopicFilters::parse(&registration(
            vec![input_of(&positions)],
            Some(topic(TOPIC_POOL - 1)),
        ))
        .unwrap();
        let filter = &filters.alternatives()[0];
        let addresses: BTreeSet<u8> = partition_of.keys().copied().collect();
        let all_topics: Vec<String> = addresses.iter().map(|&a| topic(a)).collect();
        let mut partitions: BTreeMap<u8, Vec<String>> = BTreeMap::new();
        for (&address, &partition) in &partition_of {
            partitions.entry(partition).or_default().push(topic(address));
        }
        let means = filter_matches(&positions, &addresses, log);
        let address_positions = positions
            .iter()
            .filter(|p| matches!(p, Position::ContractAddresses))
            .count();
        let keyed: Vec<[Vec<String>; 4]> = partitions
            .values()
            .flat_map(|topics| filter.keyed_by_each_contract_address(topics))
            .collect();
        let materialized_values: BTreeSet<String> =
            filter.materialize(&[]).into_iter().flatten().collect();
        let written_values: BTreeSet<String> = positions
            .iter()
            .filter_map(|p| match p {
                Position::Values(values) => Some(values.iter().map(|&v| topic(v))),
                Position::Any | Position::ContractAddresses => None,
            })
            .flatten()
            .collect();
        prop_assert_eq!(
            (
                query_matches(&filter.materialize(&all_topics), log),
                means && !query_matches(&filter.contract_addresses_open(), log),
                means && address_positions > 0 && !keyed.iter().any(|q| query_matches(q, log)),
                address_positions == 0 && !keyed.is_empty(),
                filter.contract_address_positions(),
                materialized_values,
            ),
            (means, false, false, false, address_positions, written_values)
        );
    }
}

/// E21 (counterexample): `materialize` is exact "only when they are all of
/// the contract's addresses", but a contract with none materializes its
/// address position as open, matching every topic.
#[test]
#[ignore = "counterexample: materialize(&[]) leaves a ContractAddresses position open, matching any topic"]
fn a_contract_with_no_addresses_materializes_to_nothing() {
    let positions = [
        Position::Values(BTreeSet::from([5])),
        Position::ContractAddresses,
        Position::Any,
        Position::Any,
    ];
    let filters =
        TopicFilters::parse(&registration(vec![input_of(&positions)], Some(topic(5)))).unwrap();
    let query = filters.alternatives()[0].materialize(&[]);
    assert!(!query_matches(&query, [5, 4, 0, 0]));
}

/// E23: an anonymous event's registration is accepted iff every alternative
/// pins topic0 to values, exhaustively over the three position kinds and up
/// to two alternatives.
#[test]
fn an_anonymous_registration_needs_topic0_values_in_every_alternative() {
    let kinds = [
        Position::Any,
        Position::Values(BTreeSet::from([0])),
        Position::ContractAddresses,
    ];
    let with_topic0 =
        |p: &Position| input_of(&[p.clone(), Position::Any, Position::Any, Position::Any]);
    let mut wrong = Vec::new();
    for count in 0..=2usize {
        for combo in 0..3usize.pow(count as u32) {
            let picks: Vec<&Position> = (0..count)
                .map(|i| &kinds[combo / 3usize.pow(i as u32) % 3])
                .collect();
            let alternatives: Vec<TopicFilterInput> =
                picks.iter().map(|p| with_topic0(p)).collect();
            let accepted = TopicFilters::parse(&registration(alternatives, None)).is_ok();
            let expected = picks.iter().all(|p| matches!(p, Position::Values(_)));
            if accepted != expected {
                wrong.push(format!("{picks:?}"));
            }
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}

// ── E24: ABI reading ───────────────────────────────────────────────────────

const PARAM_TYPES: [&str; 5] = ["address", "uint256", "string", "bytes32[]", "bool"];

#[derive(Clone, Debug)]
struct EventSpec {
    name: String,
    inputs: Vec<(usize, bool)>,
    anonymous: bool,
}

fn event_spec_strategy() -> impl Strategy<Value = EventSpec> {
    (
        "[A-Z][a-z]{0,5}",
        proptest::collection::vec((0..PARAM_TYPES.len(), any::<bool>()), 0..4),
        any::<bool>(),
    )
        .prop_map(|(name, inputs, anonymous)| EventSpec {
            name,
            inputs,
            anonymous,
        })
}

/// The entry in full, or leaving out what the ABI spec makes optional.
fn event_entry(spec: &EventSpec, terse: bool) -> Value {
    let mut entry = json!({"type": "event", "name": spec.name});
    let inputs: Vec<Value> = spec
        .inputs
        .iter()
        .enumerate()
        .map(|(i, &(ty, indexed))| {
            json!({"name": format!("a{i}"), "type": PARAM_TYPES[ty], "indexed": indexed})
        })
        .collect();
    if !terse || !inputs.is_empty() {
        entry["inputs"] = Value::Array(inputs);
    }
    if !terse || spec.anonymous {
        entry["anonymous"] = json!(spec.anonymous);
    }
    entry
}

fn function_entry(terse: bool) -> Value {
    if terse {
        json!({"name": "admin", "stateMutability": "view"})
    } else {
        json!({"type": "function", "name": "admin", "inputs": [], "outputs": [], "stateMutability": "view"})
    }
}

fn abi_of(parsed: AbiOrNestedAbi) -> alloy_json_abi::JsonAbi {
    let (AbiOrNestedAbi::Abi(abi) | AbiOrNestedAbi::NestedAbi { abi }) = parsed;
    abi
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// E24: an ABI reads the same written in full, written tersely (what the
    /// spec lets an entry leave out), nested under `abi`, and with its
    /// constructor, fallback and receive repeated.
    #[test]
    fn an_abi_reads_the_same_however_it_is_written(
        events in proptest::collection::vec(event_spec_strategy(), 0..5),
        repeats in 1usize..3,
    ) {
        let singletons = [
            json!({"type": "constructor", "inputs": [], "stateMutability": "nonpayable"}),
            json!({"type": "fallback", "stateMutability": "payable"}),
            json!({"type": "receive", "stateMutability": "payable"}),
        ];
        let entries = |terse: bool, repeats: usize| -> Value {
            let mut items: Vec<Value> = Vec::new();
            for _ in 0..repeats {
                items.extend(singletons.iter().cloned());
            }
            items.push(function_entry(terse));
            items.extend(events.iter().map(|e| event_entry(e, terse)));
            Value::Array(items)
        };
        let read = |value: &Value| {
            parse_abi(Some("abis/X.json"), &value.to_string()).map(abi_of).map_err(|e| e.to_string())
        };
        let full = read(&entries(false, 1));
        prop_assert!(full.is_ok(), "{:?}", full);
        prop_assert_eq!(
            (
                read(&entries(true, 1)),
                read(&entries(true, repeats)),
                read(&json!({"contractName": "X", "abi": entries(true, repeats)})),
            ),
            (full.clone(), full.clone(), full)
        );
    }
}
