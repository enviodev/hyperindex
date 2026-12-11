//! An entity is read off its history table rather than through its view. The
//! view resolves every entity in the table before any filter applies, since
//! ClickHouse pushes nothing through `LIMIT 1 BY`; a load names the ids it
//! wants up front, so the primary key narrows the scan to them.

use anyhow::{bail, Context, Result};

use super::ch_type::ChType;
use super::ddl::Column;
use super::row_binary::{self, Rounding};
use super::table::Table;
use super::{literal, quoted, quoted_list, table_ref};
use crate::entity_filter::{Condition, Operator, ValueKind};
use crate::storage::schema::FieldType;
use crate::storage::types::{Bounds, Frontier, Sequence, CHANGE_COLUMN, CHECKPOINT_ID_COLUMN, SET};

/// A read, and the lists it sends beside its text. A batch loads thousands of
/// ids at once, more than the server's cap on a statement's length holds as
/// literals, so a list of text goes as external data instead: rows the server
/// reads rather than parses.
#[derive(Debug, PartialEq)]
pub(crate) struct Read {
    pub sql: String,
    pub external: Vec<External>,
}

/// A one-column table the server reads beside a statement, its rows in
/// RowBinary.
#[derive(Debug, PartialEq)]
pub(crate) struct External {
    pub name: String,
    pub rows: Vec<u8>,
}

pub(crate) const EXTERNAL_STRUCTURE: &str = "value String";

/// The committed id a row compares against: its own chain's for a table with a
/// chain column, the whole run's otherwise. A chain the frontier doesn't name
/// has committed nothing.
fn frontier_of(chain_column: Option<&str>, frontier: &Frontier) -> String {
    match chain_column {
        // A cross-chain entity's rows only exist under one shared sequence, so
        // the highest id any chain committed is how far they are readable.
        None => frontier.values().max().copied().unwrap_or(0).to_string(),
        Some(_) if frontier.is_empty() => "0".to_string(),
        Some(column) => {
            let column = quoted(column);
            let branches = frontier
                .iter()
                .map(|(chain_id, checkpoint_id)| format!("{column} = {chain_id}, {checkpoint_id}"))
                .collect::<Vec<_>>()
                .join(", ");
            format!("multiIf({branches}, 0)")
        }
    }
}

/// The rows a bound puts above it: past the one id every chain is held to
/// under a shared sequence, past each chain's own otherwise.
pub(crate) fn above(
    bounds: &Bounds,
    chain_column: Option<&str>,
    checkpoint_column: &str,
) -> Result<String> {
    let checkpoint = quoted(checkpoint_column);
    match bounds.sequence {
        Sequence::SharedAcrossChains => Ok(format!("{checkpoint} > {}", bounds.shared_id())),
        Sequence::PerChain => {
            let Some(chain_column) = chain_column else {
                bail!(
                    "Internal error: per-chain checkpoint bounds can't bound a table with no \
                     chain-id column. Only a schema whose entities are all per-chain has them."
                )
            };
            if bounds.frontier.is_empty() {
                return Ok("false".to_string());
            }
            let chain = quoted(chain_column);
            Ok(format!(
                "({})",
                bounds
                    .frontier
                    .iter()
                    .map(|(chain_id, checkpoint_id)| {
                        format!("({chain} = {chain_id} AND {checkpoint} > {checkpoint_id})")
                    })
                    .collect::<Vec<_>>()
                    .join(" OR ")
            ))
        }
    }
}

fn is_number(text: &str) -> bool {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let (mantissa, exponent) = match unsigned.split_once(['e', 'E']) {
        Some((mantissa, exponent)) => (mantissa, Some(exponent)),
        None => (unsigned, None),
    };
    let (whole, fraction) = match mantissa.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (mantissa, None),
    };
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    digits(whole)
        && fraction.is_none_or(digits)
        && exponent
            .is_none_or(|exponent| digits(exponent.strip_prefix(['+', '-']).unwrap_or(exponent)))
}

fn number(text: &str) -> Result<&str> {
    if is_number(text) {
        Ok(text)
    } else {
        bail!("`{text}` is not a number to filter by")
    }
}

/// An integer as the canonical text a BigInt is kept as, which is what lets
/// two of them be compared by their text.
fn integer(text: &str) -> Result<String> {
    let (negative, digits) = match text.strip_prefix('-') {
        Some(digits) => (true, digits),
        None => (false, text),
    };
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        bail!("`{text}` is not an integer to filter by");
    }
    Ok(match digits.trim_start_matches('0') {
        "" => "0".to_string(),
        digits if negative => format!("-{digits}"),
        digits => digits.to_string(),
    })
}

/// An integer kept as text, as text that sorts the way the number does: its
/// sign, then how many digits it has, then the digits. Below zero the count
/// and digits are complemented, where more is less. ClickHouse's own integers stop
/// at 2^255 and wrap past it rather than refuse, and a uint256 reaches 2^256.
fn integer_order(text: &str) -> String {
    format!(
        "if(startsWith({text}, '-'), concat('0', leftPad(toString(100000 - length({text})), 5, \
         '0'), translate(substring({text}, 2), '0123456789', '9876543210')), concat('1', \
         leftPad(toString(length({text})), 5, '0'), {text}))"
    )
}

