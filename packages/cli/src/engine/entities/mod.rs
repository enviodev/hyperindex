//! The entity rows a run reads, kept between batches: what batches wrote,
//! committed or not, and what reads found in storage. A handler's read is
//! answered from here first, storage only saying what this has forgotten or
//! never knew.
//!
//! Each table some read has asked of has one index over its rows, by key, each
//! pointing at the newest version. Versions stay in the layout their batch
//! staged them in, and are read into values only when a read returns them. A
//! table nothing reads, an event log's, is not indexed: its batches are kept
//! until they commit, in case something does.
//!
//! Pure: what the rows are read from and written to is the engine's.

pub(crate) mod filter;
pub(crate) mod value;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::hash::{BuildHasher, RandomState};
use std::sync::{Arc, Weak};

use anyhow::Result;
use hashbrown::HashTable;
use hashbrown::hash_table::Entry as Slot;

use self::filter::{Filter, Shape};
use self::value::{Key, KeyRef, Row, row_bytes};

/// The rows of one entity within one chain scope: the chain, for a per-chain
/// entity.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct Table {
    pub entity: u32,
    pub chain_id: Option<u64>,
}

/// A checkpoint id per chain.
pub(crate) type Frontier = BTreeMap<u64, i64>;

/// What one batch changed in one table, in the layout it was staged in: one
/// change after another, a later one of the same key replacing the earlier.
pub(crate) trait Changes: Send + Sync {
    fn len(&self) -> usize;
    /// The memory it takes.
    fn bytes(&self) -> usize;
    fn key(&self, index: usize) -> Result<KeyRef<'_>>;
    /// The row the change set. None when it deleted it.
    fn row(&self, index: usize) -> Result<Option<Row>>;
    fn is_delete(&self, index: usize) -> bool;
}

/// The rows a rollback restored, none for those it removed, by table.
pub(crate) type Restored = BTreeMap<Table, BTreeMap<Key, Option<Row>>>;

/// A row found, still where it is kept.
pub(crate) enum Held<C> {
    Staged { changes: Arc<C>, index: usize },
    Read(Row),
}

/// Where a row was found without asking storage.
pub(crate) enum Found<C> {
    /// None when it is deleted or storage doesn't have it.
    Known(Option<Held<C>>),
    /// Only storage can say.
    Unknown,
}

enum Place<C> {
    Staged {
        changes: Arc<C>,
        index: usize,
    },
    /// None for a row storage doesn't have.
    Read {
        key: Key,
        row: Option<Row>,
    },
}

impl<C: Changes> Place<C> {
    fn has_key(&self, key: &KeyRef<'_>) -> bool {
        match self {
            // Its key was read when it was indexed.
            Place::Staged { changes, index } => {
                changes.key(*index).is_ok_and(|staged| staged == *key)
            }
            Place::Read { key: read, .. } => read.as_ref() == *key,
        }
    }

    /// The memory it takes of its own: a staged row is in its batch's buffers.
    fn bytes(&self) -> usize {
        match self {
            Place::Staged { .. } => 0,
            Place::Read { key, row } => {
                key.heap_bytes() + row.as_ref().map_or(0, |row| row_bytes(row))
            }
        }
    }
}

struct Indexed<C> {
    hash: u64,
    place: Place<C>,
    /// The batch that wrote it, 0 for one read from storage.
    batch: u64,
    /// When it was last written or asked for, counted by
    /// [`EntityRows::clock`].
    used: u64,
}

enum Uncommitted<C> {
    Staged(Arc<C>),
    Restored(Arc<BTreeMap<Key, Option<Row>>>),
}

impl<C> Clone for Uncommitted<C> {
    fn clone(&self) -> Self {
        match self {
            Uncommitted::Staged(changes) => Uncommitted::Staged(changes.clone()),
            Uncommitted::Restored(rows) => Uncommitted::Restored(rows.clone()),
        }
    }
}

