//! An event's params, as a handler would receive them, back to the topics and
//! data of a log that decodes to them. `simulate` builds logs with it, so a
//! simulated event goes through the matcher and decoder a fetched one does. A
//! param the value leaves out takes its type's zero value.

use alloy_dyn_abi::{DynSolType, DynSolValue};
use alloy_primitives::{Address, FixedBytes, I256, U256};
use serde_json::Value;

use super::registration::ParamMeta;
use super::topic_encoding::{coerce_json_value, topic_of};
use crate::ecosystems::simulated_value::{
    array, at_index, at_key, expected, integer, shown, ValueError, ValueResult,
};

/// A log's topics and data.
pub(crate) struct EncodedLog {
    pub(crate) topics: Vec<[u8; 32]>,
    pub(crate) data: Vec<u8>,
}

/// The log of an event with topic0 `sighash` (none for an anonymous event)
/// and `params`, carrying `values`: an object keyed by param name.
pub(crate) fn encode_log(
    sighash: Option<[u8; 32]>,
    params: &[ParamMeta],
    values: &Value,
) -> ValueResult<EncodedLog> {
    let entries = match values {
        Value::Null => serde_json::Map::new(),
        Value::Object(entries) => entries.clone(),
        other => return Err(expected("an object of params", other)),
    };
    let mut topics: Vec<[u8; 32]> = sighash.into_iter().collect();
    let mut body = Vec::new();
    for param in params {
        at_key(&param.name, || {
            let ty = DynSolType::parse(&param.abi_type).map_err(|error| {
                ValueError::new(format!("unknown ABI type {}: {error}", param.abi_type))
            })?;
            let value = match entries.get(&param.name) {
                Some(value) => to_dyn(&ty, param.components.as_deref(), value)?,
                None => zero(&ty),
            };
            if param.indexed {
                let topic = topic_of(&ty, value, &param.abi_type)
                    .map_err(|error| ValueError::new(format!("{error:#}")))?;
                topics.push(
                    topic
                        .try_into()
                        .map_err(|_| ValueError::new("a topic is 32 bytes"))?,
                );
            } else {
                body.push(value);
            }
            Ok(())
        })?;
    }
    if topics.len() > 4 {
        return Err(ValueError::new(format!(
            "a log carries at most 4 topics, this event has {}",
            topics.len()
        )));
    }
    Ok(EncodedLog {
        topics,
        data: DynSolValue::Tuple(body).abi_encode_params(),
    })
}

/// `value` as `ty`. A tuple is an array in order or, where `components`
/// names its fields, an object keyed by them.
fn to_dyn(
    ty: &DynSolType,
    components: Option<&[ParamMeta]>,
    value: &Value,
) -> ValueResult<DynSolValue> {
    match ty {
        DynSolType::Tuple(types) => match value {
            Value::Object(entries) => {
                let components = components.ok_or_else(|| {
                    ValueError::new("this tuple has unnamed fields; write it as an array")
                })?;
                types
                    .iter()
                    .zip(components)
                    .map(|(ty, component)| {
                        at_key(&component.name, || match entries.get(&component.name) {
                            Some(value) => to_dyn(ty, component.components.as_deref(), value),
                            None => Ok(zero(ty)),
                        })
                    })
                    .collect::<ValueResult<Vec<_>>>()
                    .map(DynSolValue::Tuple)
            }
            _ => {
                let values = array(value)?;
                if values.len() != types.len() {
                    return Err(ValueError::new(format!(
                        "expected a tuple of {} items, got {}",
                        types.len(),
                        values.len()
                    )));
                }
                types
                    .iter()
                    .zip(values)
                    .enumerate()
                    .map(|(index, (ty, value))| {
                        let component = components.and_then(|components| components.get(index));
                        at_index(index, || {
                            to_dyn(ty, component.and_then(|c| c.components.as_deref()), value)
                        })
                    })
                    .collect::<ValueResult<Vec<_>>>()
                    .map(DynSolValue::Tuple)
            }
        },
        // An array's components describe its element tuple.
        DynSolType::Array(element) => array(value)?
            .iter()
            .enumerate()
            .map(|(index, item)| at_index(index, || to_dyn(element, components, item)))
            .collect::<ValueResult<Vec<_>>>()
            .map(DynSolValue::Array),
        DynSolType::FixedArray(element, len) => {
            let values = array(value)?;
            if values.len() != *len {
                return Err(ValueError::new(format!(
                    "expected an array of {len} items, got {}",
                    values.len()
                )));
            }
            values
                .iter()
                .enumerate()
                .map(|(index, item)| at_index(index, || to_dyn(element, components, item)))
                .collect::<ValueResult<Vec<_>>>()
                .map(DynSolValue::FixedArray)
        }
        DynSolType::Uint(bits) => {
            let (negative, magnitude) = integer(value)?;
            if negative || magnitude.bit_len() > *bits {
                return Err(ValueError::new(format!(
                    "{} does not fit in uint{bits}",
                    shown(value)
                )));
            }
            Ok(DynSolValue::Uint(magnitude, *bits))
        }
        DynSolType::Int(bits) => {
            let (negative, magnitude) = integer(value)?;
            let limit = U256::from(1u8) << (bits - 1);
            if magnitude > limit || (!negative && magnitude == limit) {
                return Err(ValueError::new(format!(
                    "{} does not fit in int{bits}",
                    shown(value)
                )));
            }
            let signed = I256::from_raw(magnitude);
            Ok(DynSolValue::Int(
                if negative {
                    signed.wrapping_neg()
                } else {
                    signed
                },
                *bits,
            ))
        }
        leaf => coerce_json_value(leaf, value.clone())
            .map_err(|error| ValueError::new(format!("{error:#}"))),
    }
}

