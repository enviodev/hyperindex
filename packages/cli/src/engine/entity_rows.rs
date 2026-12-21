//! Entity rows between the shapes storage and staging lay them out in and the
//! one `entities` keeps them in: a staged change set read into a layer, a
//! result set read into rows, rows laid out as the result a handler's read
//! gets, and a rollback's rows staged as the changes its batch writes.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use serde_json::Value as Json;

use super::entities::filter::{Compare, FieldShape, Shape};
use super::entities::value::{Key, Row, Value};
use super::entities::{RowRef, RowSource};
use crate::config_parsing::indexer_config::ChainIdMode;
use crate::storage::changes;
use crate::storage::columnar::{Arena, Column, ColumnKind, ColumnSpec};
use crate::storage::rows::{Cell, ColumnRead, ReadKind, ResultSet, lay_out};
use crate::storage::schema::{Encoding, Entity, Field, FieldType};

/// How an entity's fields compare, by what each reads back as.
pub(crate) fn shape_of(entity: &Entity, mode: ChainIdMode) -> Result<Shape> {
    let (id, _) = entity.id()?;
    Ok(Shape {
        fields: entity
            .fields
            .iter()
            .map(|field| FieldShape {
                column: field.pg_column.clone(),
                compare: compare_of(field, mode),
                is_list: field.is_array,
            })
            .collect(),
        id,
    })
}

fn compare_of(field: &Field, mode: ChainIdMode) -> Compare {
    match (&field.field_type, field.read_kind(mode)) {
        (FieldType::Enum { variants, .. }, _) => Compare::Enum(variants.clone()),
        (FieldType::String, _) => Compare::Text,
        (FieldType::Json, _) => Compare::Json,
        (_, ReadKind::Float | ReadKind::Tape) => Compare::Float,
        (_, ReadKind::Bool) => Compare::Bool,
        (_, ReadKind::Timestamp) => Compare::Timestamp,
        (_, ReadKind::Bytes) => Compare::Bytes,
        (_, ReadKind::Json) => Compare::Json,
        (_, ReadKind::Text | ReadKind::BigInt | ReadKind::List) => Compare::Decimal,
    }
}

/// What reads back for each column of the entity's rows: its fields, then the
/// chain column of a per-chain entity, as storage returns them.
fn columns_of(entity: &Entity, mode: ChainIdMode) -> Vec<(Field, ColumnRead)> {
    entity
        .fields
        .iter()
        .cloned()
        .chain(entity.chain_id.as_ref().map(|chain_id| chain_id.field()))
        .map(|field| {
            let kind = field.read_kind(mode);
            let read = if field.is_array {
                ColumnRead::list(&field.pg_column, kind)
            } else {
                ColumnRead::scalar(&field.pg_column, kind)
            };
            (field, read)
        })
        .collect()
}

/// A number as the text storage hands back for an integer column: no
/// fraction and no exponent.
fn number_text(number: f64) -> Box<str> {
    format!("{number}").into()
}

/// One staged JSON list element, as the field's element reads back.
fn element_value(element: &Json, kind: ReadKind) -> Result<Value> {
    Ok(match (element, kind) {
        (Json::Null, _) => Value::Null,
        (Json::Bool(flag), _) => Value::Bool(*flag),
        (Json::Number(number), ReadKind::Timestamp) => {
            Value::Timestamp(number.as_f64().context("a timestamp is not a number")?)
        }
        (Json::Number(number), ReadKind::Float | ReadKind::Tape) => {
            Value::Number(number.as_f64().context("a number is out of range")?)
        }
        (Json::Number(number), _) => Value::Text(number.to_string().into()),
        (Json::String(text), _) => Value::Text(text.as_str().into()),
        (Json::Array(bytes), ReadKind::Bytes) => Value::Bytes(
            bytes
                .iter()
                .map(|byte| {
                    byte.as_u64()
                        .and_then(|byte| u8::try_from(byte).ok())
                        .with_context(|| format!("`{byte}` is not a byte"))
                })
                .collect::<Result<Vec<u8>>>()?
                .into(),
        ),
        (other, _) => bail!("`{other}` is not a list element a field holds"),
    })
}

