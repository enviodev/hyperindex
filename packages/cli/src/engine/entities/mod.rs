//! The entity rows a run reads, kept between batches: one layer of changes
//! per batch whose write has not committed, newest last, over the rows read
//! from storage or written by a commit. A handler's read takes the newest
//! layer that has the row, then the loaded rows, then storage. A layer leaves
//! once its batch's write commits, its rows staying loaded until eviction
//! frees them.
//!
//! Pure: what the rows are read from and written to is the engine's.

mod bloom;
pub(crate) mod filter;
pub(crate) mod value;

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use anyhow::Result;

use self::bloom::Written;
use self::filter::{Filter, Shape};
use self::value::{Key, Row};

/// The rows of one entity within one chain scope: the chain, for a per-chain
/// entity.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct Table {
    pub entity: u32,
    pub chain_id: Option<u64>,
}

/// A checkpoint id per chain.
pub(crate) type Frontier = BTreeMap<u64, i64>;

/// What a batch left each row it changed as: the row it set, or none for one
/// it deleted.
pub(crate) type Changes = BTreeMap<Table, BTreeMap<Key, Option<RowRef>>>;

/// Rows kept in the layout they arrived in: a batch's staged changes, read
/// into values only when a read returns one, since most never are.
pub(crate) trait RowSource: Send + Sync {
    fn row(&self, index: usize) -> Result<Row>;
}

/// A row, read or still in its source's layout.
#[derive(Clone)]
pub(crate) enum RowRef {
    Read(Row),
    Kept {
        source: Arc<dyn RowSource>,
        index: usize,
    },
}

impl RowRef {
    pub(crate) fn row(&self) -> Result<Row> {
        match self {
            Self::Read(row) => Ok(row.clone()),
            Self::Kept { source, index } => source.row(*index),
        }
    }
}

impl std::fmt::Debug for RowRef {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Read(row) => row.fmt(formatter),
            Self::Kept { index, .. } => write!(formatter, "Kept({index})"),
        }
    }
}

fn read(row: Option<&RowRef>) -> Result<Option<Row>> {
    row.map(RowRef::row).transpose()
}

#[derive(Debug)]
struct Loaded {
    /// None for a row storage doesn't have.
    row: Option<RowRef>,
    /// The commit or read that loaded it, counted up: eviction frees the
    /// oldest first.
    generation: u64,
}

struct Layer {
    /// The checkpoints its batch is written at. None for the rows a rollback
    /// restored, until the batch that carries the rollback is numbered.
    frontier: Option<Frontier>,
    changes: Arc<Changes>,
}

/// Where a row was found without asking storage.
#[derive(Debug, PartialEq)]
pub(crate) enum Found {
    /// A layer or the loaded rows say what it is: none when it is deleted or
    /// storage doesn't have it.
    Known(Option<Row>),
    /// Only storage can say.
    Unknown,
}

pub(crate) struct EntityRows {
    layers: VecDeque<Layer>,
    loaded: BTreeMap<Table, BTreeMap<Key, Loaded>>,
    loaded_count: usize,
    /// Counts the commits and reads that loaded rows.
    generation: u64,
    /// How many loaded rows are kept before eviction frees some.
    target: usize,
    /// The loaded rows are every committed row, there being no storage to
    /// read the rest from: the test indexer's. Nothing is evicted.
    is_complete: bool,
    /// Every key each table had written, when storage held no row of it
    /// before this run: a key never written is in no storage either.
    written: Option<BTreeMap<Table, Written>>,
}

impl EntityRows {
    /// `storage_starts_empty`: storage holds no row this run didn't write.
    pub(crate) fn new(target: usize, is_complete: bool, storage_starts_empty: bool) -> Self {
        Self {
            layers: VecDeque::new(),
            loaded: BTreeMap::new(),
            loaded_count: 0,
            generation: 0,
            target,
            is_complete,
            written: storage_starts_empty.then(BTreeMap::new),
        }
    }

    /// The changes of a batch written at `frontier`, over every earlier one.
    pub(crate) fn push_batch(&mut self, frontier: Frontier, changes: Changes) {
        if let Some(written) = &mut self.written {
            for (table, rows) in &changes {
                let table_written = written.entry(*table).or_default();
                for key in rows.keys() {
                    table_written.insert(key);
                }
            }
        }
        self.layers.push_back(Layer {
            frontier: Some(frontier),
            changes: Arc::new(changes),
        });
    }

