//! A getWhere filter matched against rows held in memory, the way the store
//! that keeps the entity matches it: a row storage would return is a row this
//! returns. Values arrive as the text every storage receives them in
//! (`entity_filter`), and are read once, by the field's type, when the filter
//! is compiled.

use std::borrow::Borrow;
use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::HashSet;

use anyhow::{Context, Result, bail};

use super::value::{Key, KeyRef, Row, Value, number_bits};
use crate::entity_filter::{Condition, Operator};

/// How a field's values compare, which follows what they mean rather than the
/// shape they are held in: a bigint and a decimal are both text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Compare {
    Float,
    /// Text holding a decimal number, any number of digits.
    Decimal,
    /// Ordered by UTF-16 code unit, as JavaScript and the handler see it.
    Text,
    /// Ordered by the position its variants are declared in.
    Enum(Vec<String>),
    Bool,
    Timestamp,
    Bytes,
    /// A document's text, equal when the documents are.
    Json,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FieldShape {
    /// The column a filter names it by.
    pub column: String,
    pub compare: Compare,
    pub is_list: bool,
}

/// An entity's fields, in row order, and which of them is the id.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Shape {
    pub fields: Vec<FieldShape>,
    pub id: usize,
}

#[derive(Debug)]
enum Check {
    /// Any of the values, none matching nothing.
    In {
        field: usize,
        values: Vec<Value>,
        /// The values by [`FieldShape::equal_key`], for a row to be looked up among
        /// thousands. None where that says nothing of them.
        keys: Option<HashSet<KeyRef<'static>>>,
    },
    Compare {
        field: usize,
        operator: Operator,
        value: Value,
    },
}

/// A filter compiled against an entity's shape.
#[derive(Debug)]
pub(crate) struct Filter {
    checks: Vec<Check>,
}

/// The numbers between two, each of them included or not.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct NumberRange {
    pub(crate) field: usize,
    from: (f64, bool),
    until: (f64, bool),
}

impl NumberRange {
    pub(crate) fn matches(&self, value: &Value) -> bool {
        let (Value::Number(number) | Value::Timestamp(number)) = value else {
            return false;
        };
        let NumberRange { from, until, .. } = self;
        (*number > from.0 || from.1 && *number == from.0)
            && (*number < until.0 || until.1 && *number == until.0)
    }
}

impl Compare {
    fn parse(&self, text: &str) -> Result<Value> {
        Ok(match self {
            Compare::Float => Value::Number(
                text.parse()
                    .with_context(|| format!("`{text}` is not a number"))?,
            ),
            Compare::Decimal => {
                if parse_decimal(text).is_none() {
                    bail!("`{text}` is not a number");
                }
                Value::Text(text.into())
            }
            Compare::Text | Compare::Enum(_) | Compare::Json => Value::Text(text.into()),
            Compare::Bool => Value::Bool(match text {
                "true" => true,
                "false" => false,
                other => bail!("`{other}` is not a boolean"),
            }),
            Compare::Timestamp => Value::Timestamp(
                #[expect(
                    clippy::cast_precision_loss,
                    reason = "a JavaScript Date holds whole milliseconds within ±8.64e15"
                )]
                {
                    timestamp_millis(text)
                        .with_context(|| format!("`{text}` is not an ISO 8601 timestamp"))?
                        as f64
                },
            ),
            Compare::Bytes => {
                Value::Bytes(crate::hex::decode_prefixed(text, "A bytes value")?.into_boxed_slice())
            }
        })
    }

    /// The order of two present scalars. None where they don't compare, which
    /// matches nothing, as SQL's NULL does.
    fn order(&self, a: &Value, b: &Value) -> Option<Ordering> {
        match (self, a, b) {
            (Compare::Float, Value::Number(a), Value::Number(b))
            | (Compare::Timestamp, Value::Timestamp(a), Value::Timestamp(b)) => a.partial_cmp(b),
            (Compare::Decimal, Value::Text(a), Value::Text(b)) => {
                Some(compare_decimals(&parse_decimal(a)?, &parse_decimal(b)?))
            }
            (Compare::Text, Value::Text(a), Value::Text(b)) => {
                Some(a.encode_utf16().cmp(b.encode_utf16()))
            }
            (Compare::Enum(variants), Value::Text(a), Value::Text(b)) => {
                let rank = |name: &str| variants.iter().position(|variant| variant == name);
                Some(rank(a)?.cmp(&rank(b)?))
            }
            (Compare::Bool, Value::Bool(a), Value::Bool(b)) => Some(a.cmp(b)),
            (Compare::Bytes, Value::Bytes(a), Value::Bytes(b)) => Some(a.cmp(b)),
            (Compare::Json, Value::Text(a), Value::Text(b)) => {
                let document = |text: &str| serde_json::from_str::<serde_json::Value>(text).ok();
                if document(a)? == document(b)? {
                    Some(Ordering::Equal)
                } else {
                    Some(a.cmp(b))
                }
            }
            _ => None,
        }
    }
}

