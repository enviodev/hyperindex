//! The filter a `where` gives one event param, or one transaction or block
//! field, read from its JSON against the value's ABI type.

use alloy_dyn_abi::{DynSolType, DynSolValue};
use alloy_primitives::U256;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

use crate::ecosystems::evm::log_filter::TopicFilter;
use crate::ecosystems::evm::topic_encoding::{coerce_json_value, topic_of};
use crate::ecosystems::word_filter::{ValueFilter, Word, WordConditions, WordFilter, WordOrder};

/// What stands for `chain.<Contract>.addresses` in a `where` JavaScript
/// records: the key of a one-key object whose value is the contract's name.
pub(crate) const ADDRESSES_OF: &str = "$addressesOf";

const OPERATORS: &str = "_eq, _gt, _lt, _gte, _lte, _in";
const MATCHES_NOTHING: &str = "no value can match it, so the handler would never run. Leave it out to \
                               match any value, or return `false` from the `where` callback to skip \
                               a chain";

/// The filter of an indexed param, whose topic is its value, or the hash of
/// it for a type longer than a word.
pub(crate) fn parse_topic_filter(abi_type: &str, filter: &Value) -> Result<TopicFilter> {
    if is_contract_addresses(filter) {
        return Ok(TopicFilter::ContractAddresses);
    }
    let compared = Compared::parse(abi_type)?;
    let operators = compared.operators(filter)?;
    Ok(TopicFilter::Word(compared.word_filter(&operators)?))
}

/// The filter of a value stored whole: a non-indexed param, or a transaction or
/// block field.
pub(crate) fn parse_value_filter(abi_type: &str, filter: &Value) -> Result<ValueFilter> {
    let compared = Compared::parse(abi_type)?;
    ensure!(
        !matches!(
            compared.ty,
            DynSolType::Array(_) | DynSolType::FixedArray(..) | DynSolType::Tuple(_)
        ),
        "a non-indexed {abi_type} can't be filtered by. Check it in the handler instead"
    );
    ensure!(
        !is_contract_addresses(filter),
        "`chain.<Contract>.addresses` can only filter an indexed parameter"
    );
    let operators = compared.operators(filter)?;
    let is_bytes = matches!(compared.ty, DynSolType::String | DynSolType::Bytes);
    Ok(if is_bytes {
        ValueFilter::BytesOneOf(compared.listed_bytes(&operators)?)
    } else {
        ValueFilter::Word(compared.word_filter(&operators)?)
    })
}

/// The words of the lowest and the highest number an integer type holds.
fn integer_bounds(ty: &DynSolType) -> Option<(Word, Word)> {
    let highest_of = |bits: usize| U256::MAX >> (256 - bits);
    let (lowest, highest) = if let DynSolType::Uint(bits) = ty {
        (U256::ZERO, highest_of(*bits))
    } else if let DynSolType::Int(bits) = ty {
        let highest = highest_of(bits - 1);
        // In two's complement -128 is every bit of 127 flipped.
        (!highest, highest)
    } else {
        return None;
    };
    Some((lowest.to_be_bytes(), highest.to_be_bytes()))
}

fn is_addresses_marker(value: &Value) -> bool {
    value
        .as_object()
        .is_some_and(|object| object.len() == 1 && object.contains_key(ADDRESSES_OF))
}

/// `chain.<Contract>.addresses`, given bare or to `_in`.
fn is_contract_addresses(filter: &Value) -> bool {
    is_addresses_marker(filter)
        || filter.as_object().is_some_and(|operators| {
            operators.len() == 1 && operators.get("_in").is_some_and(is_addresses_marker)
        })
}

/// The type a filter's values are read as.
struct Compared<'a> {
    ty: DynSolType,
    abi_type: &'a str,
}

impl<'a> Compared<'a> {
    fn parse(abi_type: &'a str) -> Result<Self> {
        Ok(Compared {
            ty: DynSolType::parse(abi_type)
                .with_context(|| format!("unknown ABI type `{abi_type}`"))?,
            abi_type,
        })
    }

