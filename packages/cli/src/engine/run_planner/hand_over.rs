//! Takes in what JavaScript hands over: plays the log of its runs back.

use super::*;

/// Numbers of rows from here on are places among those the hand-over names.
const FIRST_NAMED: u32 = 1 << 31;

/// An entry of the log. Its place here is its number there, as `RunLog.res` spells it out.
#[derive(Clone, Copy, Debug, strum::FromRepr)]
#[repr(u32)]
enum LogEntry {
    /// The run of the event at the position starts. What follows is of it.
    Starts,
    /// The same, for the event that ends a stretch run in order.
    StartsInItsTurn,
    /// What follows is of the run of that event, which went on by itself.
    GoesOnWith,
    Reads,
    AsksFor,
    /// JavaScript took the row from memory, by `find_row`.
    Finds,
    /// What follows are the rows the filter matched.
    Filters,
    /// The run read the row, which the filter matched.
    Matches,
    /// The next row of its table among those handed over is what the run leaves in this one.
    Writes,
    IsOver,
    /// It asked for rows that aren't at hand.
    IsAborted,
    Fails,
    ReadsTooMuch,
    /// It waits for something of its own.
    GoesOnByItself,
    ForgetsRows,
    /// It was told that it has the wrong row.
    LetsGoOf,
    /// Every event from the position on ran to its end in order, on right rows. What follows
    /// is what the last of them left.
    RanInOrderFrom,
    /// The rows that follow are of the event at the position.
    LeftBy,
    RanInOrderUntil,
    // What follows names a call of an effect.
    /// The run found the output, or in order the one the last `LeftBy` names.
    ReadsOutput,
    /// The run awaits an output that isn't there.
    AsksForOutput,
    /// The run called for one that isn't there, and may go on without.
    Calls,
    /// What follows is asked for the event at the position by a run that goes on until it gets it,
    /// and that is told of no more than that: it finds out what the event needs.
    LooksUpFor,
    /// The same, by the run that counts. Those of every event before it are told.
    LooksUpAtItsTurn,
}

/// What became of a call. Its place here is its number in `calls_over`, as `EffectsFromRust.res`
/// spells it out.
#[derive(Clone, Copy, Debug, strum::FromRepr)]
#[repr(u32)]
enum EndOfCall {
    ReturnedToBeStored,
    Returned,
    Failed,
    Aborted,
    /// Storage has its output.
    IsStored,
    IsNotStored,
}

/// Events that ran in order, and the rows they left, each with the event that did last.
struct Stretch {
    from: u64,
    left_by: u64,
    rows: Vec<(u64, CellId, WrittenRow)>,
    outputs: Vec<(u64, CallId)>,
}

impl RunPlanner {
    pub(super) fn take(
        &mut self,
        handed: RunsHandedOver,
        wanted: &mut Vec<(CellId, u64)>,
        now_ms: u64,
    ) -> Result<()> {
        self.hand_overs = self.hand_overs.wrapping_add(1);
        self.front_heard = handed.first_position;
        if let Some(end) = handed.starts_over_at {
            self.start_over(end, handed.is_rolled_back);
            self.epoch = handed.epoch;
        } else if handed.epoch != self.epoch {
            bail!("JavaScript started over without a word");
        }
        for (chain_id, block_numbers) in handed.added_events {
            self.runs.add_events(block_numbers.len() as u64);
            self.events
                .extend(block_numbers.into_iter().map(|block_number| PlannedEvent {
                    chain_id,
                    block_number,
                    written: Vec::new(),
                    outputs: Vec::new(),
                }));
        }
        if let Some(end) = handed.batch_end {
            self.batch_end = end;
            self.is_batch_over = false;
            // Storage and memory have what the last one changed.
            self.batch.clear();
        }
        for settings in handed.added_effects {
            self.effects.add_effect(settings, now_ms);
        }
        for (number, effect) in (handed.first_added_call..).zip(handed.added_calls) {
            self.add_call(CallId(number), effect);
        }
        for &[caller, awaited] in handed.awaited_outputs.as_chunks::<2>().0 {
            self.effects.is_awaited_by(CallId(awaited), CallId(caller));
        }
        self.calls_are_over(&handed.calls_over, now_ms)?;
        let named = self.cells_named(handed.named)?;
        self.answers += 1;
        self.numbers
            .extend(named.iter().map(|&CellId(number)| number));
        self.play_back(
            &handed.log,
            handed.first_position,
            &named,
            &handed.written,
            handed.found,
            wanted,
        )?;
        for id in handed.outputs_let_go_of.into_iter().map(CallId) {
            self.effects.is_let_go_of(id);
            if let Some(cell) = self.cells_of_calls.remove(&id) {
                let CellId(number) = cell;
                self.cells[number as usize].call = None;
                self.free_cells.push(cell);
            }
        }
        Ok(())
    }

