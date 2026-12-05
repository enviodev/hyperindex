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
//! - Keys and values are apart: every key the store has seen stays, with
//!   whether it names an entity and the batch that last used it, so a table
//!   that started empty answers a missing id without Postgres. Values are kept
//!   only for tables loads read, and under the byte budget the least recently
//!   used go first, never one the current or next batch uses.

// Packing indices and spans into words is the point of this module; every cast
// is bounded by the checks against `MAX_LEN`, `MAX_OFFSET` and `u32::MAX`.
#![allow(clippy::cast_possible_truncation)]

use std::collections::{BTreeMap, VecDeque};
use std::fmt::Write as _;
use std::io::Write as _;
use std::ops::Range;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use anyhow::Result;

use crate::entity_filter::{Condition, Operator, ValueKind};
use crate::storage::changes::ChangeSet;
use crate::storage::columnar::{Arena, ColumnKind, ColumnSpec};
use crate::storage::rows::{Cell, ColumnRead, Decoded, ReadKind, ResultSet};
use crate::storage::schema::{Encoding, Entity};

/// The most the store holds, unless `ENVIO_EXPERIMENT_ENTITY_STORE_BYTES` says
/// otherwise. Past it the least recently used values go first.
const DEFAULT_MAX_BYTES: usize = 512 * 1024 * 1024;

/// Rows a load or a write used in this many latest batches are never evicted:
/// the batch being processed and the one being preloaded.
const PROTECTED_BATCHES: u32 = 2;

/// A row whose values the store doesn't hold.
const NO_VALUES: u32 = u32::MAX;

/// A power of two, as the slot mask needs.
const INITIAL_SLOTS: usize = 1024;

pub(crate) static HITS: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISSES: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISMATCHES: AtomicU64 = AtomicU64::new(0);
pub(crate) static EVICTED_VALUES: AtomicU64 = AtomicU64::new(0);
pub(crate) static FORGOTTEN_TABLES: AtomicU64 = AtomicU64::new(0);
/// Filters answered from Postgres and the pending rows together.
pub(crate) static OVERLAID: AtomicU64 = AtomicU64::new(0);
/// Filters that waited for a write instead.
pub(crate) static WAITED: AtomicU64 = AtomicU64::new(0);
/// Answers verify mode couldn't compare: a later stage changed the table first.
pub(crate) static UNCHECKED: AtomicU64 = AtomicU64::new(0);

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
    /// Where each key is among the id condition's values, to ask Postgres for
    /// the misses alone.
    positions: Vec<u32>,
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
            .map(|&index| {
                conditions[self.id_condition].values[self.positions[index as usize] as usize]
                    .clone()
            })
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
        positions: Vec::with_capacity(values.len()),
        id_condition,
    };
    for (position, value) in values.iter().enumerate() {
        let start = keys.heap.len();
        if let Some(chain) = chain {
            push_chain(&mut keys.heap, chain);
        }
        kind.push_spelled(&mut keys.heap, value.first()?.as_deref()?)?;
        keys.spans.push(span(start, keys.heap.len() - start));
        keys.positions.push(u32::try_from(position).ok()?);
    }
    Some(keys)
}

/// A filter that isn't by ids, as the store tests a pending row against it.
pub(crate) struct Overlay {
    filter: Filter,
    /// What the store stood at when the load asked, which its answer must
    /// still stand at.
    settled: u32,
    generation: u64,
}

/// Every condition of a filter, each tested on a staged change the way
/// Postgres tests the row it becomes. A null never matches, as in SQL.
struct Filter {
    chain: Option<i64>,
    tests: Vec<Test>,
}

struct Test {
    field: usize,
    operator: Operator,
    /// What the field is compared with; any of them for `In`.
    targets: Targets,
}

enum Targets {
    /// Numbers, booleans as 1 or 0, and timestamps as milliseconds.
    Numbers(Vec<f64>),
    /// Text without NUL, for equality only: Postgres orders text by collation.
    Text(Vec<Vec<u8>>),
    /// A bigint's canonical digits.
    Digits(Vec<Vec<u8>>),
    /// Raw bytes, ordered as Postgres orders `bytea`.
    Bytes(Vec<Vec<u8>>),
}

