//! The filters that runs of handlers read by. This tells which of them a row matches, and which
//! queries to ask storage for them.

use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use anyhow::{Context, Result};
use hashbrown::HashMap;

use super::entities::filter::{Filter, NumberRange, Shape};
use super::entities::value::{Key, KeyRef, Row, Value};
use super::entities::{Changes, Held, Table};
use super::entity_rows::StagedChanges;
use super::event_runs::CellId;
use super::run_planner::{FoundRow, WrittenRow};
use crate::entity_filter::{Condition, Operator};

const MOST_READS: usize = 3;
/// If fewer filters than this wait to be read, they wait for the reads under way to end.
const FEWEST_FILTERS_PER_READ: usize = 500;
const MOST_FILTERS_PER_READ: usize = 2_000;

/// A filter as JavaScript names it.
pub(crate) struct NamedFilter {
    pub(crate) conditions: Vec<Condition>,
    pub(crate) filter: Arc<Filter>,
    /// The name metrics have for reads by filters of this kind.
    pub(crate) operation: String,
}

/// Filters of one kind to read rows by.
pub(crate) struct FiltersWanted {
    pub(crate) read: u32,
    pub(crate) table: Table,
    pub(crate) operation: String,
    /// The conditions of each query.
    pub(crate) conditions: Vec<Vec<Condition>>,
}

struct KnownFilter {
    table: Table,
    named: NamedFilter,
    /// The first event that asked for it, and whether another one did too.
    asked_by: Option<u64>,
    is_shared: bool,
}

/// Filters of one table, arranged so that a row is compared with few of them.
#[derive(Default)]
struct Index {
    /// The filters that name the values of a single field, by field and value.
    by_value: Vec<(usize, HashMap<KeyRef<'static>, Vec<CellId>>)>,
    others: Vec<Other>,
}

/// A filter that every row is compared with.
struct Other {
    cell: CellId,
    filter: Arc<Filter>,
    /// The same filter in a form that is faster to compare, if it is a range of numbers. There may
    /// be thousands of those, one for each event.
    range: Option<NumberRange>,
}

struct FilterRead {
    table: Table,
    filters: Vec<CellId>,
    /// The rows of the running batch, and those stored since the read started. What storage answers
    /// may be older than these.
    changed: BTreeMap<CellId, WrittenRow>,
}

/// What storage answered.
pub(crate) struct FiltersLanded {
    pub(crate) rows: Vec<(Key, Row)>,
    pub(crate) changed: BTreeMap<CellId, WrittenRow>,
    pub(crate) filters: Vec<CellId>,
}

#[derive(Default)]
pub(crate) struct RunFilters {
    shapes: HashMap<u32, Arc<Shape>>,
    known: HashMap<CellId, KnownFilter>,
    by_table: BTreeMap<Table, Index>,
    /// The filters to read by, in the order they were asked for.
    wanted: Vec<CellId>,
    /// The filters in `wanted`, and those that a read is under way for.
    under_way: BTreeSet<CellId>,
    reads: BTreeMap<u32, FilterRead>,
    next_read: u32,
    /// Reads to make in place of ones that storage refused.
    halves: Vec<Vec<CellId>>,
}

fn value_of(row: &Held<StagedChanges>, field: usize) -> Result<Value> {
    match row {
        Held::Staged { changes, index } => changes.value(*index, field),
        Held::Read(row) => Ok(row[field].clone()),
    }
}

impl Index {
    fn add(&mut self, cell: CellId, filter: &Arc<Filter>, shape: &Shape) {
        let Some((field, values)) = filter.equal_to(shape) else {
            self.others.push(Other {
                cell,
                filter: filter.clone(),
                range: filter.number_range(shape),
            });
            return;
        };
        let place = match self.by_value.iter().position(|&(other, _)| other == field) {
            Some(place) => place,
            None => {
                self.by_value.push((field, HashMap::new()));
                self.by_value.len() - 1
            }
        };
        for value in values {
            let filters = self.by_value[place].1.entry(value).or_default();
            if !filters.contains(&cell) {
                filters.push(cell);
            }
        }
    }