    fn add_call(&mut self, id: CallId, effect: u32) {
        let named = NamedCell {
            call: Some(id),
            table: 0,
            is_filter: false,
            key: Key::Text("".into()),
            known_since: None,
        };
        let cell = self.add_cell(named);
        self.runs.make_output(cell);
        self.cells_of_calls.insert(id, cell);
        self.effects.add_call(id, effect);
    }

    /// Gives the number of a cell nobody names any more, or a new one.
    fn add_cell(&mut self, named: NamedCell) -> CellId {
        let Some(cell) = self.free_cells.pop() else {
            self.cells.push(named);
            self.at_hand.push(None);
            return self.runs.add_cell();
        };
        let CellId(number) = cell;
        self.runs.reuse_cell(cell);
        self.at_hand[number as usize] = None;
        self.cells[number as usize] = named;
        cell
    }

    fn calls_are_over(&mut self, calls_over: &[u32], now_ms: u64) -> Result<()> {
        let mut left = calls_over;
        while let Some((&[number, attempt, end, uses], after)) = left.split_first_chunk::<4>() {
            let (uses, after) = after
                .split_at_checked(uses as usize)
                .context("The calls that are over end within one")?;
            left = after;
            let id = CallId(number);
            let end = EndOfCall::from_repr(end)
                .with_context(|| format!("A call of an effect ended in the way {end}"))?;
            let mut attempt_ended = |end| {
                let uses = uses.iter().map(|&number| CallId(number)).collect();
                self.effects.attempt_ended(id, attempt, end, uses, now_ms)
            };
            let is_there = match end {
                EndOfCall::ReturnedToBeStored => attempt_ended(AttemptEnd::Returned {
                    is_to_be_stored: true,
                }),
                EndOfCall::Returned => attempt_ended(AttemptEnd::Returned {
                    is_to_be_stored: false,
                }),
                EndOfCall::Failed => attempt_ended(AttemptEnd::Failed),
                EndOfCall::Aborted => attempt_ended(AttemptEnd::Aborted),
                EndOfCall::IsStored => self.effects.was_read(id, true),
                EndOfCall::IsNotStored => self.effects.was_read(id, false),
            };
            // One from before a rollback is nobody's.
            if is_there && let Some(&cell) = self.cells_of_calls.get(&id) {
                self.runs.output_arrived(cell);
            }
        }
        Ok(())
    }

    pub(super) fn tell_front_of_failures(&mut self) {
        let front = self.runs.front();
        for id in self.effects.failed_for_front() {
            let Some(cell) = self.cells_of_calls.get(id) else {
                continue;
            };
            self.runs.output_failed(*cell, front);
            if let Some(run) = &mut self.on_own_rows {
                run.asked.retain(|asked| asked != cell);
            }
        }
    }