/// A staged value, as it reads back.
fn staged_value(field: &Field, column: &Column, row: usize, mode: ChainIdMode) -> Result<Value> {
    if column.is_null(row) {
        return Ok(Value::Null);
    }
    let kind = field.read_kind(mode);
    Ok(match (field.encoding(), column.kind()) {
        (Encoding::List, ColumnKind::Text) => {
            let list: Vec<Json> = serde_json::from_slice(column.bytes_at(row))
                .context("a list's value is not a JSON array")?;
            Value::List(
                list.iter()
                    .map(|element| element_value(element, kind))
                    .collect::<Result<Vec<_>>>()?
                    .into(),
            )
        }
        (Encoding::Bool, ColumnKind::F64) => Value::Bool(column.f64_at(row) != 0.0),
        (Encoding::Date, ColumnKind::F64) => Value::Timestamp(column.f64_at(row)),
        (Encoding::Number, ColumnKind::F64) => {
            if matches!(kind, ReadKind::Float | ReadKind::Tape) {
                Value::Number(column.f64_at(row))
            } else {
                Value::Text(number_text(column.f64_at(row)))
            }
        }
        (_, ColumnKind::Text) => Value::Text(column.str_at(row)?.into()),
        (_, ColumnKind::Bytes) => Value::Bytes(column.bytes_at(row).into()),
        (encoding, kind) => bail!(
            "`{}` was staged as {kind:?}, which no {encoding:?} value is",
            field.name
        ),
    })
}

/// A staged change set, its rows read into values one at a time.
struct StagedRows {
    entity: Arc<Entity>,
    arena: Arena,
    mode: ChainIdMode,
}

impl RowSource for StagedRows {
    fn row(&self, index: usize) -> Result<Row> {
        self.entity
            .fields
            .iter()
            .zip(self.arena.columns())
            .map(|(field, column)| staged_value(field, column, index, self.mode))
            .collect()
    }
}

/// The latest change of every id a change set holds: the row it set, kept in
/// the change set until a read returns it, or none for one it deleted. Reads
/// only the ids.
pub(crate) fn staged_changes(
    entity: &Arc<Entity>,
    arena: &Arena,
    mode: ChainIdMode,
) -> Result<BTreeMap<Key, Option<RowRef>>> {
    let (id, _) = entity.id()?;
    let source: Arc<dyn RowSource> = Arc::new(StagedRows {
        entity: entity.clone(),
        arena: arena.copy_sealed()?,
        mode,
    });
    let columns = arena.columns();
    let fields = entity.fields.len();
    let mut latest = BTreeMap::new();
    for row in 0..arena.rows() {
        let is_delete = columns[fields + 1].f64_at(row) != 0.0;
        let key = Key::of(&staged_value(&entity.fields[id], &columns[id], row, mode)?)
            .with_context(|| format!("A change of \"{}\" has no id", entity.name))?;
        let value = (!is_delete).then(|| RowRef::Kept {
            source: source.clone(),
            index: row,
        });
        latest.insert(key, value);
    }
    Ok(latest)
}

fn result_value(column: &Column, read: &ColumnRead, row: usize) -> Result<Value> {
    if column.is_null(row) {
        return Ok(Value::Null);
    }
    Ok(match read.kind {
        ReadKind::List => {
            let (elements, row_ends) = column.list()?;
            let end = row_ends[row] as usize;
            let start = if row == 0 {
                0
            } else {
                row_ends[row - 1] as usize
            };
            let element = ColumnRead {
                name: read.name.clone(),
                kind: read
                    .element
                    .context("a list column names no element kind")?,
                element: None,
            };
            Value::List(
                (start..end)
                    .map(|index| result_value(elements, &element, index))
                    .collect::<Result<Vec<_>>>()?
                    .into(),
            )
        }
        ReadKind::Float | ReadKind::Tape => Value::Number(column.f64_at(row)),
        ReadKind::Bool => Value::Bool(column.f64_at(row) != 0.0),
        ReadKind::Timestamp => Value::Timestamp(column.f64_at(row)),
        ReadKind::Text | ReadKind::Json | ReadKind::BigInt => {
            Value::Text(column.str_at(row)?.into())
        }
        ReadKind::Bytes => Value::Bytes(column.bytes_at(row).into()),
    })
}

