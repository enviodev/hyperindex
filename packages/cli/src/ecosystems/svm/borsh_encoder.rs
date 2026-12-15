//! The inverse of `borsh_decoder`: instruction args, as a handler would
//! receive them, back to the Borsh bytes that decode to them. `simulate`
//! builds instruction data with it, so a simulated call goes through the
//! decoder a fetched one does. An arg the value leaves out takes its type's
//! zero value, as a simulated EVM event's params do.

use hypersync_client_solana::decode::{
    FieldType as SvmFieldType, NamedField as UpstreamNamedField,
};
use serde_json::Value;

use super::borsh_decoder::{ArgsSchema, DefinedTypes};
use crate::ecosystems::simulated_value::{
    ValueError, ValueResult, array, at_index, at_key, boolean, bytes, expected, fixed_bytes,
    object, shown, signed, text, unsigned,
};

impl ArgsSchema {
    /// The bytes after the instruction's data prefix for `args`.
    /// Args left out (null) are all zero values.
    pub(crate) fn encode(&self, args: &Value) -> ValueResult<Vec<u8>> {
        let mut out = Vec::new();
        let empty = Value::Object(serde_json::Map::new());
        let args = if args.is_null() { &empty } else { args };
        write_struct(&self.fields, &self.defined_types, args, &mut out)?;
        Ok(out)
    }
}

fn write_struct(
    fields: &[UpstreamNamedField],
    defined_types: &DefinedTypes,
    value: &Value,
    out: &mut Vec<u8>,
) -> ValueResult<()> {
    let entries = object(value)?;
    for field in fields {
        at_key(&field.name, || match entries.get(&field.name) {
            Some(value) => write_value(&field.ty, defined_types, value, out),
            None => write_default(&field.ty, defined_types, out),
        })?;
    }
    Ok(())
}

fn length_prefix(len: usize, out: &mut Vec<u8>) -> ValueResult<()> {
    let len = u32::try_from(len)
        .map_err(|_| ValueError::new(format!("{len} items are past what Borsh can count")))?;
    out.extend_from_slice(&len.to_le_bytes());
    Ok(())
}

fn defined<'a>(defined_types: &'a DefinedTypes, name: &str) -> ValueResult<&'a SvmFieldType> {
    defined_types
        .get(name)
        .ok_or_else(|| ValueError::new(format!("the program defines no type {name}")))
}

/// The low `width` bytes of a signed value, little-endian.
fn signed_le(value: &Value, width: usize) -> ValueResult<Vec<u8>> {
    let (negative, magnitude) = signed(value, width * 8)?;
    let magnitude = magnitude.to::<u128>();
    let twos = if negative {
        magnitude.wrapping_neg()
    } else {
        magnitude
    };
    Ok(twos.to_le_bytes()[..width].to_vec())
}

fn unsigned_le(value: &Value, width: usize) -> ValueResult<Vec<u8>> {
    Ok(unsigned(value, width * 8)?.to_le_bytes::<32>()[..width].to_vec())
}

fn number(value: &Value) -> ValueResult<f64> {
    value.as_f64().ok_or_else(|| expected("a number", value))
}