    /// Forgets every row: a rollback rewrites what storage holds, and the
    /// rows it restores become the one layer.
    pub(crate) fn reset_for_rollback(&mut self, restored: Changes) {
        self.layers.clear();
        self.loaded.clear();
        self.loaded_count = 0;
        self.layers.push_back(Layer {
            frontier: None,
            changes: Arc::new(restored),
        });
    }

    /// The rows a rollback restored and no batch has carried yet, which the
    /// batch numbered now writes at `frontier`.
    pub(crate) fn take_rollback(&mut self, frontier: &Frontier) -> Option<Arc<Changes>> {
        let layer = self
            .layers
            .iter_mut()
            .find(|layer| layer.frontier.is_none())?;
        layer.frontier = Some(frontier.clone());
        Some(layer.changes.clone())
    }

    /// Moves every layer whose batch `committed` covers into the loaded rows.
    pub(crate) fn commit(&mut self, committed: &Frontier) {
        while let Some(layer) = self.layers.front() {
            let is_committed = layer.frontier.as_ref().is_some_and(|frontier| {
                frontier.iter().all(|(chain_id, checkpoint_id)| {
                    committed
                        .get(chain_id)
                        .is_some_and(|committed| committed >= checkpoint_id)
                })
            });
            if !is_committed {
                break;
            }
            let Some(layer) = self.layers.pop_front() else {
                break;
            };
            self.generation += 1;
            for (table, rows) in layer.changes.iter() {
                let loaded = self.loaded.entry(*table).or_default();
                for (key, row) in rows {
                    let previous = loaded.insert(
                        key.clone(),
                        Loaded {
                            row: row.clone(),
                            generation: self.generation,
                        },
                    );
                    if previous.is_none() {
                        self.loaded_count += 1;
                    }
                }
            }
        }
    }

    /// Rows a store holds, loaded for good: the test indexer's, which has no
    /// storage to read them from later.
    pub(crate) fn seed(&mut self, table: Table, rows: impl IntoIterator<Item = (Key, RowRef)>) {
        let loaded = self.loaded.entry(table).or_default();
        for (key, row) in rows {
            if loaded
                .insert(
                    key,
                    Loaded {
                        row: Some(row),
                        generation: self.generation,
                    },
                )
                .is_none()
            {
                self.loaded_count += 1;
            }
        }
    }

    pub(crate) fn find(&self, table: Table, key: &Key) -> Result<Found> {
        for layer in self.layers.iter().rev() {
            if let Some(row) = layer.changes.get(&table).and_then(|rows| rows.get(key)) {
                return Ok(Found::Known(read(row.as_ref())?));
            }
        }
        Ok(
            match self.loaded.get(&table).and_then(|rows| rows.get(key)) {
                Some(loaded) => Found::Known(read(loaded.row.as_ref())?),
                None if self.is_complete || !self.may_be_stored(table, key) => Found::Known(None),
                None => Found::Unknown,
            },
        )
    }

    /// False only for a row no batch of this run wrote, of a storage that
    /// held none before it.
    fn may_be_stored(&self, table: Table, key: &Key) -> bool {
        match &self.written {
            Some(written) => written
                .get(&table)
                .is_some_and(|written| written.may_contain(key)),
            None => true,
        }
    }

    /// The layers as they are now, for a read that asks storage meanwhile:
    /// commits landing during it leave its view of them alone.
    pub(crate) fn snapshot(&self, table: Table) -> Snapshot {
        Snapshot {
            table,
            layers: self
                .layers
                .iter()
                .rev()
                .map(|layer| layer.changes.clone())
                .collect(),
        }
    }

    /// Keeps what storage answered for rows nothing has loaded since, a
    /// commit included: that one is newer.
    pub(crate) fn remember(
        &mut self,
        table: Table,
        rows: impl IntoIterator<Item = (Key, Option<Row>)>,
    ) {
        if self.is_complete {
            return;
        }
        self.generation += 1;
        let loaded = self.loaded.entry(table).or_default();
        for (key, row) in rows {
            if let std::collections::btree_map::Entry::Vacant(entry) = loaded.entry(key) {
                entry.insert(Loaded {
                    row: row.map(RowRef::Read),
                    generation: self.generation,
                });
                self.loaded_count += 1;
            }
        }
    }