/// The zero value of `ty`.
fn zero(ty: &DynSolType) -> DynSolValue {
    match ty {
        DynSolType::Bool => DynSolValue::Bool(false),
        DynSolType::Int(bits) => DynSolValue::Int(I256::ZERO, *bits),
        DynSolType::Uint(bits) => DynSolValue::Uint(U256::ZERO, *bits),
        DynSolType::FixedBytes(len) => DynSolValue::FixedBytes(FixedBytes::ZERO, *len),
        DynSolType::Address => DynSolValue::Address(Address::ZERO),
        DynSolType::Function => DynSolValue::Function(Default::default()),
        DynSolType::Bytes => DynSolValue::Bytes(Vec::new()),
        DynSolType::String => DynSolValue::String(String::new()),
        DynSolType::Array(_) => DynSolValue::Array(Vec::new()),
        DynSolType::FixedArray(element, len) => {
            DynSolValue::FixedArray((0..*len).map(|_| zero(element)).collect())
        }
        DynSolType::Tuple(types) => DynSolValue::Tuple(types.iter().map(zero).collect()),
    }
}

#[cfg(test)]
mod tests {
    use alloy_dyn_abi::DynSolEvent;
    use alloy_primitives::B256;
    use serde_json::json;

    use super::*;

    fn param(name: &str, abi_type: &str, indexed: bool) -> ParamMeta {
        ParamMeta {
            name: name.to_string(),
            abi_type: abi_type.to_string(),
            indexed,
            components: None,
        }
    }

    #[test]
    fn a_log_decodes_back_to_its_params_and_fills_what_is_left_out() {
        let sighash = [7u8; 32];
        let mut details = param("details", "(string,uint8)", false);
        details.components = Some(vec![
            param("name", "string", false),
            param("rank", "uint8", false),
        ]);
        let params = vec![
            param("from", "address", true),
            param("amount", "int256", false),
            details,
            param("memo", "string", true),
        ];
        let log = encode_log(
            Some(sighash),
            &params,
            &json!({
                "from": "0x00000000000000000000000000000000000000aa",
                "amount": "-5",
                "details": {"name": "Alice"},
            }),
        )
        .unwrap();
        let event = DynSolEvent::new(
            Some(B256::from(sighash)),
            vec![DynSolType::Address, DynSolType::String],
            DynSolType::Tuple(vec![
                DynSolType::Int(256),
                DynSolType::parse("(string,uint8)").unwrap(),
            ]),
        )
        .unwrap();
        let decoded = event
            .decode_log_parts(log.topics.iter().map(|t| B256::from(*t)), &log.data)
            .unwrap();
        assert_eq!(
            (decoded.indexed[0].clone(), decoded.body),
            (
                DynSolValue::Address(Address::with_last_byte(0xaa)),
                vec![
                    DynSolValue::Int(I256::try_from(-5).unwrap(), 256),
                    DynSolValue::Tuple(vec![
                        DynSolValue::String("Alice".to_string()),
                        DynSolValue::Uint(U256::ZERO, 8),
                    ]),
                ]
            )
        );
    }

    #[test]
    fn names_the_param_a_value_does_not_fit() {
        let error = encode_log(
            None,
            &[param("amount", "uint8", false)],
            &json!({"amount": 256}),
        )
        .err()
        .unwrap();
        assert_eq!(
            error.describe("chains.1.simulate[3].params"),
            "chains.1.simulate[3].params.amount: 256 does not fit in uint8"
        );
    }
}