    fn remove(&mut self, cell: CellId, filter: &Filter, shape: &Shape) {
        let Some((field, values)) = filter.equal_to(shape) else {
            self.others.retain(|other| other.cell != cell);
            return;
        };
        for (_, by_value) in self
            .by_value
            .iter_mut()
            .filter(|(other, _)| *other == field)
        {
            for value in &values {
                if let Some(filters) = by_value.get_mut(value) {
                    filters.retain(|&other| other != cell);
                    if filters.is_empty() {
                        by_value.remove(value);
                    }
                }
            }
        }
    }
}

impl RunFilters {
    pub(crate) fn new(shapes: impl Iterator<Item = (u32, Arc<Shape>)>) -> RunFilters {
        RunFilters {
            shapes: shapes.collect(),
            ..RunFilters::default()
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.known.is_empty()
    }

    fn shape(&self, table: Table) -> Result<Arc<Shape>> {
        let shape = self.shapes.get(&table.entity);
        shape.cloned().context("A filter is of an unknown entity")
    }

    pub(crate) fn add(&mut self, cell: CellId, table: Table, named: NamedFilter) -> Result<()> {
        let shape = self.shape(table)?;
        let index = self.by_table.entry(table).or_default();
        index.add(cell, &named.filter, &shape);
        let known = KnownFilter {
            table,
            named,
            asked_by: None,
            is_shared: false,
        };
        self.known.insert(cell, known);
        Ok(())
    }

    pub(crate) fn asked(&mut self, cell: CellId, position: u64) {
        if let Some(known) = self.known.get_mut(&cell) {
            known.is_shared |= *known.asked_by.get_or_insert(position) != position;
        }
    }

    /// The filters that every row is compared with and only one event asked for. A handler may read
    /// by another range for each event, so there may be many.
    pub(crate) fn costly(&self) -> impl Iterator<Item = CellId> {
        let filters = self.by_table.values().flat_map(|index| &index.others);
        filters
            .map(|other| other.cell)
            .filter(|cell| self.known.get(cell).is_some_and(|known| !known.is_shared))
    }

    /// No row is compared with the filter until `compare_again`.
    pub(crate) fn stop_comparing(&mut self, cell: CellId) -> Result<()> {
        if let Some(known) = self.known.get(&cell) {
            let shape = self.shape(known.table)?;
            if let Some(index) = self.by_table.get_mut(&known.table) {
                index.remove(cell, &known.named.filter, &shape);
            }
        }
        Ok(())
    }

    pub(crate) fn compare_again(&mut self, cell: CellId) -> Result<()> {
        if let Some(known) = self.known.get(&cell) {
            let shape = self.shape(known.table)?;
            let index = self.by_table.entry(known.table).or_default();
            index.add(cell, &known.named.filter, &shape);
        }
        Ok(())
    }

    pub(crate) fn remove(&mut self, cell: CellId) -> Result<()> {
        self.stop_comparing(cell)?;
        self.known.remove(&cell);
        if self.under_way.contains(&cell) {
            self.wanted.retain(|&other| other != cell);
            self.under_way.remove(&cell);
        }
        Ok(())
    }

    /// Forgets all filters and reads.
    pub(crate) fn clear(&mut self) {
        self.known.clear();
        self.by_table.clear();
        self.wanted.clear();
        self.under_way.clear();
        self.reads.clear();
        self.halves.clear();
    }

    /// The filters that match the row.
    pub(crate) fn matching(&self, table: Table, row: &FoundRow) -> Result<Vec<CellId>> {
        match self.by_table.get(&table) {
            Some(index) => self.matching_in(index, table, row),
            None => Ok(Vec::new()),
        }
    }

    fn matching_in(&self, index: &Index, table: Table, row: &FoundRow) -> Result<Vec<CellId>> {
        let mut matching = Vec::new();
        let Some(row) = row else {
            return Ok(matching);
        };
        let shape = self.shape(table)?;
        for (field, by_value) in &index.by_value {
            if by_value.is_empty() {
                continue;
            }
            let value = value_of(row, *field)?;
            let key = shape.fields[*field].equal_key(&value);
            if let Some(filters) = key.and_then(|key| by_value.get(&key)) {
                matching.extend(filters);
            }
        }
        if index.others.is_empty() {
            return Ok(matching);
        }
        let values: Vec<OnceCell<Value>> = vec![OnceCell::new(); shape.fields.len()];
        let read = |field: usize| -> Result<&Value> {
            if let Some(value) = values[field].get() {
                return Ok(value);
            }
            let value = value_of(row, field)?;
            Ok(values[field].get_or_init(|| value))
        };
        for Other {
            cell,
            filter,
            range,
        } in &index.others
        {
            let is_match = match range {
                Some(range) => range.matches(read(range.field)?),
                None => filter.matches_values(&shape, read)?,
            };
            if is_match {
                matching.push(*cell);
            }
        }
        Ok(matching)
    }

    /// Which of `filters` match the rows in `left`, as event, filter and row. Events left those
    /// rows before anyone asked for the filters.
    pub(crate) fn matching_before<'a>(
        &self,
        filters: &BTreeSet<CellId>,
        left: impl Iterator<Item = (u64, Table, &'a (CellId, WrittenRow))>,
    ) -> Result<Vec<(u64, CellId, CellId)>> {
        let mut by_table: BTreeMap<Table, Index> = BTreeMap::new();
        for cell in filters {
            if let Some(known) = self.known.get(cell) {
                let shape = self.shape(known.table)?;
                let index = by_table.entry(known.table).or_default();
                index.add(*cell, &known.named.filter, &shape);
            }
        }
        let mut matching = Vec::new();
        for (position, table, (cell, row)) in left {
            if let Some(index) = by_table.get(&table) {
                let filters = self.matching_in(index, table, &row.row())?;
                matching.extend(filters.into_iter().map(|filter| (position, filter, *cell)));
            }
        }
        Ok(matching)
    }

    // --- What to ask storage. ---

    pub(crate) fn is_read(&self, cell: CellId) -> bool {
        self.under_way.contains(&cell)
    }

    pub(crate) fn want(&mut self, cell: CellId) {
        if self.under_way.insert(cell) {
            self.wanted.push(cell);
        }
    }

    /// An event that left this row is stored.
    pub(crate) fn row_stored(&mut self, table: Table, cell: CellId, row: &WrittenRow) {
        for read in self.reads.values_mut().filter(|read| read.table == table) {
            read.changed.insert(cell, row.clone());
        }
    }

    /// The reads to start now. Filters the front waits for, as `is_at_front` tells, are read at
    /// once. The others have to wait while a few reads are under way, or many small ones would take
    /// the connections the front needs. `changed` finds the rows of the running batch.
    pub(crate) fn start_reads(
        &mut self,
        is_at_front: impl Fn(CellId) -> bool,
        changed: impl Fn(Table) -> BTreeMap<CellId, WrittenRow>,
    ) -> Vec<FiltersWanted> {
        let is_turn = match self.reads.len() {
            0 => true,
            under_way => under_way < MOST_READS && self.wanted.len() >= FEWEST_FILTERS_PER_READ,
        };
        let wanted = std::mem::take(&mut self.wanted);
        let (mut to_read, mut later): (Vec<CellId>, Vec<CellId>) =
            wanted.into_iter().partition(|&cell| is_at_front(cell));
        if is_turn {
            let rest = later.split_off(later.len().min(MOST_FILTERS_PER_READ));
            to_read.append(&mut later);
            later = rest;
        }
        self.wanted = later;
        let mut by_kind: BTreeMap<(Table, String), Vec<CellId>> = BTreeMap::new();
        for cell in to_read {
            if let Some(KnownFilter { table, named, .. }) = self.known.get(&cell) {
                let kind = (*table, named.operation.clone());
                by_kind.entry(kind).or_default().push(cell);
            }
        }
        let halves: Vec<_> = std::mem::take(&mut self.halves)
            .into_iter()
            .filter_map(|mut half| {
                half.retain(|cell| self.known.contains_key(cell));
                let KnownFilter { table, named, .. } = self.known.get(half.first()?)?;
                Some(((*table, named.operation.clone()), half))
            })
            .collect();
        by_kind
            .into_iter()
            .chain(halves)
            .map(|((table, operation), filters)| {
                let read = self.next_read;
                self.next_read = read.wrapping_add(1);
                let known = filters.iter().map(|cell| &self.known[cell]);
                let conditions = merged(known.map(|known| known.named.conditions.as_slice()));
                let under_way = FilterRead {
                    table,
                    filters,
                    changed: changed(table),
                };
                self.reads.insert(read, under_way);
                FiltersWanted {
                    read,
                    table,
                    operation,
                    conditions,
                }
            })
            .collect()
    }

    /// None if nobody waits for the read any more.
    pub(crate) fn landed(&mut self, read: u32, rows: Vec<(Key, Row)>) -> Option<FiltersLanded> {
        let FilterRead {
            filters, changed, ..
        } = self.reads.remove(&read)?;
        for cell in &filters {
            self.under_way.remove(cell);
        }
        Some(FiltersLanded {
            rows,
            changed,
            filters,
        })
    }

    /// Storage refused the read, maybe because of a single filter. So each half of them is asked
    /// for again. Returns the filter once there is only one.
    pub(crate) fn refused(&mut self, read: u32) -> Option<CellId> {
        let mut filters = self.reads.remove(&read)?.filters;
        if let &[cell] = filters.as_slice() {
            self.under_way.remove(&cell);
            return Some(cell);
        }
        let further = filters.split_off(filters.len() / 2);
        self.halves.extend([filters, further]);
        None
    }

    /// The filters that storage is or will be asked for.
    pub(crate) fn under_way(&self) -> impl Iterator<Item = CellId> {
        self.under_way.iter().copied()
    }

    /// The rows kept because an answer of storage may be older than they are.
    pub(crate) fn changed_rows(&self) -> impl Iterator<Item = CellId> {
        let reads = self.reads.values();
        reads.flat_map(|read| read.changed.keys()).copied()
    }
}

/// Turns filters of one kind into as few queries as possible. Filters that only name the values of
/// one field become a single query.
fn merged<'a>(filters: impl Iterator<Item = &'a [Condition]>) -> Vec<Vec<Condition>> {
    let mut queries: Vec<Vec<Condition>> = Vec::new();
    for conditions in filters {
        let own = |condition: &&Condition| !condition.is_chain_id;
        let mut of_fields = conditions.iter().filter(own);
        let named = match (of_fields.next(), of_fields.next()) {
            (Some(condition), None)
                if matches!(condition.operator, Operator::Eq | Operator::In) =>
            {
                Some(&condition.values)
            }
            _ => None,
        };
        let query = queries.last_mut().into_iter().flatten();
        match (
            named,
            query.into_iter().find(|condition| !condition.is_chain_id),
        ) {
            (Some(values), Some(condition)) => {
                condition.operator = Operator::In;
                condition.values.extend_from_slice(values);
            }
            _ => queries.push(conditions.to_vec()),
        }
    }
    queries
}