    /// Every loaded row of `table` the filter matches: for a store whose
    /// loaded rows are all there is.
    pub(crate) fn loaded_matching(
        &self,
        table: Table,
        shape: &Shape,
        filter: &Filter,
    ) -> Result<Vec<(Key, Row)>> {
        let mut rows = Vec::new();
        for (key, loaded) in self.loaded.get(&table).into_iter().flatten() {
            if let Some(row) = read(loaded.row.as_ref())?
                && filter.matches(shape, &row)
            {
                rows.push((key.clone(), row));
            }
        }
        Ok(rows)
    }

    /// Frees loaded rows once there are as many as the target, the oldest
    /// first, down to half the target: the rows recent batches touched are
    /// the ones the next read most.
    pub(crate) fn evict(&mut self) {
        if self.is_complete || self.loaded_count < self.target {
            return;
        }
        let mut by_generation: BTreeMap<u64, usize> = BTreeMap::new();
        for loaded in self.loaded.values().flat_map(BTreeMap::values) {
            *by_generation.entry(loaded.generation).or_default() += 1;
        }
        let mut kept = 0;
        let mut oldest_kept = u64::MAX;
        for (&generation, &count) in by_generation.iter().rev() {
            if kept + count > self.target / 2 {
                break;
            }
            kept += count;
            oldest_kept = generation;
        }
        for rows in self.loaded.values_mut() {
            rows.retain(|_, loaded| loaded.generation >= oldest_kept);
        }
        self.loaded.retain(|_, rows| !rows.is_empty());
        self.loaded_count = kept;
    }

    #[cfg(test)]
    fn layer_count(&self) -> usize {
        self.layers.len()
    }
}

/// The layers of one table as a read found them, newest first.
pub(crate) struct Snapshot {
    table: Table,
    layers: Vec<Arc<Changes>>,
}