fn write_value(
    ty: &SvmFieldType,
    defined_types: &DefinedTypes,
    value: &Value,
    out: &mut Vec<u8>,
) -> ValueResult<()> {
    match ty {
        SvmFieldType::Bool => out.push(u8::from(boolean(value)?)),
        SvmFieldType::U8 => out.extend(unsigned_le(value, 1)?),
        SvmFieldType::U16 => out.extend(unsigned_le(value, 2)?),
        SvmFieldType::U32 => out.extend(unsigned_le(value, 4)?),
        SvmFieldType::U64 => out.extend(unsigned_le(value, 8)?),
        SvmFieldType::U128 => out.extend(unsigned_le(value, 16)?),
        SvmFieldType::I8 => out.extend(signed_le(value, 1)?),
        SvmFieldType::I16 => out.extend(signed_le(value, 2)?),
        SvmFieldType::I32 => out.extend(signed_le(value, 4)?),
        SvmFieldType::I64 => out.extend(signed_le(value, 8)?),
        SvmFieldType::I128 => out.extend(signed_le(value, 16)?),
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a non-finite f32 is caught below; any finite f64 rounds to f32"
        )]
        SvmFieldType::F32 => {
            let narrowed = number(value)? as f32;
            if !narrowed.is_finite() {
                return Err(ValueError::new(format!(
                    "{} does not fit in f32",
                    shown(value)
                )));
            }
            out.extend_from_slice(&narrowed.to_le_bytes());
        }
        SvmFieldType::F64 => out.extend_from_slice(&number(value)?.to_le_bytes()),
        SvmFieldType::String => {
            let text = text(value)?;
            length_prefix(text.len(), out)?;
            out.extend_from_slice(text.as_bytes());
        }
        SvmFieldType::Pubkey => {
            let text = text(value)?;
            let decoded = bs58::decode(text)
                .into_vec()
                .ok()
                .filter(|decoded| decoded.len() == 32)
                .ok_or_else(|| ValueError::new(format!("{text:?} is not a base58 pubkey")))?;
            out.extend(decoded);
        }
        SvmFieldType::Option(inner) => {
            if value.is_null() {
                out.push(0);
            } else {
                out.push(1);
                write_value(inner, defined_types, value, out)?;
            }
        }
        SvmFieldType::Bytes => {
            let decoded = bytes(value)?;
            length_prefix(decoded.len(), out)?;
            out.extend(decoded);
        }
        SvmFieldType::Vec(inner) if matches!(**inner, SvmFieldType::U8) => {
            let decoded = bytes(value)?;
            length_prefix(decoded.len(), out)?;
            out.extend(decoded);
        }
        SvmFieldType::Array { ty, len } if matches!(**ty, SvmFieldType::U8) => {
            out.extend(fixed_bytes(value, *len)?);
        }
        SvmFieldType::Vec(inner) => {
            let items = array(value)?;
            length_prefix(items.len(), out)?;
            for (index, item) in items.iter().enumerate() {
                at_index(index, || write_value(inner, defined_types, item, out))?;
            }
        }
        SvmFieldType::Array { ty: inner, len } => {
            let items = array(value)?;
            if items.len() != *len {
                return Err(ValueError::new(format!(
                    "expected an array of {len} items, got {}",
                    items.len()
                )));
            }
            for (index, item) in items.iter().enumerate() {
                at_index(index, || write_value(inner, defined_types, item, out))?;
            }
        }
        SvmFieldType::Struct(fields) => write_struct(fields, defined_types, value, out)?,
        SvmFieldType::Enum(variants) => {
            let (name, body) = match value {
                Value::String(name) => (name.as_str(), None),
                Value::Object(entries) if entries.len() == 1 => {
                    let (name, body) = entries.iter().next().expect("one entry");
                    (name.as_str(), Some(body))
                }
                Value::Null
                | Value::Bool(_)
                | Value::Number(_)
                | Value::Array(_)
                | Value::Object(_) => {
                    return Err(expected(
                        "a variant name, or an object with the variant as its one key",
                        value,
                    ));
                }
            };
            let (position, variant) = variants
                .iter()
                .enumerate()
                .find(|(_, variant)| variant.name == name)
                .ok_or_else(|| {
                    let names: Vec<&str> = variants
                        .iter()
                        .map(|variant| variant.name.as_str())
                        .collect();
                    ValueError::new(format!(
                        "{name:?} is not a variant of this enum; its variants are {}",
                        names.join(", ")
                    ))
                })?;
            out.push(u8::try_from(position).map_err(|_| {
                ValueError::new("an enum of more than 256 variants has no Borsh tag")
            })?);
            match (variant.fields.as_deref(), body) {
                (None | Some([]), None) => {}
                (Some(fields), Some(body)) => {
                    at_key(name, || write_struct(fields, defined_types, body, out))?
                }
                (Some(fields), None) => {
                    for field in fields {
                        write_default(&field.ty, defined_types, out)?;
                    }
                }
                (None, Some(_)) => {
                    return Err(ValueError::new(format!(
                        "variant {name} carries no fields; write it as the string {name:?}"
                    )));
                }
            }
        }
        SvmFieldType::Defined(name) => {
            write_value(defined(defined_types, name)?, defined_types, value, out)?
        }
    }
    Ok(())
}