impl FieldShape {
    /// Whether [`FieldShape::equal_key`] tells which values are equal. Not of lists
    /// and documents: those are compared one by one.
    fn has_equal_keys(&self) -> bool {
        !self.is_list && self.compare != Compare::Json
    }

    /// The same for two values exactly when they are equal. None for a value that
    /// equals nothing, itself included.
    pub(crate) fn equal_key<'a>(&self, value: &'a Value) -> Option<KeyRef<'a>> {
        Some(match (&self.compare, value) {
            (Compare::Float, Value::Number(number))
            | (Compare::Timestamp, Value::Timestamp(number)) => {
                if number.is_nan() {
                    return None;
                }
                KeyRef::Number(number_bits(*number))
            }
            (Compare::Bool, Value::Bool(flag)) => KeyRef::Number(u64::from(*flag)),
            (Compare::Text, Value::Text(text)) => KeyRef::Text(Cow::Borrowed(text)),
            (Compare::Enum(variants), Value::Text(text)) => {
                if !variants.iter().any(|variant| **variant == **text) {
                    return None;
                }
                KeyRef::Text(Cow::Borrowed(text))
            }
            (Compare::Bytes, Value::Bytes(bytes)) => KeyRef::Bytes(Cow::Borrowed(bytes)),
            (Compare::Decimal, Value::Text(text)) => {
                // Parsed, a number is written in one way only.
                let Decimal {
                    is_negative,
                    mut digits,
                    point,
                } = parse_decimal(text)?;
                digits.push(u8::from(is_negative));
                digits.extend(point.to_le_bytes());
                KeyRef::Bytes(Cow::Owned(digits))
            }
            _ => return None,
        })
    }

    fn parse(&self, elements: &[Option<String>]) -> Result<Value> {
        let element = |text: &Option<String>| match text {
            Some(text) => self.compare.parse(text),
            None => Ok(Value::Null),
        };
        if self.is_list {
            Ok(Value::List(
                elements
                    .iter()
                    .map(element)
                    .collect::<Result<Vec<_>>>()?
                    .into(),
            ))
        } else {
            match elements {
                [value] => element(value),
                _ => bail!(
                    "`{}` is not a list, but its filter value has {} elements",
                    self.column,
                    elements.len()
                ),
            }
        }
    }

    fn equals(&self, a: &Value, b: &Value) -> bool {
        match (self.is_list, a, b) {
            (true, Value::List(a), Value::List(b)) => {
                a.len() == b.len()
                    && a.iter()
                        .zip(b.iter())
                        .all(|(a, b)| self.compare.order(a, b) == Some(Ordering::Equal))
            }
            (false, a, b) => self.compare.order(a, b) == Some(Ordering::Equal),
            _ => false,
        }
    }

    /// Whether `a` is ordered `wanted` from `b`. A list orders by its first
    /// element that differs, and a list that runs out first is the smaller.
    fn is_ordered(&self, a: &Value, b: &Value, wanted: Ordering) -> bool {
        match (self.is_list, a, b) {
            (true, Value::List(a), Value::List(b)) => {
                for (a, b) in a.iter().zip(b.iter()) {
                    let order = self.compare.order(a, b);
                    if order != Some(Ordering::Equal) {
                        return order == Some(wanted);
                    }
                }
                a.len().cmp(&b.len()) == wanted
            }
            (false, a, b) => self.compare.order(a, b) == Some(wanted),
            _ => false,
        }
    }
}