    fn start_over(&mut self, end: u64, is_rolled_back: bool) {
        self.runs.start_over(end);
        self.effects.start_over(self.runs.front(), is_rolled_back);
        for (cell, named) in (0..).map(CellId).zip(&mut self.cells) {
            let Some(id) = named.call else {
                continue;
            };
            if is_rolled_back {
                named.call = None;
                self.free_cells.push(cell);
                continue;
            }
            self.runs.make_output(cell);
            if self.effects.has_output(id) {
                self.runs.output_arrived(cell);
            }
        }
        if is_rolled_back {
            self.cells_of_calls.clear();
        }
        let left = end.saturating_sub(self.runs.front());
        self.events
            .truncate(usize::try_from(left).unwrap_or(usize::MAX));
        for event in &mut self.events {
            event.written.clear();
            event.outputs.clear();
        }
        self.forgets_told += 1;
        self.forgets_done = self.forgets_told;
        self.cells_since_forgotten = 0;
        self.at_hand.fill(None);
        self.rows_told.clear();
        self.under_way.clear();
        self.left_run = None;
        self.on_own_rows = None;
        self.lookups.clear();
        if let Some(at_their_turn) = &mut self.at_their_turn {
            at_their_turn.clear();
        }
        self.rows_found.clear();
        self.on_their_way.clear();
        self.refused.clear();
        self.filters.clear();
        self.woken_filters.clear();
        self.may_start_until = self.runs.front().saturating_sub(1);
        self.is_settled_told = false;
        // JavaScript waits for no answer from before.
        self.answers = 0;
        self.numbers.clear();
    }

    /// JavaScript gets to know the number of each.
    fn cells_named(&mut self, named: Vec<(u32, Named)>) -> Result<Vec<CellId>> {
        let mut cells = Vec::with_capacity(named.len());
        let mut new_filters: BTreeSet<CellId> = BTreeSet::new();
        for (table, named) in named {
            cells.push(match named {
                Named::Row(key) => self.cell_named(table, key, false)?,
                Named::Filter(text, filter) => {
                    let key = Key::Text(text.into());
                    let cell = self.cell_named(table, key, true)?;
                    if !self.runs.is_filter(cell) {
                        self.runs.make_filter(cell);
                        match filter {
                            Ok(filter) => self.filters.add(cell, self.table_of(cell), filter)?,
                            Err(refusal) => {
                                self.refused.insert(cell, refusal);
                            }
                        }
                        new_filters.insert(cell);
                    }
                    cell
                }
            });
        }
        for &CellId(number) in &cells {
            let known_since = &mut self.cells[number as usize].known_since;
            *known_since = Some(self.forgets_done).max(*known_since);
        }
        self.match_events_with(&new_filters)?;
        Ok(cells)
    }

    pub(super) fn cell_named(&mut self, table: u32, key: Key, is_filter: bool) -> Result<CellId> {
        if table as usize >= self.numbered.tables.len() {
            bail!("JavaScript named a row of a table it never told of");
        }
        let hash = self.key_hasher.hash_one((table, is_filter, &key));
        let known = self.cells_by_key.find(hash, |&CellId(number)| {
            let cell = &self.cells[number as usize];
            cell.table == table && cell.is_filter == is_filter && cell.key == key
        });
        if let Some(&cell) = known {
            return Ok(cell);
        }
        let named = NamedCell {
            call: None,
            table,
            is_filter,
            key,
            known_since: None,
        };
        let cell = self.add_cell(named);
        let RunPlanner {
            cells_by_key,
            key_hasher,
            cells,
            ..
        } = self;
        cells_by_key.insert_unique(hash, cell, |&CellId(number)| {
            let NamedCell {
                table,
                is_filter,
                key,
                ..
            } = &cells[number as usize];
            key_hasher.hash_one((*table, *is_filter, key))
        });
        self.cells_since_forgotten += 1;
        Ok(cell)
    }