/// The zero value of `ty`: false, zero, empty, the first enum variant.
fn write_default(
    ty: &SvmFieldType,
    defined_types: &DefinedTypes,
    out: &mut Vec<u8>,
) -> ValueResult<()> {
    let zeros = |out: &mut Vec<u8>, len: usize| out.resize(out.len() + len, 0);
    match ty {
        SvmFieldType::Bool | SvmFieldType::U8 | SvmFieldType::I8 | SvmFieldType::Option(_) => {
            zeros(out, 1)
        }
        SvmFieldType::U16 | SvmFieldType::I16 => zeros(out, 2),
        SvmFieldType::U32
        | SvmFieldType::I32
        | SvmFieldType::F32
        | SvmFieldType::String
        | SvmFieldType::Bytes
        | SvmFieldType::Vec(_) => zeros(out, 4),
        SvmFieldType::U64 | SvmFieldType::I64 | SvmFieldType::F64 => zeros(out, 8),
        SvmFieldType::U128 | SvmFieldType::I128 => zeros(out, 16),
        SvmFieldType::Pubkey => zeros(out, 32),
        SvmFieldType::Array { ty, len } => {
            for _ in 0..*len {
                write_default(ty, defined_types, out)?;
            }
        }
        SvmFieldType::Struct(fields) => {
            for field in fields {
                write_default(&field.ty, defined_types, out)?;
            }
        }
        SvmFieldType::Enum(variants) => {
            out.push(0);
            for field in variants
                .first()
                .and_then(|v| v.fields.as_deref())
                .unwrap_or(&[])
            {
                write_default(&field.ty, defined_types, out)?;
            }
        }
        SvmFieldType::Defined(name) => {
            write_default(defined(defined_types, name)?, defined_types, out)?
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use hypersync_client_solana::decode::EnumVariant;
    use proptest::prelude::*;
    use serde_json::{Value, json};

    use super::*;
    use crate::ecosystems::simulated_value::test_json;
    use crate::js_value::test_value::JsValue;

    fn field_type() -> impl Strategy<Value = SvmFieldType> {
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
        ];
        leaf.prop_recursive(3, 24, 4, |inner| {
            let named = |inner: BoxedStrategy<SvmFieldType>| {
                prop::collection::vec(inner, 0..4).prop_map(|types| {
                    types
                        .into_iter()
                        .enumerate()
                        .map(|(i, ty)| UpstreamNamedField {
                            name: format!("f{i}"),
                            ty,
                        })
                        .collect::<Vec<_>>()
                })
            };
            let boxed = inner.clone().prop_map(Box::new);
            prop_oneof![
                boxed.clone().prop_map(SvmFieldType::Option),
                boxed.clone().prop_map(SvmFieldType::Vec),
                (boxed, 0usize..4).prop_map(|(ty, len)| SvmFieldType::Array { ty, len }),
                named(inner.clone().boxed()).prop_map(SvmFieldType::Struct),
                prop::collection::vec(prop::option::of(named(inner.boxed())), 1..4).prop_map(
                    |variants| SvmFieldType::Enum(
                        variants
                            .into_iter()
                            .enumerate()
                            .map(|(i, fields)| EnumVariant {
                                name: format!("V{i}"),
                                fields,
                            })
                            .collect()
                    )
                ),
            ]
        })
    }

    fn defined_types() -> DefinedTypes {
        DefinedTypes::from([(
            "Mode".to_string(),
            SvmFieldType::Enum(vec![
                EnumVariant {
                    name: "In".to_string(),
                    fields: None,
                },
                EnumVariant {
                    name: "Out".to_string(),
                    fields: Some(vec![UpstreamNamedField {
                        name: "limit".to_string(),
                        ty: SvmFieldType::U64,
                    }]),
                },
            ]),
        )])
    }

    fn bigint(negative: bool, magnitude: u128) -> Value {
        json!(format!(
            "{}{magnitude}",
            if negative && magnitude != 0 { "-" } else { "" }
        ))
    }

    /// A value of `ty` as JavaScript forwards it.
    fn value_of(ty: &SvmFieldType) -> BoxedStrategy<Value> {
        let num = |value: f64| json!(value);
        match ty {
            SvmFieldType::Bool => any::<bool>().prop_map(|b| json!(b)).boxed(),
            SvmFieldType::U8 => any::<u8>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::U16 => any::<u16>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::U32 => any::<u32>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::I8 => any::<i8>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::I16 => any::<i16>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::I32 => any::<i32>().prop_map(move |v| num(f64::from(v))).boxed(),
            SvmFieldType::F32 => any::<f32>()
                .prop_filter("finite", |v| v.is_finite())
                .prop_map(move |v| num(f64::from(v)))
                .boxed(),
            SvmFieldType::F64 => any::<f64>()
                .prop_filter("finite", |v| v.is_finite())
                .prop_map(num)
                .boxed(),
            SvmFieldType::U64 => any::<u64>()
                .prop_map(|v| bigint(false, u128::from(v)))
                .boxed(),
            SvmFieldType::U128 => any::<u128>().prop_map(|v| bigint(false, v)).boxed(),
            SvmFieldType::I64 => any::<i64>()
                .prop_map(|v| bigint(v < 0, u128::from(v.unsigned_abs())))
                .boxed(),
            SvmFieldType::I128 => any::<i128>()
                .prop_map(|v| bigint(v < 0, v.unsigned_abs()))
                .boxed(),
            SvmFieldType::String => any::<String>().prop_map(|s| json!(s)).boxed(),
            SvmFieldType::Bytes => prop::collection::vec(any::<u8>(), 0..6)
                .prop_map(|b| json!(format!("0x{}", faster_hex::hex_string(&b))))
                .boxed(),
            SvmFieldType::Pubkey => any::<[u8; 32]>()
                .prop_map(|b| json!(bs58::encode(b).into_string()))
                .boxed(),
            SvmFieldType::Option(inner) => prop_oneof![Just(Value::Null), value_of(inner)].boxed(),
            SvmFieldType::Vec(inner) if matches!(**inner, SvmFieldType::U8) => {
                value_of(&SvmFieldType::Bytes)
            }
            SvmFieldType::Array { ty, len } if matches!(**ty, SvmFieldType::U8) => {
                prop::collection::vec(any::<u8>(), *len)
                    .prop_map(|b| json!(format!("0x{}", faster_hex::hex_string(&b))))
                    .boxed()
            }
            SvmFieldType::Vec(inner) => prop::collection::vec(value_of(inner), 0..3)
                .prop_map(Value::Array)
                .boxed(),
            SvmFieldType::Array { ty, len } => prop::collection::vec(value_of(ty), *len)
                .prop_map(Value::Array)
                .boxed(),
            SvmFieldType::Struct(fields) => struct_of(fields),
            SvmFieldType::Enum(variants) => {
                let cases: Vec<BoxedStrategy<Value>> = variants
                    .iter()
                    .map(|variant| {
                        let name = variant.name.clone();
                        match variant.fields.as_deref() {
                            None | Some([]) => Just(json!(name)).boxed(),
                            Some(fields) => struct_of(fields)
                                .prop_map(move |body| json!({ name.clone(): body }))
                                .boxed(),
                        }
                    })
                    .collect();
                prop::strategy::Union::new(cases).boxed()
            }
            SvmFieldType::Defined(name) => value_of(&defined_types()[name]),
        }
    }

    fn struct_of(fields: &[UpstreamNamedField]) -> BoxedStrategy<Value> {
        let names: Vec<String> = fields.iter().map(|field| field.name.clone()).collect();
        fields
            .iter()
            .map(|field| value_of(&field.ty))
            .collect::<Vec<_>>()
            .prop_map(move |values| Value::Object(names.iter().cloned().zip(values).collect()))
            .boxed()
    }

    fn schema(fields: Vec<UpstreamNamedField>) -> ArgsSchema {
        ArgsSchema {
            prefix_len: 0,
            fields,
            defined_types: Arc::new(defined_types()),
        }
    }

    fn decoded(schema: &ArgsSchema, data: &[u8]) -> Option<Value> {
        schema
            .decode(data)
            .map(|tape| test_json::of(&JsValue::of(&tape)))
    }

    fn args_with_value() -> impl Strategy<Value = (Vec<UpstreamNamedField>, Value)> {
        prop::collection::vec(field_type(), 0..4).prop_flat_map(|types| {
            let fields: Vec<UpstreamNamedField> = types
                .into_iter()
                .enumerate()
                .map(|(i, ty)| UpstreamNamedField {
                    name: format!("a{i}"),
                    ty,
                })
                .collect();
            (Just(fields.clone()), struct_of(&fields))
        })
    }

    // An arg left out takes its type's zero value: the first enum variant for a
    // `Defined` enum, `null` for an `Option`, the zero of each other type.
    #[test]
    fn omitted_args_take_their_zero_value() {
        let fields = vec![
            UpstreamNamedField {
                name: "flag".into(),
                ty: SvmFieldType::Bool,
            },
            UpstreamNamedField {
                name: "small".into(),
                ty: SvmFieldType::U8,
            },
            UpstreamNamedField {
                name: "big".into(),
                ty: SvmFieldType::U64,
            },
            UpstreamNamedField {
                name: "text".into(),
                ty: SvmFieldType::String,
            },
            UpstreamNamedField {
                name: "blob".into(),
                ty: SvmFieldType::Bytes,
            },
            UpstreamNamedField {
                name: "maybe".into(),
                ty: SvmFieldType::Option(Box::new(SvmFieldType::U8)),
            },
            UpstreamNamedField {
                name: "account".into(),
                ty: SvmFieldType::Pubkey,
            },
            UpstreamNamedField {
                name: "mode".into(),
                ty: SvmFieldType::Defined("Mode".into()),
            },
        ];
        let schema = schema(fields);
        let data = schema.encode(&json!({})).unwrap();
        assert_eq!(
            decoded(&schema, &data),
            Some(json!({
                "flag": false,
                "small": 0.0,
                "big": "0",
                "text": "",
                "blob": "0x",
                "maybe": null,
                "account": "11111111111111111111111111111111",
                "mode": "In",
            }))
        );
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2000))]

        #[test]
        fn decodes_what_it_encodes((fields, args) in args_with_value()) {
            let schema = schema(fields);
            let data = schema.encode(&args).unwrap();
            prop_assert_eq!(decoded(&schema, &data), Some(args));
        }

        // An arg left out, for any schema, still produces data the decoder reads.
        #[test]
        fn encodes_left_out_args_as_decodable_zero_values(types in prop::collection::vec(field_type(), 0..4)) {
            let fields: Vec<UpstreamNamedField> = types
                .into_iter()
                .enumerate()
                .map(|(i, ty)| UpstreamNamedField { name: format!("a{i}"), ty })
                .collect();
            let schema = schema(fields);
            let data = schema.encode(&json!({})).unwrap();
            prop_assert!(decoded(&schema, &data).is_some());
        }
    }

    #[test]
    fn names_the_arg_a_value_does_not_fit() {
        let schema = schema(vec![UpstreamNamedField {
            name: "amounts".to_string(),
            ty: SvmFieldType::Vec(Box::new(SvmFieldType::U64)),
        }]);
        assert_eq!(
            schema
                .encode(&json!({"amounts": ["1", "-2"]}))
                .unwrap_err()
                .describe("args"),
            "args.amounts[1]: expected an unsigned integer, got -2"
        );
    }
}
