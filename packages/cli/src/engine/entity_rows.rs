//! Entity rows between the shapes storage and staging lay them out in and the
//! one `entities` keeps them in: a staged change set kept as it is staged, a
//! result set read into rows, rows laid out as the result a handler's read
//! gets, and a rollback's rows staged as the changes its batch writes.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use serde_json::Value as Json;

use super::entities::filter::{Compare, FieldShape, Shape};
use super::entities::value::{Key, KeyRef, Row, Value, number_bits};
use super::entities::{Changes, Held};
use crate::config_parsing::indexer_config::ChainIdMode;
use crate::js_value::JsTape;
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

fn column_of(field: &Field, mode: ChainIdMode) -> ColumnRead {
    let kind = field.read_kind(mode);
    if field.is_array {
        ColumnRead::list(&field.pg_column, kind)
    } else {
        ColumnRead::scalar(&field.pg_column, kind)
    }
}

fn write_cell(tape: &mut JsTape, cell: &Cell<'_>) {
    match cell {
        Cell::Null => tape.null(),
        Cell::Bool(flag) => tape.bool(*flag),
        Cell::Num(number) | Cell::Timestamp(number) => tape.num(*number),
        Cell::Str(text) => tape.str(text),
        Cell::Bytes(bytes) => tape.bytes(bytes),
        Cell::Arr(items) => {
            tape.arr(items.len());
            for item in items {
                write_cell(tape, item);
            }
        }
    }
}

/// The row's values, one per field, for JavaScript to build the entity from.
pub(crate) fn write_row(tape: &mut JsTape, row: &Held<StagedChanges>) -> Result<()> {
    match row {
        Held::Staged { changes, index } => {
            tape.arr(changes.entity.fields.len());
            for cell in changes.cells(*index) {
                write_cell(tape, &cell?);
            }
        }
        Held::Read(row) => {
            tape.arr(row.len());
            for value in row.iter() {
                write_cell(tape, &cell_of(value));
            }
        }
    }
    Ok(())
}

fn hash_cell(cell: &Cell<'_>, into: &mut impl Hasher) {
    std::mem::discriminant(cell).hash(into);
    match cell {
        Cell::Null => {}
        Cell::Bool(flag) => flag.hash(into),
        Cell::Num(number) | Cell::Timestamp(number) => number_bits(*number).hash(into),
        Cell::Str(text) => text.hash(into),
        Cell::Bytes(bytes) => bytes.hash(into),
        Cell::Arr(items) => {
            items.len().hash(into);
            for item in items {
                hash_cell(item, into);
            }
        }
    }
}

/// Hashes the row's values, the same however it is held.
pub(crate) fn hash_row(row: &Held<StagedChanges>, into: &mut impl Hasher) -> Result<()> {
    match row {
        Held::Staged { changes, index } => {
            for cell in changes.cells(*index) {
                hash_cell(&cell?, into);
            }
        }
        Held::Read(row) => {
            for value in row.iter() {
                hash_cell(&cell_of(value), into);
            }
        }
    }
    Ok(())
}

/// One change of a batch: the row as a run left it, and the checkpoint of its block.
pub(crate) type BatchChange = (Arc<StagedChanges>, usize, i64);

/// The changes as the batch's write takes them.
pub(crate) fn gather_changes(entity: &Entity, batch: &[BatchChange]) -> Result<Arena> {
    let rows: Vec<(&Arena, usize)> = batch
        .iter()
        .map(|(changes, index, _)| (&changes.arena, *index))
        .collect();
    let (names, _) = changes::layout(entity);
    Arena::gathered(&rows, &names, |arena| {
        for (row, &(_, _, checkpoint_id)) in batch.iter().enumerate() {
            arena.set_i64(entity.fields.len(), row, checkpoint_id);
        }
    })
}