    fn play_back(
        &mut self,
        log: &[u32],
        first_position: u64,
        named: &[CellId],
        written: &BTreeMap<u32, Arc<StagedChanges>>,
        mut found: VecDeque<FoundRow>,
        wanted: &mut Vec<(CellId, u64)>,
    ) -> Result<()> {
        let mut rows_written: BTreeMap<u32, usize> = BTreeMap::new();
        let mut position = 0;
        // None once it is over, or goes on by itself.
        let mut current: Option<RunUnderWay> = None;
        let mut stretch: Option<Stretch> = None;
        // The event that is looked up for, and whether it is at its turn.
        let mut looks_up: Option<(u64, bool)> = None;
        // By what the run that goes on filtered since the log told of it last.
        let mut filtered: Vec<(CellId, Vec<CellId>)> = Vec::new();
        for &[kind, of] in log.as_chunks::<2>().0 {
            let kind = LogEntry::from_repr(kind)
                .with_context(|| format!("The log of runs has an entry of kind {kind}"))?;
            let cell = || match of.checked_sub(FIRST_NAMED) {
                Some(place) => named[place as usize],
                None => CellId(of),
            };
            let end = match kind {
                LogEntry::Starts | LogEntry::StartsInItsTurn | LogEntry::GoesOnWith => {
                    if let Some(mut run) = current.take() {
                        self.keep_filtered(position, &mut filtered, &mut run.record);
                        self.under_way.insert(position, run);
                    }
                    position = first_position + u64::from(of);
                    looks_up = None;
                    // A run that puts back a row comes after one of these in the log, whether it
                    // runs again or goes on after a wait. JavaScript starts no new event until
                    // it hears that this was taken in.
                    self.is_answer_due |= position < self.runs.fresh_from();
                    self.runs.started(position);
                    if matches!(kind, LogEntry::StartsInItsTurn) {
                        self.runs.runs_in_its_turn(position);
                    }
                    let before = self.under_way.remove(&position);
                    if matches!(kind, LogEntry::GoesOnWith) {
                        current = Some(before.unwrap_or_default());
                        continue;
                    }
                    current = Some(RunUnderWay::default());
                    self.left_run.take_if(|left| *left == position);
                    // JavaScript puts them at hand for this run. One it left may tell more before.
                    for (cell, version) in self.rows_told.remove(&position).unwrap_or_default() {
                        self.is_at_hand(cell, version);
                    }
                    continue;
                }
                LogEntry::Filters => {
                    filtered.push((cell(), Vec::new()));
                    continue;
                }
                LogEntry::Reads | LogEntry::Matches => {
                    let cell = cell();
                    let CellId(number) = cell;
                    if matches!(kind, LogEntry::Matches)
                        && let Some((_, matching)) = filtered.last_mut()
                    {
                        matching.push(cell);
                    }
                    // It found the row as the last event stored left it, which is the one before.
                    let is_awaiting = self.is_awaiting(position);
                    let version = match &self.on_own_rows {
                        Some(run) if run.position == position => run.rows.get(&cell).copied(),
                        _ => self.at_hand[number as usize],
                    }
                    .unwrap_or(UNKNOWN);
                    let run = current.get_or_insert_default();
                    if !is_awaiting {
                        run.record.reads.push((CellId(number), version));
                    }
                    continue;
                }
                LogEntry::LooksUpFor | LogEntry::LooksUpAtItsTurn => {
                    let is_at_turn = matches!(kind, LogEntry::LooksUpAtItsTurn);
                    let position = first_position + u64::from(of);
                    looks_up = Some((position, is_at_turn));
                    self.is_answer_due = true;
                    let at_their_turn = self.at_their_turn.get_or_insert_default();
                    if is_at_turn {
                        at_their_turn.insert(position);
                    }
                    continue;
                }
                LogEntry::AsksFor => {
                    if let Some((position, is_at_turn)) = looks_up {
                        self.lookups.push(Lookup {
                            cell: cell(),
                            position,
                            is_ahead: !is_at_turn,
                        });
                        continue;
                    }
                    match &mut self.on_own_rows {
                        Some(run) if run.position == position && run.awaits_answers => {
                            run.asked.push(cell());
                        }
                        _ => {
                            let run = current.get_or_insert_default();
                            run.record.misses.push(cell());
                        }
                    }
                    continue;
                }
                LogEntry::Finds => {
                    let cell = cell();
                    let row = found
                        .pop_front()
                        .context("JavaScript found a row nobody looked up")?;
                    let version = version_of(row.as_ref(), &self.hashers)?;
                    // Unless an event stored since left another.
                    self.runs.row_arrived(cell, version);
                    self.is_at_hand(cell, version);
                    if let Some(run) = &mut self.on_own_rows
                        && run.position == position
                    {
                        // No event was stored since, though storage may spell the row otherwise.
                        let version = self.runs.stored_version(cell).unwrap_or(version);
                        run.rows.insert(cell, version);
                    }
                    continue;
                }
                LogEntry::Writes => {
                    let cell = cell();
                    let table = self.table_of(cell);
                    let index = rows_written.entry(table.entity).or_default();
                    let row = WrittenRow {
                        changes: written
                            .get(&table.entity)
                            .context("A run wrote rows that weren't handed over")?
                            .clone(),
                        index: *index,
                    };
                    *index += 1;
                    if let Some(stretch) = &mut stretch {
                        stretch.rows.push((stretch.left_by, cell, row));
                        continue;
                    }
                    let version = version_of(row.row().as_ref(), &self.hashers)?;
                    let run = current.get_or_insert_default();
                    run.record.writes.push((cell, version));
                    run.written.push((cell, row));
                    continue;
                }
                LogEntry::GoesOnByItself => {
                    let run = current.get_or_insert_default();
                    run.goes_on_by_itself = true;
                    self.runs.waits_by_itself(position);
                    self.is_settled_told = false;
                    continue;
                }
                LogEntry::LetsGoOf => {
                    let CellId(number) = cell();
                    self.at_hand[number as usize] = None;
                    self.is_settled_told = false;
                    continue;
                }
                LogEntry::RanInOrderFrom => {
                    let from = first_position + u64::from(of);
                    stretch = Some(Stretch {
                        from,
                        left_by: from,
                        rows: Vec::new(),
                        outputs: Vec::new(),
                    });
                    continue;
                }
                LogEntry::LeftBy => {
                    if let Some(stretch) = &mut stretch {
                        stretch.left_by = first_position + u64::from(of);
                    }
                    continue;
                }
                LogEntry::RanInOrderUntil => {
                    let stretch = stretch.take().context("A stretch ends that never began")?;
                    self.finish_stretch(stretch, first_position + u64::from(of))?;
                    continue;
                }
                LogEntry::ReadsOutput => {
                    let (id, cell) = self.cell_of(of)?;
                    if let Some(stretch) = &mut stretch {
                        stretch.outputs.push((stretch.left_by, id));
                        continue;
                    }
                    self.effects.asked(id, position);
                    let is_awaiting = self.is_awaiting(position);
                    let run = current.get_or_insert_default();
                    if !is_awaiting {
                        run.record.reads.push((cell, OUTPUT));
                    }
                    run.outputs.push(id);
                    continue;
                }
                LogEntry::AsksForOutput => {
                    let (id, cell) = self.cell_of(of)?;
                    if let Some((position, _)) = looks_up {
                        self.effects.wants_too(position, id, true);
                        continue;
                    }
                    let run = current.get_or_insert_default();
                    run.calls.retain(|&other| other != id);
                    match &mut self.on_own_rows {
                        Some(run) if run.position == position && run.awaits_answers => {
                            run.asked.push(cell);
                            self.effects.wants_too(position, id, true);
                        }
                        _ => run.record.misses.push(cell),
                    }
                    continue;
                }
                LogEntry::Calls => {
                    let (id, _) = self.cell_of(of)?;
                    if let Some((position, is_at_turn)) = looks_up {
                        if is_at_turn {
                            self.event(position)?.outputs.push(id);
                            self.effects.wants_at_its_turn(position, id);
                        } else {
                            self.effects.wants_too(position, id, true);
                        }
                        continue;
                    }
                    current.get_or_insert_default().calls.push(id);
                    // One that goes on by itself may do so for long.
                    let may_call = self.runs.may_call_effects(position);
                    self.effects.wants_too(position, id, may_call);
                    continue;
                }
                LogEntry::ForgetsRows => {
                    self.is_settled_told = false;
                    self.at_hand.fill(None);
                    self.runs.rows_are_forgotten();
                    self.forgets_done += 1;
                    // JavaScript asks for them again.
                    self.lookups.clear();
                    self.free_unused_cells(named, current.as_ref())?;
                    continue;
                }
                LogEntry::IsOver => RunEnd::Over,
                LogEntry::IsAborted => RunEnd::AskedForMissingRows,
                LogEntry::Fails => RunEnd::Failed,
                LogEntry::ReadsTooMuch => RunEnd::ReadTooMuch,
            };
            let RunUnderWay {
                mut record,
                written,
                outputs,
                calls,
                ..
            } = current.take().unwrap_or_default();
            self.keep_filtered(position, &mut filtered, &mut record);
            record.end = end;
            for &(cell, version) in &record.writes {
                self.is_at_hand(cell, version);
            }
            if self.left_run == Some(position) {
                continue;
            }
            // Before the event leaves its rows, which are compared with a filter that wakes.
            if !self.filters.is_empty() {
                let reads = record.reads.iter().map(|&(cell, _)| cell);
                self.asked_for(position, reads.chain(record.misses.iter().copied()))?;
            }
            if end == RunEnd::Over {
                record.matched = self.matches_of(&written)?;
                let event = self.event(position)?;
                event.written = written;
                event.outputs = outputs;
                event.outputs.extend(&calls);
            } else {
                self.is_settled_told = false;
            }
            if self
                .on_own_rows
                .as_ref()
                .is_some_and(|run| run.position == position)
            {
                self.on_own_rows = None;
            }
            let missed = if self.effects.is_empty() {
                Vec::new()
            } else {
                let misses = record.misses.iter();
                misses.filter_map(|&cell| self.call_of(cell)).collect()
            };
            let cells = self.runs.finish_run(position, record);
            wanted.extend(cells.into_iter().map(|cell| (cell, position)));
            if !self.effects.is_empty() {
                let may_call = self.runs.may_call_effects(position);
                self.effects.wants(position, missed, calls, may_call);
            }
        }
        if let Some(mut run) = current {
            self.keep_filtered(position, &mut filtered, &mut run.record);
            self.under_way.insert(position, run);
        }
        self.match_events_with_woken()
    }