/// The rows of a result set storage returned for the entity, each with its
/// key.
pub(crate) fn result_rows(entity: &Entity, result: &ResultSet) -> Result<Vec<(Key, Row)>> {
    let (id, _) = entity.id()?;
    let positions = entity
        .fields
        .iter()
        .map(|field| {
            result
                .columns
                .iter()
                .position(|column| column.name == field.pg_column)
                .with_context(|| {
                    format!(
                        "\"{}\" was read back without its `{}` column",
                        entity.name, field.pg_column
                    )
                })
        })
        .collect::<Result<Vec<_>>>()?;
    let columns = result.arena.columns();
    (0..result.arena.rows())
        .map(|row| {
            let values = positions
                .iter()
                .map(|&position| result_value(&columns[position], &result.columns[position], row))
                .collect::<Result<Row>>()?;
            let key = Key::of(&values[id])
                .with_context(|| format!("A row of \"{}\" has no id", entity.name))?;
            Ok((key, values))
        })
        .collect()
}

/// The chain a per-chain entity's row is read back under. None for a
/// cross-chain entity.
fn chain_of(entity: &Entity, result: &ResultSet, row: usize) -> Result<Option<u64>> {
    let Some(chain) = &entity.chain_id else {
        return Ok(None);
    };
    let position = result
        .columns
        .iter()
        .position(|column| column.name == chain.pg_column)
        .with_context(|| format!("\"{}\" was read back without its chain column", entity.name))?;
    let column = &result.arena.columns()[position];
    match result_value(column, &result.columns[position], row)? {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a chain id is a whole, non-negative number"
        )]
        Value::Number(chain_id) => Ok(Some(chain_id as u64)),
        Value::Text(chain_id) => {
            Ok(Some(chain_id.parse().with_context(|| {
                format!("`{chain_id}` is not a chain id")
            })?))
        }
        other @ (Value::Null
        | Value::Bool(_)
        | Value::Bytes(_)
        | Value::Timestamp(_)
        | Value::List(_)) => bail!("{other:?} is not a chain id"),
    }
}

/// A row a rollback changed: its chain, for a per-chain entity, its key, and
/// the row it restores, or none for one it removes.
pub(crate) type RolledBack = (Option<u64>, Key, Option<Row>);

/// What a rollback leaves each row of the entity it changed as.
pub(crate) fn rollback_changes(
    entity: &Entity,
    removed: &ResultSet,
    restored: &ResultSet,
) -> Result<Vec<RolledBack>> {
    let (id, _) = entity.id()?;
    let id_column = removed
        .columns
        .iter()
        .position(|column| column.name == entity.fields[id].pg_column)
        .with_context(|| format!("A rollback of \"{}\" removed rows with no id", entity.name))?;
    let mut changes = Vec::with_capacity(removed.arena.rows() + restored.arena.rows());
    for row in 0..removed.arena.rows() {
        let value = result_value(
            &removed.arena.columns()[id_column],
            &removed.columns[id_column],
            row,
        )?;
        let key = Key::of(&value).with_context(|| {
            format!("A rollback of \"{}\" removed a row with no id", entity.name)
        })?;
        changes.push((chain_of(entity, removed, row)?, key, None));
    }
    for (row, (key, values)) in result_rows(entity, restored)?.into_iter().enumerate() {
        changes.push((chain_of(entity, restored, row)?, key, Some(values)));
    }
    Ok(changes)
}

fn cell_of(value: &Value) -> Cell<'_> {
    match value {
        Value::Null => Cell::Null,
        Value::Bool(flag) => Cell::Bool(*flag),
        Value::Number(number) => Cell::Num(*number),
        Value::Text(text) => Cell::Str(std::borrow::Cow::Borrowed(text)),
        Value::Bytes(bytes) => Cell::Bytes(std::borrow::Cow::Borrowed(bytes)),
        Value::Timestamp(ms) => Cell::Timestamp(*ms),
        Value::List(items) => Cell::Arr(items.iter().map(cell_of).collect()),
    }
}

