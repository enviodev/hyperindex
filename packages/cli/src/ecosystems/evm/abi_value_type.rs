//! ABI types as a `where` compares them: how their values are written, and
//! where a param's value sits in a log.

use alloy_dyn_abi::{DynSolType, DynSolValue};
use alloy_primitives::U256;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

use crate::ecosystems::evm::topic_encoding::{coerce_json_value, topic_of};
use crate::ecosystems::field_conditions::{ComparedValue, NumberRange, ValueType};
use crate::ecosystems::value_filter::WordOrder;

/// What a value is compared as.
enum ComparedAs {
    /// An indexed param's topic: its value, or the hash of it for a type longer
    /// than a word.
    Topic,
    /// The value itself, as a log's data and the transactions and blocks tables
    /// hold it.
    Value,
}

pub(crate) struct AbiValueType {
    ty: DynSolType,
    name: String,
    compared_as: ComparedAs,
    /// The highest number the field takes, when below its type's own.
    highest: Option<u64>,
}

impl AbiValueType {
    fn parse(abi_type: &str, compared_as: ComparedAs) -> Result<Self> {
        Ok(AbiValueType {
            ty: DynSolType::parse(abi_type)
                .with_context(|| format!("unknown ABI type `{abi_type}`"))?,
            name: abi_type.to_string(),
            compared_as,
            highest: None,
        })
    }

    pub(crate) fn of_topic(abi_type: &str) -> Result<Self> {
        AbiValueType::parse(abi_type, ComparedAs::Topic)
    }

    pub(crate) fn of_data(abi_type: &str) -> Result<Self> {
        let value_type = AbiValueType::parse(abi_type, ComparedAs::Value)?;
        ensure!(
            !matches!(
                value_type.ty,
                DynSolType::Array(_) | DynSolType::FixedArray(..) | DynSolType::Tuple(_)
            ),
            "a non-indexed {abi_type} can't be filtered by. Check it in the handler instead"
        );
        Ok(value_type)
    }

    /// The type of a table's column.
    pub(crate) fn of_column(ty: DynSolType) -> Self {
        AbiValueType {
            name: ty.sol_type_name().into_owned(),
            ty,
            compared_as: ComparedAs::Value,
            highest: None,
        }
    }

    pub(crate) fn up_to(self, highest: u64) -> Self {
        AbiValueType {
            highest: Some(highest),
            ..self
        }
    }
}

impl ValueType for AbiValueType {
    fn name(&self) -> &str {
        &self.name
    }

    fn number_range(&self) -> Option<NumberRange> {
        let highest_of = |bits: usize| U256::MAX >> (256 - bits);
        let (order, lowest, highest) = if let DynSolType::Uint(bits) = self.ty {
            let highest = self.highest.map_or_else(|| highest_of(bits), U256::from);
            (WordOrder::Unsigned, U256::ZERO, highest)
        } else if let DynSolType::Int(bits) = self.ty {
            let highest = highest_of(bits - 1);
            // In two's complement -128 is every bit of 127 flipped.
            (WordOrder::TwosComplement, !highest, highest)
        } else {
            return None;
        };
        Some(NumberRange {
            order,
            lowest: lowest.to_be_bytes(),
            highest: highest.to_be_bytes(),
        })
    }

    fn is_address(&self) -> bool {
        self.ty == DynSolType::Address
    }

    /// A tuple is itself an array, so one given directly looks like a list of
    /// values. A single tuple is the common case, so it is tried first.
    fn is_one_value(&self, list: &Value) -> bool {
        matches!(self.ty, DynSolType::Tuple(_)) && self.read(list).is_ok()
    }

    fn read(&self, given: &Value) -> Result<ComparedValue> {
        let value = coerce_json_value(&self.ty, given.clone())?;
        if let (ComparedAs::Value, DynSolType::String | DynSolType::Bytes) =
            (&self.compared_as, &self.ty)
        {
            #[expect(
                clippy::wildcard_enum_match_arm,
                reason = "a string or bytes type coerces to a value of its own"
            )]
            return match value {
                DynSolValue::String(text) => Ok(ComparedValue::Bytes(text.into_bytes())),
                DynSolValue::Bytes(bytes) => Ok(ComparedValue::Bytes(bytes)),
                other => bail!("expected a string or bytes, got {other:?}"),
            };
        }
        Ok(ComparedValue::Word(topic_of(&self.ty, value, &self.name)?))
    }
}

