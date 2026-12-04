//! EXPERIMENT: committed entity rows held in Rust, column by column, so a load
//! by id is answered from memory once a row has been written or read.
//!
//! Data-oriented throughout:
//! - A table is a structure of arrays: per column one `u64` array (numbers,
//!   booleans and timestamps as `f64` bits) or one byte heap with a packed
//!   span per row, plus a null bitset. A row is a `u32` index into them, and
//!   nothing is allocated per row or per value.
//! - The id index is one flat open-addressing array of `u64` slots: the upper
//!   32 bits hold a tag of the key's hash and the lower 32 the row index plus
//!   one, so a probe rejects almost every other key without reading its bytes.
//! - A key's bytes live in one heap too: the chain's digits and a NUL
//!   (per-chain entities only) and the id as the store compares it (text without NUL,
//!   a number's `f64` bits, raw bytes).
//! - A commit writes straight from the staged columns, and a load copies
//!   straight from these arrays into the result arena JavaScript reads.

// Packing indices and spans into words is the point of this module; every cast
// is bounded by the checks against `MAX_LEN`, `MAX_OFFSET` and `u32::MAX`.
#![allow(clippy::cast_possible_truncation)]

use std::fmt::Write as _;
use std::io::Write as _;
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use anyhow::Result;

use crate::entity_filter::{Condition, Operator, ValueKind};
use crate::storage::changes::ChangeSet;
use crate::storage::columnar::{Arena, ColumnSpec};
use crate::storage::rows::{Cell, ColumnRead, Decoded, ReadKind, ResultSet};
use crate::storage::schema::{Encoding, Entity};

/// The most the store holds before it starts over.
const MAX_BYTES: usize = 512 * 1024 * 1024;

/// A power of two, as the slot mask needs.
const INITIAL_SLOTS: usize = 1024;

pub(crate) static HITS: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISSES: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISMATCHES: AtomicU64 = AtomicU64::new(0);

// A span packs a value's offset in its heap above its length.
const LEN_BITS: u32 = 24;
const MAX_LEN: usize = (1 << LEN_BITS) - 1;
const MAX_OFFSET: usize = 1 << (64 - LEN_BITS);

fn span(offset: usize, len: usize) -> u64 {
    ((offset as u64) << LEN_BITS) | len as u64
}

fn span_range(span: u64) -> Range<usize> {
    let start = (span >> LEN_BITS) as usize;
    start..start + (span as usize & MAX_LEN)
}

fn hash(bytes: &[u8]) -> u64 {
    const K: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut h = (bytes.len() as u64) ^ 0x243f_6a88_85a3_08d3;
    let mut chunks = bytes.chunks_exact(8);
    for chunk in &mut chunks {
        h = (h ^ u64::from_le_bytes(chunk.try_into().unwrap()))
            .wrapping_mul(K)
            .rotate_left(31);
    }
    let rest = chunks.remainder();
    if !rest.is_empty() {
        let mut word = [0u8; 8];
        word[..rest.len()].copy_from_slice(rest);
        h = (h ^ u64::from_le_bytes(word))
            .wrapping_mul(K)
            .rotate_left(31);
    }
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h ^= h >> 33;
    h = h.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
    h ^ (h >> 33)
}

fn bit(bits: &[u64], index: usize) -> bool {
    bits[index / 64] & (1 << (index % 64)) != 0
}

fn set_bit(bits: &mut [u64], index: usize, value: bool) {
    let word = &mut bits[index / 64];
    let mask = 1 << (index % 64);
    if value {
        *word |= mask
    } else {
        *word &= !mask
    }
}

/// Text as Postgres keeps it: without NUL, the one character it can't hold.
fn push_text(heap: &mut Vec<u8>, text: &[u8]) {
    if text.contains(&0) {
        heap.extend(text.iter().copied().filter(|&byte| byte != 0));
    } else {
        heap.extend_from_slice(text);
    }
}

