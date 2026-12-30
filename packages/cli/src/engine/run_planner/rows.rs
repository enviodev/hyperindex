//! Finds the rows runs ask for, and which rows match the filters they read by: in memory, among
//! what events left, or else in storage.

use super::*;

/// A row or filter that a run of a handler that reads `context.isPreload` waits for.
pub(super) struct Lookup {
    pub(super) cell: CellId,
    pub(super) position: u64,
    /// The run only finds out what the event needs, before its turn.
    pub(super) is_ahead: bool,
}

impl RunPlanner {
    pub(super) fn refusal_at_front(&self) -> Option<Refusal> {
        let mut refused = self.refused.iter();
        let (_, refusal) = refused.find(|&(&cell, _)| self.front_waits_for(cell))?;
        Some(refusal.clone())
    }

    fn front_waits_for(&self, cell: CellId) -> bool {
        let own = self.run_on_own_rows.as_ref();
        own.is_some_and(|run| run.asked.contains(&cell))
            || self
                .lookups
                .iter()
                .any(|lookup| lookup.cell == cell && lookup.position == self.event_runs.front())
            || self.event_runs.is_wanted_by(cell, self.event_runs.front())
    }

    /// Finds which rows that events left match the filters of `filters_to_compare`, which weren't
    /// known when the events ran.
    pub(super) fn compare_events_with_new_filters(&mut self) -> Result<()> {
        let new_filters = std::mem::take(&mut self.filters_to_compare);
        if new_filters.is_empty() {
            return Ok(());
        }
        let this = &*self;
        let events = this.events.iter().zip(this.event_runs.front()..);
        let left = events.flat_map(|(event, position)| {
            let written = event.written.iter();
            written.map(move |left| (position, this.table_of(left.0), left))
        });
        let matching = this.filters.matching_before(&new_filters, left)?;
        for (position, filter, row) in matching {
            self.event_runs
                .add_match_with_new_filter(position, filter, row);
        }
        Ok(())
    }

    /// Notes that the event asked for these. A filter that wasn't compared with rows any more is
    /// from now on, and the caller has to call `compare_events_with_new_filters` afterwards.
    pub(super) fn note_cells_asked_for(
        &mut self,
        position: u64,
        cells: impl Iterator<Item = CellId>,
    ) -> Result<()> {
        for cell in cells {
            let CellId(number) = cell;
            if self.cells[number as usize].is_filter {
                self.filters.asked(cell, position);
                if !self.event_runs.is_filter(cell) {
                    self.event_runs.make_filter(cell);
                    self.filters.compare_again(cell)?;
                    self.filters_to_compare.insert(cell);
                }
            }
        }
        Ok(())
    }

    pub(super) fn stop_comparing_unread_filters(&mut self) -> Result<()> {
        let mut unread: BTreeSet<CellId> = self
            .filters
            .costly()
            .filter(|&cell| {
                self.event_runs.is_unread(cell)
                    && !self.filters.is_read(cell)
                    && !self.front_waits_for(cell)
                    && !self.lookups.iter().any(|lookup| lookup.cell == cell)
            })
            .collect();
        if !unread.is_empty() {
            // An event whose last run missed the filter still has to run on the answer.
            for cell in self.event_runs.missed_cells() {
                unread.remove(&cell);
            }
        }
        for &cell in &unread {
            self.filters.stop_comparing(cell)?;
        }
        if !unread.is_empty() {
            self.event_runs.remove_filters(&unread);
        }
        Ok(())
    }

    /// Finds the rows the events wait for in memory. `missing` gets those only storage can tell.
    pub(super) fn find_or_request_rows(
        &mut self,
        wanted: Vec<(CellId, u64)>,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<()> {
        for (cell, position) in wanted {
            if self.event_runs.is_filter(cell) {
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
        let version = match self.event_runs.stored_version(cell) {
            Some(version) => version,
            None => version_of(row.as_ref(), &self.hashers)?,
        };
        self.rows_found.insert(cell, row);
        self.event_runs.row_arrived(cell, version);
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
            rows,
            changed,
            filters,
        } = landed;
        let Some(&CellId(filter)) = filters.first() else {
            return Ok(());
        };
        let table_number = self.cells[filter as usize].table;
        let table = self.numbered.tables[table_number as usize];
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
            let cell = self.cell_named(table_number, key, false)?;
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
            self.event_runs.filter_arrived(filter, rows.into_iter());
        }
        Ok(())
    }

    /// The row as the last stored event left it. None if only storage can tell.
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
        let NamedCell { key, .. } = &self.cells[number as usize];
        match stored.find(self.table_of(cell), key, position) {
            Found::Known(row) => Some(row),
            Found::Unknown => None,
        }
    }