impl Filter {
    /// `None` when a condition is one the store can't test.
    fn of(entity: &Entity, conditions: &[Condition]) -> Option<Self> {
        let mut filter = Filter {
            chain: None,
            tests: Vec::with_capacity(conditions.len()),
        };
        for condition in conditions {
            if condition.is_list {
                return None;
            }
            // Each value is one element; a null one matches nothing.
            let spelled = condition
                .values
                .iter()
                .map(|value| match value.as_slice() {
                    [element] => Some(element.as_deref()),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()?
                .into_iter()
                .flatten()
                .collect::<Vec<_>>();
            if condition.operator != Operator::In && condition.values.len() != 1 {
                return None;
            }
            if condition.is_chain_id {
                if condition.operator != Operator::Eq || filter.chain.is_some() {
                    return None;
                }
                // A null chain matches nothing, which no chain id is.
                filter.chain = Some(match spelled.first() {
                    Some(chain) => chain.parse().ok()?,
                    None => i64::MIN,
                });
                continue;
            }
            let field = entity
                .fields
                .iter()
                .position(|field| field.pg_column == condition.column)?;
            let equality = matches!(condition.operator, Operator::Eq | Operator::In);
            let targets = match (entity.fields[field].encoding(), condition.kind) {
                (Encoding::Number, ValueKind::Number) => Targets::Numbers(
                    spelled
                        .iter()
                        .map(|text| text.parse().ok())
                        .collect::<Option<_>>()?,
                ),
                (Encoding::Bool, ValueKind::Boolean) => Targets::Numbers(
                    spelled
                        .iter()
                        .map(|text| match *text {
                            "true" => Some(1.0),
                            "false" => Some(0.0),
                            _ => None,
                        })
                        .collect::<Option<_>>()?,
                ),
                (Encoding::Date, ValueKind::Timestamp) => Targets::Numbers(
                    spelled
                        .iter()
                        .map(|text| {
                            chrono::DateTime::parse_from_rfc3339(text)
                                .ok()
                                .map(|time| time.timestamp_millis() as f64)
                        })
                        .collect::<Option<_>>()?,
                ),
                (Encoding::Text, ValueKind::Text | ValueKind::Enum) if equality => Targets::Text(
                    spelled
                        .iter()
                        .map(|text| {
                            let mut stripped = Vec::with_capacity(text.len());
                            push_text(&mut stripped, text.as_bytes());
                            stripped
                        })
                        .collect(),
                ),
                (Encoding::Digits, ValueKind::Number) => Targets::Digits(
                    spelled
                        .iter()
                        .map(|text| is_canonical_integer(text).then(|| text.as_bytes().to_vec()))
                        .collect::<Option<_>>()?,
                ),
                (Encoding::Bytes, ValueKind::Bytes) => Targets::Bytes(
                    spelled
                        .iter()
                        .map(|text| {
                            let mut bytes = Vec::new();
                            IdKind::Bytes.push_spelled(&mut bytes, text)?;
                            Some(bytes)
                        })
                        .collect::<Option<_>>()?,
                ),
                _ => return None,
            };
            filter.tests.push(Test {
                field,
                operator: condition.operator,
                targets,
            });
        }
        Some(filter)
    }

    fn matches(&self, changes: &ChangeSet, row: usize) -> bool {
        if self.chain.is_some() && self.chain != changes.chain_id {
            return false;
        }
        self.tests.iter().all(|test| {
            let staged = &changes.fields()[test.field];
            if staged.is_null(row) {
                return false;
            }
            let holds = |ordering: std::cmp::Ordering| match test.operator {
                Operator::Eq | Operator::In => ordering.is_eq(),
                Operator::Gt => ordering.is_gt(),
                Operator::Gte => ordering.is_ge(),
                Operator::Lt => ordering.is_lt(),
                Operator::Lte => ordering.is_le(),
            };
            match &test.targets {
                Targets::Numbers(targets) => {
                    let value = staged.f64_at(row);
                    targets
                        .iter()
                        .any(|target| value.partial_cmp(target).is_some_and(holds))
                }
                Targets::Text(targets) => {
                    let value = staged.bytes_at(row);
                    targets
                        .iter()
                        .any(|target| value.iter().filter(|&&byte| byte != 0).eq(target.iter()))
                }
                Targets::Digits(targets) => {
                    let value = staged.bytes_at(row);
                    targets
                        .iter()
                        .any(|target| holds(compare_integers(value, target)))
                }
                Targets::Bytes(targets) => {
                    let value = staged.bytes_at(row);
                    targets
                        .iter()
                        .any(|target| holds(value.cmp(target.as_slice())))
                }
            }
        })
    }
}

/// Digits with an optional minus sign and no leading zero, as a bigint
/// spells itself.
fn is_canonical_integer(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
        && text != "-0"
}

/// Two canonical integers compared by value.
fn compare_integers(left: &[u8], right: &[u8]) -> std::cmp::Ordering {
    let (left_negative, right_negative) =
        (left.first() == Some(&b'-'), right.first() == Some(&b'-'));
    match (left_negative, right_negative) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        (false, false) => left.len().cmp(&right.len()).then_with(|| left.cmp(right)),
        (true, true) => right.len().cmp(&left.len()).then_with(|| right.cmp(left)),
    }
}

enum Values {
    Words(Vec<u64>),
    Bytes {
        heap: Vec<u8>,
        spans: Vec<u64>,
        /// Bytes of values since replaced or dropped.
        garbage: usize,
    },
}

/// One column's values, indexed by value slot.
struct Column {
    values: Values,
    nulls: Vec<u64>,
}

impl Column {
    fn empty_like(&self) -> Self {
        Column {
            values: match self.values {
                Values::Words(_) => Values::Words(Vec::new()),
                Values::Bytes { .. } => Values::Bytes {
                    heap: Vec::new(),
                    spans: Vec::new(),
                    garbage: 0,
                },
            },
            nulls: Vec::new(),
        }
    }

    fn garbage(&self) -> usize {
        match &self.values {
            Values::Words(_) => 0,
            Values::Bytes { garbage, .. } => *garbage,
        }
    }

    fn heap_len(&self) -> usize {
        match &self.values {
            Values::Words(_) => 0,
            Values::Bytes { heap, .. } => heap.len(),
        }
    }