impl Shape {
    /// The key of an id as a filter spells it. None for one that isn't an id.
    pub(crate) fn key_of(&self, elements: &[Option<String>]) -> Option<Key> {
        Key::of(&self.fields[self.id].parse(elements).ok()?)
    }

    /// The key of an id's text, read where it is when the text is the key.
    pub(crate) fn key_of_text<'a>(&self, text: &'a str) -> Option<KeyRef<'a>> {
        match &self.fields[self.id].compare {
            Compare::Text | Compare::Decimal | Compare::Enum(_) | Compare::Json => {
                Some(KeyRef::Text(Cow::Borrowed(text)))
            }
            Compare::Bytes | Compare::Float | Compare::Bool | Compare::Timestamp => {
                Some(match self.key_of(&[Some(text.to_owned())])? {
                    Key::Text(text) => KeyRef::Text(Cow::Owned(text.into())),
                    Key::Bytes(bytes) => KeyRef::Bytes(Cow::Owned(bytes.into())),
                    Key::Number(bits) => KeyRef::Number(bits),
                })
            }
        }
    }
}

impl Filter {
    /// The chain condition a per-chain read carries is left out: the rows it
    /// is matched against are already the chain's.
    pub(crate) fn compile(shape: &Shape, conditions: &[Condition]) -> Result<Filter> {
        let checks = conditions
            .iter()
            .filter(|condition| !condition.is_chain_id)
            .map(|condition| {
                let field = shape
                    .fields
                    .iter()
                    .position(|field| field.column == condition.column)
                    .with_context(|| format!("No field is stored as `{}`", condition.column))?;
                let field_shape = &shape.fields[field];
                let mut values = condition
                    .values
                    .iter()
                    .map(|elements| field_shape.parse(elements))
                    .collect::<Result<Vec<_>>>()?;
                if condition.operator == Operator::In {
                    return Ok(Check::one_of(field, field_shape, values));
                }
                match (values.pop(), values.is_empty()) {
                    (Some(value), true) => Ok(Check::Compare {
                        field,
                        operator: condition.operator,
                        value,
                    }),
                    _ => bail!(
                        "`{}` is compared with {} values, not one",
                        condition.column,
                        condition.values.len()
                    ),
                }
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Filter { checks })
    }

    /// The field that has to be equal to one of these values, by [`FieldShape::equal_key`],
    /// where that is all it takes to match.
    pub(crate) fn equal_to(&self, shape: &Shape) -> Option<(usize, Vec<KeyRef<'static>>)> {
        let [check] = self.checks.as_slice() else {
            return None;
        };
        match check {
            Check::In {
                field,
                keys: Some(_),
                values: named,
            } => Some((
                *field,
                named
                    .iter()
                    .filter_map(|value| {
                        shape.fields[*field]
                            .equal_key(value)
                            .map(KeyRef::into_static)
                    })
                    .collect(),
            )),
            Check::Compare {
                field,
                operator: Operator::Eq,
                value,
            } if shape.fields[*field].has_equal_keys() => {
                let key = shape.fields[*field].equal_key(value);
                Some((*field, key.map(KeyRef::into_static).into_iter().collect()))
            }
            Check::In { .. } | Check::Compare { .. } => None,
        }
    }

    /// What a number has to be within, where that is all it takes to match.
    pub(crate) fn number_range(&self, shape: &Shape) -> Option<NumberRange> {
        let mut range = NumberRange {
            field: self.checks.first()?.field(),
            from: (f64::NEG_INFINITY, true),
            until: (f64::INFINITY, true),
        };
        let FieldShape {
            compare, is_list, ..
        } = &shape.fields[range.field];
        if *is_list || !matches!(compare, Compare::Float | Compare::Timestamp) {
            return None;
        }
        for check in &self.checks {
            let Check::Compare {
                field,
                operator,
                value: Value::Number(bound) | Value::Timestamp(bound),
            } = check
            else {
                return None;
            };
            if *field != range.field {
                return None;
            }
            if bound.is_nan() {
                return None;
            }
            let is_included = matches!(operator, Operator::Gte | Operator::Lte);
            let (end, tighter) = match operator {
                Operator::Gt | Operator::Gte => (&mut range.from, Ordering::Greater),
                Operator::Lt | Operator::Lte => (&mut range.until, Ordering::Less),
                Operator::Eq | Operator::In => return None,
            };
            // Not -0, which is 0 as well.
            let bound = *bound + 0.0;
            let order = bound.total_cmp(&end.0);
            if order == tighter {
                *end = (bound, is_included);
            } else if order == Ordering::Equal {
                end.1 &= is_included;
            }
        }
        Some(range)
    }

    pub(crate) fn matches(&self, shape: &Shape, row: &Row) -> bool {
        self.checks
            .iter()
            .all(|check| check.matches(shape, &row[check.field()]))
    }

    /// Whether the row whose fields `value` reads matches, reading no field
    /// past the first that doesn't.
    pub(crate) fn matches_values<V: Borrow<Value>>(
        &self,
        shape: &Shape,
        value: impl Fn(usize) -> Result<V>,
    ) -> Result<bool> {
        for check in &self.checks {
            if !check.matches(shape, value(check.field())?.borrow()) {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

impl Check {
    fn one_of(field: usize, shape: &FieldShape, values: Vec<Value>) -> Self {
        let keys = shape.has_equal_keys().then(|| {
            values
                .iter()
                .filter_map(|value| shape.equal_key(value))
                .map(KeyRef::into_static)
                .collect()
        });
        Check::In {
            field,
            values,
            keys,
        }
    }

    fn field(&self) -> usize {
        match self {
            Check::In { field, .. } | Check::Compare { field, .. } => *field,
        }
    }

    fn matches(&self, shape: &Shape, value: &Value) -> bool {
        let shape = &shape.fields[self.field()];
        match self {
            Check::In {
                keys: Some(keys), ..
            } => shape
                .equal_key(value)
                .is_some_and(|key| keys.contains(&key)),
            Check::In { values, .. } => values
                .iter()
                .any(|candidate| shape.equals(value, candidate)),
            Check::Compare {
                operator,
                value: wanted,
                ..
            } => match operator {
                Operator::Eq | Operator::In => shape.equals(value, wanted),
                Operator::Gt => shape.is_ordered(value, wanted, Ordering::Greater),
                Operator::Lt => shape.is_ordered(value, wanted, Ordering::Less),
                Operator::Gte => {
                    shape.equals(value, wanted)
                        || shape.is_ordered(value, wanted, Ordering::Greater)
                }
                Operator::Lte => {
                    shape.equals(value, wanted) || shape.is_ordered(value, wanted, Ordering::Less)
                }
            },
        }
    }
}

/// A decimal number as `0.digits × 10^point`, with no leading or trailing
/// zero digit: zero is no digits.
#[derive(Debug, PartialEq, Eq)]
struct Decimal {
    is_negative: bool,
    digits: Vec<u8>,
    point: i64,
}

fn parse_decimal(text: &str) -> Option<Decimal> {
    let (is_negative, rest) = match text.as_bytes().first()? {
        b'-' => (true, &text[1..]),
        b'+' => (false, &text[1..]),
        _ => (false, text),
    };
    let (mantissa, exponent) = match rest.find(['e', 'E']) {
        Some(at) => (&rest[..at], rest[at + 1..].parse::<i64>().ok()?),
        None => (rest, 0),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty() && fraction.is_empty() {
        return None;
    }
    let mut digits = Vec::with_capacity(whole.len() + fraction.len());
    for byte in whole.bytes().chain(fraction.bytes()) {
        if !byte.is_ascii_digit() {
            return None;
        }
        digits.push(byte - b'0');
    }
    let mut point = i64::try_from(whole.len()).ok()? + exponent;
    let leading = digits.iter().take_while(|&&digit| digit == 0).count();
    digits.drain(..leading);
    point -= i64::try_from(leading).ok()?;
    while digits.last() == Some(&0) {
        digits.pop();
    }
    if digits.is_empty() {
        return Some(Decimal {
            is_negative: false,
            digits,
            point: 0,
        });
    }
    Some(Decimal {
        is_negative,
        digits,
        point,
    })
}

fn compare_decimals(a: &Decimal, b: &Decimal) -> Ordering {
    let sign = |decimal: &Decimal| match (decimal.digits.is_empty(), decimal.is_negative) {
        (true, _) => 0,
        (false, true) => -1,
        (false, false) => 1,
    };
    let by_sign = sign(a).cmp(&sign(b));
    if by_sign.is_ne() {
        return by_sign;
    }
    let magnitude = a.point.cmp(&b.point).then_with(|| a.digits.cmp(&b.digits));
    if a.is_negative {
        magnitude.reverse()
    } else {
        magnitude
    }
}

/// The milliseconds since 1970 of a date as JavaScript spells it. Past year 9999
/// and before 0 that is a sign and six digits, up to years chrono has no date
/// for: the calendar repeats every 400 years, so those are read within 2000 to
/// 2399.
fn timestamp_millis(text: &str) -> anyhow::Result<i64> {
    const YEARS: i64 = 400;
    const MILLIS: i64 = 146_097 * 24 * 60 * 60 * 1000;
    let (cycles, text) = match text.split_at_checked(7) {
        Some((year, rest)) if text.starts_with(['+', '-']) => {
            let year: i64 = year.parse()?;
            let within = 2000 + year.rem_euclid(YEARS);
            (
                year.div_euclid(YEARS) - 2000 / YEARS,
                Cow::Owned(format!("{within}{rest}")),
            )
        }
        _ => (0, Cow::Borrowed(text)),
    };
    Ok(chrono::DateTime::parse_from_rfc3339(&text)?.timestamp_millis() + cycles * MILLIS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::entity_filter::ValueKind;
    use pretty_assertions::assert_eq;
    use proptest::prelude::*;

    fn shape() -> Shape {
        let field = |column: &str, compare: Compare, is_list: bool| FieldShape {
            column: column.to_string(),
            compare,
            is_list,
        };
        Shape {
            fields: vec![
                field("id", Compare::Text, false),
                field("amount", Compare::Decimal, false),
                field(
                    "kind",
                    Compare::Enum(vec!["ZETA".into(), "ALPHA".into()]),
                    false,
                ),
                field("at", Compare::Timestamp, false),
                field("tags", Compare::Float, true),
            ],
            id: 0,
        }
    }

    fn condition(column: &str, operator: Operator, values: &[&[&str]]) -> Condition {
        Condition {
            column: column.to_string(),
            operator,
            values: values
                .iter()
                .map(|elements| elements.iter().map(|text| Some(text.to_string())).collect())
                .collect(),
            kind: ValueKind::Text,
            is_list: false,
            enum_name: None,
            is_chain_id: false,
        }
    }

    fn row(id: &str, amount: &str, kind: &str, at: f64, tags: &[f64]) -> Row {
        Row::from(vec![
            Value::Text(id.into()),
            Value::Text(amount.into()),
            Value::Text(kind.into()),
            Value::Timestamp(at),
            Value::List(tags.iter().map(|tag| Value::Number(*tag)).collect()),
        ])
    }

    /// How `matching` lists rows with these ids.
    fn ids(ids: &[&str]) -> Vec<String> {
        ids.iter()
            .map(|id| format!("{:?}", Value::Text((*id).into())))
            .collect()
    }

    fn matching(conditions: &[Condition], rows: &[Row]) -> Vec<String> {
        let shape = shape();
        let filter = Filter::compile(&shape, conditions).unwrap();
        rows.iter()
            .filter(|row| filter.matches(&shape, row))
            .map(|row| format!("{:?}", row[0]))
            .collect()
    }

    #[test]
    fn timestamps_take_every_date_javascript_has() {
        let rows = [
            row("last", "0", "ZETA", 8.64e15, &[]),
            row("far", "0", "ZETA", 253_402_300_800_000., &[]),
            row("epoch", "0", "ZETA", 0., &[]),
            row("first", "0", "ZETA", -8.64e15, &[]),
        ];
        let at = |operator, text| matching(&[condition("at", operator, &[&[text]])], &rows);
        assert_eq!(
            (
                at(Operator::Eq, "+010000-01-01T00:00:00.000Z"),
                at(Operator::Eq, "+275760-09-13T00:00:00.000Z"),
                at(Operator::Eq, "-271821-04-20T00:00:00.000Z"),
                at(Operator::Eq, "1970-01-01T00:00:00.000Z"),
            ),
            (
                ids(&["far"]),
                ids(&["last"]),
                ids(&["first"]),
                ids(&["epoch"])
            )
        );
    }

    #[test]
    fn decimals_compare_by_value_whatever_their_spelling() {
        let rows = [
            row("a", "1.50", "ZETA", 0., &[]),
            row("b", "-2", "ZETA", 0., &[]),
            row("c", "100000000000000000000000001", "ZETA", 0., &[]),
            row("d", "0.00", "ZETA", 0., &[]),
        ];
        assert_eq!(
            (
                matching(&[condition("amount", Operator::Eq, &[&["1.5"]])], &rows),
                matching(&[condition("amount", Operator::Gt, &[&["1e26"]])], &rows),
                matching(&[condition("amount", Operator::Lte, &[&["0"]])], &rows),
            ),
            (ids(&["a"]), ids(&["c"]), ids(&["b", "d"]))
        );
    }

    #[test]
    fn an_enum_orders_by_declaration_and_a_list_by_its_first_difference() {
        let rows = [
            row("a", "0", "ZETA", 0., &[1., 2.]),
            row("b", "0", "ALPHA", 0., &[1.]),
            row("c", "0", "ALPHA", 0., &[1., 3.]),
        ];
        assert_eq!(
            (
                matching(&[condition("kind", Operator::Gt, &[&["ZETA"]])], &rows),
                matching(&[condition("tags", Operator::Lt, &[&["1", "2"]])], &rows),
                matching(
                    &[condition("tags", Operator::In, &[&["1"], &["1", "3"]])],
                    &rows
                ),
            ),
            (ids(&["b", "c"]), ids(&["b"]), ids(&["b", "c"]))
        );
    }

    #[test]
    fn a_timestamp_filter_reads_iso_text_and_conditions_all_hold() {
        let rows = [
            row("a", "1", "ZETA", 1_000., &[]),
            row("b", "2", "ZETA", 2_000., &[]),
        ];
        assert_eq!(
            matching(
                &[
                    condition("at", Operator::Gte, &[&["1970-01-01T00:00:01.000Z"]]),
                    condition("amount", Operator::Lt, &[&["2"]]),
                ],
                &rows
            ),
            ids(&["a"])
        );
    }

    /// Values of every kind, and lists of them, with those that are equal though
    /// spelled differently and those that equal nothing.
    fn values_of_every_kind() -> Vec<Value> {
        let mut values = vec![
            Value::Null,
            Value::Bool(true),
            Value::Bool(false),
            Value::Bytes([].into()),
            Value::Bytes([0].into()),
            Value::Bytes([0, 1].into()),
        ];
        for number in [0., -0., 1., -1.5, 1e21, f64::NAN, f64::INFINITY] {
            values.extend([Value::Number(number), Value::Timestamp(number)]);
        }
        values.extend(
            [
                "",
                "a",
                "A",
                "\u{fc}",
                "\u{ffff}",
                "\u{1f600}",
                "ZETA",
                "ALPHA",
                "zeta",
                "0",
                "-0",
                "0.00",
                "00",
                "10",
                "1e1",
                "+10.0",
                "1E+1",
                "-10",
                "0.1",
                ".1",
                "1e-1",
                "100",
                "1",
                "-1.50",
                "-1.5",
                "1e",
                ".",
                "99999999999999999999999999",
                "99999999999999999999999998",
                "{\"a\":1}",
                "{ \"a\": 1 }",
                "[1]",
                "null",
            ]
            .map(|text| Value::Text(text.into())),
        );
        let lists: Vec<Value> = values
            .iter()
            .map(|value| Value::List([value.clone()].into()))
            .collect();
        values.push(Value::List([].into()));
        values.extend(lists);
        values
    }

    proptest! {
        /// A range says of a value what the conditions it is made of do.
        #[test]
        fn a_number_range_matches_what_every_condition_does(
            conditions in prop::collection::vec(
                (
                    prop::sample::select(vec![Operator::Gt, Operator::Gte, Operator::Lt, Operator::Lte]),
                    prop::sample::select(values_of_every_kind()),
                ),
                1..4,
            ),
        ) {
            for compare in [Compare::Float, Compare::Timestamp] {
                let field = FieldShape { column: "field".into(), compare, is_list: false };
                let shape = Shape { fields: vec![field], id: 0 };
                let checks = conditions.iter().map(|(operator, value)| Check::Compare {
                    field: 0,
                    operator: *operator,
                    value: value.clone(),
                });
                let filter = Filter { checks: checks.collect() };
                let is_timestamp = shape.fields[0].compare == Compare::Timestamp;
                let is_of_field = |value: &Value| match value {
                    Value::Timestamp(_) => is_timestamp,
                    Value::Number(_) => !is_timestamp,
                    Value::Null | Value::Bool(_) | Value::Text(_) | Value::Bytes(_) | Value::List(_) => true,
                };
                // A filter and a row have only values of their field's kind.
                let Some(range) = filter.number_range(&shape) else { continue };
                if !conditions.iter().all(|(_, value)| is_of_field(value)) {
                    continue;
                }
                for value in values_of_every_kind().into_iter().filter(is_of_field) {
                    let expected = filter.matches_values(&shape, |_| Ok(&value)).unwrap();
                    prop_assert_eq!(range.matches(&value), expected, "{:?} in {:?}", value, range);
                }
            }
        }

        /// Looking a value up among those of an `_in` says what comparing it with each
        /// of them does.
        #[test]
        fn an_in_matches_what_equals_one_of_its_values(
            is_list in any::<bool>(),
            named in prop::collection::vec(prop::sample::select(values_of_every_kind()), 0..12),
        ) {
            for compare in [
                Compare::Float,
                Compare::Decimal,
                Compare::Text,
                Compare::Enum(vec!["ZETA".into(), "ALPHA".into()]),
                Compare::Bool,
                Compare::Timestamp,
                Compare::Bytes,
                Compare::Json,
            ] {
                let field = FieldShape { column: "field".into(), compare, is_list };
                let check = Check::one_of(0, &field, named.clone());
                let shape = Shape { fields: vec![field.clone()], id: 0 };
                for value in values_of_every_kind() {
                    prop_assert_eq!(
                        check.matches(&shape, &value),
                        named.iter().any(|candidate| field.equals(&value, candidate)),
                        "{:?} by {:?}", value, field.compare
                    );
                }
            }
        }
    }

    #[test]
    fn an_empty_in_matches_nothing() {
        let rows = [row("a", "1", "ZETA", 0., &[])];
        assert_eq!(
            matching(&[condition("amount", Operator::In, &[])], &rows),
            ids(&[])
        );
    }
}