/// The chain column's value, as storage returns it.
fn chain_cell(chain_id: u64, mode: ChainIdMode) -> Cell<'static> {
    match mode {
        #[expect(clippy::cast_precision_loss, reason = "an Int32 chain id fits")]
        ChainIdMode::Int32 => Cell::Num(chain_id as f64),
        ChainIdMode::Int64 => Cell::Str(std::borrow::Cow::Owned(chain_id.to_string())),
    }
}

/// Rows of the entity within one chain scope, laid out as storage would have
/// returned them.
pub(crate) fn result_of(
    entity: &Entity,
    chain_id: Option<u64>,
    mode: ChainIdMode,
    rows: &[Row],
) -> Result<ResultSet> {
    let columns = columns_of(entity, mode);
    let mut cells = Vec::with_capacity(rows.len() * columns.len());
    for row in rows {
        cells.extend(row.iter().map(cell_of));
        if entity.chain_id.is_some() {
            cells.push(chain_cell(
                chain_id.context("A per-chain entity's rows were read without their chain")?,
                mode,
            ));
        }
    }
    lay_out(&cells, columns.into_iter().map(|(_, read)| read).collect())
}

/// The ids of rows, with the chain column of a per-chain entity: what a
/// rollback changed, as `onRollback` reports it.
pub(crate) fn ids_result(
    entity: &Entity,
    chain_id: Option<u64>,
    mode: ChainIdMode,
    keys: &[Key],
) -> Result<ResultSet> {
    let (id, _) = entity.id()?;
    let mut columns = columns_of(entity, mode);
    let chain_column = entity.chain_id.as_ref().map(|_| columns.len() - 1);
    let keep: Vec<usize> = std::iter::once(id).chain(chain_column).collect();
    let mut cells = Vec::with_capacity(keys.len() * keep.len());
    let values: Vec<Value> = keys.iter().map(key_value).collect();
    for value in &values {
        cells.push(cell_of(value));
        if chain_column.is_some() {
            cells.push(chain_cell(
                chain_id.context("A per-chain entity's rows were read without their chain")?,
                mode,
            ));
        }
    }
    let reads = keep
        .into_iter()
        .map(|column| {
            std::mem::replace(
                &mut columns[column].1,
                ColumnRead::scalar("", ReadKind::Text),
            )
        })
        .collect();
    lay_out(&cells, reads)
}

/// The id a key was made from.
fn key_value(key: &Key) -> Value {
    match key {
        Key::Text(text) => Value::Text(text.clone()),
        Key::Bytes(bytes) => Value::Bytes(bytes.clone()),
        Key::Number(bits) => Value::Number(f64::from_bits(*bits)),
    }
}

/// A list element in the encoding staging gives it.
fn staged_element(value: &Value, encoding: Encoding) -> Result<Json> {
    let number = |number: f64| -> Result<Json> {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "only a whole number within i64 is taken as one"
        )]
        if number.fract() == 0.0 && number.abs() < 9.0e15 {
            Ok(Json::from(number as i64))
        } else {
            serde_json::Number::from_f64(number)
                .map(Json::Number)
                .with_context(|| format!("{number} is not a finite number"))
        }
    };
    Ok(match (value, encoding) {
        (Value::Null, _) => Json::Null,
        (Value::Bool(flag), _) => Json::Bool(*flag),
        (Value::Number(value) | Value::Timestamp(value), _) => number(*value)?,
        (Value::Text(text), Encoding::Number | Encoding::Date) => number(
            text.parse()
                .with_context(|| format!("`{text}` is not a number"))?,
        )?,
        (Value::Text(text), _) => Json::String(text.to_string()),
        (Value::Bytes(bytes), _) => {
            Json::Array(bytes.iter().map(|&byte| Json::from(byte)).collect())
        }
        (Value::List(_), _) => bail!("a list element can't be a list"),
    })
}