    fn bytes(&self) -> usize {
        self.nulls.capacity() * 8
            + match &self.values {
                Values::Words(words) => words.capacity() * 8,
                Values::Bytes { heap, spans, .. } => heap.capacity() + spans.capacity() * 8,
            }
    }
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

/// A value on its way into a column.
enum Value<'a> {
    Null,
    Word(u64),
    Bytes(&'a [u8]),
    Text(&'a [u8]),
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

    // Per key, indexed by row.
    key_heap: Vec<u8>,
    key_spans: Vec<u64>,
    /// Whether a row's key names an entity, rather than the store knowing
    /// there is none under it.
    present: Vec<u64>,
    /// The batch that last read or wrote the row.
    used: Vec<u32>,
    /// Where the row's values are, or `NO_VALUES`.
    value_of: Vec<u32>,
    /// The stage that last wrote the row and isn't written to Postgres yet,
    /// or one at or below the store's settled stage. A pinned row is what
    /// the entity is now, ahead of Postgres, so it is never evicted.
    pinned: Vec<u32>,
    /// Rows a pending stage wrote, released once it settles.
    pinned_rows: Vec<u32>,
    /// Where a pinned row's values are while its stage is pending: the part
    /// plus one in the upper 32 bits and the row in the part's changes in the
    /// lower, or `0`. They are read from the staged changes in place, and kept
    /// in `values` only once the stage settles, so a pending row is held once.
    staged: Vec<u64>,
    /// The stage and its position among the stage's changes of each part the
    /// table's pinned rows point into, by part id less `parts_base`.
    parts: VecDeque<(u32, u32)>,
    parts_base: u32,
    /// The latest stage that wrote the table.
    last_stage: u32,
    slots: Vec<u64>,
    rows: usize,

    // Per value slot.
    values: Vec<Column>,
    value_slots: usize,
    free: Vec<u32>,

    /// Bumped by every commit, so a load that read Postgres before it can't put
    /// back what the commit replaced.
    generation: u64,
    /// The table was empty when the run started and every row since went
    /// through the store, so a key it doesn't hold names no entity.
    complete: bool,
    /// A load has read the table, so commits keep values and not only keys.
    read: bool,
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
            key_heap: Vec::new(),
            key_spans: Vec::new(),
            present: Vec::new(),
            used: Vec::new(),
            value_of: Vec::new(),
            pinned: Vec::new(),
            pinned_rows: Vec::new(),
            staged: Vec::new(),
            parts: VecDeque::new(),
            parts_base: 0,
            last_stage: 0,
            slots: vec![0; INITIAL_SLOTS],
            rows: 0,
            value_slots: 0,
            free: Vec::new(),
            generation: 0,
            complete: false,
            read: false,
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
        self.present.resize(self.rows.div_ceil(64), 0);
        self.used.push(0);
        self.value_of.push(NO_VALUES);
        self.pinned.push(0);
        self.staged.push(0);
        Some(row)
    }

    /// The row's value slot, taking a free one or growing every column.
    fn values_for(&mut self, row: usize) -> usize {
        if self.value_of[row] != NO_VALUES {
            return self.value_of[row] as usize;
        }
        let slot = match self.free.pop() {
            Some(slot) => slot as usize,
            None => {
                let slot = self.value_slots;
                self.value_slots += 1;
                for column in &mut self.values {
                    column.nulls.resize(self.value_slots.div_ceil(64), 0);
                    match &mut column.values {
                        Values::Words(words) => words.push(0),
                        Values::Bytes { spans, .. } => spans.push(0),
                    }
                }
                slot
            }
        };
        self.value_of[row] = slot as u32;
        slot
    }

    fn drop_values(&mut self, row: usize) {
        let slot = self.value_of[row];
        if slot == NO_VALUES {
            return;
        }
        for column in &mut self.values {
            if let Values::Bytes { spans, garbage, .. } = &mut column.values {
                *garbage += span_range(spans[slot as usize]).len();
                spans[slot as usize] = 0;
            }
        }
        self.free.push(slot);
        self.value_of[row] = NO_VALUES;
    }

    /// Writes a value. `false` when it doesn't fit a span.
    fn set(&mut self, column: usize, slot: usize, value: Value<'_>) -> bool {
        let column = &mut self.values[column];
        set_bit(&mut column.nulls, slot, matches!(value, Value::Null));
        let text = matches!(value, Value::Text(_));
        match (&mut column.values, value) {
            (Values::Bytes { spans, garbage, .. }, Value::Null) => {
                *garbage += span_range(spans[slot]).len();
                spans[slot] = 0;
            }
            (_, Value::Null) => {}
            (Values::Words(words), Value::Word(word)) => words[slot] = word,
            (
                Values::Bytes {
                    heap,
                    spans,
                    garbage,
                },
                Value::Bytes(bytes) | Value::Text(bytes),
            ) => {
                *garbage += span_range(spans[slot]).len();
                let start = heap.len();
                if text {
                    push_text(heap, bytes);
                } else {
                    heap.extend_from_slice(bytes);
                }
                let len = heap.len() - start;
                if len > MAX_LEN || heap.len() > MAX_OFFSET {
                    heap.truncate(start);
                    spans[slot] = 0;
                    return false;
                }
                spans[slot] = span(start, len);
            }
            _ => return false,
        }
        true
    }

    /// Rebuilds the values densely, giving back what dropped and replaced
    /// values held, once that is half of them.
    fn compact(&mut self, force: bool) {
        let wasted_slots = self.free.len() * 2 > self.value_slots;
        let wasted_bytes = self
            .values
            .iter()
            .any(|column| column.garbage() > (1 << 20) && column.garbage() * 2 > column.heap_len());
        if !force && !wasted_slots && !wasted_bytes {
            return;
        }
        let live = self.value_slots - self.free.len();
        let mut values = self
            .values
            .iter()
            .map(Column::empty_like)
            .collect::<Vec<_>>();
        for (old, new) in self.values.iter().zip(&mut values) {
            new.nulls = vec![0; live.div_ceil(64)];
            match (&old.values, &mut new.values) {
                (Values::Words(_), Values::Words(words)) => *words = Vec::with_capacity(live),
                (
                    Values::Bytes { heap, garbage, .. },
                    Values::Bytes {
                        heap: new_heap,
                        spans,
                        ..
                    },
                ) => {
                    *new_heap = Vec::with_capacity(heap.len() - garbage);
                    *spans = Vec::with_capacity(live);
                }
                _ => unreachable!(),
            }
        }
        let mut next = 0;
        for row in 0..self.rows {
            let old_slot = self.value_of[row];
            if old_slot == NO_VALUES {
                continue;
            }
            let old_slot = old_slot as usize;
            for (old, new) in self.values.iter().zip(&mut values) {
                set_bit(&mut new.nulls, next, bit(&old.nulls, old_slot));
                match (&old.values, &mut new.values) {
                    (Values::Words(old_words), Values::Words(words)) => {
                        words.push(old_words[old_slot])
                    }
                    (
                        Values::Bytes { heap, spans, .. },
                        Values::Bytes {
                            heap: new_heap,
                            spans: new_spans,
                            ..
                        },
                    ) => {
                        let range = span_range(spans[old_slot]);
                        let start = new_heap.len();
                        new_heap.extend_from_slice(&heap[range.clone()]);
                        new_spans.push(span(start, range.len()));
                    }
                    _ => unreachable!(),
                }
            }
            self.value_of[row] = next as u32;
            next += 1;
        }
        self.values = values;
        self.value_slots = next;
        self.free = Vec::new();
    }

    /// Drops every key and value but the rows a stage above `settled` wrote,
    /// and gives their memory back. Those stay, as they are what the entities
    /// are ahead of Postgres; their values are read from the staged changes.
    /// The table stops being complete: what it forgot, only Postgres knows now.
    fn forget(&mut self, settled: u32) {
        let kept = self
            .pinned_rows
            .iter()
            .map(|&row| row as usize)
            .filter(|&row| self.pinned[row] > settled)
            .map(|row| {
                (
                    self.key(row).to_vec(),
                    bit(&self.present, row),
                    self.used[row],
                    self.pinned[row],
                    self.staged[row],
                )
            })
            .collect::<Vec<_>>();
        self.values = self.values.iter().map(Column::empty_like).collect();
        self.value_slots = 0;
        self.free = Vec::new();
        self.key_heap = Vec::new();
        self.key_spans = Vec::new();
        self.present = Vec::new();
        self.used = Vec::new();
        self.value_of = Vec::new();
        self.pinned = Vec::new();
        self.pinned_rows = Vec::new();
        self.staged = Vec::new();
        self.slots = vec![0; INITIAL_SLOTS];
        self.rows = 0;
        for (key, present, used, pinned, staged) in kept {
            // The key was in the table, so it fits.
            let row = self.find_or_add(&key).unwrap();
            set_bit(&mut self.present, row, present);
            self.used[row] = used;
            self.pinned[row] = pinned;
            self.staged[row] = staged;
            self.pinned_rows.push(row as u32);
        }
        if self.pinned_rows.is_empty() {
            self.parts = VecDeque::new();
        }
        self.generation += 1;
        self.complete = false;
    }

    fn bytes(&self) -> usize {
        self.values.iter().map(Column::bytes).sum::<usize>()
            + self.free.capacity() * 4
            + self.key_heap.capacity()
            + self.key_spans.capacity() * 8
            + self.present.capacity() * 8
            + self.used.capacity() * 4
            + self.value_of.capacity() * 4
            + self.pinned.capacity() * 4
            + self.pinned_rows.capacity() * 4
            + self.staged.capacity() * 8
            + self.parts.capacity() * 8
            + self.slots.capacity() * 8
    }

    /// Copies the rows' values into an arena shaped as Postgres would answer,
    /// a pending row's from its staged change.
    fn gather(&self, rows: &[usize], pending: &Pending) -> Result<ResultSet> {
        let specs = self
            .columns
            .iter()
            .map(|column| ColumnSpec::Scalar(column.kind.slot()))
            .collect::<Vec<_>>();
        let mut arena = Arena::new_filled(rows.len(), &specs);
        let (mut text, mut scratch) = (String::new(), Vec::new());
        for (index, column) in self.values.iter().enumerate() {
            for (out, &row) in rows.iter().enumerate() {
                if let Some((changes, at)) = self.staged_change(row, pending) {
                    let value = staged_value(self.plan[index], changes, at, &mut text);
                    put(&mut arena, index, out, value, &mut scratch);
                    continue;
                }
                let slot = self.value_of[row] as usize;
                if bit(&column.nulls, slot) {
                    arena.mark_null(index, out);
                    continue;
                }
                match &column.values {
                    Values::Words(words) => arena.set_f64(index, out, f64::from_bits(words[slot])),
                    Values::Bytes { heap, spans, .. } => {
                        arena.set_bytes(index, out, &heap[span_range(spans[slot])])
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

    /// The rows the keys name, each once, marked used in `batch`. A key goes
    /// to `missing` when its values have to come from Postgres: an entity whose
    /// values were dropped, or a key the store never saw in a table it doesn't
    /// hold whole.
    fn resolve(&mut self, keys: &Keys, batch: u32, missing: &mut Vec<u32>) -> Vec<usize> {
        let mut rows = Vec::with_capacity(keys.spans.len());
        for index in 0..keys.spans.len() {
            match self.find(keys.key(index)) {
                Some(row) if !bit(&self.present, row) => self.used[row] = batch,
                Some(row) if self.value_of[row] == NO_VALUES && self.staged[row] == 0 => {
                    missing.push(index as u32)
                }
                Some(row) => {
                    self.used[row] = batch;
                    rows.push(row);
                }
                None if self.complete => {}
                None => missing.push(index as u32),
            }
        }
        rows.sort_unstable();
        rows.dedup();
        rows
    }

    /// Keeps what a query returned and marks the keys it didn't return as
    /// naming no entity. `false` when a row can't be kept.
    fn fill(
        &mut self,
        decoded: &Decoded<'_>,
        keys: &Keys,
        missing: &[u32],
        batch: u32,
        settled: u32,
    ) -> bool {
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
            self.used[row] = batch;
            if self.pinned[row] > settled {
                continue;
            }
            set_bit(&mut self.present, row, true);
            let slot = self.values_for(row);
            for (column, cell) in cells.iter().enumerate() {
                let value = match cell {
                    Cell::Null => Value::Null,
                    Cell::Bool(value) => Value::Word(if *value { 1f64 } else { 0f64 }.to_bits()),
                    Cell::Num(value) | Cell::Timestamp(value) => Value::Word(value.to_bits()),
                    Cell::Str(text) => Value::Bytes(text.as_bytes()),
                    Cell::Bytes(bytes) => Value::Bytes(bytes),
                    Cell::Arr(_) => return false,
                };
                if !self.set(column, slot, value) {
                    return false;
                }
            }
        }
        for &index in missing {
            let key = keys.key(index as usize);
            let Some(row) = self.find_or_add(key) else {
                return false;
            };
            if self.value_of[row] == NO_VALUES && self.pinned[row] <= settled {
                set_bit(&mut self.present, row, false);
                self.used[row] = batch;
            }
        }
        true
    }

    /// What a processed batch left, ahead of its write: each set row pointed
    /// at its staged change, each deleted one marked absent, and both pinned
    /// to `stage`. The changes are the `position`th of the stage's. `false`
    /// when a key can't be kept.
    fn pend(&mut self, changes: &ChangeSet, stage: u32, position: u32) -> bool {
        let staged = changes.fields();
        let chain = changes.chain_id;
        let id = &staged[self.id_field];
        let projection = changes.project(None);
        self.last_stage = stage;
        let mut key = Vec::with_capacity(64);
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
            self.drop_values(stored);
            self.pinned[stored] = stage;
            self.used[stored] = stage;
            self.staged[stored] = 0;
            self.pinned_rows.push(stored as u32);
        }
        let part = self.parts_base + self.parts.len() as u32;
        self.parts.push_back((stage, position));
        for &row in &projection.sets {
            key_of(row, &mut key);
            let Some(stored) = self.find_or_add(&key) else {
                return false;
            };
            set_bit(&mut self.present, stored, true);
            // The staged change is the row now; what the store held is stale.
            self.drop_values(stored);
            self.pinned[stored] = stage;
            self.used[stored] = stage;
            self.staged[stored] = u64::from(part + 1) << 32 | row as u64;
            self.pinned_rows.push(stored as u32);
        }
        true
    }

    /// The staged change a pending row's values are read from.
    fn staged_change<'p>(
        &self,
        row: usize,
        pending: &'p Pending,
    ) -> Option<(&'p ChangeSet, usize)> {
        let staged = self.staged[row];
        if staged == 0 {
            return None;
        }
        let part = (staged >> 32) as u32 - 1;
        let (stage, position) = self.parts[(part - self.parts_base) as usize];
        let changes = &pending.get(&stage)?.get(position as usize)?.1;
        Some((changes, staged as u32 as usize))
    }

    /// Releases the rows of every stage up to `stage`, which Postgres holds
    /// now. A table loads read keeps their values, copied out of the staged
    /// changes; any other keeps only their keys.
    fn settle(&mut self, stage: u32, pending: &Pending) {
        let mut text = String::new();
        let mut still = Vec::new();
        for row in std::mem::take(&mut self.pinned_rows) {
            let row = row as usize;
            if self.pinned[row] > stage {
                still.push(row as u32);
                continue;
            }
            let staged = self.staged_change(row, pending);
            self.staged[row] = 0;
            let Some((changes, at)) = staged else {
                continue;
            };
            if !self.read {
                continue;
            }
            let slot = self.values_for(row);
            for column in 0..self.plan.len() {
                let value = staged_value(self.plan[column], changes, at, &mut text);
                if !self.set(column, slot, value) {
                    // Too large to keep: Postgres answers it from now on.
                    self.drop_values(row);
                    break;
                }
            }
        }
        self.pinned_rows = still;
        while let Some(&(part_stage, _)) = self.parts.front() {
            if part_stage > stage {
                break;
            }
            self.parts.pop_front();
            self.parts_base += 1;
        }
        self.compact(false);
    }
}

/// What the store holds ahead of Postgres: each pending stage's changes, with
/// the entity each is for.
type Pending = BTreeMap<u32, Vec<(usize, ChangeSet)>>;

/// A column's value for a staged change, as the table keeps and answers it.
fn staged_value<'a>(
    source: Source,
    changes: &'a ChangeSet,
    row: usize,
    text: &'a mut String,
) -> Value<'a> {
    match source {
        Source::Chain { as_text } => {
            // `ChangeSet::new` refuses a per-chain entity's changes without one.
            let chain = changes.chain_id.unwrap_or_default();
            if as_text {
                text.clear();
                write!(text, "{chain}").unwrap();
                Value::Bytes(text.as_bytes())
            } else {
                Value::Word((chain as f64).to_bits())
            }
        }
        Source::Field { field, convert } => {
            let staged = &changes.fields()[field];
            if staged.is_null(row) {
                return Value::Null;
            }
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
}

/// Puts a value into an answer's arena, text without NUL as Postgres has it.
fn put(arena: &mut Arena, column: usize, row: usize, value: Value<'_>, scratch: &mut Vec<u8>) {
    match value {
        Value::Null => arena.mark_null(column, row),
        Value::Word(word) => arena.set_f64(column, row, f64::from_bits(word)),
        Value::Bytes(bytes) => arena.set_bytes(column, row, bytes),
        Value::Text(bytes) => {
            scratch.clear();
            push_text(scratch, bytes);
            arena.set_bytes(column, row, scratch);
        }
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
    /// Every key was known: the rows laid out.
    Answered(ResultSet),
    /// The keys at these indices weren't known; ask Postgres for them.
    Missing { missing: Vec<u32>, generation: u64 },
    /// Not a table the store keeps.
    Unsupported,
}

struct State {
    /// Indexed by the entity's position in the schema.
    tables: Vec<Slot>,
    /// The latest stage: each processed batch the store took is one. What a
    /// row was last used in.
    batch: u32,
    /// Postgres holds every stage up to this one.
    settled: u32,
    /// The changes of every stage past `settled`.
    pending: Pending,
    max_bytes: usize,
}

pub(crate) struct EntityStore {
    state: Mutex<State>,
    settled: tokio::sync::Notify,
    /// Each answer also described, to compare with Postgres's.
    pub(crate) verify: bool,
}

impl Default for EntityStore {
    fn default() -> Self {
        Self {
            verify: std::env::var("ENVIO_EXPERIMENT_ENTITY_STORE_VERIFY").as_deref() == Ok("1"),
            settled: tokio::sync::Notify::new(),
            state: Mutex::new(State {
                tables: Vec::new(),
                batch: PROTECTED_BATCHES,
                settled: PROTECTED_BATCHES,
                pending: BTreeMap::new(),
                max_bytes: std::env::var("ENVIO_EXPERIMENT_ENTITY_STORE_BYTES")
                    .ok()
                    .and_then(|bytes| bytes.parse().ok())
                    .unwrap_or(DEFAULT_MAX_BYTES),
            }),
        }
    }
}

impl EntityStore {
    pub(crate) fn answer(&self, entity: usize, keys: &Keys) -> Result<Answer> {
        let mut state = self.state.lock().unwrap();
        let State {
            tables,
            pending,
            batch,
            ..
        } = &mut *state;
        let batch = *batch;
        let table = match tables.get_mut(entity) {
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
        table.read = true;
        let mut missing = Vec::new();
        let rows = table.resolve(keys, batch, &mut missing);
        MISSES.fetch_add(missing.len() as u64, Ordering::Relaxed);
        HITS.fetch_add((keys.spans.len() - missing.len()) as u64, Ordering::Relaxed);
        if missing.is_empty() {
            Ok(Answer::Answered(table.gather(&rows, pending)?))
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
    ) -> Result<Option<ResultSet>> {
        let mut state = self.state.lock().unwrap();
        let State {
            tables,
            pending,
            batch,
            settled,
            ..
        } = &mut *state;
        let (batch, settled) = (*batch, *settled);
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
        table.read = true;
        if !table.fill(decoded, keys, missing, batch, settled) {
            // Pinned rows exist nowhere else, so the table can't be let go.
            anyhow::bail!(
                "The entity store couldn't keep a row of {} read from Postgres",
                entity.name
            );
        }
        let mut still_missing = Vec::new();
        let rows = table.resolve(keys, batch, &mut still_missing);
        let answer = table.gather(&rows, pending)?;
        Self::bound(&mut state);
        Ok(Some(answer))
    }

    /// Where a filter that isn't by ids stands with the table's pending rows.
    /// `None` when nothing is pending, so Postgres alone answers it. Otherwise
    /// the filter as the store tests a pending row, or `Err` when it can't, and
    /// the load waits for the write instead.
    pub(crate) fn overlay(
        &self,
        entity: &Entity,
        index: usize,
        conditions: &[Condition],
    ) -> Option<Result<Overlay, ()>> {
        let state = self.state.lock().unwrap();
        let Some(Slot::Kept(table)) = state.tables.get(index) else {
            return None;
        };
        if table.last_stage <= state.settled {
            return None;
        }
        Some(
            Filter::of(entity, conditions)
                .map(|filter| Overlay {
                    filter,
                    settled: state.settled,
                    generation: table.generation,
                })
                .ok_or(()),
        )
    }

    /// Answers a filter from what Postgres returned for it and the table's
    /// pending rows: Postgres's rows but those a pending stage wrote, which
    /// the store keeps, and the pending rows the filter matches. `None` when a
    /// write settled or a batch pended since `overlay`, so the query may have
    /// read a row the store no longer counts as pending.
    pub(crate) fn answer_where(
        &self,
        index: usize,
        overlay: &Overlay,
        decoded: &Decoded<'_>,
    ) -> Result<Option<ResultSet>> {
        let mut state = self.state.lock().unwrap();
        let State {
            tables,
            pending,
            batch,
            settled,
            ..
        } = &mut *state;
        let (batch, settled) = (*batch, *settled);
        let Some(Slot::Kept(table)) = tables.get_mut(index) else {
            return Ok(None);
        };
        if settled != overlay.settled
            || table.generation != overlay.generation
            || table.columns != decoded.columns
        {
            return Ok(None);
        }
        table.read = true;
        let no_keys = Keys {
            heap: Vec::new(),
            spans: Vec::new(),
            positions: Vec::new(),
            id_condition: 0,
        };
        if !table.fill(decoded, &no_keys, &[], batch, settled) {
            return Ok(None);
        }
        let mut rows = Vec::new();
        let mut key = Vec::with_capacity(64);
        for cells in decoded.cells.chunks(decoded.columns.len().max(1)) {
            key.clear();
            if let Some(chain) = table.chain_column {
                if push_chain_cell(&mut key, &cells[chain]).is_none() {
                    return Ok(None);
                }
            }
            if table
                .id_kind
                .push_cell(&mut key, &cells[table.id_column])
                .is_none()
            {
                return Ok(None);
            }
            match table.find(&key) {
                Some(row) if table.pinned[row] <= settled => rows.push(row),
                // A pending stage wrote it: the store tests it below.
                Some(_) => {}
                None => return Ok(None),
            }
        }
        for &row in &table.pinned_rows {
            let row = row as usize;
            if table.pinned[row] > settled && bit(&table.present, row) {
                if let Some((changes, at)) = table.staged_change(row, pending) {
                    if overlay.filter.matches(changes, at) {
                        table.used[row] = batch;
                        rows.push(row);
                    }
                }
            }
        }
        rows.sort_unstable();
        rows.dedup();
        let answer = table.gather(&rows, pending)?;
        Self::bound(&mut state);
        Ok(Some(answer))
    }

    /// Starts a run's view of a table from what Postgres holds: complete when
    /// the table is empty, so the store alone answers it from then on;
    /// otherwise filled in by loads as they miss.
    pub(crate) fn begin(&self, entity: &Entity, index: usize, probe: &Decoded<'_>) {
        let tables = &mut self.state.lock().unwrap().tables;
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

    /// An answer's rows, each as a line to compare with Postgres's.
    pub(crate) fn describe_result(result: &ResultSet) -> Vec<String> {
        let columns = result.arena.columns();
        (0..result.arena.rows())
            .map(|row| {
                let mut line = String::new();
                for column in columns {
                    if column.is_null(row) {
                        line.push_str("null|");
                    } else if column.kind() == ColumnKind::F64 {
                        write!(line, "{}|", column.u64_at(row)).unwrap();
                    } else {
                        write!(line, "{:?}|", column.bytes_at(row)).unwrap();
                    }
                }
                line
            })
            .collect()
    }

    /// Postgres's rows described the way [`Self::describe_result`] does.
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

    /// Whether the store keeps the table, so a processed batch's changes to it
    /// go to [`Self::pend`] rather than stay in JavaScript.
    pub(crate) fn keeps(&self, index: usize) -> bool {
        matches!(
            self.state.lock().unwrap().tables.get(index),
            Some(Slot::Kept(_))
        )
    }

    /// Takes what a processed batch made of the tables the store keeps, a
    /// rollback's restored and removed rows included, which arrive as its
    /// changes. Its rows answer loads at once and stay pinned until
    /// [`Self::settle`] says Postgres holds them. Returns the batch's stage.
    pub(crate) fn pend(&self, changes: Vec<(usize, ChangeSet)>) -> Result<u32> {
        let mut state = self.state.lock().unwrap();
        state.batch += 1;
        let stage = state.batch;
        for (position, (index, changes)) in changes.iter().enumerate() {
            let Some(Slot::Kept(table)) = state.tables.get_mut(*index) else {
                anyhow::bail!(
                    "The entity store was handed changes to {}, a table it doesn't keep",
                    changes.entity.name
                );
            };
            table.generation += 1;
            if !table.pend(changes, stage, position as u32) {
                anyhow::bail!(
                    "The entity store couldn't keep a change to {}",
                    changes.entity.name
                );
            }
            table.compact(false);
        }
        state.pending.insert(stage, changes);
        Self::bound(&mut state);
        Ok(stage)
    }

    /// Postgres holds every stage up to `stage`: their rows are no longer
    /// pinned, their changes are let go, and loads waiting on them go ahead.
    pub(crate) fn settle(&self, stage: u32) {
        let mut state = self.state.lock().unwrap();
        if stage <= state.settled {
            return;
        }
        state.settled = stage;
        let State {
            tables, pending, ..
        } = &mut *state;
        for slot in tables.iter_mut() {
            if let Slot::Kept(table) = slot {
                table.settle(stage, pending);
            }
        }
        *pending = pending.split_off(&(stage + 1));
        Self::bound(&mut state);
        drop(state);
        self.settled.notify_waiters();
    }

    /// One entity's pending changes in one chain scope across the stages a
    /// write takes, oldest first: shared when one stage holds them all,
    /// joined otherwise.
    pub(crate) fn pending_rows(
        &self,
        index: usize,
        chain_id: Option<i64>,
        stages: &[u32],
    ) -> Result<Arc<Arena>> {
        let state = self.state.lock().unwrap();
        let mut parts = Vec::new();
        for stage in stages {
            let Some(changes) = state.pending.get(stage) else {
                anyhow::bail!("The entity store holds no stage {stage} to write");
            };
            parts.extend(
                changes
                    .iter()
                    .filter(|(entity, changes)| *entity == index && changes.chain_id == chain_id)
                    .map(|(_, changes)| &changes.rows),
            );
        }
        match parts.as_slice() {
            [] => anyhow::bail!("The entity store holds none of the changes a write names"),
            [only] => Ok(Arc::clone(only)),
            parts => Ok(Arc::new(Arena::concat(
                &parts.iter().map(|rows| rows.as_ref()).collect::<Vec<_>>(),
            )?)),
        }
    }

    /// The bytes of the changes no write has settled.
    pub(crate) fn pending_bytes(&self) -> usize {
        self.state
            .lock()
            .unwrap()
            .pending
            .values()
            .flatten()
            .map(|(_, changes)| changes.rows.allocated_bytes())
            .sum()
    }

    /// The latest stage that changed the table.
    pub(crate) fn last_stage(&self, index: usize) -> u32 {
        match self.state.lock().unwrap().tables.get(index) {
            Some(Slot::Kept(table)) => table.last_stage,
            _ => 0,
        }
    }

    /// Waits until Postgres holds every stage up to `stage`.
    pub(crate) async fn await_stage(&self, stage: u32) {
        loop {
            let notified = self.settled.notified();
            if self.state.lock().unwrap().settled >= stage {
                return;
            }
            notified.await;
        }
    }

    /// Waits until Postgres holds every row a pending stage wrote to the
    /// table, for a load the store can't answer alone.
    pub(crate) async fn await_settled(&self, index: usize) {
        loop {
            let notified = self.settled.notified();
            {
                let state = self.state.lock().unwrap();
                let pending = match state.tables.get(index) {
                    Some(Slot::Kept(table)) => table.last_stage > state.settled,
                    _ => false,
                };
                if !pending {
                    return;
                }
            }
            notified.await;
        }
    }

    fn bytes(tables: &[Slot]) -> usize {
        tables
            .iter()
            .map(|slot| match slot {
                Slot::Kept(table) => table.bytes(),
                _ => 0,
            })
            .sum()
    }

    /// Brings the store under its budget, down to three quarters of it so the
    /// next batches don't land back here. The least recently used values go
    /// first, oldest first, never one the latest batches used. Then the keys of
    /// tables no load reads, and only then whole tables, largest first.
    fn bound(state: &mut State) {
        let max = state.max_bytes;
        let total = Self::bytes(&state.tables);
        if total <= max {
            return;
        }
        let target = max / 4 * 3;
        let protected_from = state.batch.saturating_sub(PROTECTED_BATCHES);
        let settled = state.settled;

        let (mut value_rows, mut value_bytes) = (0usize, 0usize);
        let mut candidates = Vec::new();
        for slot in &state.tables {
            let Slot::Kept(table) = slot else { continue };
            value_rows += table.value_slots - table.free.len();
            value_bytes += table.values.iter().map(Column::bytes).sum::<usize>();
            candidates.extend(
                (0..table.rows)
                    .filter(|&row| table.value_of[row] != NO_VALUES && table.pinned[row] <= settled)
                    .map(|row| table.used[row])
                    .filter(|&used| used < protected_from),
            );
        }
        if !candidates.is_empty() && value_rows > 0 {
            let per_row = value_bytes.div_ceil(value_rows).max(1);
            let wanted = (total - target).div_ceil(per_row).min(candidates.len());
            let cutoff = if wanted == candidates.len() {
                protected_from
            } else {
                *candidates.select_nth_unstable(wanted).1
            };
            for slot in &mut state.tables {
                let Slot::Kept(table) = slot else { continue };
                let mut evicted = 0u64;
                for row in 0..table.rows {
                    if table.value_of[row] != NO_VALUES
                        && table.used[row] < cutoff.max(1)
                        && table.pinned[row] <= settled
                    {
                        table.drop_values(row);
                        evicted += 1;
                    }
                }
                if evicted > 0 {
                    EVICTED_VALUES.fetch_add(evicted, Ordering::Relaxed);
                    table.compact(true);
                }
            }
        }

        let forget_largest = |unread_only: bool, tables: &mut Vec<Slot>| -> bool {
            let largest = tables
                .iter_mut()
                .filter_map(|slot| match slot {
                    Slot::Kept(table)
                        if table.rows > table.pinned_rows.len()
                            && (!unread_only || !table.read) =>
                    {
                        Some(table)
                    }
                    _ => None,
                })
                .max_by_key(|table| table.bytes());
            match largest {
                Some(table) => {
                    table.forget(settled);
                    FORGOTTEN_TABLES.fetch_add(1, Ordering::Relaxed);
                    true
                }
                None => false,
            }
        };
        while Self::bytes(&state.tables) > target && forget_largest(true, &mut state.tables) {}
        while Self::bytes(&state.tables) > max && forget_largest(false, &mut state.tables) {}
    }

    pub(crate) fn stats(&self) -> String {
        let bytes = Self::bytes(&self.state.lock().unwrap().tables);
        format!(
            "hits={} misses={} mismatches={} bytes={} evicted_values={} forgotten_tables={} \
             overlaid={} waited={} unchecked={}\n",
            HITS.load(Ordering::Relaxed),
            MISSES.load(Ordering::Relaxed),
            MISMATCHES.load(Ordering::Relaxed),
            bytes,
            EVICTED_VALUES.load(Ordering::Relaxed),
            FORGOTTEN_TABLES.load(Ordering::Relaxed),
            OVERLAID.load(Ordering::Relaxed),
            WAITED.load(Ordering::Relaxed),
            UNCHECKED.load(Ordering::Relaxed),
        )
    }
}