/// What reads back for each column of the entity's rows: its fields, then the
/// chain column of a per-chain entity, as storage returns them.
fn columns_of(entity: &Entity, mode: ChainIdMode) -> Vec<ColumnRead> {
    entity
        .fields
        .iter()
        .map(|field| column_of(field, mode))
        .chain(
            entity
                .chain_id
                .as_ref()
                .map(|chain_id| column_of(&chain_id.field(), mode)),
        )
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

fn list_value(field: &Field, column: &Column, row: usize, mode: ChainIdMode) -> Result<Value> {
    let kind = field.read_kind(mode);
    let list: Vec<Json> = serde_json::from_slice(column.bytes_at(row))
        .context("a list's value is not a JSON array")?;
    Ok(Value::List(
        list.iter()
            .map(|element| element_value(element, kind))
            .collect::<Result<Vec<_>>>()?
            .into(),
    ))
}

/// A staged value as it reads back, borrowed from where it was staged.
fn staged_cell<'a>(
    field: &Field,
    column: &'a Column,
    row: usize,
    mode: ChainIdMode,
) -> Result<Cell<'a>> {
    if column.is_null(row) {
        return Ok(Cell::Null);
    }
    Ok(match (field.encoding(), column.kind()) {
        (Encoding::List, ColumnKind::Text) => owned_cell(list_value(field, column, row, mode)?),
        (Encoding::Bool, ColumnKind::F64) => Cell::Bool(column.f64_at(row) != 0.0),
        (Encoding::Date, ColumnKind::F64) => Cell::Timestamp(column.f64_at(row)),
        (Encoding::Number, ColumnKind::F64) => {
            if matches!(field.read_kind(mode), ReadKind::Float | ReadKind::Tape) {
                Cell::Num(column.f64_at(row))
            } else {
                Cell::Str(Cow::Owned(number_text(column.f64_at(row)).into()))
            }
        }
        (_, ColumnKind::Text) => Cell::Str(Cow::Borrowed(column.str_at(row)?)),
        (_, ColumnKind::Bytes) => Cell::Bytes(Cow::Borrowed(column.bytes_at(row))),
        (encoding, kind) => bail!(
            "`{}` was staged as {kind:?}, which no {encoding:?} value is",
            field.name
        ),
    })
}

fn cell_value(cell: Cell<'_>) -> Value {
    match cell {
        Cell::Null => Value::Null,
        Cell::Bool(flag) => Value::Bool(flag),
        Cell::Num(number) => Value::Number(number),
        Cell::Str(text) => Value::Text(text.into()),
        Cell::Bytes(bytes) => Value::Bytes(bytes.into()),
        Cell::Timestamp(ms) => Value::Timestamp(ms),
        Cell::Arr(items) => Value::List(items.into_iter().map(cell_value).collect()),
    }
}

fn owned_cell(value: Value) -> Cell<'static> {
    match value {
        Value::Null => Cell::Null,
        Value::Bool(flag) => Cell::Bool(flag),
        Value::Number(number) => Cell::Num(number),
        Value::Text(text) => Cell::Str(Cow::Owned(text.into())),
        Value::Bytes(bytes) => Cell::Bytes(Cow::Owned(bytes.into())),
        Value::Timestamp(ms) => Cell::Timestamp(ms),
        Value::List(items) => Cell::Arr(items.into_iter().map(owned_cell).collect()),
    }
}

/// What a batch changed in one table, in the buffers it was staged in.
pub(crate) struct StagedChanges {
    entity: Arc<Entity>,
    id: usize,
    arena: Arena,
    mode: ChainIdMode,
}

impl StagedChanges {
    /// Copies the buffers: the batch's write takes its own.
    pub(crate) fn copy(entity: &Arc<Entity>, arena: &Arena, mode: ChainIdMode) -> Result<Self> {
        Ok(Self {
            entity: entity.clone(),
            id: entity.id()?.0,
            arena: arena.copy_sealed()?,
            mode,
        })
    }

    pub(crate) fn new(entity: &Arc<Entity>, arena: Arena, mode: ChainIdMode) -> Result<Self> {
        Ok(Self {
            entity: entity.clone(),
            id: entity.id()?.0,
            arena,
            mode,
        })
    }

    fn cells(&self, index: usize) -> impl Iterator<Item = Result<Cell<'_>>> {
        self.entity
            .fields
            .iter()
            .zip(self.arena.columns())
            .map(move |(field, column)| staged_cell(field, column, index, self.mode))
    }
}

impl Changes for StagedChanges {
    fn len(&self) -> usize {
        self.arena.rows()
    }

    fn bytes(&self) -> usize {
        self.arena.bytes()
    }

