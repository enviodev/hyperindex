//! Executable proofs of the invariants `js_value`, `type_schema`,
//! `arrow_columns` and `allocation_counter` rely on without a type to enforce
//! them. Ids (`TL1`, `TL2`, ...) name the invariants in the audit report.

use std::sync::Arc;

use arrow::array::{BinaryArray, Int64Array, RecordBatch, UInt64Array};
use arrow::datatypes::{DataType, Field, Schema};
use proptest::prelude::*;
use ruint::aliases::U256;

use crate::allocation_counter;
use crate::arrow_columns::{bytes_at, fixed_bytes_at, typed_column, u64_at};
use crate::js_value::JsTape;
use crate::js_value::test_value::JsValue;
use crate::type_schema::{RecordField, TypeIdent};

// ── TL1-TL2: JsTape ────────────────────────────────────────────────────────

/// A value as written: `Hex` is a value written with `JsTape::hex`, read
/// back as a string.
#[derive(Clone, Debug)]
enum Written {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    BigInt(bool, Vec<u64>),
    Str(String),
    Hex(Vec<u8>),
    Bytes(Vec<u8>),
    Arr(Vec<Written>),
    Obj(Vec<(String, Written)>),
}

fn written() -> impl Strategy<Value = Written> {
    let leaf = prop_oneof![
        Just(Written::Undefined),
        Just(Written::Null),
        any::<bool>().prop_map(Written::Bool),
        any::<f64>()
            .prop_filter("NaN", |v| !v.is_nan())
            .prop_map(Written::Num),
        // Trailing zero words are allowed past the four a magnitude may use.
        (
            any::<bool>(),
            proptest::collection::vec(prop_oneof![Just(0u64), any::<u64>()], 0..=4),
            0usize..3,
        )
            .prop_map(|(negative, mut words, zeros)| {
                words.extend(std::iter::repeat_n(0, zeros));
                Written::BigInt(negative, words)
            }),
        "[a-z\\x00é]{0,5}".prop_map(Written::Str),
        proptest::collection::vec(any::<u8>(), 0..6).prop_map(Written::Hex),
        proptest::collection::vec(any::<u8>(), 0..6).prop_map(Written::Bytes),
    ];
    leaf.prop_recursive(3, 24, 4, |inner| {
        prop_oneof![
            proptest::collection::vec(inner.clone(), 0..4).prop_map(Written::Arr),
            proptest::collection::vec(("[a-z\\x00é]{0,4}", inner), 0..4).prop_map(Written::Obj),
        ]
    })
}

fn write(tape: &mut JsTape, value: &Written) {
    match value {
        Written::Undefined => tape.undefined(),
        Written::Null => tape.null(),
        Written::Bool(value) => tape.bool(*value),
        Written::Num(value) => tape.num(*value),
        Written::BigInt(negative, words) => tape.bigint(*negative, words),
        Written::Str(value) => tape.str(value),
        Written::Hex(bytes) => tape.hex(bytes),
        Written::Bytes(bytes) => tape.bytes(bytes),
        Written::Arr(items) => {
            tape.arr(items.len());
            for item in items {
                // Each element through a tape of its own, spliced in.
                let mut element = JsTape::new();
                write(&mut element, item);
                tape.embed(&element);
            }
        }
        Written::Obj(entries) => {
            tape.obj(entries.len());
            for (key, value) in entries {
                tape.key(key);
                write(tape, value);
            }
        }
    }
}

