//! What a `where` asks of the fields of one row, for any table of any
//! ecosystem. A table takes part by listing its fields as data
//! (`FieldDefinition`), and an ecosystem by saying how its values are written
//! in a `where` (`ValueType`). Nothing here knows either.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value};

use crate::ecosystems::value_filter::{ValueFilter, Word, WordConditions, WordFilter, WordOrder};

/// What stands for `chain.<Contract>.addresses` in a `where` JavaScript
/// records: the key of a one-key object whose value is the contract's name.
const ADDRESSES_OF: &str = "$addressesOf";

const OPERATORS: &str = "_eq, _gt, _lt, _gte, _lte, _in";
const MATCHES_NOTHING: &str = "no value can match it, so the handler would never run. Leave it out to \
                               match any value, or return `false` from the `where` callback to skip \
                               a chain";

/// The numbers a type holds, as words.
pub(crate) struct NumberRange {
    pub(crate) order: WordOrder,
    pub(crate) lowest: Word,
    pub(crate) highest: Word,
}

/// A value of a `where` as rows are compared with it. A type reads every value
/// as the same variant.
pub(crate) enum ComparedValue {
    Word(Word),
    Bytes(Vec<u8>),
}

/// How the values of a field are written in a `where`.
pub(crate) trait ValueType {
    /// The type as the user knows it.
    fn name(&self) -> &str;

    /// `None` for a type without an order, which takes no `_gt` and the like.
    fn number_range(&self) -> Option<NumberRange>;

    fn is_address(&self) -> bool;

    /// Whether a list spells one value of the type, rather than several.
    fn is_one_value(&self, list: &Value) -> bool;

    fn read(&self, given: &Value) -> Result<ComparedValue>;
}