    /// The operators that must all hold.
    fn operators<'f>(&self, filter: &'f Value) -> Result<Vec<Operator<'f>>> {
        if let Some(operators) = filter.as_object() {
            ensure!(
                !operators.is_empty(),
                "it names no operator. Valid operators are {OPERATORS}"
            );
            ensure!(
                !operators.values().any(is_addresses_marker),
                "`chain.<Contract>.addresses` can only be the one value of `_in`, with no other \
                 operator"
            );
            return operators
                .iter()
                .map(|(key, value)| Operator::parse(key, value))
                .collect();
        }
        // A tuple is itself an array, so one given directly looks like a list
        // of values. A single tuple is the common case, so it is tried first.
        let is_one_tuple = matches!(self.ty, DynSolType::Tuple(_)) && self.value(filter).is_ok();
        Ok(match filter.as_array() {
            Some(values) if !is_one_tuple => vec![Operator::In(values)],
            _ => vec![Operator::Eq(filter)],
        })
    }

    fn word_filter(&self, operators: &[Operator]) -> Result<WordFilter> {
        let order = if matches!(self.ty, DynSolType::Int(_)) {
            WordOrder::TwosComplement
        } else {
            WordOrder::Unsigned
        };
        let mut conditions = WordConditions::new(order);
        if let Some((lowest, highest)) = integer_bounds(&self.ty) {
            conditions.at_least(lowest);
            conditions.at_most(highest);
        }
        for operator in operators {
            match operator {
                Operator::Eq(value) => conditions.one_of(vec![self.word(value)?]),
                Operator::In(values) => conditions.one_of(
                    values
                        .iter()
                        .map(|value| self.word(value))
                        .collect::<Result<_>>()?,
                ),
                Operator::Bound(bound, value) => {
                    if !matches!(self.ty, DynSolType::Int(_) | DynSolType::Uint(_)) {
                        return Err(self.has_no_order(*bound));
                    }
                    let word = self.word(value)?;
                    match bound {
                        Bound::Gt => conditions.above(word),
                        Bound::Lt => conditions.below(word),
                        Bound::Gte => conditions.at_least(word),
                        Bound::Lte => conditions.at_most(word),
                    }
                }
            }
        }
        conditions.finish().context(MATCHES_NOTHING)
    }

    /// The `string` or `bytes` values every operator lists.
    fn listed_bytes(&self, operators: &[Operator]) -> Result<Vec<Vec<u8>>> {
        let mut kept: Option<Vec<Vec<u8>>> = None;
        for operator in operators {
            let mut listed = match operator {
                Operator::Eq(value) => vec![self.bytes(value)?],
                Operator::In(values) => values
                    .iter()
                    .map(|value| self.bytes(value))
                    .collect::<Result<_>>()?,
                Operator::Bound(bound, _) => return Err(self.has_no_order(*bound)),
            };
            if let Some(kept) = &kept {
                listed.retain(|value| kept.contains(value));
            }
            kept = Some(listed);
        }
        kept.filter(|kept| !kept.is_empty())
            .context(MATCHES_NOTHING)
    }

    fn has_no_order(&self, bound: Bound) -> anyhow::Error {
        anyhow::anyhow!(
            "`{}` compares integers, and its type is {}. Use `_eq` or `_in`",
            bound.name(),
            self.abi_type
        )
    }

    fn value(&self, value: &Value) -> Result<DynSolValue> {
        coerce_json_value(&self.ty, value.clone())
            .with_context(|| format!("invalid value for the type {}", self.abi_type))
    }

    fn word(&self, value: &Value) -> Result<Word> {
        topic_of(&self.ty, self.value(value)?, self.abi_type)
    }

    fn bytes(&self, value: &Value) -> Result<Vec<u8>> {
        #[expect(
            clippy::wildcard_enum_match_arm,
            reason = "only a string or bytes is listed as bytes, and coerces to one"
        )]
        match self.value(value)? {
            DynSolValue::String(text) => Ok(text.into_bytes()),
            DynSolValue::Bytes(bytes) => Ok(bytes),
            other => bail!("expected a string or bytes, got {other:?}"),
        }
    }
}

