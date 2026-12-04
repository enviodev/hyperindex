//! EXPERIMENT: committed entity rows kept in memory, so a load by id is
//! answered without a query once a row has been written or read.
//!
//! A row is kept as the cells a `SELECT *` of its table decodes to, so a result
//! built from the cache is the result Postgres would have given. Keys are the
//! id as Postgres stores it (text without NUL bytes) and, for a per-chain
//! entity, its chain.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::storage::rows::{Cell, ColumnRead, ReadKind};

/// A row's chain (per-chain entities only) and id, as Postgres holds them.
pub(crate) type RowKey = (Option<String>, String);

/// What the cache holds for a key: the row's cells, or that it isn't there.
pub(crate) type CachedRow = Option<Vec<Cell<'static>>>;

/// The most the cache holds before it starts over.
const MAX_CACHED_BYTES: usize = 512 * 1024 * 1024;

pub(crate) static HITS: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISSES: AtomicU64 = AtomicU64::new(0);
pub(crate) static MISMATCHES: AtomicU64 = AtomicU64::new(0);

struct TableRows {
    columns: Vec<ColumnRead>,
    rows: HashMap<RowKey, CachedRow>,
    bytes: usize,
    /// Bumped by every commit, so a load that read before it can't put back
    /// what the commit replaced.
    generation: u64,
}

#[derive(Default)]
pub(crate) struct EntityCache {
    tables: Mutex<HashMap<String, TableRows>>,
}

/// What a lookup found: the rows it had, the keys it didn't, and the table's
/// generation to hand back with what a query fills in.
pub(crate) struct Lookup {
    pub found: Vec<Vec<Cell<'static>>>,
    pub missing: Vec<RowKey>,
    pub generation: u64,
    pub columns: Option<Vec<ColumnRead>>,
}

/// NUL is the one character Postgres text can't hold, so it is dropped the
/// way the write drops it.
pub(crate) fn text_key(text: &str) -> String {
    if text.contains('\0') {
        text.replace('\0', "")
    } else {
        text.to_string()
    }
}

/// The key a decoded cell gives, spelled as a filter value spells it.
pub(crate) fn cell_key(cell: &Cell<'_>) -> Option<String> {
    match cell {
        Cell::Str(text) => Some(text_key(text)),
        Cell::Num(number) => Some(format!("{number}")),
        Cell::Bytes(bytes) => Some(format!("0x{}", hex(bytes))),
        _ => None,
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn cells_bytes(cells: &[Cell<'_>]) -> usize {
    cells
        .iter()
        .map(|cell| match cell {
            Cell::Str(text) => 32 + text.len(),
            Cell::Bytes(bytes) => 32 + bytes.len(),
            _ => 32,
        })
        .sum()
}

pub(crate) fn owned(cell: &Cell<'_>) -> Cell<'static> {
    match cell {
        Cell::Null => Cell::Null,
        Cell::Bool(value) => Cell::Bool(*value),
        Cell::Num(value) => Cell::Num(*value),
        Cell::Timestamp(value) => Cell::Timestamp(*value),
        Cell::Str(text) => Cell::Str(std::borrow::Cow::Owned(text.to_string())),
        Cell::Bytes(bytes) => Cell::Bytes(std::borrow::Cow::Owned(bytes.to_vec())),
        Cell::Arr(items) => Cell::Arr(items.iter().map(owned).collect()),
    }
}

impl EntityCache {
    pub(crate) fn lookup(&self, table: &str, keys: &[RowKey]) -> Lookup {
        let tables = self.tables.lock().unwrap();
        let Some(rows) = tables.get(table) else {
            MISSES.fetch_add(keys.len() as u64, Ordering::Relaxed);
            return Lookup {
                found: Vec::new(),
                missing: keys.to_vec(),
                generation: 0,
                columns: None,
            };
        };
        let mut found = Vec::new();
        let mut missing = Vec::new();
        for key in keys {
            match rows.rows.get(key) {
                Some(Some(cells)) => found.push(cells.clone()),
                Some(None) => {}
                None => missing.push(key.clone()),
            }
        }
        HITS.fetch_add((keys.len() - missing.len()) as u64, Ordering::Relaxed);
        MISSES.fetch_add(missing.len() as u64, Ordering::Relaxed);
        Lookup {
            found,
            missing,
            generation: rows.generation,
            columns: Some(rows.columns.clone()),
        }
    }

    /// Fills in what a query read, unless a commit has replaced the table's
    /// rows since the query started. `absent` are keys asked for and not
    /// returned.
    pub(crate) fn fill(
        &self,
        table: &str,
        columns: &[ColumnRead],
        generation: u64,
        rows: Vec<(RowKey, Vec<Cell<'static>>)>,
        absent: Vec<RowKey>,
    ) {
        let mut tables = self.tables.lock().unwrap();
        let entry = tables
            .entry(table.to_string())
            .or_insert_with(|| TableRows {
                columns: columns.to_vec(),
                rows: HashMap::new(),
                bytes: 0,
                generation,
            });
        if entry.generation != generation || entry.columns != columns {
            return;
        }
        for (key, cells) in rows {
            entry.bytes += cells_bytes(&cells) + 64;
            entry.rows.entry(key).or_insert(Some(cells));
        }
        for key in absent {
            entry.rows.entry(key).or_insert(None);
        }
        Self::bound(&mut tables);
    }

    /// The columns a table's rows are cached with, once anything has read it.
    pub(crate) fn columns(&self, table: &str) -> Option<Vec<ColumnRead>> {
        self.tables
            .lock()
            .unwrap()
            .get(table)
            .map(|rows| rows.columns.clone())
    }

    /// What a commit made of these keys, replacing whatever was cached.
    pub(crate) fn commit(&self, table: &str, rows: Vec<(RowKey, CachedRow)>) {
        let mut tables = self.tables.lock().unwrap();
        let Some(entry) = tables.get_mut(table) else {
            return;
        };
        entry.generation += 1;
        for (key, cells) in rows {
            entry.bytes += cells.as_deref().map_or(0, cells_bytes) + 64;
            entry.rows.insert(key, cells);
        }
        Self::bound(&mut tables);
    }

    /// Forgets every table, for a write that rewrites rows the cache can't
    /// follow (a rollback).
    pub(crate) fn clear(&self) {
        let mut tables = self.tables.lock().unwrap();
        for rows in tables.values_mut() {
            rows.rows.clear();
            rows.bytes = 0;
            rows.generation += 1;
        }
    }

    fn bound(tables: &mut HashMap<String, TableRows>) {
        let total: usize = tables.values().map(|rows| rows.bytes).sum();
        if total > MAX_CACHED_BYTES {
            for rows in tables.values_mut() {
                rows.rows.clear();
                rows.bytes = 0;
                rows.generation += 1;
            }
        }
    }
}

/// Whether a column of this reading holds what the staged encoding writes, so
/// a committed row can be cached without asking Postgres for it.
pub(crate) fn cacheable(kind: ReadKind) -> bool {
    !matches!(kind, ReadKind::List | ReadKind::Json | ReadKind::Tape)
}
