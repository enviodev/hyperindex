//! Stores the events whose runs count, and collects what the events of a batch left.

use super::*;

/// A row that a run left, as its place in the hand-over that brought it.
#[derive(Clone)]
pub(crate) struct WrittenRow {
    pub(super) changes: Arc<StagedChanges>,
    pub(super) index: usize,
}

impl WrittenRow {
    pub(crate) fn row(&self) -> FoundRow {
        (!self.changes.is_delete(self.index)).then(|| Held::Staged {
            changes: self.changes.clone(),
            index: self.index,
        })
    }
}

/// The rows that the events of a batch left, by table and key.
#[derive(Default)]
pub(crate) struct RowsStored {
    /// Each with its hash.
    rows: HashTable<(u64, Table, WrittenRow)>,
    hasher: DefaultHashBuilder,
}

impl RowsStored {
    pub(crate) fn insert(&mut self, table: Table, key: &KeyRef<'_>, row: WrittenRow) {
        let hash = self.hasher.hash_one((table, key));
        let is_same = |(_, of, stored): &(u64, Table, WrittenRow)| {
            *of == table && stored.changes.has_key(stored.index, key)
        };
        match self.rows.entry(hash, is_same, |&(hash, ..)| hash) {
            Entry::Occupied(mut stored) => stored.get_mut().2 = row,
            Entry::Vacant(place) => {
                place.insert((hash, table, row));
            }
        }
    }

    pub(crate) fn get(&self, table: Table, key: &KeyRef<'_>) -> Option<FoundRow> {
        if self.rows.is_empty() {
            return None;
        }
        let hash = self.hasher.hash_one((table, key));
        let (.., stored) = self.rows.find(hash, |(_, of, stored)| {
            *of == table && stored.changes.has_key(stored.index, key)
        })?;
        Some(stored.row())
    }

    pub(crate) fn clear(&mut self) {
        self.rows.clear();
    }
}

pub(super) struct StoredChange {
    pub(super) cell: CellId,
    pub(super) chain_id: u64,
    pub(super) block_number: u32,
    pub(super) row: WrittenRow,
}

impl RunPlanner {
    /// Stores the events of the batch from the front on whose runs count. Returns whether the
    /// handler of the next one failed for good.
    pub(super) fn store_finished(&mut self, stored: &mut dyn StoredRows) -> bool {
        let stored_before = self.batch.len();
        let mut has_failed = false;
        while self.event_runs.front() < self.batch_end {
            let position = self.event_runs.front();
            match self.event_runs.store_front() {
                Front::Stored => {}
                Front::Failed => {
                    has_failed = true;
                    break;
                }
                Front::NotYet => break,
            }
            let PlannedEvent {
                chain_id,
                block_number,
                written,
                outputs,
            } = self
                .events
                .pop_front()
                .expect("an event for each that is planned");
            if !self.effects.is_empty() {
                self.effects.event_stored(position);
                for id in outputs {
                    self.effects.used_by_stored(id);
                }
            }
            for (cell, row) in written {
                self.rows_found.remove(&cell);
                self.filters.row_stored(self.table_of(cell), cell, &row);
                self.batch.push(StoredChange {
                    cell,
                    chain_id,
                    block_number,
                    row,
                });
            }
        }
        if self.batch.len() > stored_before {
            stored.store(&mut self.batch[stored_before..].iter().map(|change| {
                let CellId(number) = change.cell;
                let NamedCell { table, key, .. } = &self.cells[number as usize];
                (self.numbered.tables[*table as usize], key, &change.row)
            }));
        }
        has_failed
    }

    /// The changes to write for the batch. For a row with history, or one that ClickHouse keeps
    /// every change of, that is the last change of each block. For any other row it is the last
    /// change.
    pub(super) fn finish_batch(
        &mut self,
        schema: &Schema,
        blocks: &BatchBlocks,
    ) -> Result<Vec<StagedRows>> {
        let checkpoint_ids: HashMap<(u64, i64), i64> = blocks
            .chain_ids
            .iter()
            .zip(&blocks.block_numbers)
            .zip(&blocks.checkpoint_ids)
            .map(|((&chain_id, &block_number), &id)| ((chain_id, block_number), id))
            .collect();
        let mut later: HashSet<(CellId, Option<(u64, u32)>)> = HashSet::new();
        let mut by_table: BTreeMap<Table, Vec<BatchChange>> = BTreeMap::new();
        for change in self.batch.iter().rev() {
            let table = self.table_of(change.cell);
            let keeps_every_change = schema.entity(table.entity)?.clickhouse.is_some()
                || match table.chain_id {
                    Some(chain_id) => blocks.history_chain_ids.contains(&chain_id),
                    // The rollback of any chain may take back changes of a row all chains share.
                    None => !blocks.history_chain_ids.is_empty(),
                };
            let block = (change.chain_id, change.block_number);
            if !later.insert((change.cell, keeps_every_change.then_some(block))) {
                continue;
            }
            let checkpoint_id = *checkpoint_ids
                .get(&(change.chain_id, i64::from(change.block_number)))
                .with_context(|| {
                    format!(
                        "Block {} of chain {} has changes to store but no checkpoint in the batch",
                        change.block_number, change.chain_id
                    )
                })?;
            let WrittenRow { changes, index } = change.row.clone();
            by_table
                .entry(table)
                .or_default()
                .push((changes, index, checkpoint_id));
        }
        by_table
            .into_iter()
            .map(|(table, mut changes)| {
                changes.reverse();
                Ok(StagedPart {
                    table: StagedTable::Changes {
                        entity: table.entity,
                        chain_id: table.chain_id,
                    },
                    creates: false,
                    rows: gather_changes(schema.entity(table.entity)?, &changes)?,
                })
            })
            .collect()
    }
}
