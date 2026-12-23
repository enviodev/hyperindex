//! The filter a `where` gives one event param, or one transaction or block
//! field, read from its JSON against the value's ABI type.

use alloy_dyn_abi::{DynSolType, DynSolValue};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value};

use crate::ecosystems::evm::topic_encoding::{coerce_json_value, topic_of};
use crate::ecosystems::word_filter::{ValueFilter, Word, WordConditions, WordOrder};

/// What stands for `chain.<Contract>.addresses` in a `where` JavaScript
/// records: the key of a one-key object whose value is the contract's name.
pub(crate) const ADDRESSES_OF: &str = "$addressesOf";

const OPERATORS: &str = "_eq, _gt, _lt, _gte, _lte, _in";
const MATCHES_NOTHING: &str = "no value can match it, so the handler would never run. To skip a \
                               chain, return `false` from the `where` callback";

#[derive(Debug, PartialEq)]
pub(crate) enum ParamFilter {
    /// An empty list, which filters nothing.
    Any,
    /// Of the param's topic, or of its value in the data.
    Value(ValueFilter),
    ContractAddresses,
}

/// How a log carries a param that a filter can test.
enum Carried {
    /// As its value padded to a word.
    Scalar(WordOrder),
    /// Indexed, as the hash of its value.
    Hash,
    /// A non-indexed `string` or `bytes`.
    Bytes,
}

impl Carried {
    fn of(ty: &DynSolType, indexed: bool, abi_type: &str) -> Result<Self> {
        Ok(match ty {
            DynSolType::Int(_) => Carried::Scalar(WordOrder::TwosComplement),
            DynSolType::Uint(_)
            | DynSolType::Bool
            | DynSolType::Address
            | DynSolType::FixedBytes(_)
            | DynSolType::Function => Carried::Scalar(WordOrder::Unsigned),
            DynSolType::String | DynSolType::Bytes if !indexed => Carried::Bytes,
            DynSolType::Array(_) | DynSolType::FixedArray(..) | DynSolType::Tuple(_)
                if !indexed =>
            {
                bail!(
                    "a non-indexed {abi_type} can't be filtered by. Check it in the handler \
                     instead"
                )
            }
            DynSolType::String
            | DynSolType::Bytes
            | DynSolType::Array(_)
            | DynSolType::FixedArray(..)
            | DynSolType::Tuple(_) => Carried::Hash,
        })
    }
}

fn is_addresses_marker(value: &Value) -> bool {
    value
        .as_object()
        .is_some_and(|object| object.len() == 1 && object.contains_key(ADDRESSES_OF))
}

pub(crate) fn parse_param_filter(
    abi_type: &str,
    indexed: bool,
    filter: &Value,
) -> Result<ParamFilter> {
    let ty =
        DynSolType::parse(abi_type).with_context(|| format!("unknown ABI type `{abi_type}`"))?;
    let param = Param {
        carried: Carried::of(&ty, indexed, abi_type)?,
        ty,
        abi_type,
        indexed,
    };
    if is_addresses_marker(filter) {
        return param.contract_addresses();
    }
    match filter.as_object() {
        Some(operators) => param.operators(operators),
        None => param.shorthand(filter),
    }
}

/// The filter of a transaction or block field, `None` for one that matches
/// anything.
pub(crate) fn parse_field_filter(abi_type: &str, filter: &Value) -> Result<Option<ValueFilter>> {
    Ok(match parse_param_filter(abi_type, false, filter)? {
        ParamFilter::Any => None,
        ParamFilter::Value(filter) => Some(filter),
        ParamFilter::ContractAddresses => {
            unreachable!("only an indexed param filters by a contract's addresses")
        }
    })
}

struct Param<'a> {
    ty: DynSolType,
    abi_type: &'a str,
    indexed: bool,
    carried: Carried,
}