struct TableRows<C> {
    /// Some read asked for a row of it by key, so its rows are indexed.
    is_read: bool,
    rows: HashTable<Indexed<C>>,
    /// The changes storage may not have yet, by batch, oldest first.
    uncommitted: VecDeque<(u64, Uncommitted<C>)>,
    /// Every row storage has is in `rows`, so a key that isn't has none: until
    /// one is forgotten, of a storage that held none before this run.
    has_all: bool,
    /// Counts the commits of rows that were not indexed. See
    /// [`EntityRows::forgotten`].
    unindexed_commits: u64,
}

pub(crate) struct EntityRows<C> {
    tables: BTreeMap<Table, TableRows<C>>,
    /// The batches storage may not have yet, oldest first, each with the
    /// checkpoints it is written at. None for what a rollback restored, until
    /// the batch that carries the rollback is numbered.
    batches: VecDeque<(u64, Option<Frontier>)>,
    last_batch: u64,
    last_committed: u64,
    restored: Option<Arc<Restored>>,
    /// Indexed rows, of every table.
    count: usize,
    clock: u64,
    /// Counts the times rows were freed. See [`EntityRows::forgotten`].
    evictions: u64,
    /// The memory the rows may take before eviction frees some.
    budget: usize,
    /// What the rows read out of buffers take.
    read_bytes: usize,
    /// The staged buffers something still points into, and what each takes.
    buffers: Vec<(Weak<C>, usize)>,
    /// There is no storage to read what is missing here from: the test
    /// indexer's. Nothing is evicted.
    is_complete: bool,
    storage_starts_empty: bool,
    hasher: RandomState,
}

/// Rows staged by a batch this much older than the last are read out of its
/// buffers when eviction spares them, for the buffers to be freed.
const BUFFERED_BATCHES: u64 = 8;

impl<C: Changes> EntityRows<C> {
    /// `storage_starts_empty`: storage holds no row this run didn't write.
    pub(crate) fn new(budget: usize, is_complete: bool, storage_starts_empty: bool) -> Self {
        Self {
            tables: BTreeMap::new(),
            batches: VecDeque::new(),
            last_batch: 0,
            last_committed: 0,
            restored: None,
            count: 0,
            clock: 0,
            evictions: 0,
            budget,
            read_bytes: 0,
            buffers: Vec::new(),
            is_complete,
            storage_starts_empty,
            hasher: RandomState::new(),
        }
    }

    fn table(&mut self, table: Table) -> &mut TableRows<C> {
        self.tables.entry(table).or_insert_with(|| TableRows {
            is_read: self.is_complete,
            rows: HashTable::new(),
            uncommitted: VecDeque::new(),
            has_all: self.is_complete || self.storage_starts_empty,
            unindexed_commits: 0,
        })
    }

    /// The changes of a batch written at `frontier`, over every earlier one.
    pub(crate) fn push_batch(
        &mut self,
        frontier: Frontier,
        changes: Vec<(Table, Arc<C>)>,
    ) -> Result<()> {
        self.last_batch += 1;
        self.clock += 1;
        let batch = self.last_batch;
        self.batches.push_back((batch, Some(frontier)));
        for (table, changes) in changes {
            self.buffers
                .push((Arc::downgrade(&changes), changes.bytes()));
            let rows = self.table(table);
            rows.uncommitted
                .push_back((batch, Uncommitted::Staged(changes.clone())));
            if rows.is_read {
                self.index(table, batch, &changes)?;
            }
        }
        Ok(())
    }

    fn index(&mut self, table: Table, batch: u64, changes: &Arc<C>) -> Result<()> {
        for index in 0..changes.len() {
            let key = changes.key(index)?;
            let hash = self.hasher.hash_one(&key);
            self.put(
                table,
                &key,
                Indexed {
                    hash,
                    place: Place::Staged {
                        changes: changes.clone(),
                        index,
                    },
                    batch,
                    used: self.clock,
                },
            );
        }
        Ok(())
    }

    fn put(&mut self, table: Table, key: &KeyRef<'_>, row: Indexed<C>) {
        self.read_bytes += row.place.bytes();
        let rows = &mut self.table(table).rows;
        match rows.entry(
            row.hash,
            |other| other.place.has_key(key),
            |other| other.hash,
        ) {
            Slot::Occupied(mut known) => {
                let replaced = std::mem::replace(known.get_mut(), row);
                self.read_bytes -= replaced.place.bytes();
            }
            Slot::Vacant(slot) => {
                slot.insert(row);
                self.count += 1;
            }
        }
    }