/// How many words a param of `ty` takes in the fixed part of a log's data: a
/// dynamic one takes one, its offset.
pub(crate) fn data_words(abi_type: &str) -> Result<usize> {
    fn is_dynamic(ty: &DynSolType) -> bool {
        match ty {
            DynSolType::String | DynSolType::Bytes | DynSolType::Array(_) => true,
            DynSolType::FixedArray(element, _) => is_dynamic(element),
            DynSolType::Tuple(components) => components.iter().any(is_dynamic),
            DynSolType::Bool
            | DynSolType::Int(_)
            | DynSolType::Uint(_)
            | DynSolType::FixedBytes(_)
            | DynSolType::Address
            | DynSolType::Function => false,
        }
    }
    fn words(ty: &DynSolType) -> usize {
        if is_dynamic(ty) {
            return 1;
        }
        match ty {
            DynSolType::FixedArray(element, length) => length * words(element),
            DynSolType::Tuple(components) => components.iter().map(words).sum(),
            DynSolType::Bool
            | DynSolType::Int(_)
            | DynSolType::Uint(_)
            | DynSolType::FixedBytes(_)
            | DynSolType::Address
            | DynSolType::Function
            | DynSolType::String
            | DynSolType::Bytes
            | DynSolType::Array(_) => 1,
        }
    }
    Ok(words(&DynSolType::parse(abi_type).with_context(|| {
        format!("unknown ABI type `{abi_type}`")
    })?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecosystems::field_conditions::{AllowedValues, ReferencedContracts};
    use serde_json::json;

    #[test]
    fn a_filter_that_cannot_be_honoured_says_what_to_write_instead() {
        let addresses = || json!({"$addressesOf": "Token"});
        let errors: Vec<String> = [
            ("address", false, json!({"_gt": "0x01"})),
            ("string", false, json!({"_lt": "a"})),
            ("uint256", false, json!({"_gtt": "1"})),
            ("uint256", false, json!({})),
            ("uint256", false, json!({"_in": "1"})),
            ("uint256", false, json!({"_in": []})),
            ("string", false, json!([])),
            ("string", false, json!({"_in": ["a"], "_eq": "b"})),
            ("uint256", false, json!({"_lt": "0"})),
            ("uint8", false, json!({"_eq": "300"})),
            ("uint256", false, json!({"_gt": null})),
            ("address[]", false, json!(["0x01"])),
            ("uint256", false, addresses()),
            ("address", true, json!({"_gt": addresses()})),
        ]
        .into_iter()
        .map(|(abi_type, indexed, filter)| {
            let error = if indexed {
                AbiValueType::of_topic(abi_type)
            } else {
                AbiValueType::of_data(abi_type)
            }
            .and_then(|value_type| {
                AllowedValues::parse(&value_type, &filter, &mut ReferencedContracts::default())
            })
            .unwrap_err();
            format!("{error:#}")
        })
        .collect();
        const NOTHING: &str = "no value can match it, so the handler would never run. Leave it out \
                               to match any value, or return `false` from the `where` callback to \
                               skip a chain";
        assert_eq!(
            errors,
            [
                "`_gt` compares integers, and its type is address. Use `_eq` or `_in`",
                "`_lt` compares integers, and its type is string. Use `_eq` or `_in`",
                "unknown operator \"_gtt\". Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "it names no operator. Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "`_in` takes a list of values",
                NOTHING,
                NOTHING,
                NOTHING,
                NOTHING,
                "invalid value for the type uint8: Could not parse `300` as uint8",
                "invalid value for the type uint256: Expected a value compatible with uint256, \
                 received null",
                "a non-indexed address[] can't be filtered by. Check it in the handler instead",
                "`chain.Token.addresses` can only be compared with an address, and its type is \
                 uint256",
                "`chain.<Contract>.addresses` can only be the one value of `_in`, with no other \
                 operator",
            ]
        );
    }

    #[test]
    fn a_contract_s_addresses_are_taken_bare_and_in_a_list_operator() {
        let marker = json!({"$addressesOf": "Token"});
        let value_type = AbiValueType::of_topic("address").unwrap();
        let mut contracts = ReferencedContracts::default();
        let parsed = [marker.clone(), json!({"_in": marker})]
            .map(|filter| AllowedValues::parse(&value_type, &filter, &mut contracts).unwrap());
        assert_eq!(
            (parsed, contracts.names()),
            (
                [AllowedValues::AddressesOf(0), AllowedValues::AddressesOf(0)],
                &["Token".to_string()][..]
            )
        );
    }

    #[test]
    fn a_static_container_takes_each_of_its_words_and_a_dynamic_one_an_offset() {
        assert_eq!(
            [
                "uint8",
                "bytes",
                "uint256[]",
                "uint256[3]",
                "string[3]",
                "(uint8,address)[2]",
                "(uint8,string)[2]",
            ]
            .map(|abi_type| data_words(abi_type).unwrap()),
            [1, 1, 1, 3, 1, 4, 1]
        );
    }
}