    fn key(&self, index: usize) -> Result<KeyRef<'_>> {
        let cell = staged_cell(
            &self.entity.fields[self.id],
            &self.arena.columns()[self.id],
            index,
            self.mode,
        )?;
        Ok(match cell {
            Cell::Str(text) => KeyRef::Text(text),
            Cell::Bytes(bytes) => KeyRef::Bytes(bytes),
            Cell::Num(number) => KeyRef::Number(number_bits(number)),
            Cell::Null | Cell::Bool(_) | Cell::Timestamp(_) | Cell::Arr(_) => {
                bail!("A change of \"{}\" has no id", self.entity.name)
            }
        })
    }

    fn has_key(&self, index: usize, key: &KeyRef<'_>) -> bool {
        let column = &self.arena.columns()[self.id];
        match (key, column.kind()) {
            // The very bytes `key` reads, so text needs no check that it is UTF-8.
            (KeyRef::Text(text), ColumnKind::Text) => {
                !column.is_null(index) && column.bytes_at(index) == text.as_bytes()
            }
            (KeyRef::Bytes(bytes), ColumnKind::Bytes) => {
                !column.is_null(index) && column.bytes_at(index) == bytes.as_ref()
            }
            _ => self.key(index).is_ok_and(|staged| staged == *key),
        }
    }

    fn is_delete(&self, index: usize) -> bool {
        self.arena.columns()[self.entity.fields.len() + 1].f64_at(index) != 0.0
    }

    fn value(&self, index: usize, field: usize) -> Result<Value> {
        let column = &self.arena.columns()[field];
        staged_cell(&self.entity.fields[field], column, index, self.mode).map(cell_value)
    }

    fn row(&self, index: usize) -> Result<Option<Row>> {
        if self.is_delete(index) {
            return Ok(None);
        }
        self.cells(index)
            .map(|cell| Ok(cell_value(cell?)))
            .collect::<Result<Row>>()
            .map(Some)
    }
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

/// The id a key was made from, as JavaScript builds it from a row's value.
pub(crate) fn write_key(tape: &mut JsTape, key: &Key) {
    write_cell(tape, &cell_of(&key_value(key)));
}

/// The chain column's value, as storage returns it.
fn chain_cell(chain_id: u64, mode: ChainIdMode) -> Cell<'static> {
    match mode {
        #[expect(clippy::cast_precision_loss, reason = "an Int32 chain id fits")]
        ChainIdMode::Int32 => Cell::Num(chain_id as f64),
        ChainIdMode::Int64 => Cell::Str(std::borrow::Cow::Owned(chain_id.to_string())),
    }
}

/// Rows found of the entity within one chain scope, laid out as storage would
/// have returned them.
pub(crate) fn held_result(
    entity: &Entity,
    chain_id: Option<u64>,
    mode: ChainIdMode,
    rows: &[Held<StagedChanges>],
) -> Result<ResultSet> {
    let columns = columns_of(entity, mode);
    let mut cells = Vec::with_capacity(rows.len() * columns.len());
    for row in rows {
        match row {
            Held::Staged { changes, index } => {
                for cell in changes.cells(*index) {
                    cells.push(cell?);
                }
            }
            Held::Read(row) => cells.extend(row.iter().map(cell_of)),
        }
        if entity.chain_id.is_some() {
            cells.push(chain_cell(
                chain_id.context("A per-chain entity's rows were read without their chain")?,
                mode,
            ));
        }
    }
    lay_out(&cells, columns)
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
            std::mem::replace(&mut columns[column], ColumnRead::scalar("", ReadKind::Text))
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

/// A JSON document spelled as `Sql.canonicalDocument` spells it. Postgres
/// spells it its own way, and ClickHouse compares documents as their text.
fn canonical_document(text: &str) -> String {
    // Of a depth serde refuses, it stays as it is: still the same document.
    serde_json::from_str(text).map_or_else(
        |_| text.to_owned(),
        |document| {
            let mut canonical = String::with_capacity(text.len());
            push_canonical(&mut canonical, &document);
            canonical
        },
    )
}

fn push_canonical(into: &mut String, document: &Json) {
    match document {
        Json::Null | Json::Bool(_) | Json::String(_) => into.push_str(&document.to_string()),
        Json::Number(number) => push_js_number(into, number.as_f64().unwrap_or_default()),
        Json::Array(elements) => {
            into.push('[');
            for (index, element) in elements.iter().enumerate() {
                if index > 0 {
                    into.push(',');
                }
                push_canonical(into, element);
            }
            into.push(']');
        }
        Json::Object(fields) => {
            let mut fields: Vec<_> = fields.iter().collect();
            // JavaScript puts the keys that are array indexes first, whatever
            // order they were set in, and compares the others by UTF-16 unit.
            fields.sort_by_cached_key(|(key, _)| {
                let index = key
                    .parse::<u32>()
                    .ok()
                    .filter(|index| *index != u32::MAX && index.to_string() == **key);
                (
                    index.is_none(),
                    index,
                    key.encode_utf16().collect::<Vec<_>>(),
                )
            });
            into.push('{');
            for (position, (key, value)) in fields.into_iter().enumerate() {
                if position > 0 {
                    into.push(',');
                }
                into.push_str(&Json::from(key.as_str()).to_string());
                into.push(':');
                push_canonical(into, value);
            }
            into.push('}');
        }
    }
}

/// A finite number as JavaScript writes it.
fn push_js_number(into: &mut String, number: f64) {
    let magnitude = number.abs();
    into.push_str(&if number == 0. {
        "0".to_owned()
    } else if (1e-6..1e21).contains(&magnitude) {
        number.to_string()
    } else if magnitude >= 1e21 {
        format!("{number:e}").replace('e', "e+")
    } else {
        format!("{number:e}")
    });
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
        (Value::Text(text), Encoding::Document) => Json::String(canonical_document(text)),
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
        (Value::Text(text), Encoding::Document) => {
            arena.set_bytes(column, row, canonical_document(text).as_bytes());
        }
        (Value::Text(text), _) => arena.set_bytes(column, row, text.as_bytes()),
        (Value::Bytes(bytes), _) => arena.set_bytes(column, row, bytes),
    }
    Ok(())
}

