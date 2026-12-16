//! Executable proofs (and counterexamples) of the invariants the Fuel and SVM
//! decoders, encoders, matchers and query selections rely on but no type
//! enforces. The round trips `decode(encode(v)) = v` already have proptests
//! beside each encoder; these cover what those leave out.

use std::path::PathBuf;
use std::sync::Arc;

use hyperfuel_format::Hex;
use hypersync_client_solana::decode::{
    EnumVariant, FieldType as SvmFieldType, NamedField as SvmNamedField,
};
use proptest::prelude::*;
use serde_json::{Value, json};

use crate::address_store::client_filtered_contracts::ClientFilteredContracts;
use crate::address_store::test_support::{fuel_store, set_of, svm_store};
use crate::chain_buffer::selection::fuel::{
    FuelEventKind, FuelOnEventRegistrationInput, SelectionBuilder as FuelSelectionBuilder,
    parse_registrations,
};
use crate::chain_buffer::selection::svm::{
    SelectionBuilder as SvmSelectionBuilder, SvmAccountFilterInput, SvmInstructionInput,
    SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::selection::svm_fields as fields;
use crate::chain_buffer::tables::svm::{InstructionView, SvmBlockField};
use crate::config_parsing::human_config::svm::ArgDef;
use crate::config_parsing::svm_idl::parse_idl;
use crate::config_parsing::system_config::{field_type_to_arg_type, named_field_to_arg_def};
use crate::ecosystems::fuel::abi::FuelAbi;
use crate::ecosystems::fuel::address::Address as FuelAddress;
use crate::ecosystems::fuel::log_decoder::{LogDecoder, parse_abi, test_abi};
use crate::ecosystems::simulated_value::test_json;
use crate::ecosystems::svm::borsh_decoder::{ArgsSchema, DefinedTypes};
use crate::ecosystems::svm::pubkey::is_svm_pubkey;
use crate::js_value::test_value::JsValue;

const LOG_ID: &str = "77";

fn fuel_decoder(abi: &Value) -> LogDecoder {
    LogDecoder::new(&parse_abi(abi).unwrap(), LOG_ID).unwrap()
}

/// The JSON a handler would hand back for `data` decoded by `decoder`.
fn fuel_decoded(decoder: &LogDecoder, data: &[u8]) -> Option<Value> {
    decoder
        .decode(data)
        .map(|tape| test_json::of(&JsValue::of(&tape)))
}

fn length_prefixed_be(len: u64, body: &[u8]) -> Vec<u8> {
    len.to_be_bytes().iter().chain(body).copied().collect()
}

/// Every Fuel type `test_abi` can declare without components.
const FUEL_PRIMITIVES: &[&str] = &[
    "()",
    "bool",
    "u8",
    "u16",
    "u32",
    "u64",
    "u128",
    "u256",
    "raw untyped ptr",
    "b256",
    "str",
    "struct std::string::String",
    "struct std::bytes::Bytes",
    "raw untyped slice",
    "str[0]",
    "str[1]",
    "str[3]",
];

/// Bytes a primitive decoder plausibly accepts: a well-formed length prefix
/// over the body for the length-prefixed types, raw bytes otherwise, and
/// sometimes one byte of junk either way.
fn fuel_primitive_bytes(utf8_only: bool) -> impl Strategy<Value = (&'static str, Vec<u8>)> {
    let body = if utf8_only {
        any::<String>().prop_map(|text| text.into_bytes()).boxed()
    } else {
        prop::collection::vec(any::<u8>(), 0..40).boxed()
    };
    (
        prop::sample::select(FUEL_PRIMITIVES),
        body,
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(|(ty, body, prefixed, junk)| {
            let mut bytes = if prefixed {
                length_prefixed_be(body.len() as u64, &body)
            } else {
                body
            };
            if junk {
                bytes.push(0);
            }
            (ty, bytes)
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// FD1: on UTF-8 data, every byte string the Fuel decoder accepts is the
    /// one the encoder writes for the value it decodes to: `decode` is
    /// injective and `encode` is its inverse on the decoder's whole domain.
    #[test]
    fn fuel_encode_inverts_decode_on_accepted_utf8_bytes((ty, bytes) in fuel_primitive_bytes(true)) {
        let decoder = fuel_decoder(&test_abi(LOG_ID, ty));
        if let Some(value) = fuel_decoded(&decoder, &bytes) {
            prop_assert_eq!(decoder.encode(&value).ok(), Some(bytes));
        }
    }

    /// FD1 without the UTF-8 restriction never panics either.
    #[test]
    fn fuel_decode_of_arbitrary_primitive_bytes_never_panics((ty, bytes) in fuel_primitive_bytes(false)) {
        let decoder = fuel_decoder(&test_abi(LOG_ID, ty));
        let _ = fuel_decoded(&decoder, &bytes);
    }

    /// FA1: a Fuel address renders as `0x` and 64 lowercase hex digits, parses
    /// back to itself, and serializes to that same string.
    #[test]
    fn fuel_address_round_trips(bytes in any::<[u8; 32]>()) {
        let address = FuelAddress::from(alloy_primitives::B256::from(bytes));
        let text = address.to_string();
        let expected = format!("0x{}", crate::hex::encode(&bytes));
        let reparsed: FuelAddress = text.parse().unwrap();
        let deserialized: FuelAddress = serde_json::from_value(serde_json::to_value(&address).unwrap()).unwrap();
        prop_assert_eq!(
            (text, reparsed, deserialized),
            (expected, address.clone(), address)
        );
    }
}

#[test]
#[ignore = "counterexample: Fuel str decodes invalid UTF-8 lossily, so the value no longer encodes to the bytes it came from"]
fn fuel_invalid_utf8_string_round_trips() {
    let str_decoder = fuel_decoder(&test_abi(LOG_ID, "str"));
    let str_array_decoder = fuel_decoder(&test_abi(LOG_ID, "str[1]"));
    let str_bytes = length_prefixed_be(1, &[0xff]);
    // Each is accepted only if its value encodes back to the bytes (or the
    // decoder rejects it, as the SVM decoder rejects invalid UTF-8).
    let round_trips = |decoder: &LogDecoder, bytes: &[u8]| {
        fuel_decoded(decoder, bytes)
            .is_none_or(|value| decoder.encode(&value).ok().as_deref() == Some(bytes))
    };
    assert_eq!(
        (
            round_trips(&str_decoder, &str_bytes),
            round_trips(&str_array_decoder, &[0xff]),
        ),
        (true, true)
    );
}

/// FD2: `uN` for N <= 32 decodes to the exact integer as a JS number.
/// Exhaustive over u8 and u16; u32 by proptest below.
#[test]
fn fuel_small_unsigned_decode_exactly() {
    let u8_decoder = fuel_decoder(&test_abi(LOG_ID, "u8"));
    let u16_decoder = fuel_decoder(&test_abi(LOG_ID, "u16"));
    let mismatches: Vec<u32> = (0..=u16::MAX)
        .filter(|v| {
            let low = u8::try_from(*v & 0xff).unwrap();
            fuel_decoded(&u16_decoder, &v.to_be_bytes()) != Some(json!(f64::from(*v)))
                || fuel_decoded(&u8_decoder, &[low]) != Some(json!(f64::from(low)))
        })
        .map(u32::from)
        .collect();
    assert_eq!(mismatches, Vec::<u32>::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    #[test]
    fn fuel_u32_decodes_exactly(v in any::<u32>()) {
        let decoder = fuel_decoder(&test_abi(LOG_ID, "u32"));
        prop_assert_eq!(fuel_decoded(&decoder, &v.to_be_bytes()), Some(json!(f64::from(v))));
    }
}

/// An ABI logging `[u8; n]` the way forc declares it.
fn fuel_u8_array_abi(n: usize) -> Value {
    json!({
        "programType": "contract",
        "specVersion": "1",
        "encodingVersion": "1",
        "concreteTypes": [
            { "type": "u8", "concreteTypeId": "u8" },
            { "type": format!("[u8; {n}]"), "concreteTypeId": "arr", "metadataTypeId": 0 },
        ],
        "metadataTypes": [{
            "type": format!("[_; {n}]"),
            "metadataTypeId": 0,
            "components": [{ "name": "__array_element", "typeId": "u8" }],
        }],
        "functions": [],
        "loggedTypes": [{ "logId": LOG_ID, "concreteTypeId": "arr" }],
    })
}

/// FD3: the length in `str[N]` and `[_; N]` is read exactly: the decoder
/// takes exactly N bytes, no more, no fewer. Exhaustive over N <= 40.
#[test]
fn fuel_fixed_lengths_are_parsed_exactly() {
    let accepted_lengths = |decoder: &LogDecoder| -> Vec<usize> {
        (0..=42)
            .filter(|len| decoder.decode(&vec![b'a'; *len]).is_some())
            .collect()
    };
    let observed: Vec<(usize, Vec<usize>, Vec<usize>)> = (0..=40)
        .map(|n| {
            (
                n,
                accepted_lengths(&fuel_decoder(&test_abi(LOG_ID, &format!("str[{n}]")))),
                accepted_lengths(&fuel_decoder(&fuel_u8_array_abi(n))),
            )
        })
        .collect();
    let expected: Vec<(usize, Vec<usize>, Vec<usize>)> =
        (0..=40).map(|n| (n, vec![n], vec![n])).collect();
    assert_eq!(observed, expected);
}

/// FD4: a u64 length prefix is honoured exactly: `str`, `Bytes` and
/// `raw untyped slice` accept a body of length L only when the prefix says L,
/// whatever the prefix (including ones past `usize`). Exhaustive over bodies
/// of 0..12 bytes and prefixes 0..14 plus the extremes.
#[test]
fn fuel_length_prefixes_are_honoured_exactly() {
    let claims: Vec<u64> = (0..14)
        .chain([u64::MAX, 1 << 63, u64::from(u32::MAX)])
        .collect();
    let mut wrong = Vec::new();
    for ty in ["str", "struct std::bytes::Bytes", "raw untyped slice"] {
        let decoder = fuel_decoder(&test_abi(LOG_ID, ty));
        for body_len in 0..12usize {
            for &claim in &claims {
                let data = length_prefixed_be(claim, &vec![b'a'; body_len]);
                if decoder.decode(&data).is_some() != (claim == body_len as u64) {
                    wrong.push((ty, body_len, claim));
                }
            }
        }
    }
    assert_eq!(wrong, Vec::<(&str, usize, u64)>::new());
}

/// An ABI logging three distinct struct types that share a short name.
fn fuel_abi_with_same_named_structs(paths: &[&str]) -> String {
    let concrete: Vec<Value> = paths
        .iter()
        .enumerate()
        .map(|(i, path)| {
            json!({ "type": format!("struct {path}"), "concreteTypeId": format!("c{i}"), "metadataTypeId": i })
        })
        .collect();
    let mut concrete = concrete;
    concrete.push(json!({ "type": "u8", "concreteTypeId": "u8" }));
    let metadata: Vec<Value> = paths
        .iter()
        .enumerate()
        .map(|(i, path)| {
            json!({ "type": format!("struct {path}"), "metadataTypeId": i, "components": [{ "name": "x", "typeId": "u8" }] })
        })
        .collect();
    let logged: Vec<Value> = (0..paths.len())
        .map(|i| json!({ "logId": format!("{}", i + 1), "concreteTypeId": format!("c{i}") }))
        .collect();
    json!({
        "programType": "contract",
        "specVersion": "1",
        "encodingVersion": "1",
        "concreteTypes": concrete,
        "metadataTypes": metadata,
        "functions": [],
        "loggedTypes": logged,
    })
    .to_string()
}

/// FN1 holds for two: the second `Foo` becomes `Foo2`.
#[test]
fn fuel_event_names_dedup_a_pair() {
    let abi = FuelAbi::parse_raw(
        PathBuf::from("abi.json"),
        fuel_abi_with_same_named_structs(&["a::Foo", "b::Foo"]),
    )
    .unwrap();
    let names: Vec<String> = abi
        .get_logs()
        .into_iter()
        .map(|log| log.event_name)
        .collect();
    assert_eq!(names, vec!["Foo".to_string(), "Foo2".to_string()]);
}

// FN1: `envio init` names each logged type's event by its short type name and
// suffixes repeats, so the names must come out distinct.
#[test]
#[ignore = "counterexample: a third logged type sharing a short name is named Foo2 again, so envio init writes two events named Foo2"]
fn fuel_event_names_are_distinct() {
    let abi = FuelAbi::parse_raw(
        PathBuf::from("abi.json"),
        fuel_abi_with_same_named_structs(&["a::Foo", "b::Foo", "c::Foo"]),
    )
    .unwrap();
    let names: Vec<String> = abi
        .get_logs()
        .into_iter()
        .map(|log| log.event_name)
        .collect();
    assert_eq!(
        names,
        vec!["Foo".to_string(), "Foo2".to_string(), "Foo3".to_string()]
    );
}

// --- Fuel matching and selection ---------------------------------------

const FUEL_ADDR_1: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";
const FUEL_ADDR_2: &str = "0x2222222222222222222222222222222222222222222222222222222222222222";
const FUEL_ADDR_3: &str = "0x3333333333333333333333333333333333333333333333333333333333333333";
const FUEL_CONTRACTS: [&str; 3] = ["C1", "C2", "C3"];
const FUEL_KINDS: [FuelEventKind; 5] = [
    FuelEventKind::LogData,
    FuelEventKind::Mint,
    FuelEventKind::Burn,
    FuelEventKind::Transfer,
    FuelEventKind::Call,
];

fn fuel_emitters() -> Vec<[u8; 32]> {
    [FUEL_ADDR_1, FUEL_ADDR_2, FUEL_ADDR_3]
        .iter()
        .map(|a| {
            let hash = hyperfuel_format::Hash::decode_hex(a).unwrap();
            <[u8; 32]>::try_from(&hash[..]).unwrap()
        })
        .chain([[0xee; 32]])
        .collect()
}

fn fuel_registration(
    index: usize,
    contract: usize,
    kind: usize,
    is_wildcard: bool,
    rb: u64,
) -> FuelOnEventRegistrationInput {
    let kind = FUEL_KINDS[kind];
    let log_data = kind == FuelEventKind::LogData;
    FuelOnEventRegistrationInput {
        index: i64::try_from(index).unwrap(),
        event_name: format!("E{index}"),
        contract_name: FUEL_CONTRACTS[contract].to_string(),
        // Call is only accepted as a wildcard.
        is_wildcard: is_wildcard || kind == FuelEventKind::Call,
        start_block: None,
        kind,
        log_id: log_data.then(|| rb.to_string()),
        abi: log_data.then(|| test_abi(&rb.to_string(), "u8")),
    }
}

/// FM1: every kind's simulated receipt type is one its own registration
/// matches, and a kind matches exactly its receipt types. Exhaustive over
/// kinds and receipt types 0..=12.
#[test]
fn fuel_kinds_match_exactly_their_receipt_types() {
    let store = fuel_store(&[("C1", &[])]);
    let inputs: Vec<FuelOnEventRegistrationInput> = (0..FUEL_KINDS.len())
        .map(|kind| fuel_registration(kind, 0, kind, true, 9))
        .collect();
    let guard = store.handle();
    let inner = guard.read();
    let registrations = parse_registrations(&inputs, &inner).unwrap();
    let observed: Vec<(u8, Vec<u8>)> = registrations
        .iter()
        .map(|reg| {
            let matched = (0..=12u8)
                .filter(|t| reg.matches(*t, Some(9), &[0; 32], 0, &inner))
                .collect();
            (reg.kind.receipt_type(), matched)
        })
        .collect();
    assert_eq!(
        observed,
        vec![
            (6, vec![6]),
            (11, vec![11]),
            (12, vec![12]),
            (7, vec![7, 8]),
            (0, vec![0])
        ]
    );
}

fn fuel_selection_accepts(
    selection: &hyperfuel_net_types::ReceiptSelection,
    receipt_type: u8,
    rb: Option<u64>,
    emitter: &[u8; 32],
) -> bool {
    (selection.root_contract_id.is_empty()
        || selection
            .root_contract_id
            .iter()
            .any(|id| id[..] == emitter[..]))
        && (selection.receipt_type.is_empty() || selection.receipt_type.contains(&receipt_type))
        && (selection.rb.is_empty() || rb.is_some_and(|rb| selection.rb.contains(&rb)))
        && selection.tx_status.contains(&1)
}

type FuelRegSpec = (usize, usize, bool, u64);

type FuelCase = (
    Vec<FuelRegSpec>,
    Vec<bool>,
    Vec<bool>,
    (u8, Option<u64>, usize),
);

fn fuel_case() -> impl Strategy<Value = FuelCase> {
    (
        prop::collection::vec((0usize..3, 0usize..5, any::<bool>(), 1u64..4), 1..7),
        prop::collection::vec(any::<bool>(), 7),
        prop::collection::vec(any::<bool>(), 3),
        (0u8..=12, prop::option::of(1u64..4), 0usize..4),
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// FS1: the receipt query a partition sends fetches every receipt one of
    /// its registrations matches (completeness), and without client-side
    /// filtering nothing else (exactness).
    #[test]
    fn fuel_selection_is_exactly_what_matching_accepts(
        (specs, picked, client_filtered, (receipt_type, rb, emitter)) in fuel_case()
    ) {
        let store = fuel_store(&[("C1", &[FUEL_ADDR_1, FUEL_ADDR_2]), ("C2", &[FUEL_ADDR_3]), ("C3", &[])]);
        let set = set_of(&store, &FUEL_CONTRACTS);
        let inputs: Vec<FuelOnEventRegistrationInput> = specs
            .iter()
            .enumerate()
            .map(|(i, (contract, kind, wildcard, rb))| fuel_registration(i, *contract, *kind, *wildcard, *rb))
            .collect();
        let indexes: Vec<i64> = (0..inputs.len())
            .filter(|i| picked[*i])
            .map(|i| i64::try_from(i).unwrap())
            .collect();
        let filtered = ClientFilteredContracts::from_vec(
            FUEL_CONTRACTS
                .iter()
                .zip(&client_filtered)
                .filter(|(_, on)| **on)
                .map(|(name, _)| (*name).to_string())
                .collect(),
        );
        let guard = store.handle();
        let inner = guard.read();
        let built = FuelSelectionBuilder::from_registrations(&inputs, &inner)
            .unwrap()
            .build(&indexes, &set, &filtered)
            .unwrap();
        let registrations = parse_registrations(&inputs, &inner).unwrap();
        let emitter = fuel_emitters()[emitter];
        let matched = registrations
            .iter()
            .filter(|reg| indexes.contains(&i64::from(reg.index)))
            .any(|reg| reg.matches(receipt_type, rb, &emitter, 0, &inner));
        let fetched = built
            .receipt_selections
            .iter()
            .any(|s| fuel_selection_accepts(s, receipt_type, rb, &emitter));
        let filtering = client_filtered.iter().any(|on| *on);
        prop_assert!(!matched || fetched, "a matched receipt is not fetched");
        prop_assert!(filtering || !fetched || matched, "a fetched receipt matches nothing");
    }
}

// --- SVM Borsh decoding --------------------------------------------------

fn named(types: Vec<SvmFieldType>, prefix: &str) -> Vec<SvmNamedField> {
    types
        .into_iter()
        .enumerate()
        .map(|(i, ty)| SvmNamedField {
            name: format!("{prefix}{i}"),
            ty,
        })
        .collect()
}

/// Program types the generated layouts may name; none is recursive, as the
/// IDL readers guarantee (`svm_idl::unbounded_recursion`).
fn svm_defined_types() -> DefinedTypes {
    DefinedTypes::from([
        (
            "Mode".to_string(),
            SvmFieldType::Enum(vec![
                EnumVariant {
                    name: "In".to_string(),
                    fields: None,
                },
                EnumVariant {
                    name: "Out".to_string(),
                    fields: Some(named(vec![SvmFieldType::U64], "limit")),
                },
                EnumVariant {
                    name: "Empty".to_string(),
                    fields: Some(vec![]),
                },
            ]),
        ),
        (
            "Pair".to_string(),
            SvmFieldType::Struct(named(
                vec![SvmFieldType::I8, SvmFieldType::Defined("Mode".to_string())],
                "p",
            )),
        ),
    ])
}

fn svm_field_type() -> impl Strategy<Value = SvmFieldType> {
    let leaf = prop_oneof![
        Just(SvmFieldType::Bool),
        Just(SvmFieldType::U8),
        Just(SvmFieldType::U16),
        Just(SvmFieldType::U32),
        Just(SvmFieldType::U64),
        Just(SvmFieldType::U128),
        Just(SvmFieldType::I8),
        Just(SvmFieldType::I16),
        Just(SvmFieldType::I32),
        Just(SvmFieldType::I64),
        Just(SvmFieldType::I128),
        Just(SvmFieldType::F32),
        Just(SvmFieldType::F64),
        Just(SvmFieldType::String),
        Just(SvmFieldType::Bytes),
        Just(SvmFieldType::Pubkey),
        Just(SvmFieldType::Defined("Mode".to_string())),
        Just(SvmFieldType::Defined("Pair".to_string())),
    ];
    leaf.prop_recursive(3, 16, 3, |inner| {
        let boxed = inner.clone().prop_map(Box::new);
        prop_oneof![
            // A nested option is rejected by every config path, so it is out
            // of the domain here.
            inner
                .clone()
                .prop_filter("not a nested option", |ty| !matches!(
                    ty,
                    SvmFieldType::Option(_)
                ))
                .prop_map(|ty| SvmFieldType::Option(Box::new(ty))),
            boxed.clone().prop_map(SvmFieldType::Vec),
            (boxed, 0usize..3).prop_map(|(ty, len)| SvmFieldType::Array { ty, len }),
            prop::collection::vec(inner.clone(), 0..3)
                .prop_map(|types| SvmFieldType::Struct(named(types, "f"))),
            prop::collection::vec(prop::option::of(prop::collection::vec(inner, 0..3)), 1..4)
                .prop_map(|variants| SvmFieldType::Enum(
                    variants
                        .into_iter()
                        .enumerate()
                        .map(|(i, fields)| EnumVariant {
                            name: format!("V{i}"),
                            fields: fields.map(|types| named(types, "f")),
                        })
                        .collect()
                )),
        ]
    })
}

fn svm_schema(prefix_len: usize, types: Vec<SvmFieldType>) -> ArgsSchema {
    let args: Vec<ArgDef> = named(types, "a")
        .iter()
        .map(named_field_to_arg_def)
        .collect();
    ArgsSchema::new(prefix_len, &args, Arc::new(svm_defined_types())).unwrap()
}

fn svm_decoded(schema: &ArgsSchema, data: &[u8]) -> Option<Value> {
    schema
        .decode(data)
        .map(|tape| test_json::of(&JsValue::of(&tape)))
}

/// Bytes biased towards small values, so tags, bools and u32 length
/// prefixes are often in range and the decoder gets past the first field.
fn svm_bytes() -> impl Strategy<Value = Vec<u8>> {
    prop::collection::vec(prop_oneof![3 => 0u8..3, 1 => any::<u8>()], 0..48)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(6000))]

    /// SD1: the Borsh decoder returns (never panics or hangs) on any bytes,
    /// and every byte string it accepts is exactly what the encoder writes
    /// for the value it decodes to: decoding is injective and encoding is
    /// its inverse on the decoder's whole domain.
    #[test]
    fn svm_encode_inverts_decode_on_accepted_bytes(
        types in prop::collection::vec(svm_field_type(), 0..4),
        data in svm_bytes(),
    ) {
        let schema = svm_schema(0, types);
        if let Some(value) = svm_decoded(&schema, &data) {
            prop_assert_eq!(schema.encode(&value).ok(), Some(data));
        }
    }

    /// SP1: a pubkey's base58 is canonical: the 32 bytes encode to a string
    /// that `is_svm_pubkey` accepts and decodes back to them, and the Borsh
    /// decoder renders the same string (its 44-byte buffer is enough).
    #[test]
    fn svm_pubkey_base58_round_trips(bytes in any::<[u8; 32]>()) {
        let text = bs58::encode(bytes).into_string();
        let schema = svm_schema(0, vec![SvmFieldType::Pubkey]);
        prop_assert_eq!(
            (
                is_svm_pubkey(&text),
                bs58::decode(&text).into_vec().ok(),
                svm_decoded(&schema, &bytes),
            ),
            (true, Some(bytes.to_vec()), Some(json!({ "a0": text })))
        );
    }

    /// SP2: `is_svm_pubkey`, the encoder's pubkey check and the wire
    /// `Address` agree on every string, and an accepted string is the
    /// canonical rendering of its bytes, so the base58 text comparisons
    /// matching does see one spelling per pubkey.
    #[test]
    fn svm_pubkey_checks_agree(text in "[1-9A-HJ-NP-Za-km-z]{30,46}|[ -~]{0,46}") {
        let decoded = bs58::decode(&text).into_vec().ok().filter(|b| b.len() == 32);
        let wire = text.parse::<hypersync_solana_net_types::types::Address>().ok();
        let encoder = svm_schema(0, vec![SvmFieldType::Pubkey])
            .encode(&json!({ "a0": text }))
            .ok();
        prop_assert_eq!(
            (
                is_svm_pubkey(&text),
                wire.map(|a| a.to_string()),
                encoder,
            ),
            (
                decoded.is_some(),
                decoded.as_ref().map(|_| text.clone()),
                decoded,
            )
        );
    }
}

/// SP1 at the edges: the widest and narrowest pubkeys. 58^43 < 256^32 <=
/// 58^44, so 44 digits is the most any 32 bytes need.
#[test]
fn svm_pubkey_extremes_fit_the_decoder_buffer() {
    let schema = svm_schema(0, vec![SvmFieldType::Pubkey]);
    let rendered = |bytes: [u8; 32]| svm_decoded(&schema, &bytes);
    assert_eq!(
        (rendered([0xff; 32]), rendered([0; 32])),
        (
            Some(json!({ "a0": bs58::encode([0xff; 32]).into_string() })),
            Some(json!({ "a0": "11111111111111111111111111111111" }))
        )
    );
    assert_eq!(bs58::encode([0xff; 32]).into_string().len(), 44);
}

/// SD2: a u32 length prefix is honoured exactly: `string`, `bytes`,
/// `vec<u8>` and `vec<bool>` accept a body of length L only under a prefix of
/// L. Exhaustive over bodies of 0..12 bytes and prefixes 0..14 plus u32::MAX.
#[test]
fn svm_length_prefixes_are_honoured_exactly() {
    let claims: Vec<u32> = (0..14).chain([u32::MAX, 1 << 31]).collect();
    let mut wrong = Vec::new();
    for ty in [
        SvmFieldType::String,
        SvmFieldType::Bytes,
        SvmFieldType::Vec(Box::new(SvmFieldType::U8)),
        SvmFieldType::Vec(Box::new(SvmFieldType::Bool)),
    ] {
        let schema = svm_schema(0, vec![ty.clone()]);
        for body_len in 0..12usize {
            for &claim in &claims {
                let data: Vec<u8> = claim
                    .to_le_bytes()
                    .into_iter()
                    .chain(std::iter::repeat_n(1u8, body_len))
                    .collect();
                if schema.decode(&data).is_some() != (claim as usize == body_len) {
                    wrong.push((format!("{ty:?}"), body_len, claim));
                }
            }
        }
    }
    assert_eq!(wrong, Vec::<(String, usize, u32)>::new());
}

/// SD3: the decoder skips exactly `prefix_len` bytes before the args, and
/// data shorter than the prefix is rejected rather than read. Exhaustive
/// over prefixes 0..=9 and data 0..=12 bytes against a single `u8` arg.
#[test]
fn svm_decoder_skips_exactly_the_prefix() {
    let observed: Vec<(usize, Vec<usize>)> = (0..=9)
        .map(|prefix_len| {
            let schema = svm_schema(prefix_len, vec![SvmFieldType::U8]);
            let accepted = (0..=12)
                .filter(|len| schema.decode(&vec![7; *len]).is_some())
                .collect();
            (prefix_len, accepted)
        })
        .collect();
    let expected: Vec<(usize, Vec<usize>)> = (0..=9).map(|p| (p, vec![p + 1])).collect();
    assert_eq!(observed, expected);
}

// SD1 through a config: an Anchor `type` alias of an option, wrapped in an
// option. Both levels are a one-byte tag, which is why the IDL readers set a
// nested option aside; the alias hides the nesting from that check.
#[test]
#[ignore = "counterexample: option<Alias> with Alias = option<u8> passes IDL validation, so Some(None) and None decode the same"]
fn svm_option_of_an_option_alias_is_set_aside() {
    let idl = parse_idl(
        "idl.json",
        r#"{
          "address": "MyProgram1111111111111111111111111111111111",
          "instructions": [{
            "name": "swap",
            "discriminator": [1],
            "accounts": [],
            "args": [{ "name": "maybe", "type": { "option": { "defined": { "name": "Maybe" } } } }]
          }],
          "types": [{ "name": "Maybe", "type": { "kind": "type", "alias": { "option": "u8" } } }]
        }"#,
    )
    .unwrap();
    let decodes_identically = idl.instructions.get("swap").map(|swap| {
        let args: Vec<ArgDef> = swap.args.iter().map(named_field_to_arg_def).collect();
        let defined: DefinedTypes = idl
            .defined_types
            .iter()
            .map(|(name, ty)| {
                let ty = crate::config_parsing::system_config::arg_type_to_field_type(
                    &field_type_to_arg_type(ty),
                )
                .unwrap();
                (name.clone(), ty)
            })
            .collect();
        let schema = ArgsSchema::new(1, &args, Arc::new(defined)).unwrap();
        svm_decoded(&schema, &[1, 1, 0]) == svm_decoded(&schema, &[1, 0])
    });
    // Expected: the instruction is set aside like a literal nested option.
    assert_eq!(
        (decodes_identically, idl.unusable.contains_key("swap")),
        (None, true)
    );
}

// --- SVM field masks -------------------------------------------------------

fn subsets(names: &[&'static str]) -> Vec<Vec<String>> {
    (0u32..(1 << names.len()))
        .map(|mask| {
            names
                .iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, name)| (*name).to_string())
                .collect()
        })
        .collect()
}

fn js_names(table: &[fields::HandlerField]) -> Vec<&'static str> {
    table.iter().map(|field| field.js_name).collect()
}

/// The columns a selection of `table` names should yield: `keys` first, then
/// each selected field's columns in order, without repeats.
fn reference_columns(
    keys: &[&'static str],
    table: &[fields::HandlerField],
    selected: &[String],
) -> Vec<&'static str> {
    let mut columns: Vec<&'static str> = keys.to_vec();
    for name in selected {
        let field = table.iter().find(|f| f.js_name == name).unwrap();
        for column in field.columns {
            if !columns.contains(column) {
                columns.push(column);
            }
        }
    }
    columns
}

/// SF1: within each table a handler name appears once (lookup takes the
/// first), and every selection of names yields the key columns then the
/// union of the fields' columns, duplicate-free; an empty selection opts the
/// table out; the transaction table opts out when only key-only names are
/// selected. Exhaustive over every subset of every table.
#[test]
fn svm_field_tables_yield_their_columns() {
    let mut wrong: Vec<(String, Vec<String>)> = Vec::new();
    for (table_name, table) in [
        ("transaction", fields::TRANSACTION),
        ("block", fields::BLOCK),
        ("activity", fields::ACCOUNT_ACTIVITY),
        ("log", fields::LOG),
        ("instruction", fields::INSTRUCTION),
    ] {
        let names = js_names(table);
        let mut unique = names.clone();
        unique.sort_unstable();
        unique.dedup();
        if unique.len() != names.len() {
            wrong.push((format!("{table_name}: repeated names"), vec![]));
        }
        for selected in subsets(&names) {
            let observed = match table_name {
                "transaction" => fields::transaction_query_columns(&selected).unwrap(),
                "block" => fields::block_extra_columns(&selected).unwrap(),
                "activity" => fields::account_activity_query_columns(&selected).unwrap(),
                "log" => fields::log_query_columns(&selected).unwrap(),
                _ => fields::instruction_query_columns(&selected, false).unwrap(),
            };
            let expected = match table_name {
                "transaction" => {
                    let extras = reference_columns(&[], table, &selected);
                    if extras.is_empty() {
                        vec![]
                    } else {
                        reference_columns(fields::TX_KEYS, table, &selected)
                    }
                }
                "block" => reference_columns(&[], table, &selected),
                "activity" if selected.is_empty() => vec![],
                "activity" => reference_columns(fields::ACTIVITY_KEYS, table, &selected),
                "log" if selected.is_empty() => vec![],
                "log" => reference_columns(fields::LOG_KEYS, table, &selected),
                _ => {
                    let mut columns = fields::INSTRUCTION_REQUIRED.to_vec();
                    if selected
                        .iter()
                        .any(|name| name == "accounts" || name == "accountArguments")
                    {
                        columns.push("account_arguments");
                    }
                    columns
                }
            };
            if observed != expected {
                wrong.push((table_name.to_string(), selected));
            }
        }
    }
    assert_eq!(wrong, Vec::<(String, Vec<String>)>::new());
}

/// SF2: an account filter alone adds `account_arguments`, which matching
/// reads the filter against. Exhaustive over instruction-field subsets.
#[test]
fn svm_account_filters_fetch_account_arguments() {
    let missing: Vec<Vec<String>> = subsets(&js_names(fields::INSTRUCTION))
        .into_iter()
        .filter(|selected| {
            !fields::instruction_query_columns(selected, true)
                .unwrap()
                .contains(&"account_arguments")
        })
        .collect();
    assert_eq!(missing, Vec::<Vec<String>>::new());
}

/// SF3: the block field mask and the handler block table name the same
/// fields (bar the transaction counts, which no column carries), and every
/// mask, high bits included, yields the columns of the fields it sets.
/// Exhaustive over all 2^8 masks, then with every high bit set.
#[test]
fn svm_block_masks_yield_their_fields_columns() {
    use strum::VariantArray;
    let mut field_names: Vec<&str> = SvmBlockField::VARIANTS
        .iter()
        .filter(|f| SvmBlockField::TRANSACTION_COUNTS_MASK & (1 << (**f as u32)) == 0)
        .map(|f| f.name())
        .collect();
    let mut table_names = js_names(fields::BLOCK);
    field_names.sort_unstable();
    table_names.sort_unstable();
    assert_eq!(field_names, table_names);

    let wrong: Vec<u64> = (0u64..256)
        .flat_map(|mask| [mask, mask | !0xff])
        .filter(|mask| {
            let selected: Vec<String> = SvmBlockField::VARIANTS
                .iter()
                .filter(|f| {
                    mask & (1 << (**f as u32)) != 0
                        && SvmBlockField::TRANSACTION_COUNTS_MASK & (1 << (**f as u32)) == 0
                })
                .map(|f| f.name().to_string())
                .collect();
            fields::block_mask_columns(*mask).ok()
                != Some(reference_columns(&[], fields::BLOCK, &selected))
        })
        .collect();
    assert_eq!(wrong, Vec::<u64>::new());
}

// --- SVM matching and selection ------------------------------------------

const PROG_A: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const PROG_B: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ACCOUNTS: [&str; 3] = [
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "So11111111111111111111111111111111111111112",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
];
const PREFIXES: [&[u8]; 8] = [
    &[],
    &[1],
    &[1, 2],
    &[1, 2, 3],
    &[1, 2, 3, 4],
    &[1, 2, 3, 4, 5],
    &[1, 2, 3, 4, 5, 6, 7, 8, 9],
    &[2],
];

/// SM1: the wire filters on the longest of d8/d4/d2/d1 that fits inside
/// the instruction's prefix, and on that prefix's leading bytes. Exhaustive
/// over prefixes of 0..=12 bytes.
#[test]
fn svm_wire_prefix_is_the_longest_dn_inside_the_prefix() {
    let observed: Vec<(usize, Vec<String>)> = (0..=12u8)
        .map(|len| {
            let prefix: Vec<u8> = (1..=len).collect();
            let program = SvmProgramInput {
                name: "PA".to_string(),
                program_id: PROG_A.to_string(),
                defined_types_json: None,
                instructions: vec![SvmInstructionInput {
                    name: "I".to_string(),
                    discriminator: Some(crate::hex::to_hex(&prefix)),
                    args_json: None,
                    registrations: vec![svm_registration(0, true, None, vec![])],
                }],
            };
            let store = svm_store(&[("PA", &[])]);
            let built = SvmSelectionBuilder::from_programs(&[program], &store.handle().read())
                .unwrap()
                .build(&[0])
                .unwrap();
            let s = &built.instruction_selections[0];
            let dn: Vec<String> = [&s.d1, &s.d2, &s.d4, &s.d8]
                .into_iter()
                .flatten()
                .cloned()
                .collect();
            (usize::from(len), dn)
        })
        .collect();
    let expected: Vec<(usize, Vec<String>)> = (0..=12usize)
        .map(|len| {
            let wire = [8, 4, 2, 1].into_iter().find(|n| len >= *n).unwrap_or(0);
            let bytes: Vec<u8> = (1..=u8::try_from(wire).unwrap()).collect();
            let dn = if wire == 0 {
                vec![]
            } else {
                vec![crate::hex::to_hex(&bytes)]
            };
            (len, dn)
        })
        .collect();
    assert_eq!(observed, expected);
}

fn svm_registration(
    index: i64,
    is_wildcard: bool,
    is_inner: Option<bool>,
    account_filters: Vec<Vec<SvmAccountFilterInput>>,
) -> SvmOnEventRegistrationInput {
    SvmOnEventRegistrationInput {
        index,
        is_wildcard,
        start_block: None,
        is_inner,
        account_filters,
        transaction_fields: vec![],
        block_fields: vec![],
        account_activity_fields: vec![],
        log_fields: vec![],
        instruction_fields: vec![],
    }
}

/// (position, which of `ACCOUNTS`) filters, OR-ed groups of AND-ed filters.
type FilterSpec = Vec<Vec<(i64, Vec<usize>)>>;
/// (program, prefix, wildcard, is_inner, filters).
type SvmRegSpec = (usize, usize, bool, Option<bool>, FilterSpec);

/// (program, prefix, suffix bytes, accounts, is_inner) of one call.
type SvmCall = (usize, usize, Vec<u8>, Vec<usize>, bool);
type SvmCase = (Vec<SvmRegSpec>, Vec<bool>, SvmCall);

fn svm_case() -> impl Strategy<Value = SvmCase> {
    let filter = (0i64..3, prop::collection::vec(0usize..3, 0..3));
    let groups = prop::collection::vec(prop::collection::vec(filter, 0..3), 0..3);
    (
        prop::collection::vec(
            (
                0usize..2,
                0usize..PREFIXES.len(),
                any::<bool>(),
                prop::option::of(any::<bool>()),
                groups,
            ),
            1..6,
        ),
        prop::collection::vec(any::<bool>(), 6),
        (
            0usize..2,
            0usize..PREFIXES.len(),
            prop::collection::vec(0u8..4, 0..3),
            prop::collection::vec(0usize..3, 0..4),
            any::<bool>(),
        ),
    )
}

fn svm_selection_accepts(
    s: &hypersync_solana_net_types::query::InstructionSelection,
    view: &InstructionView,
) -> bool {
    let dn = |filter: &[String], n: usize| {
        filter.is_empty()
            || view
                .data
                .get(..n)
                .is_some_and(|head| filter.contains(&crate::hex::to_hex(head)))
    };
    let accounts = [
        &s.a0, &s.a1, &s.a2, &s.a3, &s.a4, &s.a5, &s.a6, &s.a7, &s.a8, &s.a9,
    ];
    s.executing_account
        .iter()
        .any(|a| a.to_string() == view.program_id)
        && dn(&s.d1, 1)
        && dn(&s.d2, 2)
        && dn(&s.d4, 4)
        && dn(&s.d8, 8)
        && accounts.iter().enumerate().all(|(position, filter)| {
            filter.is_empty()
                || view
                    .accounts
                    .get(position)
                    .is_some_and(|account| filter.iter().any(|a| a.to_string() == *account))
        })
        && s.is_inner.is_none_or(|inner| inner == view.is_inner)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// SM2: the instruction query fetches every call some selected
    /// registration matches: discriminator prefix (whatever its length),
    /// program, `isInner` and account filters (including repeated positions
    /// in one group and empty value lists) all over-fetch, never under-fetch.
    #[test]
    fn svm_selection_fetches_everything_matching_accepts(
        (specs, picked, (program, prefix, suffix, accounts, is_inner)) in svm_case()
    ) {
        let program_ids = [PROG_A, PROG_B];
        let programs: Vec<SvmProgramInput> = (0..2)
            .map(|p| SvmProgramInput {
                name: format!("P{p}"),
                program_id: program_ids[p].to_string(),
                defined_types_json: None,
                instructions: specs
                    .iter()
                    .enumerate()
                    .filter(|(_, spec)| spec.0 == p)
                    .map(|(i, (_, prefix, wildcard, is_inner, filters))| SvmInstructionInput {
                        name: format!("I{i}"),
                        discriminator: Some(crate::hex::to_hex(PREFIXES[*prefix])),
                        args_json: None,
                        registrations: vec![svm_registration(
                            i64::try_from(i).unwrap(),
                            *wildcard,
                            *is_inner,
                            filters
                                .iter()
                                .map(|group| {
                                    group
                                        .iter()
                                        .map(|(position, values)| SvmAccountFilterInput {
                                            position: *position,
                                            values: values.iter().map(|v| ACCOUNTS[*v].to_string()).collect(),
                                        })
                                        .collect()
                                })
                                .collect(),
                        )],
                    })
                    .collect(),
            })
            .collect();
        // P0 owns its program id; P1 is wildcard-only.
        let store = svm_store(&[("P0", &[PROG_A]), ("P1", &[])]);
        let guard = store.handle();
        let inner = guard.read();
        let indexes: Vec<i64> = (0..specs.len())
            .filter(|i| picked[*i])
            .map(|i| i64::try_from(i).unwrap())
            .collect();
        let built = SvmSelectionBuilder::from_programs(&programs, &inner)
            .unwrap()
            .build(&indexes)
            .unwrap();
        let data: Vec<u8> = PREFIXES[prefix].iter().copied().chain(suffix).collect();
        let view = InstructionView {
            slot: 0,
            transaction_index: 0,
            path: 0,
            program_id: program_ids[program],
            accounts: accounts.iter().map(|a| ACCOUNTS[*a].to_string()).collect(),
            data: &data,
            is_inner,
            logs: None,
        };
        let matched = built.instructions.iter().any(|selected| {
            selected.instruction.matches(&view)
                && selected
                    .registrations
                    .iter()
                    .any(|reg| reg.matches_scope(&selected.instruction, &view, &inner))
        });
        let fetched = built
            .instruction_selections
            .iter()
            .any(|s| svm_selection_accepts(s, &view));
        prop_assert!(!matched || fetched, "a matched call is not fetched");
    }
}