    /// Forgets every row: a rollback rewrites what storage holds, and the
    /// rows it restores are all there is over it.
    pub(crate) fn reset_for_rollback(&mut self, restored: Restored) {
        self.batches.clear();
        self.count = 0;
        self.read_bytes = 0;
        self.evictions += 1;
        self.clock += 1;
        self.last_batch += 1;
        let batch = self.last_batch;
        for rows in self.tables.values_mut() {
            rows.rows.clear();
            rows.uncommitted.clear();
            // Storage has rows this no longer knows of.
            rows.has_all = false;
        }
        self.batches.push_back((batch, None));
        for (&table, changed) in &restored {
            self.table(table)
                .uncommitted
                .push_back((batch, Uncommitted::Restored(Arc::new(changed.clone()))));
            if self.table(table).is_read {
                self.index_restored(table, batch, changed);
            }
        }
        self.restored = Some(Arc::new(restored));
    }

    fn index_restored(&mut self, table: Table, batch: u64, rows: &BTreeMap<Key, Option<Row>>) {
        for (key, row) in rows {
            self.put_read(table, batch, key.clone(), row.clone());
        }
    }

    fn put_read(&mut self, table: Table, batch: u64, key: Key, row: Option<Row>) {
        let hash = self.hasher.hash_one(key.as_ref());
        self.put(
            table,
            &key.clone().as_ref(),
            Indexed {
                hash,
                place: Place::Read { key, row },
                batch,
                used: self.clock,
            },
        );
    }

    /// The rows a rollback restored and no batch has carried yet, which the
    /// batch numbered now writes at `frontier`.
    pub(crate) fn take_rollback(&mut self, frontier: &Frontier) -> Option<Arc<Restored>> {
        let (_, written_at) = self
            .batches
            .iter_mut()
            .find(|(_, written_at)| written_at.is_none())?;
        *written_at = Some(frontier.clone());
        self.restored.take()
    }

    /// Storage has every batch `committed` covers.
    pub(crate) fn commit(&mut self, committed: &Frontier) {
        while let Some((batch, frontier)) = self.batches.front() {
            let is_committed = frontier.as_ref().is_some_and(|frontier| {
                frontier.iter().all(|(chain_id, checkpoint_id)| {
                    committed
                        .get(chain_id)
                        .is_some_and(|committed| committed >= checkpoint_id)
                })
            });
            if !is_committed {
                break;
            }
            self.last_committed = *batch;
            self.batches.pop_front();
        }
        for rows in self.tables.values_mut() {
            while rows
                .uncommitted
                .front()
                .is_some_and(|(batch, _)| *batch <= self.last_committed)
            {
                rows.uncommitted.pop_front();
                if !rows.is_read {
                    // Storage has rows this never looked at.
                    rows.has_all = false;
                    rows.unindexed_commits += 1;
                }
            }
        }
    }

    /// Rows a store holds, kept for good: the test indexer's, which has no
    /// storage to read them from later.
    pub(crate) fn seed(&mut self, table: Table, rows: Arc<C>) -> Result<()> {
        self.index(table, 0, &rows)
    }