    /// Whether the run of the event gets answers to what it asks for.
    fn is_awaiting(&self, position: u64) -> bool {
        self.on_own_rows
            .as_ref()
            .is_some_and(|run| run.position == position && run.awaits_answers)
    }

    fn keep_filtered(
        &self,
        position: u64,
        filtered: &mut Vec<(CellId, Vec<CellId>)>,
        record: &mut RunRecord,
    ) {
        let is_awaiting = self.is_awaiting(position);
        for (filter, matching) in filtered.drain(..) {
            if !is_awaiting {
                let version = version_of_members(matching.into_iter());
                record.reads.push((filter, version));
            }
        }
    }

    /// Which filters each row matches.
    fn matches_of(&self, written: &[(CellId, WrittenRow)]) -> Result<Vec<(CellId, CellId)>> {
        let mut matched = Vec::new();
        if !self.filters.is_empty() {
            for (cell, row) in written {
                let filters = self.filters.matching(self.table_of(*cell), &row.row())?;
                matched.extend(filters.into_iter().map(|filter| (filter, *cell)));
            }
        }
        Ok(matched)
    }

    /// Every event of it counts as it is.
    fn finish_stretch(&mut self, stretch: Stretch, until: u64) -> Result<()> {
        let Stretch {
            from,
            rows,
            outputs,
            ..
        } = stretch;
        for position in from..=until {
            let holds_calls = self.at_their_turn.is_some();
            let event = self.event(position)?;
            event.written.clear();
            // Else it holds what the run called and went on without.
            if !holds_calls {
                event.outputs.clear();
            }
        }
        for (position, id) in outputs {
            self.effects.asked(id, position);
            self.event(position)?.outputs.push(id);
        }
        let mut writes = Vec::with_capacity(rows.len());
        let mut matched = Vec::new();
        for (position, cell, row) in rows {
            let version = version_of(row.row().as_ref(), &self.hashers)?;
            self.is_at_hand(cell, version);
            writes.push((position, cell, version));
            if !self.filters.is_empty() {
                let filters = self.filters.matching(self.table_of(cell), &row.row())?;
                matched.extend(filters.into_iter().map(|filter| (position, (filter, cell))));
            }
            self.event(position)?.written.push((cell, row));
        }
        self.runs.finish_in_order(from, until, &writes, &matched);
        Ok(())
    }