impl Snapshot {
    /// The rows storage returned for a filter, with the layers over them: a
    /// row a layer changed reads as the layer left it, kept only while it
    /// still matches.
    pub(crate) fn merge(
        &self,
        shape: &Shape,
        filter: &Filter,
        stored: Vec<(Key, Row)>,
    ) -> Result<Vec<Row>> {
        let mut changed: BTreeMap<&Key, &Option<RowRef>> = BTreeMap::new();
        for layer in &self.layers {
            for (key, row) in layer.get(&self.table).into_iter().flatten() {
                changed.entry(key).or_insert(row);
            }
        }
        let mut rows: Vec<Row> = stored
            .into_iter()
            .filter(|(key, _)| !changed.contains_key(key))
            .map(|(_, row)| row)
            .collect();
        for row in changed.into_values().flatten() {
            let row = row.row()?;
            if filter.matches(shape, &row) {
                rows.push(row);
            }
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::filter::{Compare, FieldShape};
    use super::value::Value;
    use super::*;
    use crate::entity_filter::{Condition, Operator, ValueKind};
    use pretty_assertions::assert_eq;

    const POOL: Table = Table {
        entity: 0,
        chain_id: None,
    };

    fn shape() -> Shape {
        Shape {
            fields: vec![
                FieldShape {
                    column: "id".into(),
                    compare: Compare::Text,
                    is_list: false,
                },
                FieldShape {
                    column: "value".into(),
                    compare: Compare::Float,
                    is_list: false,
                },
            ],
            id: 0,
        }
    }

    fn key(id: &str) -> Key {
        Key::Text(id.into())
    }

    fn row(id: &str, value: f64) -> Row {
        Row::from(vec![Value::Text(id.into()), Value::Number(value)])
    }

    fn changes(rows: &[(&str, Option<f64>)]) -> Changes {
        Changes::from([(
            POOL,
            rows.iter()
                .map(|(id, value)| (key(id), value.map(|value| RowRef::Read(row(id, value)))))
                .collect(),
        )])
    }

    fn value_is(value: &str) -> Filter {
        Filter::compile(
            &shape(),
            &[Condition {
                column: "value".into(),
                operator: Operator::Eq,
                values: vec![vec![Some(value.into())]],
                kind: ValueKind::Number,
                is_list: false,
                enum_name: None,
                is_chain_id: false,
            }],
        )
        .unwrap()
    }

    #[test]
    fn the_newest_layer_wins_and_a_delete_hides_what_is_under_it() {
        let mut rows = EntityRows::new(100, false, false);
        rows.remember(
            POOL,
            [
                (key("a"), Some(row("a", 1.))),
                (key("b"), Some(row("b", 1.))),
            ],
        );
        rows.push_batch(Frontier::from([(1, 1)]), changes(&[("a", Some(2.))]));
        rows.push_batch(
            Frontier::from([(1, 2)]),
            changes(&[("a", Some(3.)), ("b", None)]),
        );
        assert_eq!(
            (
                rows.find(POOL, &key("a")).unwrap(),
                rows.find(POOL, &key("b")).unwrap(),
                rows.find(POOL, &key("c")).unwrap(),
            ),
            (
                Found::Known(Some(row("a", 3.))),
                Found::Known(None),
                Found::Unknown
            )
        );
    }

    #[test]
    fn a_get_where_merges_layers_over_storage_without_duplicates() {
        let mut rows = EntityRows::new(100, false, false);
        rows.push_batch(
            Frontier::from([(1, 1)]),
            changes(&[("a", Some(2.)), ("b", Some(1.)), ("c", Some(2.))]),
        );
        rows.push_batch(
            Frontier::from([(1, 2)]),
            changes(&[("c", None), ("d", Some(2.))]),
        );
        // Storage still holds what the layers changed, as it stood before.
        let stored = vec![
            (key("a"), row("a", 2.)),
            (key("c"), row("c", 2.)),
            (key("e"), row("e", 2.)),
        ];
        let merged = rows
            .snapshot(POOL)
            .merge(&shape(), &value_is("2"), stored)
            .unwrap();
        assert_eq!(merged, vec![row("e", 2.), row("a", 2.), row("d", 2.)]);
    }

    #[test]
    fn a_committed_layer_leaves_its_rows_loaded_and_a_later_read_keeps_them() {
        let mut rows = EntityRows::new(100, false, false);
        rows.push_batch(Frontier::from([(1, 1)]), changes(&[("a", Some(2.))]));
        rows.push_batch(Frontier::from([(1, 2)]), changes(&[("b", Some(2.))]));
        rows.commit(&Frontier::from([(1, 1)]));
        // A read that asked storage before the commit landed answers late.
        rows.remember(POOL, [(key("a"), Some(row("a", 1.)))]);
        assert_eq!(
            (rows.layer_count(), rows.find(POOL, &key("a")).unwrap()),
            (1, Found::Known(Some(row("a", 2.))))
        );
    }

    #[test]
    fn eviction_frees_the_oldest_rows_down_to_half_the_target() {
        let mut rows = EntityRows::new(4, false, false);
        rows.remember(POOL, [(key("old"), Some(row("old", 1.)))]);
        rows.push_batch(
            Frontier::from([(1, 1)]),
            changes(&[("a", Some(1.)), ("b", Some(1.))]),
        );
        rows.commit(&Frontier::from([(1, 1)]));
        rows.remember(POOL, [(key("new"), Some(row("new", 1.)))]);
        rows.evict();
        assert_eq!(
            (
                rows.find(POOL, &key("old")).unwrap(),
                rows.find(POOL, &key("a")).unwrap(),
                rows.find(POOL, &key("new")).unwrap()
            ),
            (
                Found::Unknown,
                Found::Unknown,
                Found::Known(Some(row("new", 1.)))
            )
        );
    }

    #[test]
    fn a_rollback_forgets_every_row_and_its_layer_commits_with_the_batch_carrying_it() {
        let mut rows = EntityRows::new(100, false, false);
        rows.remember(POOL, [(key("a"), Some(row("a", 5.)))]);
        rows.reset_for_rollback(changes(&[("b", Some(1.))]));
        let restored = rows.take_rollback(&Frontier::from([(1, 7)])).is_some();
        let before_commit = rows.find(POOL, &key("b")).unwrap();
        rows.commit(&Frontier::from([(1, 7)]));
        assert_eq!(
            (
                restored,
                rows.find(POOL, &key("a")).unwrap(),
                before_commit,
                rows.layer_count()
            ),
            (true, Found::Unknown, Found::Known(Some(row("b", 1.))), 0)
        );
    }
}