/// [`integer_order`] of a canonical integer, worked out here.
fn integer_key(canonical: &str) -> String {
    match canonical.strip_prefix('-') {
        Some(digits) => format!(
            "0{:05}{}",
            99_999 - digits.len(),
            digits
                .bytes()
                .map(|digit| char::from(b'9' - digit + b'0'))
                .collect::<String>()
        ),
        None => format!("1{:05}{canonical}", canonical.len()),
    }
}

/// A decimal kept as text, as text that sorts the way the number does, the
/// way [`integer_order`] keys an integer: its sign, how many digits its whole
/// part has, then its digits with the fraction's trailing zeros dropped, so
/// `1.50` keys as `1.5` does. Below zero the digits are complemented and end in
/// `:`, which sorts past every digit, so a longer fraction sorts lower. A
/// Decimal256 would hold neither uint256's top nor a fraction past its scale.
pub(super) fn decimal_order(text: &str) -> String {
    let unsigned = format!("trim(LEADING '-0' FROM {text})");
    let whole = format!("splitByChar('.', {unsigned})[1]");
    let digits =
        format!("concat({whole}, trim(TRAILING '0' FROM splitByChar('.', {unsigned})[2]))");
    format!(
        "if(startsWith({text}, '-') AND {digits} != '', concat('0', leftPad(toString(99999 - \
         length({whole})), 5, '0'), translate({digits}, '0123456789', '9876543210'), ':'), \
         concat('1', leftPad(toString(length({whole})), 5, '0'), {digits}))"
    )
}

/// [`decimal_order`] of a decimal in plain digits, worked out here.
pub(super) fn decimal_key(text: &str) -> Result<String> {
    let (negative, unsigned) = match text.strip_prefix('-') {
        Some(unsigned) => (true, unsigned),
        None => (false, text),
    };
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, "0"));
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    if !digits(whole) || !digits(fraction) {
        bail!("`{text}` is not a decimal to filter by");
    }
    let whole = whole.trim_start_matches('0');
    let digits = format!("{whole}{}", fraction.trim_end_matches('0'));
    Ok(if negative && !digits.is_empty() {
        format!(
            "0{:05}{}:",
            99_999 - whole.len(),
            digits
                .bytes()
                .map(|digit| char::from(b'9' - digit + b'0'))
                .collect::<String>()
        )
    } else {
        format!("1{:05}{digits}", whole.len())
    })
}

/// A value as the statement spells it, and whether the column holds it
/// exactly. A bound with more places than a Decimal column's scale lies
/// between two values the column holds and is spelled as the one above it:
/// ClickHouse compares Decimals of two scales by scaling the coarser one up,
/// and a value near the top of a precision-76 column scaled up wraps past 256
/// bits, answering the comparison wrong without an error.
struct Spelled {
    sql: String,
    exact: bool,
}

fn decimal_ceiling(text: &str, scale: u32) -> Result<Spelled> {
    let text = number(text)?;
    let ceiling = row_binary::decimal_at_scale(text, scale, Rounding::Ceiling)?;
    Ok(Spelled {
        sql: format!(
            "toDecimal256({}, {scale})",
            literal(&row_binary::decimal_text(ceiling, scale))
        ),
        exact: ceiling == row_binary::decimal_at_scale(text, scale, Rounding::Floor)?,
    })
}