    /// Looks rows of `table` up by key.
    pub(crate) fn find<'k>(
        &mut self,
        table: Table,
        keys: impl IntoIterator<Item = KeyRef<'k>>,
        mut each: impl FnMut(Found<C>),
    ) -> Result<()> {
        if !self.table(table).is_read {
            self.table(table).is_read = true;
            for (batch, changes) in self.table(table).uncommitted.clone() {
                match changes {
                    Uncommitted::Staged(changes) => self.index(table, batch, &changes)?,
                    Uncommitted::Restored(rows) => self.index_restored(table, batch, &rows),
                }
            }
        }
        let used = self.clock;
        let hasher = self.hasher.clone();
        let rows = self.table(table);
        for key in keys {
            let hash = hasher.hash_one(&key);
            each(
                match rows.rows.find_mut(hash, |row| row.place.has_key(&key)) {
                    Some(row) => {
                        row.used = used;
                        Found::Known(match &row.place {
                            Place::Staged { changes, index } if !changes.is_delete(*index) => {
                                Some(Held::Staged {
                                    changes: changes.clone(),
                                    index: *index,
                                })
                            }
                            Place::Read { row: Some(row), .. } => Some(Held::Read(row.clone())),
                            Place::Staged { .. } | Place::Read { row: None, .. } => None,
                        })
                    }
                    None if rows.has_all => Found::Known(None),
                    None => Found::Unknown,
                },
            );
        }
        Ok(())
    }

    /// The changes storage may not have, for a read that asks storage
    /// meanwhile: commits landing during it leave its view of them alone.
    pub(crate) fn snapshot(&self, table: Table) -> Snapshot<C> {
        Snapshot {
            uncommitted: self
                .tables
                .get(&table)
                .into_iter()
                .flat_map(|rows| rows.uncommitted.iter().rev())
                .map(|(_, changes)| changes.clone())
                .collect(),
        }
    }

    /// How often a row of the table storage may not have yet was forgotten:
    /// what a read passes to [`EntityRows::remember`], taken before it asks
    /// storage.
    pub(crate) fn forgotten(&self, table: Table) -> u64 {
        self.evictions
            + self
                .tables
                .get(&table)
                .map_or(0, |rows| rows.unindexed_commits)
    }

    /// Keeps what storage answered for rows nothing has kept since: a batch's
    /// is newer. Keeps nothing when rows were forgotten since the read started,
    /// at `forgotten`: a newer row may have come and gone.
    pub(crate) fn remember(
        &mut self,
        table: Table,
        forgotten: u64,
        rows: impl IntoIterator<Item = (Key, Option<Row>)>,
    ) {
        if self.is_complete || forgotten != self.forgotten(table) || !self.table(table).is_read {
            return;
        }
        for (key, row) in rows {
            let hash = self.hasher.hash_one(key.as_ref());
            let known = &self.table(table).rows;
            if known
                .find(hash, |row| row.place.has_key(&key.as_ref()))
                .is_none()
            {
                self.put_read(table, 0, key, row);
            }
        }
    }

    /// Every row of `table` the filter matches, in the order of their keys:
    /// for a store whose rows are all here.
    pub(crate) fn matching(
        &self,
        table: Table,
        shape: &Shape,
        filter: &Filter,
    ) -> Result<Vec<(Key, Row)>> {
        let mut matching = BTreeMap::new();
        for indexed in self
            .tables
            .get(&table)
            .into_iter()
            .flat_map(|rows| rows.rows.iter())
        {
            let (key, row) = match &indexed.place {
                Place::Staged { changes, index } => {
                    (changes.key(*index)?.into_owned(), changes.row(*index)?)
                }
                Place::Read { key, row } => (key.clone(), row.clone()),
            };
            if let Some(row) = row
                && filter.matches(shape, &row)
            {
                matching.insert(key, row);
            }
        }
        Ok(matching.into_iter().collect())
    }

    /// The memory the rows take, roughly.
    fn bytes(&self) -> usize {
        // Hash tables run between half and seven eighths full.
        let index = self.count * size_of::<Indexed<C>>() * 3 / 2;
        let buffers: usize = self.buffers.iter().map(|(_, bytes)| bytes).sum();
        index + buffers + self.read_bytes
    }

    /// Frees memory once the rows take their budget: first the buffers of old
    /// batches, which one row left in them keeps whole, then rows storage has,
    /// those least recently written or asked for first, down to half of it.
    pub(crate) fn evict(&mut self) -> Result<()> {
        self.free_buffers();
        if self.is_complete || self.bytes() < self.budget {
            return Ok(());
        }
        let committed = self.last_committed;
        let buffered_from = self.last_batch.saturating_sub(BUFFERED_BATCHES);
        let mut by_use: BTreeMap<u64, usize> = BTreeMap::new();
        for row in self
            .tables
            .values_mut()
            .flat_map(|rows| rows.rows.iter_mut())
        {
            if row.batch > committed {
                continue;
            }
            if row.batch <= buffered_from
                && let Place::Staged { changes, index } = &row.place
            {
                row.place = Place::Read {
                    key: changes.key(*index)?.into_owned(),
                    row: changes.row(*index)?,
                };
                self.read_bytes += row.place.bytes();
            }
            *by_use.entry(row.used).or_default() +=
                row.place.bytes() + size_of::<Indexed<C>>() * 3 / 2;
        }
        self.free_buffers();
        // Room for batches to come, or this would run again after each.
        if self.bytes() < self.budget / 4 * 3 {
            return Ok(());
        }
        let mut kept = self.bytes();
        let mut used_until = 0;
        for (&used, &bytes) in &by_use {
            if kept <= self.budget / 2 {
                break;
            }
            kept = kept.saturating_sub(bytes);
            used_until = used;
        }
        for rows in self.tables.values_mut() {
            rows.rows.retain(|row| {
                let is_kept = row.batch > committed || row.used > used_until;
                if !is_kept {
                    self.read_bytes -= row.place.bytes();
                    rows.has_all = false;
                }
                is_kept
            });
        }
        self.count = self.tables.values().map(|rows| rows.rows.len()).sum();
        self.evictions += 1;
        Ok(())
    }

    fn free_buffers(&mut self) {
        self.buffers
            .retain(|(changes, _)| changes.strong_count() > 0);
    }
}