impl Param<'_> {
    fn contract_addresses(&self) -> Result<ParamFilter> {
        ensure!(
            self.indexed,
            "`chain.<Contract>.addresses` can only filter an indexed parameter"
        );
        Ok(ParamFilter::ContractAddresses)
    }

    /// A value, or a list of which any may match.
    fn shorthand(&self, filter: &Value) -> Result<ParamFilter> {
        // A tuple is itself an array, so one given directly looks like a list
        // of values. A single tuple is the common case, so it is tried first.
        if matches!(self.ty, DynSolType::Tuple(_))
            && let Ok(filter) = self.one_of(std::slice::from_ref(filter))
        {
            return Ok(filter);
        }
        match filter.as_array() {
            Some(values) if values.is_empty() => Ok(ParamFilter::Any),
            Some(values) => self.one_of(values),
            None => self.one_of(std::slice::from_ref(filter)),
        }
    }

    fn one_of(&self, values: &[Value]) -> Result<ParamFilter> {
        self.build(&[Operator::In(values)])
    }

    fn operators(&self, operators: &Map<String, Value>) -> Result<ParamFilter> {
        ensure!(
            !operators.is_empty(),
            "it names no operator. Valid operators are {OPERATORS}"
        );
        if operators.values().any(is_addresses_marker) {
            ensure!(
                operators.len() == 1 && operators.keys().all(|key| key == "_eq" || key == "_in"),
                "`chain.<Contract>.addresses` can only be the one value of `_in`, with no other \
                 operator"
            );
            return self.contract_addresses();
        }
        let operators = operators
            .iter()
            .map(|(key, value)| Operator::parse(key, value))
            .collect::<Result<Vec<_>>>()?;
        self.build(&operators)
    }

    fn build(&self, operators: &[Operator]) -> Result<ParamFilter> {
        let order = match self.carried {
            Carried::Bytes => return self.build_bytes(operators),
            Carried::Scalar(order) => order,
            Carried::Hash => WordOrder::Unsigned,
        };
        let mut conditions = WordConditions::new(order);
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
                    self.ensure_ordered(*bound)?;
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
        conditions
            .finish()
            .map(|filter| ParamFilter::Value(ValueFilter::Word(filter)))
            .context(MATCHES_NOTHING)
    }

    fn build_bytes(&self, operators: &[Operator]) -> Result<ParamFilter> {
        let mut kept: Option<Vec<Vec<u8>>> = None;
        for operator in operators {
            let mut listed = match operator {
                Operator::Eq(value) => vec![self.bytes(value)?],
                Operator::In(values) => values
                    .iter()
                    .map(|value| self.bytes(value))
                    .collect::<Result<_>>()?,
                Operator::Bound(bound, _) => {
                    self.ensure_ordered(*bound)?;
                    unreachable!("only an integer is ordered")
                }
            };
            if let Some(kept) = &kept {
                listed.retain(|value| kept.contains(value));
            }
            kept = Some(listed);
        }
        let kept = kept.unwrap_or_default();
        ensure!(!kept.is_empty(), MATCHES_NOTHING);
        Ok(ParamFilter::Value(ValueFilter::BytesOneOf(kept)))
    }

    fn ensure_ordered(&self, bound: Bound) -> Result<()> {
        ensure!(
            matches!(self.ty, DynSolType::Int(_) | DynSolType::Uint(_)),
            "`{}` compares integers, and its type is {}. Use `_eq` or `_in`",
            bound.name(),
            self.abi_type
        );
        Ok(())
    }

    fn value(&self, value: &Value) -> Result<DynSolValue> {
        coerce_json_value(&self.ty, value.clone())
            .with_context(|| format!("invalid value for the type {}", self.abi_type))
    }

    fn word(&self, value: &Value) -> Result<Word> {
        topic_of(&self.ty, self.value(value)?, self.abi_type)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("a {} doesn't encode to one word", self.abi_type))
    }

    fn bytes(&self, value: &Value) -> Result<Vec<u8>> {
        #[expect(
            clippy::wildcard_enum_match_arm,
            reason = "only a string or bytes is carried as bytes, and coerces to one"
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
            format!(
                "{:#}",
                parse_param_filter(abi_type, indexed, &filter).unwrap_err()
            )
        })
        .collect();
        let matches_nothing = "no value can match it, so the handler would never run. To skip a \
                               chain, return `false` from the `where` callback";
        assert_eq!(
            errors,
            [
                "`_gt` compares integers, and its type is address. Use `_eq` or `_in`",
                "`_lt` compares integers, and its type is string. Use `_eq` or `_in`",
                "unknown operator \"_gtt\". Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "it names no operator. Valid operators are _eq, _gt, _lt, _gte, _lte, _in",
                "`_in` takes a list of values",
                matches_nothing,
                matches_nothing,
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
                .map(|filter| parse_param_filter("address", true, &filter).unwrap()),
            [
                ParamFilter::ContractAddresses,
                ParamFilter::ContractAddresses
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