/// The contract a `chain.<Contract>.addresses` names, given bare or to `_in`.
pub(crate) fn contract_of_addresses(filter: &Value) -> Option<&str> {
    let given = match filter.as_object() {
        Some(operators) if operators.len() == 1 => operators.get("_in").unwrap_or(filter),
        _ => return None,
    };
    let object = given.as_object().filter(|object| object.len() == 1)?;
    object.get(ADDRESSES_OF)?.as_str()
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
    OneOf(&'a [Value]),
    Bound(Bound, &'a Value),
}

impl<'a> Operator<'a> {
    fn parse(key: &str, value: &'a Value) -> Result<Self> {
        Ok(match key {
            "_eq" => Operator::OneOf(std::slice::from_ref(value)),
            "_in" => Operator::OneOf(value.as_array().context("`_in` takes a list of values")?),
            "_gt" => Operator::Bound(Bound::Gt, value),
            "_lt" => Operator::Bound(Bound::Lt, value),
            "_gte" => Operator::Bound(Bound::Gte, value),
            "_lte" => Operator::Bound(Bound::Lte, value),
            _ => bail!("unknown operator \"{key}\". Valid operators are {OPERATORS}"),
        })
    }

    /// The operators of `filter`, which must all hold. A bare value is `_eq`
    /// and a list is `_in`.
    fn all_of(value_type: &impl ValueType, filter: &'a Value) -> Result<Vec<Self>> {
        let Some(operators) = filter.as_object() else {
            return Ok(vec![match filter.as_array() {
                Some(values) if !value_type.is_one_value(filter) => Operator::OneOf(values),
                _ => Operator::OneOf(std::slice::from_ref(filter)),
            }]);
        };
        ensure!(
            !operators.is_empty(),
            "it names no operator. Valid operators are {OPERATORS}"
        );
        ensure!(
            !operators
                .values()
                .any(|value| contract_of_addresses(value).is_some()),
            "`chain.<Contract>.addresses` can only be the one value of `_in`, with no other operator"
        );
        operators
            .iter()
            .map(|(key, value)| Operator::parse(key, value))
            .collect()
    }
}

/// The filter a `where` gives one value of `value_type`.
pub(crate) fn parse_value_filter(
    value_type: &impl ValueType,
    filter: &Value,
) -> Result<ValueFilter> {
    let read = |value: &Value| {
        value_type
            .read(value)
            .with_context(|| format!("invalid value for the type {}", value_type.name()))
    };
    let range = value_type.number_range();
    let mut words = WordConditions::new(range.as_ref().map_or(WordOrder::Unsigned, |it| it.order));
    if let Some(range) = &range {
        words.at_least(range.lowest);
        words.at_most(range.highest);
    }
    let mut listed_bytes: Option<Vec<Vec<u8>>> = None;
    for operator in Operator::all_of(value_type, filter)? {
        match operator {
            Operator::OneOf(values) => {
                ensure!(!values.is_empty(), MATCHES_NOTHING);
                let (mut word_values, mut byte_values) = (Vec::new(), Vec::new());
                for value in values {
                    match read(value)? {
                        ComparedValue::Word(word) => word_values.push(word),
                        ComparedValue::Bytes(bytes) => byte_values.push(bytes),
                    }
                }
                if byte_values.is_empty() {
                    words.one_of(word_values);
                    continue;
                }
                if let Some(earlier) = &listed_bytes {
                    byte_values.retain(|value| earlier.contains(value));
                }
                listed_bytes = Some(byte_values);
            }
            Operator::Bound(bound, value) => {
                ensure!(
                    range.is_some(),
                    "`{}` compares integers, and its type is {}. Use `_eq` or `_in`",
                    bound.name(),
                    value_type.name()
                );
                let ComparedValue::Word(word) = read(value)? else {
                    unreachable!("a number is read as a word");
                };
                match bound {
                    Bound::Gt => words.above(word),
                    Bound::Lt => words.below(word),
                    Bound::Gte => words.at_least(word),
                    Bound::Lte => words.at_most(word),
                }
            }
        }
    }
    match listed_bytes {
        Some(bytes) => (!bytes.is_empty()).then_some(ValueFilter::BytesOneOf(bytes)),
        None => words.finish().map(ValueFilter::Word),
    }
    .context(MATCHES_NOTHING)
}

/// The contracts whose addresses one `where` compares with. A condition holds
/// a contract's position here, and matching looks the contract up by it.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ReferencedContracts(Vec<String>);

impl ReferencedContracts {
    pub(crate) fn position_of(&mut self, contract_name: &str) -> usize {
        self.0
            .iter()
            .position(|known| known == contract_name)
            .unwrap_or_else(|| {
                self.0.push(contract_name.to_string());
                self.0.len() - 1
            })
    }

    pub(crate) fn names(&self) -> &[String] {
        &self.0
    }
}

/// The values a condition lets through.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum AllowedValues {
    Listed(ValueFilter),
    /// The addresses registered, by the row's block, for the contract at this
    /// position of the `where`'s `ReferencedContracts`. The set grows while
    /// indexing, so this is only decided once every earlier block's
    /// contractRegister has run.
    AddressesOf(usize),
}

impl AllowedValues {
    pub(crate) fn parse(
        value_type: &impl ValueType,
        filter: &Value,
        contracts: &mut ReferencedContracts,
    ) -> Result<Self> {
        let Some(contract_name) = contract_of_addresses(filter) else {
            return Ok(AllowedValues::Listed(parse_value_filter(
                value_type, filter,
            )?));
        };
        ensure!(
            value_type.is_address(),
            "`chain.{contract_name}.addresses` can only be compared with an address, and its type \
             is {}",
            value_type.name()
        );
        Ok(AllowedValues::AddressesOf(
            contracts.position_of(contract_name),
        ))
    }

    /// `is_address_of` takes a contract's position and an address.
    pub(crate) fn allow_bytes(
        &self,
        bytes: &[u8],
        is_address_of: impl Fn(usize, &[u8]) -> bool,
    ) -> bool {
        match self {
            AllowedValues::Listed(filter) => filter.matches_bytes(bytes),
            AllowedValues::AddressesOf(contract) => is_address_of(*contract, bytes),
        }
    }
}

/// One field of a table, as a `where` can name it. `Field` is whatever the
/// table finds a cell by.
pub(crate) struct FieldDefinition<'a, Field, Type> {
    pub(crate) field: Field,
    pub(crate) name: &'a str,
    /// `None` for a field no filter can test.
    pub(crate) value_type: Option<Type>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FieldCondition<Field> {
    field: Field,
    allowed_values: AllowedValues,
}

/// Conditions on the fields of one row, each on a field of its own. All must
/// hold; with none, every row passes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FieldConditions<Field>(Box<[FieldCondition<Field>]>);

impl<Field> Default for FieldConditions<Field> {
    fn default() -> Self {
        FieldConditions(Box::default())
    }
}

impl<Field: Copy + PartialEq> FieldConditions<Field> {
    /// Reads what a `where` gives for one `row`, such as a transaction.
    pub(crate) fn parse<Type: ValueType>(
        row: &str,
        given: &Map<String, Value>,
        definitions: &[FieldDefinition<Field, Type>],
        contracts: &mut ReferencedContracts,
    ) -> Result<Self> {
        let conditions = given
            .iter()
            .map(|(key, filter)| {
                let definition = definitions
                    .iter()
                    .find(|definition| definition.name == key)
                    .with_context(|| {
                        let filterable: Vec<&str> = definitions
                            .iter()
                            .filter(|definition| definition.value_type.is_some())
                            .map(|definition| definition.name)
                            .collect();
                        format!(
                            "A {row} has no field \"{key}\". The fields it can be filtered by: {}",
                            filterable.join(", ")
                        )
                    })?;
                let value_type = definition.value_type.as_ref().with_context(|| {
                    format!(
                        "The {row} field \"{key}\" can't be filtered by. Check it in the handler \
                         instead"
                    )
                })?;
                let allowed_values = AllowedValues::parse(value_type, filter, contracts)
                    .with_context(|| {
                        format!("The filter of the {row} field \"{key}\" can't be used")
                    })?;
                Ok(FieldCondition {
                    field: definition.field,
                    allowed_values,
                })
            })
            .collect::<Result<_>>()?;
        Ok(FieldConditions(conditions))
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `matches` reads the field's value from the row. A row without one
    /// matches no condition on it.
    pub(crate) fn all_hold(&self, mut matches: impl FnMut(Field, &AllowedValues) -> bool) -> bool {
        self.0
            .iter()
            .all(|condition| matches(condition.field, &condition.allowed_values))
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (Field, &AllowedValues)> {
        self.0
            .iter()
            .map(|condition| (condition.field, &condition.allowed_values))
    }

    pub(crate) fn fields(&self) -> impl Iterator<Item = Field> + '_ {
        self.0.iter().map(|condition| condition.field)
    }

    fn filter_of(&self, field: Field) -> Option<&ValueFilter> {
        self.0
            .iter()
            .find(|condition| condition.field == field)
            .and_then(|condition| match &condition.allowed_values {
                AllowedValues::Listed(filter) => Some(filter),
                AllowedValues::AddressesOf(_) => None,
            })
    }

    /// The words the field must be one of, for a source that filters by it.
    /// Empty when the source has to leave the field open.
    pub(crate) fn listed_words(&self, field: Field) -> &[Word] {
        match self.filter_of(field) {
            Some(ValueFilter::Word(WordFilter::OneOf(words))) => words,
            _ => &[],
        }
    }

    /// The conditions without one that lets each of `values` through.
    pub(crate) fn without_condition_allowing_all(self, field: Field, values: &[u64]) -> Self {
        let allows_all = self
            .filter_of(field)
            .is_some_and(|filter| values.iter().all(|value| filter.matches_u64(*value)));
        if !allows_all {
            return self;
        }
        FieldConditions(
            self.0
                .into_iter()
                .filter(|condition| condition.field != field)
                .collect(),
        )
    }
}

/// Conditions on the transaction and the block a handler's own row is in.
/// Neither is part of the row, so a page keeps every row that may still match
/// and these are checked once the rows are joined, before the row is decoded.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct JoinedRowConditions<TransactionField, BlockField> {
    pub(crate) transaction: FieldConditions<TransactionField>,
    pub(crate) block: FieldConditions<BlockField>,
}

impl<TransactionField, BlockField> Default for JoinedRowConditions<TransactionField, BlockField> {
    fn default() -> Self {
        JoinedRowConditions {
            transaction: FieldConditions::default(),
            block: FieldConditions::default(),
        }
    }
}

impl<TransactionField: Copy + PartialEq, BlockField: Copy + PartialEq>
    JoinedRowConditions<TransactionField, BlockField>
{
    /// Reads the `transaction` and `block` of a `where`, but for the block
    /// field `block_range_field`, which its caller reads as a range of blocks.
    pub(crate) fn parse<Type: ValueType>(
        given: &Value,
        transaction_fields: &[FieldDefinition<TransactionField, Type>],
        block_fields: &[FieldDefinition<BlockField, Type>],
        block_range_field: Option<&str>,
        contracts: &mut ReferencedContracts,
    ) -> Result<Self> {
        let fields_of = |row: &str| -> Result<Map<String, Value>> {
            match given.get(row) {
                None => Ok(Map::new()),
                Some(fields) => fields.as_object().cloned().with_context(|| {
                    format!("Expected `{row}` to be an object of the {row}'s fields")
                }),
            }
        };
        let mut block = fields_of("block")?;
        if let Some(name) = block_range_field {
            block.remove(name);
        }
        Ok(JoinedRowConditions {
            transaction: FieldConditions::parse(
                "transaction",
                &fields_of("transaction")?,
                transaction_fields,
                contracts,
            )?,
            block: FieldConditions::parse("block", &block, block_fields, contracts)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecosystems::svm::value_type::{SvmValueType, U64};
    use serde_json::json;

    /// A table no code names, such as one a user's schema describes: its fields
    /// are positions, and their names and types come from data.
    #[test]
    fn a_table_described_at_run_time_is_filtered_as_a_built_in_one() {
        let columns = [
            ("amount".to_string(), Some(U64)),
            ("label".to_string(), Some(SvmValueType::Text)),
            ("history".to_string(), None),
        ];
        let definitions: Vec<_> = columns
            .iter()
            .enumerate()
            .map(|(position, (name, value_type))| FieldDefinition {
                field: position,
                name,
                value_type: value_type.clone(),
            })
            .collect();
        let rows: [[Option<&[u8]>; 3]; 4] = [
            [Some(&[5]), Some(b"kept"), None],
            [Some(&[1, 0]), Some(b"kept"), None],
            [Some(&[5]), Some(b"other"), None],
            [None, Some(b"kept"), None],
        ];
        let matched = |given: Value| -> Result<Vec<usize>, String> {
            let conditions = FieldConditions::parse(
                "trade",
                given.as_object().unwrap(),
                &definitions,
                &mut ReferencedContracts::default(),
            )
            .map_err(|error| format!("{error:#}"))?;
            Ok((0..rows.len())
                .filter(|row| {
                    conditions.all_hold(|column, allowed| {
                        rows[*row][column]
                            .is_some_and(|cell| allowed.allow_bytes(cell, |_, _| false))
                    })
                })
                .collect())
        };
        assert_eq!(
            [
                matched(json!({})),
                matched(json!({"amount": {"_lt": 100}, "label": ["kept", "new"]})),
                matched(json!({"amount": {"_gte": 5}})),
                matched(json!({"history": 1})),
                matched(json!({"price": 1})),
            ],
            [
                Ok(vec![0, 1, 2, 3]),
                Ok(vec![0]),
                Ok(vec![0, 1, 2]),
                Err(
                    "The trade field \"history\" can't be filtered by. Check it in the handler \
                     instead"
                        .to_string()
                ),
                Err(
                    "A trade has no field \"price\". The fields it can be filtered by: amount, \
                     label"
                        .to_string()
                ),
            ]
        );
    }
}