/// The uncommitted changes of one table as a read found them, newest first.
pub(crate) struct Snapshot<C> {
    uncommitted: Vec<Uncommitted<C>>,
}

impl<C: Changes> Snapshot<C> {
    /// The rows storage returned for a filter, with the uncommitted changes
    /// over them: a row one changed reads as the change left it, kept only
    /// while it still matches.
    pub(crate) fn merge(
        &self,
        shape: &Shape,
        filter: &Filter,
        stored: Vec<(Key, Row)>,
    ) -> Result<Vec<Row>> {
        let mut changed: BTreeSet<Key> = BTreeSet::new();
        let mut matching: BTreeMap<Key, Row> = BTreeMap::new();
        let mut take = |key: Key, row: Option<Row>| {
            if let Some(row) = row
                && filter.matches(shape, &row)
            {
                matching.insert(key, row);
            }
        };
        for changes in &self.uncommitted {
            match changes {
                Uncommitted::Staged(changes) => {
                    for index in (0..changes.len()).rev() {
                        let key = changes.key(index)?.into_owned();
                        if changed.insert(key.clone()) {
                            take(key, changes.row(index)?);
                        }
                    }
                }
                Uncommitted::Restored(rows) => {
                    for (key, row) in rows.iter() {
                        if changed.insert(key.clone()) {
                            take(key.clone(), row.clone());
                        }
                    }
                }
            }
        }
        let mut rows: Vec<Row> = stored
            .into_iter()
            .filter(|(key, _)| !changed.contains(key))
            .map(|(_, row)| row)
            .collect();
        rows.extend(matching.into_values());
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

    struct Fake(Vec<(Key, Option<Row>)>);

    impl Changes for Fake {
        fn len(&self) -> usize {
            self.0.len()
        }
        fn bytes(&self) -> usize {
            10_000
        }
        fn key(&self, index: usize) -> Result<KeyRef<'_>> {
            Ok(self.0[index].0.as_ref())
        }
        fn row(&self, index: usize) -> Result<Option<Row>> {
            Ok(self.0[index].1.clone())
        }
        fn is_delete(&self, index: usize) -> bool {
            self.0[index].1.is_none()
        }
    }

    type Rows = EntityRows<Fake>;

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

    fn changes(rows: &[(&str, Option<f64>)]) -> Vec<(Table, Arc<Fake>)> {
        vec![(
            POOL,
            Arc::new(Fake(
                rows.iter()
                    .map(|(id, value)| (key(id), value.map(|value| row(id, value))))
                    .collect(),
            )),
        )]
    }

