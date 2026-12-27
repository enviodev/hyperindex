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

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::hash::{BuildHasher, RandomState};
use std::sync::{Arc, OnceLock, Weak};

use anyhow::{Result, anyhow};
use hashbrown::HashTable;
use hashbrown::hash_table::Entry as Slot;

use self::filter::{Filter, Shape};
use self::value::{Key, KeyRef, Row, Value, row_bytes};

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
    /// Whether the change is of the row `key` names. Asked for every row a handler
    /// reads.
    fn has_key(&self, index: usize, key: &KeyRef<'_>) -> bool {
        self.key(index).is_ok_and(|staged| staged == *key)
    }
    /// The row the change set. None when it deleted it.
    fn row(&self, index: usize) -> Result<Option<Row>>;
    fn is_delete(&self, index: usize) -> bool;
    /// One field of the row the change set.
    fn value(&self, index: usize, field: usize) -> Result<Value>;
}

/// The rows a rollback restored, none for those it removed, by table.
pub(crate) type Restored = BTreeMap<Table, BTreeMap<Key, Option<Row>>>;

/// A row found, still where it is kept.
pub(crate) enum Held<C> {
    Staged { changes: Arc<C>, index: usize },
    Read(Row),
}

impl<C> Clone for Held<C> {
    fn clone(&self) -> Self {
        match self {
            Held::Staged { changes, index } => Held::Staged {
                changes: changes.clone(),
                index: *index,
            },
            Held::Read(row) => Held::Read(row.clone()),
        }
    }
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
            Place::Staged { changes, index } => changes.has_key(*index, key),
            Place::Read { key: read, .. } => read.as_ref() == *key,
        }
    }

    /// None for a row that is deleted, or that there is none of.
    fn held(&self) -> Option<Held<C>> {
        match self {
            Place::Staged { changes, index } if !changes.is_delete(*index) => Some(Held::Staged {
                changes: changes.clone(),
                index: *index,
            }),
            Place::Read { row: Some(row), .. } => Some(Held::Read(row.clone())),
            Place::Staged { .. } | Place::Read { row: None, .. } => None,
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
    /// Asked for since it was written, or since eviction last spared it.
    is_asked: bool,
    /// It has a place in [`EntityRows::read_order`].
    is_queued: bool,
    /// The last event some run ahead of the front read it for.
    wanted_until: u64,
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
    /// `uncommitted` as reads see it, until it changes: finding the newest
    /// change of each row takes a pass over all of them.
    snapshot: Option<Arc<Snapshot<C>>>,
    /// Every row storage has is in `rows`, so a key that isn't has none: until
    /// one is forgotten, of a storage that held none before this run.
    has_all: bool,
    /// The last batch some change of which is no longer here: forgotten, or
    /// committed with no index over it. See [`EntityRows::remember`].
    forgotten_batch: u64,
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
    /// The last batch before a rollback: a read that started among those may
    /// have seen what it took back.
    rolled_back_batch: u64,
    /// The memory the rows may take before eviction frees some.
    budget: usize,
    /// What the rows read out of buffers take.
    read_bytes: usize,
    /// The buffers rows are still read from, oldest first.
    buffers: VecDeque<Buffer<C>>,
    buffer_bytes: usize,
    /// Buffers kept since those nothing reads any more were last let go of.
    buffers_since_sweep: usize,
    /// The rows read out of buffers, in the order eviction looks at them: the
    /// table and hash of each, and of some written or forgotten since.
    read_order: VecDeque<(Table, u64)>,
    /// Rows kept since eviction last ran.
    arrived: usize,
    /// The event the front got to: rows wanted for later ones are not evicted.
    front: u64,
    /// The memory the rows wanted for later events take, by the last of those.
    wanted: BTreeMap<u64, usize>,
    wanted_bytes: usize,
    /// There is no storage to read what is missing here from: the test
    /// indexer's. Nothing is evicted.
    is_complete: bool,
    storage_starts_empty: bool,
    hasher: RandomState,
}

/// What one batch staged in one table.
struct Buffer<C> {
    batch: u64,
    table: Table,
    /// Gone once a later batch wrote every row of it.
    changes: Weak<C>,
    bytes: usize,
}

/// Rows eviction looks at after a batch, at least: it runs on the JavaScript
/// thread, so it frees a little after each batch rather than much at once.
const MIN_ROWS_PER_EVICTION: usize = 5_000;

/// What a row is taken to weigh before it is read, and at least after.
const ROW_BYTES: usize = 200;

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
            rolled_back_batch: 0,
            budget,
            read_bytes: 0,
            buffers: VecDeque::new(),
            buffer_bytes: 0,
            buffers_since_sweep: 0,
            read_order: VecDeque::new(),
            arrived: 0,
            front: 0,
            wanted: BTreeMap::new(),
            wanted_bytes: 0,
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
            snapshot: None,
            has_all: self.is_complete || self.storage_starts_empty,
            forgotten_batch: 0,
        })
    }

    /// The changes of a batch written at `frontier`, over every earlier one.
    pub(crate) fn push_batch(
        &mut self,
        frontier: Frontier,
        changes: Vec<(Table, Arc<C>)>,
    ) -> Result<()> {
        self.last_batch += 1;
        let batch = self.last_batch;
        self.batches.push_back((batch, Some(frontier)));
        for (table, changes) in changes {
            let bytes = changes.bytes();
            self.buffer_bytes += bytes;
            self.buffers_since_sweep += 1;
            self.buffers.push_back(Buffer {
                batch,
                table,
                changes: Arc::downgrade(&changes),
                bytes,
            });
            let rows = self.table(table);
            rows.snapshot = None;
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
                    is_asked: false,
                    is_queued: false,
                    wanted_until: 0,
                },
            );
        }
        Ok(())
    }

    fn put(&mut self, table: Table, key: &KeyRef<'_>, row: Indexed<C>) {
        self.arrived += 1;
        self.read_bytes += row.place.bytes();
        let rows = &mut self.table(table).rows;
        match rows.entry(
            row.hash,
            |other| other.place.has_key(key),
            |other| other.hash,
        ) {
            Slot::Occupied(mut known) => {
                let replaced = std::mem::replace(known.get_mut(), row);
                known.get_mut().is_queued |= replaced.is_queued;
                known.get_mut().wanted_until = replaced.wanted_until.max(known.get().wanted_until);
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
        self.buffers.clear();
        self.buffer_bytes = 0;
        self.read_order.clear();
        self.wanted.clear();
        self.wanted_bytes = 0;
        // Every read that starts from here on counts as later than this one.
        self.rolled_back_batch = self.last_batch + 1;
        self.last_committed = self.rolled_back_batch;
        self.last_batch = self.rolled_back_batch + 1;
        let batch = self.last_batch;
        for rows in self.tables.values_mut() {
            rows.rows.clear();
            rows.uncommitted.clear();
            rows.snapshot = None;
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
        let is_queued = self
            .table(table)
            .rows
            .find(hash, |row| row.place.has_key(&key.as_ref()))
            .is_some_and(|row| row.is_queued);
        if !is_queued {
            self.read_order.push_back((table, hash));
        }
        self.put(
            table,
            &key.clone().as_ref(),
            Indexed {
                hash,
                place: Place::Read { key, row },
                batch,
                is_asked: false,
                is_queued: true,
                wanted_until: 0,
            },
        );
    }

    /// The front got to the event at `position`: what is wanted no further may go.
    pub(crate) fn front_reached(&mut self, position: u64) {
        self.front = self.front.max(position);
        while let Some(wanted) = self.wanted.first_entry()
            && *wanted.key() <= self.front
        {
            self.wanted_bytes = self.wanted_bytes.saturating_sub(wanted.remove());
        }
    }

    /// Whether the rows wanted past the front, with `rows_owed` more on their way,
    /// leave room for more.
    pub(crate) fn has_room(&self, rows_owed: usize) -> bool {
        self.is_complete || self.wanted_bytes + rows_owed * ROW_BYTES < self.budget / 2
    }

    /// The row where it is known. It is kept until the front got to `until` then,
    /// and counts as asked for: the front may have it without asking.
    pub(crate) fn want(&mut self, table: Table, key: &KeyRef<'_>, until: u64) -> Found<C> {
        if self.read_table(table).is_err() {
            return Found::Unknown;
        }
        let hash = self.hasher.hash_one(key);
        let rows = self.table(table);
        let has_all = rows.has_all;
        let Some(row) = rows.rows.find_mut(hash, |row| row.place.has_key(key)) else {
            return if has_all {
                Found::Known(None)
            } else {
                Found::Unknown
            };
        };
        row.is_asked = true;
        let held = row.place.held();
        let before = row.wanted_until;
        let after = until.max(before);
        row.wanted_until = after;
        let bytes = size_of::<Indexed<C>>() + row.place.bytes().max(ROW_BYTES);
        if after > before {
            self.is_wanted(before, after, bytes);
        }
        Found::Known(held)
    }

    fn is_wanted(&mut self, before: u64, until: u64, bytes: usize) {
        if before > self.front
            && let Some(wanted) = self.wanted.get_mut(&before)
        {
            let left = wanted.saturating_sub(bytes);
            self.wanted_bytes = self.wanted_bytes.saturating_sub(*wanted - left);
            *wanted = left;
        }
        if until > self.front {
            *self.wanted.entry(until).or_default() += bytes;
            self.wanted_bytes += bytes;
        }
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
            while let Some((batch, _)) = rows
                .uncommitted
                .pop_front_if(|(batch, _)| *batch <= self.last_committed)
            {
                rows.snapshot = None;
                if !rows.is_read {
                    // Storage has rows this never looked at.
                    rows.has_all = false;
                    rows.forgotten_batch = batch;
                }
            }
        }
    }

    /// Rows a store holds, kept for good: the test indexer's, which has no
    /// storage to read them from later.
    pub(crate) fn seed(&mut self, table: Table, rows: Arc<C>) -> Result<()> {
        self.index(table, 0, &rows)
    }

    /// Looks one row of `table` up by key.
    pub(crate) fn find_one(&mut self, table: Table, key: KeyRef<'_>) -> Result<Found<C>> {
        let mut answer = Found::Unknown;
        self.find(table, [key], |found| answer = found)?;
        Ok(answer)
    }

    /// Some read asks for a row of it by key, so its rows are indexed from now on.
    fn read_table(&mut self, table: Table) -> Result<()> {
        if !self.table(table).is_read {
            self.table(table).is_read = true;
            for (batch, changes) in self.table(table).uncommitted.clone() {
                match changes {
                    Uncommitted::Staged(changes) => self.index(table, batch, &changes)?,
                    Uncommitted::Restored(rows) => self.index_restored(table, batch, &rows),
                }
            }
        }
        Ok(())
    }

    /// Looks rows of `table` up by key.
    pub(crate) fn find<'k>(
        &mut self,
        table: Table,
        keys: impl IntoIterator<Item = KeyRef<'k>>,
        mut each: impl FnMut(Found<C>),
    ) -> Result<()> {
        self.read_table(table)?;
        let hasher = self.hasher.clone();
        let rows = self.table(table);
        for key in keys {
            let hash = hasher.hash_one(&key);
            each(
                match rows.rows.find_mut(hash, |row| row.place.has_key(&key)) {
                    Some(row) => {
                        row.is_asked = true;
                        Found::Known(row.place.held())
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
    pub(crate) fn snapshot(&mut self, table: Table) -> Arc<Snapshot<C>> {
        let rows = self.table(table);
        rows.snapshot
            .get_or_insert_with(|| {
                Arc::new(Snapshot {
                    uncommitted: rows
                        .uncommitted
                        .iter()
                        .rev()
                        .map(|(_, changes)| changes.clone())
                        .collect(),
                    newest: OnceLock::new(),
                })
            })
            .clone()
    }

    /// The last batch storage has, taken before a read asks it: what the read
    /// passes to [`EntityRows::remember`].
    pub(crate) fn last_committed(&self) -> u64 {
        self.last_committed
    }

    /// Keeps what storage answered for rows nothing has kept since: a batch's
    /// is newer. Keeps nothing when a change storage may not have had when the
    /// read started, with the batches up to `committed`, has come and gone. Each
    /// comes with the last event it is wanted for. Whether each was kept, in order.
    pub(crate) fn remember(
        &mut self,
        table: Table,
        committed: u64,
        rows: impl IntoIterator<Item = (Key, Option<Row>, u64)>,
    ) -> Vec<bool> {
        let TableRows {
            is_read,
            forgotten_batch,
            ..
        } = *self.table(table);
        if self.is_complete || !is_read || forgotten_batch.max(self.rolled_back_batch) > committed {
            return rows.into_iter().map(|_| false).collect();
        }
        rows.into_iter()
            .map(|(key, row, wanted_until)| {
                let hash = self.hasher.hash_one(key.as_ref());
                let known = &self.table(table).rows;
                let is_new = known
                    .find(hash, |row| row.place.has_key(&key.as_ref()))
                    .is_none();
                if is_new {
                    self.put_read(table, 0, key.clone(), row);
                    if wanted_until > self.front {
                        self.want(table, &key.as_ref(), wanted_until);
                    }
                }
                is_new
            })
            .collect()
    }

    /// The last batch whose changes are here, or the last rollback.
    pub(crate) fn last_batch(&self) -> u64 {
        self.last_batch
    }

    /// Every row of `table` the filter matches, in the order of their keys:
    /// for a store whose rows are all here.
    pub(crate) fn matching(
        &self,
        table: Table,
        shape: &Shape,
        filter: &Filter,
    ) -> Result<Vec<Row>> {
        let mut matching = BTreeMap::new();
        for indexed in self
            .tables
            .get(&table)
            .into_iter()
            .flat_map(|rows| rows.rows.iter())
        {
            match &indexed.place {
                Place::Staged { changes, index } => {
                    if let Some(row) = matching_change(&**changes, *index, shape, filter)? {
                        matching.insert(changes.key(*index)?.into_owned(), row);
                    }
                }
                Place::Read {
                    key,
                    row: Some(row),
                } if filter.matches(shape, row) => {
                    matching.insert(key.clone(), row.clone());
                }
                Place::Read { .. } => {}
            }
        }
        Ok(matching.into_values().collect())
    }

    /// The memory the rows take, roughly.
    fn bytes(&self) -> usize {
        // Hash tables run between half and seven eighths full.
        let index = self.count * size_of::<Indexed<C>>() * 3 / 2;
        index + self.buffer_bytes + self.read_out_bytes()
    }

    /// The memory of the rows read out of buffers, with their queue.
    fn read_out_bytes(&self) -> usize {
        self.read_bytes + self.read_order.len() * size_of::<(Table, u64)>()
    }

    /// Frees memory while the rows take their budget, a few rows at a time: the
    /// oldest batch's buffer whole, sparing the rows of it that were asked for,
    /// or, once those spared take half the budget, the ones not asked for
    /// again. Only what storage has.
    pub(crate) fn evict(&mut self) -> Result<()> {
        let arrived = std::mem::take(&mut self.arrived);
        if self.is_complete || self.bytes() < self.budget {
            return Ok(());
        }
        // A pass over every buffer, so only once enough came to be worth it.
        if self.buffers_since_sweep * 8 >= self.buffers.len() {
            self.buffers_since_sweep = 0;
            self.buffers
                .retain(|buffer| buffer.changes.strong_count() > 0);
            self.buffer_bytes = self.buffers.iter().map(|buffer| buffer.bytes).sum();
        }
        // More than came, or the rows would outgrow their budget.
        let mut left = MIN_ROWS_PER_EVICTION.max(arrived * 4);
        while left > 0 && self.bytes() >= self.budget {
            let committed = self.last_committed;
            let oldest = if self.read_out_bytes() < self.budget / 2 || self.read_order.is_empty() {
                self.buffers
                    .pop_front_if(|buffer| buffer.batch <= committed)
            } else {
                None
            };
            let looked_at = match oldest {
                Some(buffer) => self.free_buffer(&buffer)?,
                None if self.read_order.is_empty() => break,
                None => {
                    self.free_read_row();
                    1
                }
            };
            left = left.saturating_sub(looked_at.max(1));
        }
        Ok(())
    }

    /// Forgets the rows left in the buffer but for those asked for, which are
    /// read out of it. How many rows it held.
    fn free_buffer(&mut self, buffer: &Buffer<C>) -> Result<usize> {
        self.buffer_bytes -= buffer.bytes;
        let Some(changes) = buffer.changes.upgrade() else {
            return Ok(0);
        };
        for position in 0..changes.len() {
            let key = changes.key(position)?;
            let hash = self.hasher.hash_one(&key);
            let Some(rows) = self.tables.get_mut(&buffer.table) else {
                continue;
            };
            let Ok(mut row) = rows.rows.find_entry(hash, |row| {
                matches!(&row.place, Place::Staged { changes: kept, index }
                    if *index == position && Arc::ptr_eq(kept, &changes))
            }) else {
                continue;
            };
            if row.get().is_asked || row.get().wanted_until > self.front {
                let place = Place::Read {
                    key: key.into_owned(),
                    row: changes.row(position)?,
                };
                let bytes = place.bytes();
                let is_queued = row.get().is_queued;
                let wanted_until = row.get().wanted_until;
                *row.get_mut() = Indexed {
                    hash,
                    place,
                    batch: buffer.batch,
                    is_asked: false,
                    is_queued: true,
                    wanted_until,
                };
                self.read_bytes += bytes;
                if !is_queued {
                    self.read_order.push_back((buffer.table, hash));
                }
            } else {
                row.remove();
                rows.forgot(buffer.batch);
                self.count -= 1;
            }
        }
        Ok(changes.len())
    }

    /// Forgets the read row looked at longest ago, unless it was asked for
    /// since or storage doesn't have it.
    fn free_read_row(&mut self) {
        let Some((table, hash)) = self.read_order.pop_front() else {
            return;
        };
        let committed = self.last_committed;
        let Some(rows) = self.tables.get_mut(&table) else {
            return;
        };
        let Ok(mut row) = rows.rows.find_entry(hash, |row| row.hash == hash) else {
            return;
        };
        if matches!(row.get().place, Place::Staged { .. }) {
            // Its batch's buffer is what holds it now.
            row.get_mut().is_queued = false;
            return;
        }
        let batch = row.get().batch;
        if row.get().is_asked || batch > committed || row.get().wanted_until > self.front {
            row.get_mut().is_asked = false;
            self.read_order.push_back((table, hash));
            return;
        }
        let bytes = row.get().place.bytes();
        row.remove();
        rows.forgot(batch);
        self.read_bytes -= bytes;
        self.count -= 1;
    }
}

impl<C> TableRows<C> {
    /// A row the batch wrote is no longer here.
    fn forgot(&mut self, batch: u64) {
        self.has_all = false;
        self.forgotten_batch = self.forgotten_batch.max(batch);
    }
}

/// The row a change set, when the filter matches it: only the fields the
/// filter names are read of one it doesn't.
fn matching_change<C: Changes>(
    changes: &C,
    index: usize,
    shape: &Shape,
    filter: &Filter,
) -> Result<Option<Row>> {
    if changes.is_delete(index)
        || !filter.matches_values(shape, |field| changes.value(index, field))?
    {
        return Ok(None);
    }
    changes.row(index)
}

/// The uncommitted changes of one table as a read found them, newest first.
pub(crate) struct Snapshot<C> {
    uncommitted: Vec<Uncommitted<C>>,
    newest: OnceLock<Result<Newest<C>>>,
}

/// The newest uncommitted change of each row of a table, for every filter that
/// reads the table at once.
struct Newest<C> {
    keys: HashSet<Key>,
    staged: Vec<(Arc<C>, usize)>,
    restored: Vec<(Key, Row)>,
}

impl<C: Changes> Newest<C> {
    fn of(uncommitted: &[Uncommitted<C>]) -> Result<Self> {
        let mut newest = Newest {
            keys: HashSet::new(),
            staged: Vec::new(),
            restored: Vec::new(),
        };
        for changes in uncommitted {
            match changes {
                Uncommitted::Staged(changes) => {
                    for index in (0..changes.len()).rev() {
                        if newest.keys.insert(changes.key(index)?.into_owned())
                            && !changes.is_delete(index)
                        {
                            newest.staged.push((changes.clone(), index));
                        }
                    }
                }
                Uncommitted::Restored(rows) => {
                    for (key, row) in rows.iter() {
                        if newest.keys.insert(key.clone()) {
                            newest
                                .restored
                                .extend(row.clone().map(|row| (key.clone(), row)));
                        }
                    }
                }
            }
        }
        Ok(newest)
    }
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
        let newest = self
            .newest
            .get_or_init(|| Newest::of(&self.uncommitted))
            .as_ref()
            .map_err(|error| anyhow!("{error:#}"))?;
        let mut rows: Vec<Row> = stored
            .into_iter()
            .filter(|(key, _)| !newest.keys.contains(key))
            .map(|(_, row)| row)
            .collect();
        let mut matching: BTreeMap<Key, Row> = newest
            .restored
            .iter()
            .filter(|(_, row)| filter.matches(shape, row))
            .cloned()
            .collect();
        for (changes, index) in &newest.staged {
            if let Some(row) = matching_change(&**changes, *index, shape, filter)? {
                matching.insert(changes.key(*index)?.into_owned(), row);
            }
        }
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
        fn value(&self, index: usize, field: usize) -> Result<Value> {
            Ok(self.0[index]
                .1
                .as_ref()
                .map_or(Value::Null, |row| row[field].clone()))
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
                (key("a"), Some(row("a", 1.)), 0),
                (key("b"), Some(row("b", 1.)), 0),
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
        rows.remember(POOL, 0, [(key("a"), Some(row("a", 1.)), 0)]);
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
        let committed = rows.last_committed();
        rows.commit(&at(1));
        look_up(&mut rows, &["b"]);
        rows.remember(POOL, committed, [(key("a"), Some(row("a", 1.)), 0)]);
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
        // Asks storage before it has the batch, and answers once it is gone.
        let committed = rows.last_committed();
        rows.commit(&at(1));
        rows.evict().unwrap();
        rows.remember(POOL, committed, [(key("b"), Some(row("b", 0.)), 0)]);
        // One that asked after the batch was written saw it.
        rows.remember(
            POOL,
            rows.last_committed(),
            [(key("a"), Some(row("a", 1.)), 0)],
        );
        assert_eq!(
            look_up(&mut rows, &["a", "b", "waiting", "never written"]),
            ["1", "?", "1", "?"]
        );
    }

    #[test]
    fn eviction_frees_the_oldest_batch_first_and_spares_its_rows_asked_for_since() {
        let mut rows = Rows::new(0, false, false);
        look_up(&mut rows, &["a"]);
        rows.push_batch(at(1), changes(&[("a", Some(1.)), ("b", Some(1.))]))
            .unwrap();
        rows.push_batch(at(2), changes(&[("c", Some(2.))])).unwrap();
        rows.commit(&at(2));
        look_up(&mut rows, &["a"]);
        rows.budget = rows.bytes();
        rows.evict().unwrap();
        assert_eq!(
            (rows.buffers.len(), look_up(&mut rows, &["a", "b", "c"])),
            (1, vec!["1".to_string(), "?".to_string(), "2".to_string()])
        );
    }

    #[test]
    fn eviction_forgets_a_spared_row_nothing_asked_for_again() {
        let mut rows = Rows::new(1_000_000, false, false);
        look_up(&mut rows, &["a"]);
        for id in ["a", "b", "c"] {
            rows.remember(POOL, 0, [(key(id), Some(row(id, 1.)), 0)]);
        }
        look_up(&mut rows, &["a"]);
        rows.budget = rows.bytes();
        rows.evict().unwrap();
        assert_eq!(look_up(&mut rows, &["a", "b", "c"]), ["1", "?", "1"]);
    }

    #[test]
    fn eviction_spares_what_is_wanted_past_the_front() {
        let mut rows = Rows::new(1_000_000, false, false);
        look_up(&mut rows, &["a"]);
        rows.remember(
            POOL,
            0,
            [("a", 10), ("b", 20), ("c", 0)].map(|(id, until)| (key(id), Some(row(id, 1.)), until)),
        );
        // Asked for again, for an event further ahead.
        rows.want(POOL, &key("a").as_ref(), 30);
        let mut left = Vec::new();
        rows.budget = 0;
        for front in [5, 20, 30] {
            rows.front_reached(front);
            rows.evict().unwrap();
            left.push(rows.count);
        }
        assert_eq!(left, [2, 1, 0]);
    }

    #[test]
    fn there_is_room_ahead_until_what_is_wanted_takes_half_the_budget() {
        let mut rows = Rows::new(ROW_BYTES * 20, false, false);
        look_up(&mut rows, &["a"]);
        let alone = [rows.has_room(9), rows.has_room(10)];
        rows.remember(POOL, 0, (0..9).map(|id| (key(&id.to_string()), None, 10)));
        let wanted = rows.has_room(0);
        rows.front_reached(10);
        assert_eq!(
            (alone, wanted, rows.has_room(9)),
            ([true, false], false, true)
        );
    }

    #[test]
    fn eviction_frees_a_little_after_each_batch() {
        let mut rows = Rows::new(usize::MAX, false, false);
        look_up(&mut rows, &["a"]);
        let ids: Vec<String> = (0..MIN_ROWS_PER_EVICTION * 3)
            .map(|id| id.to_string())
            .collect();
        for id in &ids {
            rows.remember(POOL, 0, [(key(id), Some(row(id, 1.)), 0)]);
        }
        rows.evict().unwrap();
        rows.budget = 0;
        let mut left = vec![rows.count];
        for _ in 0..3 {
            rows.evict().unwrap();
            left.push(rows.count);
        }
        assert_eq!(
            left,
            [3, 2, 1, 0].map(|batches| batches * MIN_ROWS_PER_EVICTION)
        );
    }

    #[test]
    fn rows_reads_bring_stay_within_the_budget_like_those_batches_write() {
        let mut rows = Rows::new(4_000_000, false, false);
        look_up(&mut rows, &["a"]);
        let mut most = 0;
        for batch in 0..100 {
            let ids: Vec<String> = (0..MIN_ROWS_PER_EVICTION * 2)
                .map(|id| format!("{batch}-{id}"))
                .collect();
            for id in &ids {
                rows.remember(POOL, 0, [(key(id), None, 0)]);
            }
            look_up(
                &mut rows,
                &ids.iter().map(String::as_str).collect::<Vec<_>>(),
            );
            rows.evict().unwrap();
            most = most.max(rows.bytes());
        }
        assert!(most < 5_000_000, "{most} bytes");
    }

    #[test]
    fn rows_written_again_and_again_leave_room_for_others() {
        let mut rows = Rows::new(400_000, false, false);
        look_up(&mut rows, &["a"]);
        let ids: Vec<String> = (0..40).map(|id| id.to_string()).collect();
        for batch in 1..20_000 {
            // Each row is asked for before its buffer goes, and written again
            // once it is read out of it.
            let id = &ids[batch % ids.len()];
            let batch = i64::try_from(batch).unwrap();
            rows.push_batch(at(batch), changes(&[(id, Some(1.))]))
                .unwrap();
            rows.commit(&at(batch));
            look_up(
                &mut rows,
                &ids.iter().map(String::as_str).collect::<Vec<_>>(),
            );
            rows.evict().unwrap();
        }
        let entries = rows.read_order.len() * size_of::<(Table, u64)>();
        assert!(entries < 250_000, "{entries} bytes of entries");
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