fn stage_value(
    arena: &mut Arena,
    column: usize,
    row: usize,
    field: &Field,
    value: &Value,
) -> Result<()> {
    match (value, field.encoding()) {
        (Value::Null, _) => arena.mark_null(column, row),
        (Value::List(items), _) => {
            let element = field.field_type.encoding();
            let list = items
                .iter()
                .map(|item| staged_element(item, element))
                .collect::<Result<Vec<_>>>()?;
            arena.set_bytes(column, row, Json::Array(list).to_string().as_bytes());
        }
        (Value::Bool(flag), _) => arena.set_f64(column, row, if *flag { 1.0 } else { 0.0 }),
        (Value::Number(number) | Value::Timestamp(number), _) => {
            arena.set_f64(column, row, *number)
        }
        (Value::Text(text), Encoding::Number | Encoding::Date) => arena.set_f64(
            column,
            row,
            text.parse()
                .with_context(|| format!("`{text}` is not a number for `{}`", field.name))?,
        ),
        (Value::Text(text), _) => arena.set_bytes(column, row, text.as_bytes()),
        (Value::Bytes(bytes), _) => arena.set_bytes(column, row, bytes),
    }
    Ok(())
}

/// Rows a rollback restored or removed, staged as the changes the batch that
/// carries it writes, all at `checkpoint_id`. None when there are none.
pub(crate) fn staged_rollback(
    entity: &Entity,
    rows: &BTreeMap<Key, Option<RowRef>>,
    checkpoint_id: i64,
) -> Result<Option<Arena>> {
    if rows.is_empty() {
        return Ok(None);
    }
    let (id, _) = entity.id()?;
    let (names, kinds) = changes::layout(entity);
    let specs: Vec<ColumnSpec> = kinds.iter().map(|&kind| ColumnSpec::Scalar(kind)).collect();
    let mut arena = Arena::new_filled(rows.len(), &specs);
    let fields = entity.fields.len();
    for (row, (key, value)) in rows.iter().enumerate() {
        match value {
            Some(values) => {
                let values = values.row()?;
                for (column, (field, value)) in entity.fields.iter().zip(values.iter()).enumerate()
                {
                    stage_value(&mut arena, column, row, field, value)?;
                }
            }
            None => {
                let id_value = key_value(key);
                for (column, field) in entity.fields.iter().enumerate() {
                    if column == id {
                        stage_value(&mut arena, column, row, field, &id_value)?;
                    } else {
                        arena.mark_null(column, row);
                    }
                }
            }
        }
        arena.set_i64(fields, row, checkpoint_id);
        arena.set_f64(fields + 1, row, if value.is_some() { 0.0 } else { 1.0 });
    }
    arena.seal(&names)?;
    Ok(Some(arena))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::changes::test_support::{Change, change_set};
    use crate::storage::schema::test_support::entity;
    use pretty_assertions::assert_eq;
    use std::sync::Arc;

    fn pool() -> Arc<Entity> {
        Arc::new(entity(
            "Pool",
            vec![
                crate::storage::schema::test_support::id(),
                Field::new("owner", FieldType::String),
                Field::new("count", FieldType::UInt52),
            ],
            None,
        ))
    }

    #[test]
    fn a_change_set_reads_as_the_latest_change_of_each_id_and_lays_out_as_storage_reads() {
        let changes = change_set(
            pool(),
            None,
            false,
            &[
                Change::Set(&[Some("a"), Some("x"), Some("1")], 1),
                Change::Set(&[Some("b"), Some("y"), Some("2")], 1),
                Change::Set(&[Some("a"), Some("z"), Some("3")], 2),
                Change::Delete("b", 2),
            ],
        );
        let latest = staged_changes(&pool(), &changes.rows, ChainIdMode::Int32).unwrap();
        let row_a = latest[&Key::Text("a".into())]
            .as_ref()
            .unwrap()
            .row()
            .unwrap();
        let result = result_of(
            &pool(),
            None,
            ChainIdMode::Int32,
            std::slice::from_ref(&row_a),
        )
        .unwrap();
        assert_eq!(
            (
                latest.get(&Key::Text("b".into())).map(Option::is_some),
                result_rows(&pool(), &result).unwrap(),
            ),
            (
                Some(false),
                vec![(
                    Key::Text("a".into()),
                    Row::from(vec![
                        Value::Text("a".into()),
                        Value::Text("z".into()),
                        Value::Text("3".into()),
                    ])
                )]
            )
        );
    }
}