    fn at(checkpoint_id: i64) -> Frontier {
        Frontier::from([(1, checkpoint_id)])
    }

    /// What `find` says of each id: its value, `none` or `?`.
    fn look_up(rows: &mut Rows, ids: &[&str]) -> Vec<String> {
        let keys: Vec<Key> = ids.iter().map(|id| key(id)).collect();
        let mut said = Vec::new();
        rows.find(POOL, keys.iter().map(Key::as_ref), |found| {
            said.push(match found {
                Found::Unknown => "?".to_string(),
                Found::Known(None) => "none".to_string(),
                Found::Known(Some(held)) => {
                    let row = match held {
                        Held::Staged { changes, index } => changes.row(index).unwrap().unwrap(),
                        Held::Read(row) => row,
                    };
                    let Value::Number(value) = row[1] else {
                        panic!("a value that is no number: {row:?}");
                    };
                    value.to_string()
                }
            });
        })
        .unwrap();
        said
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
    fn the_newest_change_wins_and_a_delete_hides_what_is_under_it() {
        let mut rows = Rows::new(1_000_000, false, false);
        look_up(&mut rows, &["a"]);
        rows.remember(
            POOL,
            0,
            [
                (key("a"), Some(row("a", 1.))),
                (key("b"), Some(row("b", 1.))),
            ],
        );
        rows.push_batch(at(1), changes(&[("a", Some(2.))])).unwrap();
        rows.push_batch(
            at(2),
            changes(&[("a", Some(3.)), ("b", None), ("a", Some(4.))]),
        )
        .unwrap();
        assert_eq!(look_up(&mut rows, &["a", "b", "c"]), ["4", "none", "?"]);
    }

    #[test]
    fn a_table_read_for_the_first_time_finds_what_was_written_before() {
        let mut rows = Rows::new(1_000_000, false, true);
        rows.push_batch(at(1), changes(&[("committed", Some(1.))]))
            .unwrap();
        rows.push_batch(at(2), changes(&[("waiting", Some(2.))]))
            .unwrap();
        rows.commit(&at(1));
        // Storage started empty, yet has a row this never looked at.
        assert_eq!(
            look_up(&mut rows, &["waiting", "committed", "neither"]),
            ["2", "?", "?"]
        );
    }

    #[test]
    fn a_get_where_merges_uncommitted_changes_over_storage_without_duplicates() {
        let mut rows = Rows::new(1_000_000, false, false);
        rows.push_batch(
            at(1),
            changes(&[("a", Some(2.)), ("b", Some(1.)), ("c", Some(2.))]),
        )
        .unwrap();
        rows.push_batch(at(2), changes(&[("c", None), ("d", Some(2.))]))
            .unwrap();
        // Storage still holds what they changed, as it stood before.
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
    fn a_row_storage_answers_late_never_replaces_a_batchs() {
        let mut rows = Rows::new(1_000_000, false, false);
        look_up(&mut rows, &["a"]);
        rows.push_batch(at(1), changes(&[("a", Some(2.))])).unwrap();
        rows.commit(&at(1));
        rows.remember(POOL, 0, [(key("a"), Some(row("a", 1.)))]);
        assert_eq!(look_up(&mut rows, &["a"]), ["2"]);
    }

    #[test]
    fn a_row_written_over_a_restored_one_wins_when_the_table_is_first_read() {
        let restored = || {
            Restored::from([(
                POOL,
                BTreeMap::from([(key("a"), Some(row("a", 1.))), (key("b"), None)]),
            )])
        };
        let later = changes(&[("a", Some(2.))]);
        let mut waiting = Rows::new(1_000_000, false, false);
        waiting.reset_for_rollback(restored());
        waiting.take_rollback(&at(1));
        waiting.push_batch(at(1), later.clone()).unwrap();
        let mut committed = Rows::new(1_000_000, false, false);
        committed.reset_for_rollback(restored());
        committed.take_rollback(&at(1));
        committed.push_batch(at(1), later).unwrap();
        committed.commit(&at(1));
        assert_eq!(
            (
                look_up(&mut waiting, &["a", "b"]),
                look_up(&mut committed, &["a", "b"])
            ),
            (
                vec!["2".to_string(), "none".to_string()],
                vec!["?".to_string(), "?".to_string()]
            )
        );
    }

    #[test]
    fn a_read_older_than_a_commit_nothing_indexed_is_not_remembered() {
        let mut rows = Rows::new(1_000_000, false, false);
        rows.push_batch(at(1), changes(&[("a", Some(2.))])).unwrap();
        // A getWhere asks storage before the commit lands, and answers after a
        // first get.
        let forgotten = rows.forgotten(POOL);
        rows.commit(&at(1));
        look_up(&mut rows, &["b"]);
        rows.remember(POOL, forgotten, [(key("a"), Some(row("a", 1.)))]);
        assert_eq!(look_up(&mut rows, &["a"]), ["?"]);
    }

    #[test]
    fn eviction_spares_rows_storage_may_not_have_and_outdates_reads_in_flight() {
        let mut rows = Rows::new(0, false, true);
        look_up(&mut rows, &["a"]);
        rows.push_batch(at(1), changes(&[("a", Some(1.)), ("b", Some(1.))]))
            .unwrap();
        rows.push_batch(at(2), changes(&[("waiting", Some(1.))]))
            .unwrap();
        rows.commit(&at(1));
        let forgotten = rows.forgotten(POOL);
        rows.evict().unwrap();
        // Its storage answer predates the eviction.
        rows.remember(POOL, forgotten, [(key("b"), Some(row("b", 0.)))]);
        assert_eq!(
            look_up(&mut rows, &["a", "b", "waiting", "never written"]),
            ["?", "?", "1", "?"]
        );
    }

    #[test]
    fn eviction_frees_the_rows_used_least_recently_down_to_half_the_budget() {
        let mut rows = Rows::new(0, false, false);
        for id in ["a", "b", "c", "d"] {
            look_up(&mut rows, &[id]);
            rows.remember(POOL, rows.forgotten(POOL), [(key(id), Some(row(id, 1.)))]);
            rows.push_batch(at(1), vec![]).unwrap();
        }
        rows.commit(&at(1));
        look_up(&mut rows, &["a"]);
        rows.budget = rows.bytes();
        rows.evict().unwrap();
        assert_eq!(
            look_up(&mut rows, &["a", "b", "c", "d"]),
            ["1", "?", "?", "1"]
        );
    }

    #[test]
    fn an_old_batchs_buffer_is_freed_before_any_row_left_in_it() {
        let mut rows = Rows::new(30_000, false, false);
        look_up(&mut rows, &["a"]);
        rows.push_batch(at(1), changes(&[("a", Some(1.))])).unwrap();
        for _ in 0..BUFFERED_BATCHES {
            rows.push_batch(at(2), vec![]).unwrap();
        }
        rows.push_batch(at(2), changes(&[("b", Some(2.))])).unwrap();
        rows.push_batch(at(2), changes(&[("c", Some(3.))])).unwrap();
        rows.commit(&at(2));
        rows.evict().unwrap();
        assert_eq!(
            (rows.buffers.len(), look_up(&mut rows, &["a", "b", "c"])),
            (2, vec!["1".to_string(), "2".to_string(), "3".to_string()])
        );
    }

    #[test]
    fn a_rollback_forgets_every_row_but_those_it_restores() {
        let mut rows = Rows::new(1_000_000, false, true);
        rows.push_batch(at(1), changes(&[("a", Some(5.))])).unwrap();
        rows.reset_for_rollback(Restored::from([(
            POOL,
            BTreeMap::from([(key("b"), Some(row("b", 1.))), (key("c"), None)]),
        )]));
        let is_restored = rows.take_rollback(&at(7)).is_some();
        assert_eq!(
            (
                is_restored,
                rows.take_rollback(&at(8)).is_some(),
                look_up(&mut rows, &["a", "b", "c"]),
            ),
            (
                true,
                false,
                vec!["?".to_string(), "1".to_string(), "none".to_string()]
            )
        );
    }
}