/// Rows a rollback restored or removed, staged as the changes the batch that
/// carries it writes, all at `checkpoint_id`. None when there are none.
pub(crate) fn staged_rollback(
    entity: &Entity,
    rows: &BTreeMap<Key, Option<Row>>,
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
    fn a_document_is_spelled_as_javascript_spells_it() {
        assert_eq!(
            canonical_document(
                r#"{"b": [1.50, -0, 1e21, 0.0000001, 0.1], "10": null, "9": true, "a\u00e9": "x\ny", "": {"d": 1, "c": 2}}"#
            ),
            r#"{"9":true,"10":null,"":{"c":2,"d":1},"aé":"x\ny","b":[1.5,0,1e+21,1e-7,0.1]}"#
        );
    }

    #[test]
    fn a_change_is_of_the_row_its_key_names_whatever_the_ids_type() {
        let ids = |field_type: FieldType, ids: [&'static str; 2]| {
            let entity = Arc::new(entity(
                "Pool",
                vec![Field {
                    field_type,
                    ..crate::storage::schema::test_support::id()
                }],
                None,
            ));
            let changes = change_set(
                entity.clone(),
                None,
                false,
                &[Change::Set(&[Some(ids[0])], 1), Change::Delete(ids[1], 1)],
            );
            let staged = StagedChanges::copy(&entity, &changes.rows, ChainIdMode::Int32).unwrap();
            let keys = [0, 1].map(|index| staged.key(index).unwrap().into_owned());
            keys.each_ref()
                .map(|key| [0, 1].map(|index| staged.has_key(index, &key.as_ref())))
        };
        let own_only = [[true, false], [false, true]];
        assert_eq!(
            [
                ids(FieldType::String, ["a", "ab"]),
                ids(FieldType::Int32, ["1", "12"]),
                ids(FieldType::UInt52, ["1", "12"]),
                ids(FieldType::Bytea, ["\x01", "\x01\x02"]),
            ],
            [own_only; 4]
        );
    }

    #[test]
    fn a_change_set_reads_change_by_change_and_lays_out_as_storage_reads() {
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
        let staged =
            Arc::new(StagedChanges::copy(&pool(), &changes.rows, ChainIdMode::Int32).unwrap());
        let result = held_result(
            &pool(),
            None,
            ChainIdMode::Int32,
            &[Held::Staged {
                changes: staged.clone(),
                index: 2,
            }],
        )
        .unwrap();
        let row = |id: &str, owner: &str, count: &str| {
            Row::from(vec![
                Value::Text(id.into()),
                Value::Text(owner.into()),
                Value::Text(count.into()),
            ])
        };
        assert_eq!(
            (
                (0..staged.len())
                    .map(|index| {
                        (
                            staged.key(index).unwrap().into_owned(),
                            staged.row(index).unwrap(),
                        )
                    })
                    .collect::<Vec<_>>(),
                result_rows(&pool(), &result).unwrap(),
            ),
            (
                vec![
                    (Key::Text("a".into()), Some(row("a", "x", "1"))),
                    (Key::Text("b".into()), Some(row("b", "y", "2"))),
                    (Key::Text("a".into()), Some(row("a", "z", "3"))),
                    (Key::Text("b".into()), None),
                ],
                vec![(Key::Text("a".into()), row("a", "z", "3"))]
            )
        );
    }
}
