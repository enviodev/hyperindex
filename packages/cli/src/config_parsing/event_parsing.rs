use crate::config_parsing::abi_compat::{AbiType, EventParam};
use crate::type_schema::{RecordField, TypeIdent};

/// Same as [`abi_to_type_ident`] but discards component names, using the
/// positional index (`"0"`, `"1"`, …) as the JS object key instead. Used for
/// contexts like the `eventFilter` type where component names from the ABI
/// may clash with other identifiers or where callers want a stable shape
/// regardless of ABI naming.
pub(crate) fn abi_to_type_ident_positional(ty: &AbiType) -> TypeIdent {
    match ty {
        AbiType::Uint(_) => TypeIdent::BigInt,
        AbiType::Int(_) => TypeIdent::BigInt,
        AbiType::Bool => TypeIdent::Bool,
        AbiType::Address => TypeIdent::Address,
        AbiType::Bytes => TypeIdent::Hex,
        AbiType::String => TypeIdent::String,
        AbiType::FixedBytes(_) => TypeIdent::Hex,
        AbiType::Function => {
            unreachable!("Function type should be filtered out before reaching here")
        }
        AbiType::Array(inner) => TypeIdent::Array(Box::new(abi_to_type_ident_positional(inner))),
        AbiType::FixedArray(inner, _) => {
            TypeIdent::Array(Box::new(abi_to_type_ident_positional(inner)))
        }
        AbiType::Tuple(fields) => TypeIdent::Record(
            fields
                .iter()
                .enumerate()
                .map(|(i, f)| {
                    RecordField::new(i.to_string(), abi_to_type_ident_positional(&f.kind))
                })
                .collect(),
        ),
    }
}

/// The type of `param` as its handler receives it: the decoded value, or the
/// 32-byte hash for a param the log carries as a hash.
pub(crate) fn event_param_to_type_ident(param: &EventParam) -> TypeIdent {
    if param.is_logged_as_hash() {
        TypeIdent::Hex
    } else {
        abi_to_type_ident(&param.kind)
    }
}

pub(crate) fn abi_to_type_ident(ty: &AbiType) -> TypeIdent {
    match ty {
        AbiType::Uint(_) => TypeIdent::BigInt,
        AbiType::Int(_) => TypeIdent::BigInt,
        AbiType::Bool => TypeIdent::Bool,
        AbiType::Address => TypeIdent::Address,
        AbiType::Bytes => TypeIdent::Hex,
        AbiType::String => TypeIdent::String,
        AbiType::FixedBytes(_) => TypeIdent::Hex,
        AbiType::Function => {
            unreachable!("Function type should be filtered out before reaching here")
        }
        AbiType::Array(inner) => TypeIdent::Array(Box::new(abi_to_type_ident(inner))),
        AbiType::FixedArray(inner, _) => TypeIdent::Array(Box::new(abi_to_type_ident(inner))),
        AbiType::Tuple(fields) => {
            // All tuples render as inline records so handlers can access fields
            // by key (`event.params.commonParams["funder"]`) regardless of whether
            // the ABI names them. Unnamed components fall back to their positional
            // index as the JS object key (e.g. `commonParams["0"]`). At runtime the
            // raw positional decoder output is remapped into an object via
            // `componentsToRemapper` in `EventConfigBuilder.res`.
            // `AbiTupleField` constructors normalise empty source names to `None`,
            // so `Some(_)` always carries a non-empty identifier.
            TypeIdent::Record(
                fields
                    .iter()
                    .enumerate()
                    .map(|(i, f)| {
                        let name = f.name.clone().unwrap_or_else(|| i.to_string());
                        RecordField::new(name, abi_to_type_ident(&f.kind))
                    })
                    .collect(),
            )
        }
    }
}
#[cfg(test)]
mod tests {
    use super::{AbiType, abi_to_type_ident};
    use crate::config_parsing::abi_compat::{self, AbiTupleField};
    use crate::type_schema::{RecordField, TypeIdent};