fn expected(value: &Written) -> JsValue {
    match value {
        Written::Undefined => JsValue::Undefined,
        Written::Null => JsValue::Null,
        Written::Bool(value) => JsValue::Bool(*value),
        Written::Num(value) => JsValue::Num(*value),
        Written::BigInt(negative, words) => JsValue::BigInt {
            negative: *negative,
            magnitude: U256::from_limbs_slice(&words[..words.len().min(4)]),
        },
        Written::Str(value) => JsValue::Str(value.clone()),
        Written::Hex(bytes) => JsValue::Str(format!("0x{}", faster_hex::hex_string(bytes))),
        Written::Bytes(bytes) => JsValue::Bytes(bytes.clone()),
        Written::Arr(items) => JsValue::Arr(items.iter().map(expected).collect()),
        Written::Obj(entries) => JsValue::Obj(
            entries
                .iter()
                .map(|(key, value)| (key.clone(), expected(value)))
                .collect(),
        ),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// TL1: a tape holds exactly the one value written to it and reads back
    /// as that value, nested arrays and objects included, `embed` splicing a
    /// value in place, keys holding a NUL included, a bigint's trailing zero
    /// words dropped, and `hex` reading as `0x` and lowercase hex.
    #[test]
    fn a_tape_reads_back_the_value_written(value in written()) {
        let mut tape = JsTape::new();
        write(&mut tape, &value);
        prop_assert_eq!(JsValue::of(&tape), expected(&value));
    }
}

// ── TL3-TL4: type_schema ───────────────────────────────────────────────────

fn type_ident(with_applications: bool) -> impl Strategy<Value = TypeIdent> {
    let leaf = prop_oneof![
        Just(TypeIdent::Unit),
        Just(TypeIdent::ID),
        Just(TypeIdent::Int),
        Just(TypeIdent::BigInt),
        Just(TypeIdent::Address),
        Just(TypeIdent::StrictHex),
        Just(TypeIdent::Hex),
        Just(TypeIdent::Bytes),
        Just(TypeIdent::Bool),
        Just(TypeIdent::Timestamp),
        Just(TypeIdent::GenericParam("T".into())),
    ];
    leaf.prop_recursive(4, 24, 3, move |inner| {
        let applications = if with_applications { 1 } else { 0 };
        prop_oneof![
            2 => inner.clone().prop_map(TypeIdent::array),
            2 => inner.clone().prop_map(TypeIdent::option),
            1 => proptest::collection::vec(inner.clone(), 0..3).prop_map(TypeIdent::Tuple),
            1 => proptest::collection::vec(("[a-z]{1,3}", inner.clone()), 1..3).prop_map(|fields| {
                TypeIdent::Record(fields.into_iter().map(|(name, ty)| RecordField::new(name, ty)).collect())
            }),
            applications => proptest::collection::vec(inner, 0..3).prop_map(|type_params| {
                TypeIdent::TypeApplication { name: "Applied".into(), type_params }
            }),
        ]
    })
}

/// Whether `text` holds a `|` outside every bracket.
fn has_top_level_union(text: &str) -> bool {
    let mut depth = 0i32;
    for c in text.chars() {
        match c {
            '(' | '[' | '{' | '<' => depth += 1,
            ')' | ']' | '}' | '>' => depth -= 1,
            '|' if depth == 0 => return true,
            _ => {}
        }
    }
    false
}

/// Every `Array` node, rendered as `readonly E[]`, parenthesizes `E` when
/// it is a union or itself starts with `readonly`, the cases TypeScript
/// would otherwise parse differently or reject (TS1354).
fn arrays_bind_their_element(ident: &TypeIdent, render: &dyn Fn(&TypeIdent) -> String) -> bool {
    let children: Vec<&TypeIdent> = match ident {
        TypeIdent::Array(inner) | TypeIdent::Option(inner) => vec![inner],
        TypeIdent::Tuple(items) => items.iter().collect(),
        TypeIdent::Record(fields) => fields.iter().map(|f| &f.type_ident).collect(),
        TypeIdent::TypeApplication { type_params, .. } => type_params.iter().collect(),
        TypeIdent::Unit
        | TypeIdent::ID
        | TypeIdent::Int
        | TypeIdent::Float
        | TypeIdent::BigInt
        | TypeIdent::BigDecimal
        | TypeIdent::Address
        | TypeIdent::String
        | TypeIdent::StrictHex
        | TypeIdent::Hex
        | TypeIdent::Bytes
        | TypeIdent::Json
        | TypeIdent::Bool
        | TypeIdent::Unknown
        | TypeIdent::Timestamp
        | TypeIdent::SchemaEnum(_)
        | TypeIdent::GenericParam(_) => Vec::new(),
    };
    let here = match ident {
        TypeIdent::Array(inner) => {
            let element = render(inner);
            let rendered = render(ident);
            let needs = has_top_level_union(&element) || element.starts_with("readonly");
            let want = if needs {
                format!("readonly ({element})[]")
            } else {
                format!("readonly {element}[]")
            };
            rendered == want
        }
        TypeIdent::Option(_)
        | TypeIdent::Tuple(_)
        | TypeIdent::Record(_)
        | TypeIdent::TypeApplication { .. }
        | TypeIdent::Unit
        | TypeIdent::ID
        | TypeIdent::Int
        | TypeIdent::Float
        | TypeIdent::BigInt
        | TypeIdent::BigDecimal
        | TypeIdent::Address
        | TypeIdent::String
        | TypeIdent::StrictHex
        | TypeIdent::Hex
        | TypeIdent::Bytes
        | TypeIdent::Json
        | TypeIdent::Bool
        | TypeIdent::Unknown
        | TypeIdent::Timestamp
        | TypeIdent::SchemaEnum(_)
        | TypeIdent::GenericParam(_) => true,
    };
    here && children
        .into_iter()
        .all(|child| arrays_bind_their_element(child, render))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// TL3: without a type application, rendering with a namespace and
    /// without one agree: only an application names something in it.
    #[test]
    fn namespaced_rendering_differs_only_for_applications(ident in type_ident(false)) {
        prop_assert_eq!(ident.to_ts_type_string_with_namespace("Ns"), ident.to_ts_type_string());
    }

    /// TL4: both renderings parenthesize an array's element exactly when
    /// it is a union or an array itself.
    #[test]
    fn an_array_binds_its_whole_element(ident in type_ident(true)) {
        let plain = |i: &TypeIdent| i.to_ts_type_string();
        let namespaced = |i: &TypeIdent| i.to_ts_type_string_with_namespace("Ns");
        prop_assert_eq!(
            (arrays_bind_their_element(&ident, &plain), arrays_bind_their_element(&ident, &namespaced)),
            (true, true)
        );
    }
}

// ── TL5: arrow_columns ─────────────────────────────────────────────────────

/// A row as `fixed_bytes_at` (an error as `Err(())`), `bytes_at`, `u64_at`
/// and `bytes_at` on a missing column read it.
type RowRead = (
    Result<Option<Vec<u8>>, ()>,
    Option<Vec<u8>>,
    Option<u64>,
    Option<Vec<u8>>,
);

/// TL5: a column the batch lacks reads as null in every row and one of
/// another type is an error; `fixed_bytes_at` passes nulls and values of
/// exactly the length and refuses every other length. Exhaustive over
/// lengths 0..=4 against a required length of 2, null and present.
#[test]
fn arrow_columns_read_nulls_and_refuse_wrong_shapes() {
    let values: Vec<Option<Vec<u8>>> = std::iter::once(None)
        .chain((0..=4u8).map(|len| Some(vec![7; len as usize])))
        .collect();
    let binary = BinaryArray::from_iter(values.iter().map(Option::as_deref));
    let numbers =
        UInt64Array::from_iter((0..values.len() as u64).map(|n| (n % 2 == 0).then_some(n)));
    let signed = Int64Array::from(vec![0i64; values.len()]);
    let batch = RecordBatch::try_new(
        Arc::new(Schema::new(vec![
            Field::new("bytes", DataType::Binary, true),
            Field::new("number", DataType::UInt64, true),
            Field::new("signed", DataType::Int64, false),
        ])),
        vec![Arc::new(binary), Arc::new(numbers), Arc::new(signed)],
    )
    .unwrap();
    let bytes = typed_column::<BinaryArray>(&batch, "bytes").unwrap();
    let number = typed_column::<UInt64Array>(&batch, "number").unwrap();
    let missing = typed_column::<BinaryArray>(&batch, "missing").unwrap();
    let read: Vec<RowRead> = (0..values.len())
        .map(|row| {
            (
                fixed_bytes_at(bytes, row, 2, "hash")
                    .map(|b| b.map(<[u8]>::to_vec))
                    .map_err(|_| ()),
                bytes_at(bytes, row).map(<[u8]>::to_vec),
                u64_at(number, row),
                bytes_at(missing, row).map(<[u8]>::to_vec),
            )
        })
        .collect();
    let expected: Vec<_> = values
        .iter()
        .enumerate()
        .map(|(row, value)| {
            (
                match value {
                    Some(v) if v.len() != 2 => Err(()),
                    other => Ok(other.clone()),
                },
                value.clone(),
                (row % 2 == 0).then_some(row as u64),
                None,
            )
        })
        .collect();
    assert_eq!(
        (read, typed_column::<UInt64Array>(&batch, "signed").is_err()),
        (expected, true)
    );
}

// ── TL6: allocation_counter ────────────────────────────────────────────────

/// TL6: on a counted thread, an allocation of `n` bytes counts once, adds
/// `n` to the bytes allocated and lifts the peak by at least `n`; another
/// thread's allocations count nowhere.
#[test]
fn the_allocation_counter_counts_only_counted_threads() {
    const SIZE: usize = 1 << 16;
    let _exclusive = allocation_counter::measure_exclusively();
    allocation_counter::reset();
    std::thread::spawn(|| std::hint::black_box(vec![1u8; SIZE]))
        .join()
        .unwrap();
    let uncounted = allocation_counter::totals();
    let counted = std::thread::spawn(|| {
        allocation_counter::count_this_thread();
        allocation_counter::reset();
        drop(std::hint::black_box(vec![1u8; SIZE]));
        allocation_counter::totals()
    })
    .join()
    .unwrap();
    assert_eq!(
        (
            uncounted,
            counted.allocations,
            counted.allocated_bytes,
            counted.peak_live_bytes >= SIZE as u64,
        ),
        (
            allocation_counter::AllocationTotals {
                allocations: 0,
                allocated_bytes: 0,
                peak_live_bytes: 0,
            },
            1,
            SIZE as u64,
            true,
        )
    );
}