    /// The row, or the rows that match the filter as the events before `position` leave them. None
    /// if only storage can tell. Then it is asked, or `missing` gets the rows to ask for.
    fn rows_asked_for(
        &mut self,
        asked: CellId,
        position: u64,
        missing: &mut Vec<(CellId, u64)>,
        mut find: impl FnMut(&Self, CellId) -> Option<FoundRow>,
    ) -> Option<Answers> {
        let mut found = Answers::default();
        let mut cells = vec![asked];
        if self.event_runs.is_filter(asked) {
            let Some(answer) = self.event_runs.answer_of(asked, position) else {
                self.filters.want(asked);
                return None;
            };
            cells.clone_from(&answer.matching);
            found.filters.push(answer);
        }
        for &cell in &cells {
            match find(self, cell) {
                Some(row) => found.rows.push((cell, row)),
                None => missing.push((cell, position)),
            }
        }
        (found.rows.len() == cells.len()).then_some(found)
    }

    /// What the run at the front waits for, as far as it is there.
    pub(super) fn answer_run_on_own_rows(
        &mut self,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<Answers> {
        let mut answers = Answers::default();
        let Some(mut run) = self.run_on_own_rows.take() else {
            return Ok(answers);
        };
        self.note_cells_asked_for(run.position, run.asked.iter().copied())?;
        self.compare_events_with_new_filters()?;
        for asked in std::mem::take(&mut run.asked) {
            if let Some(id) = self.call_of(asked) {
                // JavaScript has every output before Rust does, so it needs no answer.
                if !self.effects.has_output(id) {
                    run.asked.push(asked);
                }
                continue;
            }
            let found = self.rows_asked_for(asked, run.position, missing, |this, cell| {
                this.find_stored(cell, run.position, stored)
            });
            let Some(found) = found else {
                run.asked.push(asked);
                continue;
            };
            for (cell, row) in &found.rows {
                self.row_arrived(*cell, row.clone())?;
                self.rows_found.remove(cell);
                let version = self
                    .event_runs
                    .stored_version(*cell)
                    .context("a row that arrived has a version")?;
                run.rows.insert(*cell, version);
            }
            answers.rows.extend(found.rows);
            answers.filters.extend(found.filters);
        }
        self.run_on_own_rows = Some(run);
        Ok(answers)
    }

    /// Adds what `lookups` ask for, as far as it is there, as all events handed over so far leave
    /// it.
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
            self.note_cells_asked_for(position, std::iter::once(cell))?;
            self.compare_events_with_new_filters()?;
            let found = self.rows_asked_for(cell, position, missing, |this, cell| {
                let writer = this.event_runs.last_writer(cell, u64::MAX);
                let left = writer.map(|writer| writer - this.event_runs.front());
                let row = left.and_then(|left| this.row_left_by(left, cell));
                row.or_else(|| this.find_stored(cell, position, stored))
            });
            if let Some(found) = found {
                answered.insert(cell);
                answers.filters.extend(found.filters);
                rows.extend(found.rows);
            }
        }
        self.lookups
            .retain(|lookup| !answered.contains(&lookup.cell));
        for (cell, row) in rows {
            if self.event_runs.stored_version(cell).is_none()
                && self.event_runs.last_writer(cell, u64::MAX).is_none()
            {
                self.row_arrived(cell, row.clone())?;
            }
            self.rows_found.remove(&cell);
            if let Some(version) = self.event_runs.version_before(cell, u64::MAX) {
                self.note_version_at_hand(cell, version);
            }
            answers.rows.push((cell, row));
        }
        Ok(())
    }

    /// The row as the event left it that is so many past the front.
    pub(super) fn row_left_by(&self, past_the_front: u64, cell: CellId) -> Option<FoundRow> {
        let event = self.events.get(usize::try_from(past_the_front).ok()?)?;
        let (_, row) = event.written.iter().find(|&&(other, _)| other == cell)?;
        Some(row.row())
    }

    /// The rows to ask storage for, and those to ask for sooner because a nearer event needs them.
    pub(super) fn rows_to_read(&mut self, missing: Vec<(CellId, u64)>) -> Vec<RowsWanted> {
        let mut by_table: BTreeMap<Table, Vec<(NamedRow, u64)>> = BTreeMap::new();
        for (cell, position) in missing {
            let nearest = self.rows_asked_from_storage.entry(cell).or_insert(u64::MAX);
            if *nearest <= position {
                continue;
            }
            *nearest = position;
            let CellId(number) = cell;
            let NamedCell { key, .. } = &self.cells[number as usize];
            let row = NamedRow {
                cell,
                key: key.clone(),
                id: key.text(),
            };
            let table = self.table_of(cell);
            by_table.entry(table).or_default().push((row, position));
        }
        by_table
            .into_iter()
            .map(|(table, rows)| RowsWanted { table, rows })
            .collect()
    }
}