    #[test]
    fn test_record_type_array() {
        let array_string_type = AbiType::Array(Box::new(AbiType::String));

        assert_eq!(
            abi_to_type_ident(&array_string_type).to_ts_type_string(),
            "readonly string[]"
        )
    }

    #[test]
    fn test_record_type_fixed_array() {
        let array_fixed_arr_type = AbiType::FixedArray(Box::new(AbiType::String), 1);

        assert_eq!(
            abi_to_type_ident(&array_fixed_arr_type).to_ts_type_string(),
            "readonly string[]"
        )
    }

    #[test]
    fn test_bytes_params_are_hex() {
        let tuple_type = AbiType::Tuple(vec![
            AbiTupleField {
                name: Some("data".to_string()),
                kind: AbiType::Bytes,
            },
            AbiTupleField {
                name: Some("key".to_string()),
                kind: AbiType::FixedBytes(32),
            },
            AbiTupleField {
                name: Some("label".to_string()),
                kind: AbiType::String,
            },
        ]);

        assert_eq!(
            abi_to_type_ident(&tuple_type).to_ts_type_string(),
            "{ readonly data: Hex; readonly key: Hex; readonly label: string }"
        );
    }

    #[test]
    fn test_record_type_unnamed_tuple_uses_positional_keys() {
        let tuple_type = AbiType::Tuple(vec![
            AbiTupleField {
                name: None,
                kind: AbiType::String,
            },
            AbiTupleField {
                name: None,
                kind: AbiType::Uint(256),
            },
        ]);

        // Fully anonymous tuples also render as inline records: every component
        // falls back to its positional index as the JS object key so handlers
        // access fields uniformly via `["0"]` / `["1"]`.
        assert_eq!(
            abi_to_type_ident(&tuple_type).to_ts_type_string(),
            "{ readonly 0: string; readonly 1: bigint }"
        );
    }

    #[test]
    fn test_record_type_named_tuple_uses_field_names() {
        let tuple_type = AbiType::Tuple(vec![
            AbiTupleField {
                name: Some("funder".to_string()),
                kind: AbiType::Address,
            },
            AbiTupleField {
                name: Some("amount".to_string()),
                kind: AbiType::Uint(256),
            },
        ]);

        assert_eq!(
            abi_to_type_ident(&tuple_type),
            TypeIdent::Record(vec![
                RecordField::new("funder".to_string(), TypeIdent::Address),
                RecordField::new("amount".to_string(), TypeIdent::BigInt),
            ])
        );
    }

    #[test]
    fn test_record_type_mixed_named_tuple_uses_index_for_unnamed() {
        // Mixed-name tuples (some components named, others not) still render as
        // an inline record. Unnamed fields fall back to their positional index
        // as the JS object key, with no leading underscore. `AbiTupleField`
        // constructors normalise empty source names to `None`, which is what
        // the codegen relies on here.
        let tuple_type = AbiType::Tuple(vec![
            AbiTupleField {
                name: Some("funder".to_string()),
                kind: AbiType::Address,
            },
            AbiTupleField {
                name: None,
                kind: AbiType::Uint(256),
            },
            AbiTupleField {
                name: None,
                kind: AbiType::Bool,
            },
            AbiTupleField {
                name: Some("recipient".to_string()),
                kind: AbiType::Address,
            },
        ]);

        assert_eq!(
            abi_to_type_ident(&tuple_type).to_ts_type_string(),
            "{ readonly funder: Address; readonly 1: bigint; readonly 2: boolean; readonly \
             recipient: Address }"
        );
    }

    #[test]
    fn test_abi_signature_types() {
        let event = abi_compat::parse_event(
            "event MyEvent(address user, uint256 amount, (bool, address) myTuple, bytes[] myArr)",
        )
        .expect("parsing event");

        // Bare signature strings have no component names, so tuple components
        // fall back to their positional index as the JS object key.
        assert_eq!(
            event
                .inputs
                .iter()
                .map(|input| abi_to_type_ident(&input.kind).to_ts_type_string())
                .collect::<Vec<_>>(),
            vec![
                "Address",
                "bigint",
                "{ readonly 0: boolean; readonly 1: Address }",
                "readonly Hex[]",
            ]
        );
    }
}