/// How an id compares, from how the entity encodes it.
#[derive(Clone, Copy, PartialEq)]
enum IdKind {
    Text,
    Number,
    Bytes,
}

impl IdKind {
    fn of(encoding: Encoding) -> Option<Self> {
        match encoding {
            Encoding::Text | Encoding::Digits => Some(IdKind::Text),
            Encoding::Number => Some(IdKind::Number),
            Encoding::Bytes => Some(IdKind::Bytes),
            _ => None,
        }
    }

    /// The id as a filter spells it.
    fn push_spelled(self, heap: &mut Vec<u8>, text: &str) -> Option<()> {
        match self {
            IdKind::Text => push_text(heap, text.as_bytes()),
            IdKind::Number => {
                heap.extend_from_slice(&text.parse::<f64>().ok()?.to_bits().to_le_bytes())
            }
            IdKind::Bytes => {
                let digits = text.strip_prefix("0x").unwrap_or(text).as_bytes();
                if !digits.len().is_multiple_of(2) {
                    return None;
                }
                for pair in digits.chunks_exact(2) {
                    heap.push(u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?);
                }
            }
        }
        Some(())
    }

    /// The id as a decoded cell holds it.
    fn push_cell(self, heap: &mut Vec<u8>, cell: &Cell<'_>) -> Option<()> {
        match (self, cell) {
            (IdKind::Text, Cell::Str(text)) => push_text(heap, text.as_bytes()),
            (IdKind::Number, Cell::Num(number)) => {
                heap.extend_from_slice(&number.to_bits().to_le_bytes())
            }
            (IdKind::Number, Cell::Str(text)) => return self.push_spelled(heap, text),
            (IdKind::Bytes, Cell::Bytes(bytes)) => heap.extend_from_slice(bytes),
            _ => return None,
        }
        Some(())
    }
}

/// A chain as a key starts with it: its digits, then a NUL, which no digit is.
fn push_chain(key: &mut Vec<u8>, chain: impl std::fmt::Display) {
    write!(key, "{chain}\0").unwrap();
}

fn push_chain_cell(key: &mut Vec<u8>, cell: &Cell<'_>) -> Option<()> {
    match cell {
        Cell::Num(number) => push_chain(key, number),
        Cell::Str(text) => push_chain(key, text),
        _ => return None,
    }
    Some(())
}

/// The keys a load asks for, one heap and a span each.
pub(crate) struct Keys {
    heap: Vec<u8>,
    spans: Vec<u64>,
    /// Each key's value as the filter spelled it, to ask Postgres for misses.
    values: Vec<Vec<Option<String>>>,
    id_condition: usize,
}

impl Keys {
    fn key(&self, index: usize) -> &[u8] {
        &self.heap[span_range(self.spans[index])]
    }

    /// The filter for the keys at these indices alone.
    pub(crate) fn query_for(&self, conditions: &[Condition], indices: &[u32]) -> Vec<Condition> {
        let mut query = conditions.to_vec();
        query[self.id_condition].values = indices
            .iter()
            .map(|&index| self.values[index as usize].clone())
            .collect();
        query
    }
}