    /// JavaScript has no number from before any more, so those of rows nothing here names
    /// can be another's.
    fn free_unused_cells(&mut self, named: &[CellId], current: Option<&RunUnderWay>) -> Result<()> {
        let mut is_used = self.runs.named_cells();
        let mut use_cell = |CellId(number): CellId| is_used[number as usize] = true;
        named.iter().copied().for_each(&mut use_cell);
        self.free_cells.iter().copied().for_each(&mut use_cell);
        self.batch.iter().for_each(|change| use_cell(change.cell));
        self.on_their_way.keys().copied().for_each(&mut use_cell);
        for run in self.under_way.values().chain(current) {
            let RunRecord {
                reads,
                writes,
                misses,
                ..
            } = &run.record;
            let cells = reads.iter().chain(writes).map(|&(cell, _)| cell);
            cells.chain(misses.iter().copied()).for_each(&mut use_cell);
        }
        if let Some(run) = &self.on_own_rows {
            let cells = run.rows.keys().chain(&run.asked);
            cells.copied().for_each(&mut use_cell);
        }
        self.lookups.iter().for_each(|lookup| use_cell(lookup.cell));
        self.filters.under_way().for_each(&mut use_cell);
        self.filters.changed_rows().for_each(&mut use_cell);
        // Rows are kept as long as a filter that matches them.
        let mut unused: BTreeSet<CellId> = BTreeSet::new();
        for (cell, named) in (0..).map(CellId).zip(&self.cells) {
            let CellId(number) = cell;
            let is_used = is_used[number as usize] || named.known_since >= Some(self.forgets_done);
            if named.call.is_some() {
                continue;
            }
            if named.is_filter && !is_used {
                self.filters.remove(cell)?;
                unused.insert(cell);
            }
        }
        self.runs.remove_filters(&unused);
        for CellId(number) in self.runs.matching_cells() {
            is_used[number as usize] = true;
        }
        for (cell, is_used) in (0..).map(CellId).zip(is_used) {
            let CellId(number) = cell;
            let NamedCell {
                call,
                table,
                is_filter,
                key,
                known_since,
                ..
            } = &self.cells[number as usize];
            if !is_used && call.is_none() && *known_since < Some(self.forgets_done) {
                let hash = self.key_hasher.hash_one((*table, *is_filter, key));
                if let Ok(known) = self.cells_by_key.find_entry(hash, |&other| other == cell) {
                    known.remove();
                }
                self.rows_found.remove(&cell);
                self.refused.remove(&cell);
                self.free_cells.push(cell);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fmt::Debug;

    use pretty_assertions::assert_eq;

    use super::{EndOfCall, LogEntry};

    /// The variants of a ReScript type, each with the number it is told as.
    fn variants_of(source: &str, name: &str) -> Vec<(u32, String)> {
        let (_, after) = source.split_once(&format!("type {name} =\n")).unwrap();
        let lines = after
            .lines()
            .map_while(|line| line.strip_prefix("  | @as("));
        lines
            .map(|variant| {
                let (number, name) = variant.split_once(") ").unwrap();
                (number.parse().unwrap(), name.to_owned())
            })
            .collect()
    }

    fn numbered<T: Debug>(from_repr: impl Fn(u32) -> Option<T>) -> Vec<(u32, String)> {
        let entries = (0..).map_while(|number| Some((number, format!("{:?}", from_repr(number)?))));
        entries.collect()
    }

    #[test]
    fn javascript_numbers_what_it_hands_over_the_same_way() {
        let processing = concat!(env!("CARGO_MANIFEST_DIR"), "/../envio/src/processing");
        let read = |file| std::fs::read_to_string(format!("{processing}/{file}")).unwrap();
        assert_eq!(
            [
                variants_of(&read("RunLog.res"), "logEntry"),
                variants_of(&read("EffectsFromRust.res"), "endOfCall"),
            ],
            [
                numbered(LogEntry::from_repr),
                numbered(EndOfCall::from_repr)
            ]
        );
    }
}
