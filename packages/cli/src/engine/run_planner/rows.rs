//! Has the rows and the matches of filters at hand that runs ask for: found in what events before
//! left, or read from storage.

use super::*;

/// What a run asked for that goes on until it gets it.
pub(super) struct Lookup {
    pub(super) cell: CellId,
    pub(super) position: u64,
    /// It asked before the turn of its event.
    pub(super) is_ahead: bool,
}

impl RunPlanner {
    pub(super) fn refusal_at_front(&self) -> Option<Refusal> {
        let mut refused = self.refused.iter();
        let (_, refusal) = refused.find(|&(&cell, _)| self.front_waits_for(cell))?;
        Some(refusal.clone())
    }

    fn front_waits_for(&self, cell: CellId) -> bool {
        let own = self.on_own_rows.as_ref();
        own.is_some_and(|run| run.asked.contains(&cell))
            || self
                .lookups
                .iter()
                .any(|lookup| lookup.cell == cell && lookup.position == self.runs.front())
            || self.runs.is_wanted_by(cell, self.runs.front())
    }

    /// Compares the filters that woke since the last time with what events left.
    pub(super) fn match_events_with_woken(&mut self) -> Result<()> {
        let woken = std::mem::take(&mut self.woken_filters);
        self.match_events_with(&woken)
    }

    /// These filters were asked for only now, after events ran.
    pub(super) fn match_events_with(&mut self, new_filters: &BTreeSet<CellId>) -> Result<()> {
        if new_filters.is_empty() {
            return Ok(());
        }
        let this = &*self;
        let events = this.events.iter().zip(this.runs.front()..);
        let left = events.flat_map(|(event, position)| {
            let written = event.written.iter();
            written.map(move |left| (position, this.table_of(left.0), left))
        });
        let matching = this.filters.matching_before(new_filters, left)?;
        for (position, filter, row) in matching {
            self.runs.add_match(position, filter, row);
        }
        Ok(())
    }

    /// The event asked for these. A filter that rests is compared with rows again, and
    /// `match_events_with_woken` is to follow.
    pub(super) fn asked_for(
        &mut self,
        position: u64,
        cells: impl Iterator<Item = CellId>,
    ) -> Result<()> {
        for cell in cells {
            let CellId(number) = cell;
            if self.cells[number as usize].is_filter {
                self.filters.asked(cell, position);
                if !self.runs.is_filter(cell) {
                    self.runs.make_filter(cell);
                    self.filters.wake(cell)?;
                    self.woken_filters.insert(cell);
                }
            }
        }
        Ok(())
    }

    pub(super) fn rest_filters(&mut self) -> Result<()> {
        let unread: BTreeSet<CellId> = self
            .filters
            .costly()
            .filter(|&cell| {
                self.runs.is_unread(cell)
                    && !self.filters.is_read(cell)
                    && !self.front_waits_for(cell)
                    && !self.lookups.iter().any(|lookup| lookup.cell == cell)
            })
            .collect();
        for &cell in &unread {
            self.filters.rest(cell)?;
        }
        if !unread.is_empty() {
            self.runs.remove_filters(&unread);
        }
        Ok(())
    }