/// The filter of a load by ids: one `In` on the id column, and the chain for a
/// per-chain entity. Anything else isn't answered from the store.
pub(crate) fn keys(entity: &Entity, conditions: &[Condition]) -> Option<Keys> {
    let (_, id_field) = entity.id().ok()?;
    let kind = IdKind::of(id_field.encoding())?;
    let mut chain = None;
    let mut id_condition = None;
    for (index, condition) in conditions.iter().enumerate() {
        match condition.operator {
            Operator::Eq if condition.is_chain_id => {
                chain = Some(condition.values.first()?.first()?.as_deref()?);
            }
            Operator::In if condition.column == id_field.pg_column && !condition.is_list => {
                id_condition = Some(index);
            }
            _ => return None,
        }
    }
    let id_condition = id_condition?;
    if entity.chain_id.is_some() != chain.is_some() {
        return None;
    }
    if kind == IdKind::Bytes && conditions[id_condition].kind != ValueKind::Bytes {
        return None;
    }
    let values = &conditions[id_condition].values;
    let mut keys = Keys {
        heap: Vec::with_capacity(values.len() * 48),
        spans: Vec::with_capacity(values.len()),
        values: Vec::with_capacity(values.len()),
        id_condition,
    };
    for value in values {
        let start = keys.heap.len();
        if let Some(chain) = chain {
            push_chain(&mut keys.heap, chain);
        }
        kind.push_spelled(&mut keys.heap, value.first()?.as_deref()?)?;
        keys.spans.push(span(start, keys.heap.len() - start));
        keys.values.push(value.clone());
    }
    Some(keys)
}

enum Values {
    Words(Vec<u64>),
    Bytes {
        heap: Vec<u8>,
        spans: Vec<u64>,
        /// Bytes of values since replaced, reclaimed once they are half the heap.
        garbage: usize,
    },
}

struct Column {
    values: Values,
    nulls: Vec<u64>,
}

/// Where a commit takes a column's value from.
#[derive(Clone, Copy)]
enum Source {
    Chain { as_text: bool },
    Field { field: usize, convert: Convert },
}

#[derive(Clone, Copy)]
enum Convert {
    Word,
    Bool,
    NumberText,
    Text,
    Copy,
}

struct Table {
    /// How Postgres reads the table back, which every answer repeats.
    columns: Vec<ColumnRead>,
    names: Vec<String>,
    plan: Vec<Source>,
    id_field: usize,
    id_kind: IdKind,
    id_column: usize,
    chain_column: Option<usize>,
    values: Vec<Column>,
    /// Whether a row holds an entity, rather than the store knowing there is
    /// none under its key.
    present: Vec<u64>,
    key_heap: Vec<u8>,
    key_spans: Vec<u64>,
    slots: Vec<u64>,
    rows: usize,
    /// Bumped by every commit, so a load that read Postgres before it can't put
    /// back what the commit replaced.
    generation: u64,
    /// The table was empty when the run started and every row since went
    /// through the store, so a key it doesn't hold names no entity.
    complete: bool,
}