/// One element as the column's own type reads it.
fn element(
    text: &str,
    kind: ValueKind,
    field_type: &FieldType,
    ch_type: &ChType,
) -> Result<Spelled> {
    if let (ValueKind::Number, ChType::Decimal { scale, .. }) = (kind, ch_type) {
        return decimal_ceiling(text, *scale);
    }
    let sql = match kind {
        ValueKind::Text | ValueKind::Enum | ValueKind::Json => literal(text),
        ValueKind::Boolean => match text {
            "true" | "false" => text.to_string(),
            other => bail!("`{other}` is not a boolean to filter by"),
        },
        ValueKind::Timestamp => format!("parseDateTime64BestEffort({}, 3, 'UTC')", literal(text)),
        ValueKind::Bytes => {
            let hex = text
                .strip_prefix("0x")
                .filter(|hex| hex.len() % 2 == 0 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
                .with_context(|| format!("`{text}` is not hex bytes to filter by"))?;
            format!("unhex('{hex}')")
        }
        ValueKind::Number => match ch_type {
            // A bound wider than any Decimal keeps the number as its text, so
            // it is compared as the number it spells rather than as text,
            // which orders "9" after "10".
            ChType::String if matches!(field_type, FieldType::BigInt { .. }) => {
                literal(&integer_key(&integer(text)?))
            }
            ChType::String => literal(&decimal_key(text)?),
            ChType::Int32
            | ChType::Int64
            | ChType::UInt32
            | ChType::UInt64
            | ChType::Float64
            | ChType::Bool
            | ChType::Bytes
            | ChType::DateTime64
            | ChType::Decimal { .. }
            | ChType::Enum { .. }
            | ChType::Nullable(_)
            | ChType::Array(_) => number(text)?.to_string(),
        },
    };
    Ok(Spelled { sql, exact: true })
}

/// The column as a filter compares it: a number kept as text is read as the
/// number it spells, and a list of them as the numbers they spell.
fn compared(column: &Column, kind: ValueKind) -> String {
    let name = quoted(column.ch_column());
    let as_number = |text: &str| match column.field.field_type {
        FieldType::BigInt { .. } => integer_order(text),
        FieldType::String
        | FieldType::Boolean
        | FieldType::Uint32
        | FieldType::UInt52
        | FieldType::SmallInt
        | FieldType::Bytea
        | FieldType::UInt64
        | FieldType::Int32
        | FieldType::ChainId
        | FieldType::Number
        | FieldType::BigDecimal { .. }
        | FieldType::Serial
        | FieldType::BigSerial
        | FieldType::Json
        | FieldType::Date
        | FieldType::Enum { .. } => decimal_order(text),
    };
    match (kind, column.ch_type.base()) {
        (ValueKind::Number, ChType::String) => as_number(&name),
        (ValueKind::Number, ChType::Array(inner)) if *inner.base() == ChType::String => {
            format!("arrayMap(element -> {}, {name})", as_number("element"))
        }
        _ => name,
    }
}

/// A value: one element for a scalar column, the list's own for a list column.
/// Lists compare element by element, so a list's first inexact element decides
/// any comparison that reaches it, and the list is spelled up to it.
fn value(column: &Column, condition: &Condition, value: &[Option<String>]) -> Result<Spelled> {
    let render = |text: &Option<String>, ch_type: &ChType| match text {
        None => Ok(Spelled {
            sql: "NULL".to_string(),
            exact: true,
        }),
        Some(text) => element(text, condition.kind, &column.field.field_type, ch_type),
    };
    if condition.is_list {
        let ChType::Array(inner) = column.ch_type.base() else {
            bail!("`{}` is not a list column", column.row_name());
        };
        let mut elements = Vec::with_capacity(value.len());
        let mut exact = true;
        for text in value {
            let spelled = render(text, inner.base())?;
            elements.push(spelled.sql);
            if !spelled.exact {
                exact = false;
                break;
            }
        }
        Ok(Spelled {
            sql: format!("[{}]", elements.join(", ")),
            exact,
        })
    } else {
        match value {
            [text] => render(text, column.ch_type.base()),
            _ => bail!("A scalar filter takes one value"),
        }
    }
}

/// A list of text a String column is compared against, as rows of its own.
/// Anything else a value can be (NULL, a number read off text) is spelled
/// in the statement.
fn external_list(
    column: &Column,
    condition: &Condition,
    external: &mut Vec<External>,
) -> Option<String> {
    if condition.is_list
        || condition.kind != ValueKind::Text
        || *column.ch_type.base() != ChType::String
    {
        return None;
    }
    let mut rows = Vec::new();
    for value in &condition.values {
        let [Some(text)] = value.as_slice() else {
            return None;
        };
        super::row_binary::put_string(&mut rows, text);
    }
    let name = format!("envio_list_{}", external.len());
    external.push(External {
        name: name.clone(),
        rows,
    });
    Some(name)
}

/// A condition as the statement spells it. Given somewhere to put them, a list
/// of text goes beside the statement instead.
fn condition(
    table: &Table,
    condition: &Condition,
    external: Option<&mut Vec<External>>,
) -> Result<String> {
    let column = table.column(&condition.column).with_context(|| {
        format!(
            "\"{}\" has no column \"{}\" to filter by",
            table.entity.name, condition.column
        )
    })?;
    let compared = compared(column, condition.kind);
    Ok(match condition.operator {
        Operator::In if condition.values.is_empty() => "false".to_string(),
        Operator::In => {
            if let Some(list) =
                external.and_then(|external| external_list(column, condition, external))
            {
                return Ok(format!("{compared} IN {list}"));
            }
            // A candidate the column can't hold exactly equals none of its values.
            let candidates = condition
                .values
                .iter()
                .map(|candidate| value(column, condition, candidate))
                .filter(|spelled| spelled.as_ref().map_or(true, |spelled| spelled.exact))
                .map(|spelled| spelled.map(|spelled| spelled.sql))
                .collect::<Result<Vec<_>>>()?;
            if candidates.is_empty() {
                "false".to_string()
            } else if condition.is_list {
                format!(
                    "({})",
                    candidates
                        .iter()
                        .map(|candidate| format!("{compared} = {candidate}"))
                        .collect::<Vec<_>>()
                        .join(" OR ")
                )
            } else {
                format!("{compared} IN ({})", candidates.join(", "))
            }
        }
        operator @ (Operator::Eq | Operator::Gt | Operator::Lt | Operator::Gte | Operator::Lte) => {
            let [candidate] = condition.values.as_slice() else {
                bail!("A {operator:?} filter takes exactly one value");
            };
            let spelled = value(column, condition, candidate)?;
            // Spelled as the value above it, an inexact bound equals nothing
            // the column holds, so `> b` and `>= b` both find what `>=` it
            // does, and `< b` and `<= b` what `<` it does.
            let sql_operator = match (operator, spelled.exact) {
                (Operator::Eq, false) => return Ok("false".to_string()),
                (Operator::Gt, true) => ">",
                (Operator::Lte, true) => "<=",
                (Operator::Gt | Operator::Gte, _) => ">=",
                (Operator::Lt | Operator::Lte, _) => "<",
                _ => "=",
            };
            format!("{compared} {sql_operator} {}", spelled.sql)
        }
    })
}

fn conjunction(parts: &[String]) -> String {
    if parts.is_empty() {
        "true".to_string()
    } else {
        parts.join(" AND ")
    }
}

/// A key tuple for `IN`, which ClickHouse spells without parentheses for one
/// column.
fn key_tuple(key: &[String]) -> String {
    match key {
        [column] => quoted(column),
        columns => format!("({})", quoted_list(columns)),
    }
}

fn as_row_names<'a>(columns: impl IntoIterator<Item = &'a Column>) -> String {
    columns
        .into_iter()
        .map(|column| {
            format!(
                "{} AS {}",
                quoted(column.ch_column()),
                quoted(column.row_name())
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// The rows of `table` matching every condition, as of the frontier.
///
/// A condition on the entity's key narrows the history before the latest row of
/// each entity is picked, which is safe because every row of an entity shares
/// its key. Any other condition can only be judged on the latest row, so it
/// picks out the entities to read and is checked again on what they read as.
pub(crate) fn load(
    database: &str,
    table: &Table,
    conditions: &[Condition],
    frontier: &Frontier,
) -> Result<Read> {
    let mut external = Vec::new();
    let sql = load_sql(database, table, conditions, frontier, Some(&mut external))?;
    // Sent with its lists, the statement is a form field, which the server
    // reads no further than 128 KiB into. A long list of anything but text
    // is spelled in it all the same, and can outgrow one.
    if !external.is_empty() && sql.len() > MAX_FORM_FIELD {
        return Ok(Read {
            sql: load_sql(database, table, conditions, frontier, None)?,
            external: Vec::new(),
        });
    }
    Ok(Read { sql, external })
}

/// The longest form field the server reads, which no setting a request can
/// carry raises.
const MAX_FORM_FIELD: usize = 128 * 1024;

fn load_sql(
    database: &str,
    table: &Table,
    conditions: &[Condition],
    frontier: &Frontier,
    mut external: Option<&mut Vec<External>>,
) -> Result<String> {
    let entity = &table.entity;
    let key = entity.key();
    let mut on_key = Vec::new();
    let mut on_values = Vec::new();
    for filter in conditions {
        let rendered = condition(table, filter, external.as_deref_mut())?;
        let column = table.column(&filter.column).map(Column::ch_column);
        if column.is_some_and(|column| key.iter().any(|key| key == column)) {
            on_key.push(rendered);
        } else {
            on_values.push(rendered);
        }
    }
    // A load scoped to one chain reads only that chain's rows, so they are all
    // held to its frontier, which spares a lookup per row.
    let bound = match (&entity.chain_id_column, scoped_chain(conditions)) {
        (Some(_), Some(chain_id)) => frontier.get(&chain_id).copied().unwrap_or(0).to_string(),
        _ => frontier_of(entity.chain_id_column.as_deref(), frontier),
    };
    let committed = format!("{} <= {bound}", quoted(CHECKPOINT_ID_COLUMN));
    let source = table_ref(database, &entity.history_table);
    let mut narrowing = on_key.clone();
    narrowing.push(committed.clone());
    if !on_values.is_empty() {
        let mut matching = on_key.clone();
        matching.extend(on_values.iter().cloned());
        matching.push(committed);
        narrowing.push(key_in(&key, &source, &conjunction(&matching)));
    }
    // Every column the latest row carries besides the key, taken in one tuple
    // so they all come from the same row. Grouping on the key outruns sorting
    // each entity's rows to keep the first.
    let latest = table
        .columns()
        .iter()
        .map(Column::ch_column)
        .filter(|name| !key.iter().any(|key| key == name))
        .chain([CHANGE_COLUMN])
        .collect::<Vec<_>>();
    let untupled = latest
        .iter()
        .enumerate()
        .map(|(index, name)| format!("{LATEST}.{} AS {}", index + 1, quoted(name)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut current = on_values;
    current.insert(0, format!("{} = {}", quoted(CHANGE_COLUMN), literal(SET)));
    Ok(format!(
        "SELECT {} FROM (SELECT {key}, {untupled} FROM (SELECT {key}, argMax(tuple({}), {}) AS \
         {LATEST} FROM {source} WHERE {} GROUP BY {key})) WHERE {} FORMAT RowBinary",
        as_row_names(table.columns()),
        quoted_list(&latest),
        quoted(CHECKPOINT_ID_COLUMN),
        conjunction(&narrowing),
        conjunction(&current),
        key = quoted_list(&key),
    ))
}

/// The one chain a load is scoped to, if a condition names it.
fn scoped_chain(conditions: &[Condition]) -> Option<i64> {
    conditions.iter().find_map(|condition| {
        match (
            condition.is_chain_id,
            condition.operator,
            condition.values.as_slice(),
        ) {
            (true, Operator::Eq, [value]) => match value.as_slice() {
                [Some(text)] => text.parse().ok(),
                _ => None,
            },
            _ => None,
        }
    })
}

/// What a load names each entity's latest row by. Not a column's name: an
/// entity field can't start with `envio_`.
const LATEST: &str = "envio_latest";

/// The entities with a row in `source` that `filter` holds for.
fn key_in(key: &[String], source: &str, filter: &str) -> String {
    format!(
        "{} IN (SELECT {} FROM {source} WHERE {filter})",
        key_tuple(key),
        quoted_list(key)
    )
}

/// The history rows a bound puts above it.
pub(crate) fn history_above(table: &Table, bounds: &Bounds) -> Result<String> {
    above(
        bounds,
        table.entity.chain_id_column.as_deref(),
        CHECKPOINT_ID_COLUMN,
    )
}

/// The entities a rollback removes: every row they have is above the bound, so
/// nothing of them existed at the target.
pub(crate) fn rollback_removed(database: &str, table: &Table, bounds: &Bounds) -> Result<String> {
    let above = history_above(table, bounds)?;
    let key = table.entity.key();
    let source = table_ref(database, &table.entity.history_table);
    Ok(format!(
        "SELECT {} FROM {source} WHERE {} GROUP BY {} HAVING countIf(NOT ({above})) = 0 \
         FORMAT RowBinary",
        as_row_names(table.key_columns()?),
        key_in(&key, &source, &above),
        quoted_list(&key)
    ))
}

/// The row each entity a rollback reaches held at the target, set or deleted.
pub(crate) fn rollback_restored(database: &str, table: &Table, bounds: &Bounds) -> Result<String> {
    let above = history_above(table, bounds)?;
    let key = quoted_list(table.entity.key());
    let source = table_ref(database, &table.entity.history_table);
    Ok(format!(
        "SELECT {}, {change} FROM (SELECT {}, {change} FROM {source} WHERE {} AND NOT ({above}) \
         ORDER BY {key}, {} DESC LIMIT 1 BY {key}) FORMAT RowBinary",
        as_row_names(table.columns()),
        quoted_list(table.columns().iter().map(Column::ch_column)),
        key_in(&table.entity.key(), &source, &above),
        quoted(CHECKPOINT_ID_COLUMN),
        change = quoted(CHANGE_COLUMN),
    ))
}

/// Every committed row of the table's history, each with its change and
/// checkpoint.
pub(crate) fn history(database: &str, table: &Table, frontier: &Frontier) -> String {
    let checkpoint = quoted(CHECKPOINT_ID_COLUMN);
    format!(
        "SELECT {}, {}, {checkpoint} FROM {} WHERE {checkpoint} <= {} ORDER BY {}, {checkpoint} \
         FORMAT RowBinary",
        as_row_names(table.columns()),
        quoted(CHANGE_COLUMN),
        table_ref(database, &table.entity.history_table),
        frontier_of(table.entity.chain_id_column.as_deref(), frontier),
        quoted_list(table.entity.key()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_parsing::system_config::ChainIdMode;
    use crate::storage::clickhouse::table::test_support::{
        account, column, entity_input, per_chain_account,
    };
    use pretty_assertions::assert_eq;

    fn eq(column: &str, kind: ValueKind, value: &str) -> Condition {
        Condition {
            column: column.to_string(),
            operator: Operator::Eq,
            values: vec![vec![Some(value.to_string())]],
            kind,
            is_list: false,
            enum_name: None,
            is_chain_id: false,
        }
    }

    fn frontier(entries: &[(i64, i64)]) -> Frontier {
        entries.iter().copied().collect()
    }

    /// A load by id narrows the history by the primary key before picking each
    /// entity's latest row, and asks for nothing past the frontier. The ids go
    /// beside the statement, each as a RowBinary string.
    #[test]
    fn a_load_by_id_narrows_on_the_key() {
        let mut by_ids = eq("id", ValueKind::Text, "a");
        by_ids.operator = Operator::In;
        by_ids.values = vec![vec![Some("a".to_string())], vec![Some("b'c".to_string())]];
        assert_eq!(
            load("db", &account(), &[by_ids], &frontier(&[(1, 7)])).unwrap(),
            Read {
                sql: "SELECT `id` AS `id`, `owner_name` AS `ownerName`, `balance` AS `balance` \
                      FROM (SELECT `id`, envio_latest.1 AS `owner_name`, envio_latest.2 AS \
                      `balance`, envio_latest.3 AS `envio_change` FROM (SELECT `id`, \
                      argMax(tuple(`owner_name`, `balance`, `envio_change`), \
                      `envio_checkpoint_id`) AS envio_latest FROM `db`.`envio_history_Account` \
                      WHERE `id` IN envio_list_0 AND `envio_checkpoint_id` <= 7 GROUP BY `id`)) \
                      WHERE `envio_change` = 'SET' FORMAT RowBinary"
                    .to_string(),
                external: vec![External {
                    name: "envio_list_0".to_string(),
                    rows: b"\x01a\x03b'c".to_vec(),
                }],
            }
        );
    }

    /// Only a list of text goes beside the statement: a NULL has no row to be,
    /// and a number kept as text is compared as the number it spells.
    #[test]
    fn a_list_with_anything_but_text_is_spelled_in_the_statement() {
        let mut with_null = eq("ownerName", ValueKind::Text, "a");
        with_null.operator = Operator::In;
        with_null.values = vec![vec![Some("a".to_string())], vec![None]];
        let mut numbers = eq("balance", ValueKind::Number, "1");
        numbers.operator = Operator::In;
        let mut external = Vec::new();
        assert_eq!(
            (
                condition(&account(), &with_null, Some(&mut external)).unwrap(),
                condition(&account(), &numbers, Some(&mut external)).unwrap(),
                external,
            ),
            (
                "`owner_name` IN ('a', NULL)".to_string(),
                format!("{} IN ('1000011')", integer_order("`balance`")),
                Vec::new(),
            )
        );
    }

    /// A value condition can only be judged on an entity's latest row: an
    /// entity whose older row matches must not come back. So it picks the
    /// candidates, and is checked again once they are resolved.
    #[test]
    fn a_load_by_value_checks_the_latest_row() {
        assert_eq!(
            load(
                "db",
                &account(),
                &[eq("ownerName", ValueKind::Text, "alice")],
                &frontier(&[(1, 7)])
            )
            .unwrap()
            .sql,
            "SELECT `id` AS `id`, `owner_name` AS `ownerName`, `balance` AS `balance` FROM \
             (SELECT `id`, envio_latest.1 AS `owner_name`, envio_latest.2 AS `balance`, \
             envio_latest.3 AS `envio_change` FROM (SELECT `id`, argMax(tuple(`owner_name`, \
             `balance`, `envio_change`), `envio_checkpoint_id`) AS envio_latest FROM \
             `db`.`envio_history_Account` WHERE `envio_checkpoint_id` <= 7 AND `id` IN (SELECT \
             `id` FROM `db`.`envio_history_Account` WHERE `owner_name` = 'alice' AND \
             `envio_checkpoint_id` <= 7) GROUP BY `id`)) WHERE `envio_change` = 'SET' AND \
             `owner_name` = 'alice' FORMAT RowBinary"
        );
    }

    /// A per-chain entity's row compares against its own chain's frontier, and
    /// the chain is part of what names it. A load scoped to one chain holds
    /// every row to that chain's frontier, and one that isn't looks each row's
    /// up; a chain the frontier doesn't name has committed nothing.
    #[test]
    fn a_per_chain_load_holds_each_row_to_its_chains_frontier() {
        let on_chain = |chain_id: &str| Condition {
            is_chain_id: true,
            ..eq("chainId", ValueKind::Number, chain_id)
        };
        let frontier = frontier(&[(1, 7), (137, 9)]);
        let load_sql = |conditions: &[Condition]| {
            load("db", &per_chain_account(), conditions, &frontier)
                .unwrap()
                .sql
        };
        let by_id = eq("id", ValueKind::Text, "a");
        let sql = |filter: &str, committed: &str| {
            format!(
                "SELECT `id` AS `id`, `chain_id` AS `chainId` FROM (SELECT `id`, `chain_id`, \
                 envio_latest.1 AS `envio_change` FROM (SELECT `id`, `chain_id`, \
                 argMax(tuple(`envio_change`), `envio_checkpoint_id`) AS envio_latest FROM \
                 `db`.`envio_history_Account` WHERE {filter}`envio_checkpoint_id` <= {committed} \
                 GROUP BY `id`, `chain_id`)) WHERE `envio_change` = 'SET' FORMAT RowBinary"
            )
        };
        assert_eq!(
            [
                load_sql(&[by_id.clone(), on_chain("137")]),
                load_sql(&[by_id.clone(), on_chain("10")]),
                load_sql(&[by_id]),
            ],
            [
                sql("`id` = 'a' AND `chain_id` = 137 AND ", "9"),
                sql("`id` = 'a' AND `chain_id` = 10 AND ", "0"),
                sql(
                    "`id` = 'a' AND ",
                    "multiIf(`chain_id` = 1, 7, `chain_id` = 137, 9, 0)"
                ),
            ]
        );
    }

    /// History past the frontier belongs to a write that hasn't committed.
    #[test]
    fn history_reads_every_committed_row() {
        assert_eq!(
            (
                history("db", &account(), &frontier(&[(1, 7), (137, 9)])),
                history("db", &per_chain_account(), &frontier(&[(1, 7), (137, 9)])),
            ),
            (
                "SELECT `id` AS `id`, `owner_name` AS `ownerName`, `balance` AS `balance`, \
                 `envio_change`, `envio_checkpoint_id` FROM `db`.`envio_history_Account` WHERE \
                 `envio_checkpoint_id` <= 9 ORDER BY `id`, `envio_checkpoint_id` FORMAT RowBinary"
                    .to_string(),
                "SELECT `id` AS `id`, `chain_id` AS `chainId`, `envio_change`, \
                 `envio_checkpoint_id` FROM `db`.`envio_history_Account` WHERE `envio_checkpoint_id` <= \
                 multiIf(`chain_id` = 1, 7, `chain_id` = 137, 9, 0) ORDER BY `id`, `chain_id`, \
                 `envio_checkpoint_id` FORMAT RowBinary"
                    .to_string(),
            )
        );
    }

    #[test]
    fn a_value_that_could_break_out_of_the_statement_is_refused() {
        let refused = [
            eq("balance", ValueKind::Number, "1 OR 1=1"),
            eq("id", ValueKind::Bytes, "0x0g"),
            eq("id", ValueKind::Boolean, "yes"),
        ]
        .map(|filter| {
            condition(&account(), &filter, None)
                .err()
                .map(|error| error.to_string())
        });
        assert_eq!(
            refused,
            [
                Some("`1 OR 1=1` is not an integer to filter by".to_string()),
                Some("`0x0g` is not hex bytes to filter by".to_string()),
                Some("`yes` is not a boolean to filter by".to_string()),
            ]
        );
    }

    /// A bound is compared at a Decimal column's own scale. One between two
    /// values the column holds is spelled as the one above it, with the
    /// operator that keeps its meaning; a list is spelled up to its first such
    /// element, which decides any comparison that reaches it.
    #[test]
    fn a_decimal_bound_is_compared_at_the_columns_scale() {
        let decimal = |name: &str, is_array| crate::storage::schema::Field {
            field_type: FieldType::BigDecimal {
                config: Some((38, 2)),
            },
            is_array,
            ..column(name, "BigDecimal")
        };
        let table = Table::new(
            &entity_input(
                "Price",
                vec![
                    column("id", "String"),
                    decimal("amount", false),
                    decimal("amounts", true),
                ],
            ),
            "db",
            ChainIdMode::Int32,
        )
        .unwrap();
        let filter = |column: &str, operator, values: &[&[&str]]| {
            let filter = Condition {
                operator,
                is_list: column == "amounts",
                values: values
                    .iter()
                    .map(|value| value.iter().map(|text| Some(text.to_string())).collect())
                    .collect(),
                ..eq(column, ValueKind::Number, "")
            };
            condition(&table, &filter, None).map_err(|error| error.to_string())
        };
        let rendered = [
            filter("amount", Operator::Gt, &[&["0.001"]]),
            filter("amount", Operator::Gte, &[&["-0.001"]]),
            filter("amount", Operator::Lt, &[&["15e-3"]]),
            filter("amount", Operator::Lte, &[&["1.5e3"]]),
            filter("amount", Operator::Eq, &[&["0.001"]]),
            filter("amount", Operator::In, &[&["1.5"], &["0.001"]]),
            filter("amount", Operator::In, &[&["0.001"]]),
            filter("amounts", Operator::Lte, &[&["0.01", "4.995", "7"]]),
            filter("amounts", Operator::Gt, &[&["0.01", "5"]]),
            filter("amounts", Operator::Eq, &[&["0.01", "4.995"]]),
        ];
        assert_eq!(
            rendered,
            [
                Ok("`amount` >= toDecimal256('0.01', 2)".to_string()),
                Ok("`amount` >= toDecimal256('0.00', 2)".to_string()),
                Ok("`amount` < toDecimal256('0.02', 2)".to_string()),
                Ok("`amount` <= toDecimal256('1500.00', 2)".to_string()),
                Ok("false".to_string()),
                Ok("`amount` IN (toDecimal256('1.50', 2))".to_string()),
                Ok("false".to_string()),
                Ok("`amounts` < [toDecimal256('0.01', 2), toDecimal256('5.00', 2)]".to_string()),
                Ok("`amounts` > [toDecimal256('0.01', 2), toDecimal256('5.00', 2)]".to_string()),
                Ok("false".to_string()),
            ]
        );
    }

    /// A number kept as text is compared as the number it spells, on both
    /// sides.
    #[test]
    fn a_number_kept_as_text_is_compared_as_a_number() {
        let mut gt = eq("balance", ValueKind::Number, "10");
        gt.operator = Operator::Gt;
        assert_eq!(
            condition(&account(), &gt, None).unwrap(),
            format!("{} > '10000210'", integer_order("`balance`"))
        );
    }

    /// The key orders integers as numbers across signs and sizes, uint256's
    /// top past 2^255 included, and spells each one value the one way.
    #[test]
    fn an_integer_key_orders_as_the_number() {
        let max = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
        let ordered = [
            "-1000", "-999", "-10", "-9", "-1", "0", "1", "9", "10", "999", max,
        ];
        let mut keys = ordered
            .iter()
            .map(|text| (integer_key(&integer(text).unwrap()), *text))
            .collect::<Vec<_>>();
        keys.sort();
        assert_eq!(
            (
                keys.iter().map(|(_, text)| *text).collect::<Vec<_>>(),
                ["-007", "0", "-0", "+1"].map(|text| integer(text).map_err(|e| e.to_string())),
            ),
            (
                ordered.to_vec(),
                [
                    Ok("-7".to_string()),
                    Ok("0".to_string()),
                    Ok("0".to_string()),
                    Err("`+1` is not an integer to filter by".to_string()),
                ]
            )
        );
    }

    /// A BigDecimal with no bound is kept as text, and compared by a key on
    /// both sides rather than as a Decimal256, which holds neither uint256's
    /// top nor a fraction past its scale.
    #[test]
    fn an_unbounded_decimal_is_compared_by_its_key() {
        let ratio = Table::new(
            &entity_input(
                "Ratio",
                vec![column("id", "String"), column("value", "BigDecimal")],
            ),
            "db",
            ChainIdMode::Int32,
        )
        .unwrap();
        let mut gt = eq("value", ValueKind::Number, "-1.50");
        gt.operator = Operator::Gt;
        assert_eq!(
            condition(&ratio, &gt, None).unwrap(),
            "if(startsWith(`value`, '-') AND concat(splitByChar('.', trim(LEADING '-0' FROM \
             `value`))[1], trim(TRAILING '0' FROM splitByChar('.', trim(LEADING '-0' FROM \
             `value`))[2])) != '', concat('0', leftPad(toString(99999 - length(splitByChar('.', \
             trim(LEADING '-0' FROM `value`))[1])), 5, '0'), translate(concat(splitByChar('.', \
             trim(LEADING '-0' FROM `value`))[1], trim(TRAILING '0' FROM splitByChar('.', \
             trim(LEADING '-0' FROM `value`))[2])), '0123456789', '9876543210'), ':'), \
             concat('1', leftPad(toString(length(splitByChar('.', trim(LEADING '-0' FROM \
             `value`))[1])), 5, '0'), concat(splitByChar('.', trim(LEADING '-0' FROM \
             `value`))[1], trim(TRAILING '0' FROM splitByChar('.', trim(LEADING '-0' FROM \
             `value`))[2])))) > '09999884:'"
        );
    }

    /// The key orders decimals as numbers across signs, sizes and fraction
    /// lengths, and spells one value the one way whatever zeros it carries.
    #[test]
    fn a_decimal_key_orders_as_the_number() {
        let max = "115792089237316195423570985008687907853269984665640564039457584007913129639935";
        let minus_max = format!("-{max}");
        let ordered = [
            minus_max.as_str(),
            "-10",
            "-1.5",
            "-1.05",
            "-1",
            "-0.51",
            "-0.5",
            "-0.0000000000000000000000000000001",
            "0",
            "0.0000000000000000000000000000001",
            "0.5",
            "0.51",
            "1",
            "1.05",
            "1.5",
            "10",
            max,
        ];
        let mut keys = ordered
            .iter()
            .map(|text| (decimal_key(text).unwrap(), *text))
            .collect::<Vec<_>>();
        keys.sort();
        assert_eq!(
            (
                keys.iter().map(|(_, text)| *text).collect::<Vec<_>>(),
                ["1.50", "001.5", "-0", "-0.000", "0.0", "1.", ".5", "1e3"]
                    .map(|text| decimal_key(text).map_err(|e| e.to_string())),
            ),
            (
                ordered.to_vec(),
                [
                    Ok(decimal_key("1.5").unwrap()),
                    Ok(decimal_key("1.5").unwrap()),
                    Ok(decimal_key("0").unwrap()),
                    Ok(decimal_key("0").unwrap()),
                    Ok(decimal_key("0").unwrap()),
                    Err("`1.` is not a decimal to filter by".to_string()),
                    Err("`.5` is not a decimal to filter by".to_string()),
                    Err("`1e3` is not a decimal to filter by".to_string()),
                ]
            )
        );
    }

    #[test]
    fn rollback_reads_reach_only_what_a_bound_put_above_it() {
        let bounds = Bounds {
            sequence: Sequence::SharedAcrossChains,
            frontier: frontier(&[(1, 9), (137, 4)]),
        };
        assert_eq!(
            (
                rollback_removed("db", &account(), &bounds).unwrap(),
                rollback_restored("db", &account(), &bounds).unwrap()
            ),
            (
                "SELECT `id` AS `id` FROM `db`.`envio_history_Account` WHERE `id` IN (SELECT \
                 `id` FROM `db`.`envio_history_Account` WHERE `envio_checkpoint_id` > 4) GROUP \
                 BY `id` HAVING countIf(NOT (`envio_checkpoint_id` > 4)) = 0 FORMAT RowBinary"
                    .to_string(),
                "SELECT `id` AS `id`, `owner_name` AS `ownerName`, `balance` AS `balance`, \
                 `envio_change` FROM (SELECT `id`, `owner_name`, `balance`, `envio_change` FROM \
                 `db`.`envio_history_Account` WHERE `id` IN (SELECT `id` FROM \
                 `db`.`envio_history_Account` WHERE `envio_checkpoint_id` > 4) AND NOT \
                 (`envio_checkpoint_id` > 4) ORDER BY `id`, `envio_checkpoint_id` DESC LIMIT 1 \
                 BY `id`) FORMAT RowBinary"
                    .to_string()
            )
        );
    }

    #[test]
    fn per_chain_bounds_name_each_chain() {
        let bounds = Bounds {
            sequence: Sequence::PerChain,
            frontier: frontier(&[(1, 9), (137, 4)]),
        };
        assert_eq!(
            (
                above(&bounds, Some("chain_id"), "id").unwrap(),
                above(&bounds, None, "id")
                    .err()
                    .map(|error| error.to_string().contains("no chain-id column")),
            ),
            (
                "((`chain_id` = 1 AND `id` > 9) OR (`chain_id` = 137 AND `id` > 4))".to_string(),
                Some(true)
            )
        );
    }

    #[test]
    fn numbers_are_recognised_by_their_spelling_alone() {
        assert_eq!(
            ["1", "-1.5", "1e21", "2.5E-3", "", "-", "1.", ".5", "0x1", "1e"].map(is_number),
            [true, true, true, true, false, false, false, false, false, false]
        );
    }
}