    /// Looks the rows up that the events wait for. `missing` gets those only storage has.
    pub(super) fn bring(
        &mut self,
        wanted: Vec<(CellId, u64)>,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<()> {
        for (cell, position) in wanted {
            if self.runs.is_filter(cell) {
                self.filters.want(cell);
                continue;
            }
            match self.find_stored(cell, position, stored) {
                Some(row) => self.row_arrived(cell, row)?,
                None => missing.push((cell, position)),
            }
        }
        Ok(())
    }

    pub(super) fn row_arrived(&mut self, cell: CellId, row: FoundRow) -> Result<()> {
        let version = match self.runs.stored_version(cell) {
            Some(version) => version,
            None => version_of(row.as_ref(), &self.hashers)?,
        };
        self.rows_found.insert(cell, row);
        self.runs.row_arrived(cell, version);
        Ok(())
    }

    pub(super) fn start_filter_reads(&mut self) -> Vec<FiltersWanted> {
        let mut filters = std::mem::take(&mut self.filters);
        let wanted = filters.start_reads(
            |cell| self.front_waits_for(cell),
            |table| {
                let changes = self.batch.iter();
                changes
                    .filter(|change| self.table_of(change.cell) == table)
                    .map(|change| (change.cell, change.row.clone()))
                    .collect()
            },
        );
        self.filters = filters;
        wanted
    }

    pub(super) fn filters_landed(&mut self, landed: FiltersLanded) -> Result<()> {
        let FiltersLanded {
            table_number,
            rows,
            changed,
            filters,
        } = landed;
        let (table, _) = self.tables[table_number as usize];
        let mut matching: BTreeMap<CellId, Vec<CellId>> =
            filters.into_iter().map(|cell| (cell, Vec::new())).collect();
        let mut add = |filters: Vec<CellId>, row: CellId| {
            for filter in filters {
                if let Some(rows) = matching.get_mut(&filter) {
                    rows.push(row);
                }
            }
        };
        for (key, row) in rows {
            let id = key.text();
            let cell = self.cell_named(table_number, key, id, false)?;
            if changed.contains_key(&cell) {
                continue;
            }
            let row = Some(Held::Read(row));
            add(self.filters.matching(table, &row)?, cell);
            self.row_arrived(cell, row)?;
        }
        for (cell, row) in changed {
            add(self.filters.matching(table, &row.row())?, cell);
        }
        for (filter, rows) in matching {
            self.runs.filter_arrived(filter, rows.into_iter());
        }
        Ok(())
    }

    /// The row as the last event stored left it. None where only storage can say.
    pub(super) fn find_stored(
        &self,
        cell: CellId,
        position: u64,
        stored: &mut dyn StoredRows,
    ) -> Option<FoundRow> {
        if let Some(row) = self.rows_found.get(&cell) {
            return Some(row.clone());
        }
        let CellId(number) = cell;
        let NamedCell { table, key, .. } = &self.cells[number as usize];
        let (table, _) = &self.tables[*table as usize];
        match stored.find(*table, key, position) {
            Found::Known(row) => Some(row),
            Found::Unknown => None,
        }
    }

    /// What the run at the front asked for and is there.
    pub(super) fn answer(
        &mut self,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<Answers> {
        let mut answers = Answers::default();
        let Some(mut run) = self.on_own_rows.take() else {
            return Ok(answers);
        };
        self.asked_for(run.position, run.asked.iter().copied())?;
        self.match_events_with_woken()?;
        for asked in std::mem::take(&mut run.asked) {
            if let Some(id) = self.call_of(asked) {
                // JavaScript had it first.
                if !self.effects.has_output(id) {
                    run.asked.push(asked);
                }
                continue;
            }
            let filter = if self.runs.is_filter(asked) {
                let Some(answer) = self.runs.answer_of(asked, run.position) else {
                    self.filters.want(asked);
                    run.asked.push(asked);
                    continue;
                };
                Some(answer)
            } else {
                None
            };
            let cells = match &filter {
                Some(answer) => answer.matching.clone(),
                None => vec![asked],
            };
            let mut rows = Vec::with_capacity(cells.len());
            let mut is_there = true;
            for cell in cells {
                if let Some(row) = self.find_stored(cell, run.position, stored) {
                    rows.push((cell, row));
                    continue;
                }
                is_there = false;
                let is_asked = |&(other, _): &(CellId, u64)| other == cell;
                if !missing.iter().any(is_asked) && !self.reads.values().flatten().any(is_asked) {
                    missing.push((cell, run.position));
                }
            }
            if !is_there {
                run.asked.push(asked);
                continue;
            }
            for (cell, row) in &rows {
                self.row_arrived(*cell, row.clone())?;
                self.rows_found.remove(cell);
                let version = self
                    .runs
                    .stored_version(*cell)
                    .context("a row that arrived has a version")?;
                run.rows.insert(*cell, version);
            }
            answers.rows.extend(rows);
            answers.filters.extend(filter);
        }
        self.on_own_rows = Some(run);
        Ok(answers)
    }

    /// What is looked up and is there, as the events told so far leave it.
    pub(super) fn answer_lookups(
        &mut self,
        answers: &mut Answers,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<()> {
        let mut last_asked_by: BTreeMap<CellId, u64> = BTreeMap::new();
        for lookup in &self.lookups {
            let position = last_asked_by.entry(lookup.cell).or_default();
            *position = lookup.position.max(*position);
        }
        let mut answered: BTreeSet<CellId> = BTreeSet::new();
        let mut rows: BTreeMap<CellId, FoundRow> = BTreeMap::new();
        for (cell, position) in last_asked_by {
            if let Some(refusal) = self.refused.get(&cell) {
                let CellId(number) = cell;
                answers.refused.push(RefusedLookup {
                    number,
                    refusal: refusal.clone(),
                });
                answered.insert(cell);
                continue;
            }
            self.asked_for(position, std::iter::once(cell))?;
            self.match_events_with_woken()?;
            let filter = if self.runs.is_filter(cell) {
                let Some(answer) = self.runs.answer_of(cell, position) else {
                    self.filters.want(cell);
                    continue;
                };
                Some(answer)
            } else {
                None
            };
            let cells = match &filter {
                Some(answer) => answer.matching.clone(),
                None => vec![cell],
            };
            let mut is_there = true;
            for cell in cells {
                if rows.contains_key(&cell) {
                    continue;
                }
                let row = self.find_left(cell);
                if let Some(row) = row.or_else(|| self.find_stored(cell, position, stored)) {
                    rows.insert(cell, row);
                    continue;
                }
                is_there = false;
                let is_asked = |&(other, _): &(CellId, u64)| other == cell;
                if !missing.iter().any(is_asked) && !self.reads.values().flatten().any(is_asked) {
                    missing.push((cell, position));
                }
            }
            if is_there {
                answered.insert(cell);
                answers.filters.extend(filter);
            }
        }
        self.lookups
            .retain(|lookup| !answered.contains(&lookup.cell));
        for (cell, row) in rows {
            if self.runs.stored_version(cell).is_none()
                && self.runs.last_writer(cell, u64::MAX).is_none()
            {
                self.row_arrived(cell, row.clone())?;
            }
            self.rows_found.remove(&cell);
            if let Some(version) = self.runs.version_before(cell, u64::MAX) {
                self.is_at_hand(cell, version);
            }
            answers.rows.push((cell, row));
        }
        Ok(())
    }

    /// The row as the last event left it that isn't stored.
    fn find_left(&self, cell: CellId) -> Option<FoundRow> {
        let writer = self.runs.last_writer(cell, u64::MAX)?;
        let place = usize::try_from(writer - self.runs.front()).ok()?;
        let mut written = self.events.get(place)?.written.iter();
        let (_, row) = written.find(|&&(other, _)| other == cell)?;
        Some(row.row())
    }

    pub(super) fn want(&mut self, missing: Vec<(CellId, u64)>) -> Vec<RowsWanted> {
        let mut by_table: BTreeMap<u32, Vec<(CellId, u64)>> = BTreeMap::new();
        for (cell, position) in missing {
            let CellId(number) = cell;
            let table = self.cells[number as usize].table;
            by_table.entry(table).or_default().push((cell, position));
        }
        by_table
            .into_iter()
            .map(|(number, cells)| {
                let read = self.next_read;
                self.next_read = read.wrapping_add(1);
                let (table, conditions) = &self.tables[number as usize];
                let positions = || cells.iter().map(|&(_, position)| position);
                let wanted = RowsWanted {
                    table: *table,
                    conditions: conditions.clone(),
                    rows: cells
                        .iter()
                        .map(|&(CellId(number), _)| {
                            let NamedCell { key, id, .. } = &self.cells[number as usize];
                            (key.clone(), id.clone())
                        })
                        .collect(),
                    first: positions().min().unwrap_or_default(),
                    last: positions().max().unwrap_or_default(),
                    read,
                };
                self.reads.insert(read, cells);
                wanted
            })
            .collect()
    }
}