/// A value on its way into a column.
enum Value<'a> {
    Null,
    Word(u64),
    Bytes(&'a [u8]),
    Text(&'a [u8]),
}

impl Table {
    /// The table as a commit can keep it up to date, or `None` where one of its
    /// columns can't be derived from what is staged.
    fn new(entity: &Entity, columns: &[ColumnRead]) -> Option<Self> {
        let (id_field, id) = entity.id().ok()?;
        let id_kind = IdKind::of(id.encoding())?;
        let chain_name = entity
            .chain_id
            .as_ref()
            .map(|chain| chain.pg_column.as_str());
        let plan = columns
            .iter()
            .map(|column| {
                if Some(column.name.as_str()) == chain_name {
                    return match column.kind {
                        ReadKind::Float => Some(Source::Chain { as_text: false }),
                        ReadKind::Text => Some(Source::Chain { as_text: true }),
                        _ => None,
                    };
                }
                let field = entity
                    .fields
                    .iter()
                    .position(|field| field.pg_column == column.name)?;
                let convert = match (entity.fields[field].encoding(), column.kind) {
                    (Encoding::Number, ReadKind::Float) | (Encoding::Date, ReadKind::Timestamp) => {
                        Convert::Word
                    }
                    (Encoding::Number, ReadKind::Text) => Convert::NumberText,
                    (Encoding::Bool, ReadKind::Bool) => Convert::Bool,
                    (Encoding::Text, ReadKind::Text) => Convert::Text,
                    (Encoding::Digits, ReadKind::Text) | (Encoding::Bytes, ReadKind::Bytes) => {
                        Convert::Copy
                    }
                    _ => return None,
                };
                Some(Source::Field { field, convert })
            })
            .collect::<Option<Vec<_>>>()?;
        let id_column = columns
            .iter()
            .position(|column| column.name == id.pg_column)?;
        let chain_column = match chain_name {
            Some(name) => Some(columns.iter().position(|column| column.name == name)?),
            None => None,
        };
        Some(Self {
            names: columns.iter().map(|column| column.name.clone()).collect(),
            values: columns
                .iter()
                .map(|column| Column {
                    values: match column.kind {
                        ReadKind::Text | ReadKind::Bytes => Values::Bytes {
                            heap: Vec::new(),
                            spans: Vec::new(),
                            garbage: 0,
                        },
                        _ => Values::Words(Vec::new()),
                    },
                    nulls: Vec::new(),
                })
                .collect(),
            columns: columns.to_vec(),
            plan,
            id_field,
            id_kind,
            id_column,
            chain_column,
            present: Vec::new(),
            key_heap: Vec::new(),
            key_spans: Vec::new(),
            slots: vec![0; INITIAL_SLOTS],
            rows: 0,
            generation: 0,
            complete: false,
        })
    }

    fn key(&self, row: usize) -> &[u8] {
        &self.key_heap[span_range(self.key_spans[row])]
    }

    fn find(&self, key: &[u8]) -> Option<usize> {
        let hash = hash(key);
        let tag = hash >> 32;
        let mask = self.slots.len() - 1;
        let mut slot = hash as usize & mask;
        loop {
            let entry = self.slots[slot];
            if entry == 0 {
                return None;
            }
            let row = (entry as u32 - 1) as usize;
            if entry >> 32 == tag && self.key(row) == key {
                return Some(row);
            }
            slot = (slot + 1) & mask;
        }
    }

    fn place(slots: &mut [u64], hash: u64, row: usize) {
        let mask = slots.len() - 1;
        let mut slot = hash as usize & mask;
        while slots[slot] != 0 {
            slot = (slot + 1) & mask;
        }
        slots[slot] = (hash >> 32) << 32 | (row as u64 + 1);
    }

    fn find_or_add(&mut self, key: &[u8]) -> Option<usize> {
        if let Some(row) = self.find(key) {
            return Some(row);
        }
        if self.rows >= u32::MAX as usize - 1 || key.len() > MAX_LEN {
            return None;
        }
        if (self.rows + 1) * 2 > self.slots.len() {
            let mut slots = vec![0; self.slots.len() * 2];
            for row in 0..self.rows {
                Self::place(&mut slots, hash(self.key(row)), row);
            }
            self.slots = slots;
        }
        let row = self.rows;
        self.rows += 1;
        let start = self.key_heap.len();
        self.key_heap.extend_from_slice(key);
        self.key_spans.push(span(start, key.len()));
        Self::place(&mut self.slots, hash(key), row);
        let words = self.rows.div_ceil(64);
        self.present.resize(words, 0);
        for column in &mut self.values {
            column.nulls.resize(words, 0);
            match &mut column.values {
                Values::Words(words) => words.push(0),
                Values::Bytes { spans, .. } => spans.push(0),
            }
        }
        Some(row)
    }

    /// Writes a value. `false` when it doesn't fit a span.
    fn set(&mut self, column: usize, row: usize, value: Value<'_>) -> bool {
        let column = &mut self.values[column];
        set_bit(&mut column.nulls, row, matches!(value, Value::Null));
        let text = matches!(value, Value::Text(_));
        match (&mut column.values, value) {
            (_, Value::Null) => {}
            (Values::Words(words), Value::Word(word)) => words[row] = word,
            (
                Values::Bytes {
                    heap,
                    spans,
                    garbage,
                },
                Value::Bytes(bytes) | Value::Text(bytes),
            ) => {
                *garbage += span_range(spans[row]).len();
                let start = heap.len();
                if text {
                    push_text(heap, bytes);
                } else {
                    heap.extend_from_slice(bytes);
                }
                let len = heap.len() - start;
                if len > MAX_LEN || heap.len() > MAX_OFFSET {
                    heap.truncate(start);
                    return false;
                }
                spans[row] = span(start, len);
            }
            _ => return false,
        }
        true
    }

    /// Reclaims the bytes of replaced values once they are half a heap.
    fn compact(&mut self) {
        for column in &mut self.values {
            let Values::Bytes {
                heap,
                spans,
                garbage,
            } = &mut column.values
            else {
                continue;
            };
            if *garbage < 1 << 20 || *garbage * 2 < heap.len() {
                continue;
            }
            let mut packed = Vec::with_capacity(heap.len() - *garbage);
            for value in spans.iter_mut() {
                let range = span_range(*value);
                let start = packed.len();
                packed.extend_from_slice(&heap[range.clone()]);
                *value = span(start, range.len());
            }
            *heap = packed;
            *garbage = 0;
        }
    }

    /// Drops every row and gives their memory back.
    fn forget(&mut self) {
        for column in &mut self.values {
            column.nulls = Vec::new();
            column.values = match column.values {
                Values::Words(_) => Values::Words(Vec::new()),
                Values::Bytes { .. } => Values::Bytes {
                    heap: Vec::new(),
                    spans: Vec::new(),
                    garbage: 0,
                },
            };
        }
        self.present = Vec::new();
        self.key_heap = Vec::new();
        self.key_spans = Vec::new();
        self.slots = vec![0; INITIAL_SLOTS];
        self.rows = 0;
        self.generation += 1;
        self.complete = false;
    }

    fn bytes(&self) -> usize {
        let per_column: usize = self
            .values
            .iter()
            .map(|column| {
                column.nulls.capacity() * 8
                    + match &column.values {
                        Values::Words(words) => words.capacity() * 8,
                        Values::Bytes { heap, spans, .. } => heap.capacity() + spans.capacity() * 8,
                    }
            })
            .sum();
        per_column
            + self.key_heap.capacity()
            + self.key_spans.capacity() * 8
            + self.slots.capacity() * 8
            + self.present.capacity() * 8
    }

    /// Copies the rows into an arena shaped as Postgres would answer.
    fn gather(&self, rows: &[usize]) -> Result<ResultSet> {
        let specs = self
            .columns
            .iter()
            .map(|column| ColumnSpec::Scalar(column.kind.slot()))
            .collect::<Vec<_>>();
        let mut arena = Arena::new_filled(rows.len(), &specs);
        for (index, column) in self.values.iter().enumerate() {
            match &column.values {
                Values::Words(words) => {
                    for (out, &row) in rows.iter().enumerate() {
                        if bit(&column.nulls, row) {
                            arena.mark_null(index, out);
                        } else {
                            arena.set_f64(index, out, f64::from_bits(words[row]));
                        }
                    }
                }
                Values::Bytes { heap, spans, .. } => {
                    for (out, &row) in rows.iter().enumerate() {
                        if bit(&column.nulls, row) {
                            arena.mark_null(index, out);
                        } else {
                            arena.set_bytes(index, out, &heap[span_range(spans[row])]);
                        }
                    }
                }
            }
        }
        arena.seal(&self.names)?;
        Ok(ResultSet {
            columns: self.columns.clone(),
            arena,
        })
    }

    /// Each row as a string to compare with what Postgres returns.
    fn describe(&self, rows: &[usize]) -> Vec<String> {
        rows.iter()
            .map(|&row| {
                let mut line = String::new();
                for column in &self.values {
                    if bit(&column.nulls, row) {
                        line.push_str("null|");
                        continue;
                    }
                    match &column.values {
                        Values::Words(words) => write!(line, "{}|", words[row]).unwrap(),
                        Values::Bytes { heap, spans, .. } => {
                            write!(line, "{:?}|", &heap[span_range(spans[row])]).unwrap()
                        }
                    }
                }
                line
            })
            .collect()
    }

    /// Adds what a query returned, and marks the keys it didn't return as
    /// absent. `false` when a row can't be kept, after which the table is
    /// forgotten.
    fn fill(&mut self, decoded: &Decoded<'_>, keys: &Keys, missing: &[u32]) -> bool {
        let width = self.columns.len();
        let mut key = Vec::with_capacity(64);
        for cells in decoded.cells.chunks(width.max(1)) {
            key.clear();
            if let Some(chain) = self.chain_column {
                if push_chain_cell(&mut key, &cells[chain]).is_none() {
                    return false;
                }
            }
            if self
                .id_kind
                .push_cell(&mut key, &cells[self.id_column])
                .is_none()
            {
                return false;
            }
            let Some(row) = self.find_or_add(&key) else {
                return false;
            };
            set_bit(&mut self.present, row, true);
            for (column, cell) in cells.iter().enumerate() {
                let value = match cell {
                    Cell::Null => Value::Null,
                    Cell::Bool(value) => Value::Word(if *value { 1f64 } else { 0f64 }.to_bits()),
                    Cell::Num(value) | Cell::Timestamp(value) => Value::Word(value.to_bits()),
                    Cell::Str(text) => Value::Bytes(text.as_bytes()),
                    Cell::Bytes(bytes) => Value::Bytes(bytes),
                    Cell::Arr(_) => return false,
                };
                if !self.set(column, row, value) {
                    return false;
                }
            }
        }
        for &index in missing {
            let key = keys.key(index as usize);
            if self.find(key).is_none() && self.find_or_add(key).is_none() {
                return false;
            }
        }
        true
    }

    /// The rows the keys name, each once. `None` where a key isn't known yet.
    fn resolve(&self, keys: &Keys, missing: &mut Vec<u32>) -> Vec<usize> {
        let mut rows = Vec::with_capacity(keys.spans.len());
        for index in 0..keys.spans.len() {
            match self.find(keys.key(index)) {
                Some(row) if bit(&self.present, row) => rows.push(row),
                Some(_) => {}
                None => missing.push(index as u32),
            }
        }
        rows.sort_unstable();
        rows.dedup();
        rows
    }

    /// What a commit leaves: each set row written from its staged columns, and
    /// each deleted one marked absent. `false` when a value can't be kept.
    fn commit(&mut self, changes: &ChangeSet, diff: Option<i64>) -> bool {
        let staged = changes.fields();
        let chain = changes.chain_id;
        let id = &staged[self.id_field];
        let projection = changes.project(diff);
        let mut key = Vec::with_capacity(64);
        let mut text = String::new();
        let id_kind = self.id_kind;
        let key_of = |row: usize, key: &mut Vec<u8>| {
            key.clear();
            if let Some(chain) = chain {
                push_chain(key, chain);
            }
            match id_kind {
                IdKind::Text => push_text(key, id.bytes_at(row)),
                IdKind::Number => key.extend_from_slice(&id.f64_at(row).to_bits().to_le_bytes()),
                IdKind::Bytes => key.extend_from_slice(id.bytes_at(row)),
            }
        };
        for &row in &projection.deletes {
            key_of(row, &mut key);
            let Some(stored) = self.find_or_add(&key) else {
                return false;
            };
            set_bit(&mut self.present, stored, false);
        }
        for &row in &projection.sets {
            key_of(row, &mut key);
            let Some(stored) = self.find_or_add(&key) else {
                return false;
            };
            set_bit(&mut self.present, stored, true);
            for column in 0..self.plan.len() {
                let value = match self.plan[column] {
                    Source::Chain { as_text } => {
                        let Some(chain) = chain else {
                            return false;
                        };
                        if as_text {
                            text.clear();
                            write!(text, "{chain}").unwrap();
                            Value::Bytes(text.as_bytes())
                        } else {
                            Value::Word((chain as f64).to_bits())
                        }
                    }
                    Source::Field { field, convert } => {
                        let staged = &staged[field];
                        if staged.is_null(row) {
                            Value::Null
                        } else {
                            match convert {
                                Convert::Word => Value::Word(staged.u64_at(row)),
                                Convert::Bool => Value::Word(
                                    if staged.f64_at(row) != 0.0 {
                                        1f64
                                    } else {
                                        0f64
                                    }
                                    .to_bits(),
                                ),
                                Convert::NumberText => {
                                    text.clear();
                                    write!(text, "{}", staged.f64_at(row)).unwrap();
                                    Value::Bytes(text.as_bytes())
                                }
                                Convert::Text => Value::Text(staged.bytes_at(row)),
                                Convert::Copy => Value::Bytes(staged.bytes_at(row)),
                            }
                        }
                    }
                };
                if !self.set(column, stored, value) {
                    return false;
                }
            }
        }
        true
    }
}

enum Slot {
    Unseen,
    /// A table a commit can't keep current, which loads never use.
    Unsupported,
    Kept(Box<Table>),
}

/// What the store made of a load.
pub(crate) enum Answer {
    /// Every key was known: the rows, laid out, and which they were.
    Answered(ResultSet, Vec<usize>),
    /// The keys at these indices weren't known; ask Postgres for them.
    Missing { missing: Vec<u32>, generation: u64 },
    /// Not a table the store keeps.
    Unsupported,
}

#[derive(Default)]
pub(crate) struct EntityStore {
    /// Indexed by the entity's position in the schema.
    tables: Mutex<Vec<Slot>>,
}

impl EntityStore {
    pub(crate) fn answer(&self, entity: usize, keys: &Keys) -> Result<Answer> {
        let tables = self.tables.lock().unwrap();
        let table = match tables.get(entity) {
            Some(Slot::Kept(table)) => table,
            Some(Slot::Unsupported) => return Ok(Answer::Unsupported),
            Some(Slot::Unseen) | None => {
                MISSES.fetch_add(keys.spans.len() as u64, Ordering::Relaxed);
                return Ok(Answer::Missing {
                    missing: (0..keys.spans.len() as u32).collect(),
                    generation: 0,
                });
            }
        };
        let mut missing = Vec::new();
        let rows = table.resolve(keys, &mut missing);
        if table.complete {
            missing.clear();
        }
        MISSES.fetch_add(missing.len() as u64, Ordering::Relaxed);
        HITS.fetch_add((keys.spans.len() - missing.len()) as u64, Ordering::Relaxed);
        if missing.is_empty() {
            Ok(Answer::Answered(table.gather(&rows)?, rows))
        } else {
            Ok(Answer::Missing {
                missing,
                generation: table.generation,
            })
        }
    }

    /// Keeps what Postgres returned for the missing keys and answers the whole
    /// load. `None` when a commit replaced rows since the lookup, or the table
    /// can't be kept: then the query alone doesn't answer the load.
    pub(crate) fn fill(
        &self,
        entity: &Entity,
        index: usize,
        generation: u64,
        keys: &Keys,
        missing: &[u32],
        decoded: &Decoded<'_>,
    ) -> Result<Option<(ResultSet, Vec<usize>)>> {
        let mut tables = self.tables.lock().unwrap();
        if tables.len() <= index {
            tables.resize_with(index + 1, || Slot::Unseen);
        }
        if let Slot::Unseen = tables[index] {
            tables[index] = match Table::new(entity, &decoded.columns) {
                Some(table) => Slot::Kept(Box::new(table)),
                None => Slot::Unsupported,
            };
        }
        let Slot::Kept(table) = &mut tables[index] else {
            return Ok(None);
        };
        if table.generation != generation || table.columns != decoded.columns {
            return Ok(None);
        }
        if !table.fill(decoded, keys, missing) {
            tables[index] = Slot::Unsupported;
            return Ok(None);
        }
        let mut still_missing = Vec::new();
        let rows = table.resolve(keys, &mut still_missing);
        let answer = table.gather(&rows)?;
        Self::bound(&mut tables);
        Ok(Some((answer, rows)))
    }

    /// Starts a run's view of a table from what Postgres holds: kept and
    /// complete when the table is empty, so the store alone answers it from
    /// then on; otherwise filled in by loads as they miss.
    pub(crate) fn begin(&self, entity: &Entity, index: usize, probe: &Decoded<'_>) {
        let mut tables = self.tables.lock().unwrap();
        if tables.len() <= index {
            tables.resize_with(index + 1, || Slot::Unseen);
        }
        tables[index] = match Table::new(entity, &probe.columns) {
            Some(mut table) => {
                table.complete = probe.cells.is_empty();
                Slot::Kept(Box::new(table))
            }
            None => Slot::Unsupported,
        };
    }

    pub(crate) fn describe(&self, entity: usize, rows: &[usize]) -> Vec<String> {
        match self.tables.lock().unwrap().get(entity) {
            Some(Slot::Kept(table)) => table.describe(rows),
            _ => Vec::new(),
        }
    }

    /// Postgres's rows described the way [`Table::describe`] does.
    pub(crate) fn describe_decoded(decoded: &Decoded<'_>) -> Vec<String> {
        let width = decoded.columns.len().max(1);
        decoded
            .cells
            .chunks(width)
            .map(|cells| {
                let mut line = String::new();
                for cell in cells {
                    match cell {
                        Cell::Null => line.push_str("null|"),
                        Cell::Bool(value) => {
                            write!(line, "{}|", if *value { 1f64 } else { 0f64 }.to_bits()).unwrap()
                        }
                        Cell::Num(value) | Cell::Timestamp(value) => {
                            write!(line, "{}|", value.to_bits()).unwrap()
                        }
                        Cell::Str(text) => write!(line, "{:?}|", text.as_bytes()).unwrap(),
                        Cell::Bytes(bytes) => write!(line, "{:?}|", &bytes[..]).unwrap(),
                        Cell::Arr(items) => write!(line, "{items:?}|").unwrap(),
                    }
                }
                line
            })
            .collect()
    }

    /// What a commit made of the rows the store keeps.
    pub(crate) fn commit(&self, index: usize, changes: &ChangeSet, diff: Option<i64>) {
        let mut tables = self.tables.lock().unwrap();
        let Some(Slot::Kept(table)) = tables.get_mut(index) else {
            return;
        };
        table.generation += 1;
        if !table.commit(changes, diff) {
            tables[index] = Slot::Unsupported;
            return;
        }
        table.compact();
        Self::bound(&mut tables);
    }

    /// Forgets every row, for a write the store can't follow (a rollback).
    pub(crate) fn clear(&self) {
        Self::forget_all(&mut self.tables.lock().unwrap());
    }

    fn forget_all(tables: &mut [Slot]) {
        for slot in tables.iter_mut() {
            if let Slot::Kept(table) = slot {
                table.forget();
            }
        }
    }

    fn bound(tables: &mut [Slot]) {
        let total: usize = tables
            .iter()
            .map(|slot| match slot {
                Slot::Kept(table) => table.bytes(),
                _ => 0,
            })
            .sum();
        if total > MAX_BYTES {
            Self::forget_all(tables);
        }
    }

    pub(crate) fn stats() -> String {
        format!(
            "hits={} misses={} mismatches={}\n",
            HITS.load(Ordering::Relaxed),
            MISSES.load(Ordering::Relaxed),
            MISMATCHES.load(Ordering::Relaxed),
        )
    }
}