#[derive(Clone, Copy)]
enum Bound {
    Gt,
    Lt,
    Gte,
    Lte,
}

impl Bound {
    fn name(self) -> &'static str {
        match self {
            Bound::Gt => "_gt",
            Bound::Lt => "_lt",
            Bound::Gte => "_gte",
            Bound::Lte => "_lte",
        }
    }
}

enum Operator<'a> {
    Eq(&'a Value),
    In(&'a [Value]),
    Bound(Bound, &'a Value),
}

impl<'a> Operator<'a> {
    fn parse(key: &str, value: &'a Value) -> Result<Self> {
        Ok(match key {
            "_eq" => Operator::Eq(value),
            "_in" => Operator::In(value.as_array().context("`_in` takes a list of values")?),
            "_gt" => Operator::Bound(Bound::Gt, value),
            "_lt" => Operator::Bound(Bound::Lt, value),
            "_gte" => Operator::Bound(Bound::Gte, value),
            "_lte" => Operator::Bound(Bound::Lte, value),
            _ => bail!("unknown operator \"{key}\". Valid operators are {OPERATORS}"),
        })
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
    use serde_json::json;

    #[test]
    fn a_filter_that_cannot_be_honoured_says_what_to_write_instead() {
        let errors: Vec<String> = [
            ("address", false, json!({"_gt": "0x01"})),
            ("string", false, json!({"_lt": "a"})),
            ("uint256", false, json!({"_gtt": "1"})),
            ("uint256", false, json!({})),
            ("uint256", false, json!({"_in": "1"})),
            ("uint256", false, json!({"_in": []})),
            ("uint256", false, json!({"_lt": "0"})),
            ("uint8", false, json!({"_eq": "300"})),
            ("uint256", false, json!({"_gt": null})),
            ("address[]", false, json!(["0x01"])),
            ("address", false, json!({ADDRESSES_OF: "Token"})),
            ("address", true, json!({"_gt": {ADDRESSES_OF: "Token"}})),
        ]
        .into_iter()
        .map(|(abi_type, indexed, filter)| {
            let error = if indexed {
                parse_topic_filter(abi_type, &filter).unwrap_err()
            } else {
                parse_value_filter(abi_type, &filter).unwrap_err()
            };
            format!("{error:#}")
        })
        .collect();
        assert_eq!(
            errors,
            [
                "`_gt` compares integers, and its type is address. Use `_eq` or `_in`",
                "`_lt` compares integers, and its type is string. Use `_eq` or `_in`",
                "unknown operator \"_gtt\". Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "it names no operator. Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "`_in` takes a list of values",
                MATCHES_NOTHING,
                MATCHES_NOTHING,
                "invalid value for the type uint8: Could not parse `300` as uint8",
                "invalid value for the type uint256: Expected a value compatible with uint256, \
                 received null",
                "a non-indexed address[] can't be filtered by. Check it in the handler instead",
                "`chain.<Contract>.addresses` can only filter an indexed parameter",
                "`chain.<Contract>.addresses` can only be the one value of `_in`, with no other \
                 operator",
            ]
        );
    }

    #[test]
    fn a_list_operator_takes_contract_addresses_as_the_shorthand_does() {
        let marker = json!({ADDRESSES_OF: "Token"});
        assert_eq!(
            [marker.clone(), json!({"_in": marker})]
                .map(|filter| parse_topic_filter("address", &filter).unwrap()),
            [
                TopicFilter::ContractAddresses,
                TopicFilter::ContractAddresses
            ]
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
