//! Takes in what JavaScript hands over, and plays back the log of its runs.

use super::*;

/// From here on a number of a row or filter in the log is its place in the list of names the
/// hand-over brings. Below, it is a `CellId`.
const FIRST_NAMED: u32 = 1 << 31;

/// An entry of the log, which is a pair of numbers. The first one is the place of the entry here,
/// as `RunLog.res` has it too. The second one names what it is about: a position, a cell or a call.
#[derive(Clone, Copy, Debug, strum::FromRepr)]
#[repr(u32)]
enum LogEntry {
    /// The event at the position starts a run. The entries after it are about that run.
    Starts,
    /// The same. JavaScript ran the event in order until it found that the run may not count.
    StartsInItsTurn,
    /// The entries after it are about the run of the event at the position, which started before.
    GoesOnWith,
    Reads,
    AsksFor,
    /// JavaScript got the row from memory with `find_row`.
    Finds,
    /// The run read by the filter. An entry `Matches` follows for each row it matched.
    Filters,
    Matches,
    /// The run leaves this row as the next one in the hand-over of its entity.
    Writes,
    IsOver,
    /// It asked for something JavaScript doesn't have.
    IsAborted,
    Fails,
    ReadsTooMuch,
    /// Its handler waits for something other than `context`, such as a timer.
    AwaitsOwnWork,
    /// JavaScript let go of all rows and numbers.
    ForgetsRows,
    /// JavaScript let go of this row, because it was told that it is a wrong one.
    LetsGoOf,
    /// The events from this position to the one of `RanInOrderUntil` ran in order, on right rows.
    /// The entries between tell what they left.
    RanInOrderFrom,
    /// The entries after it are about what the event at the position left.
    LeftBy,
    RanInOrderUntil,
    /// The run, or the event of the last `LeftBy`, used the output of the call.
    ReadsOutput,
    /// The run awaits the output of the call, which isn't there.
    AsksForOutput,
    /// The run made the call, whose output isn't there, and may go on without it.
    Calls,
    /// For handlers that read `context.isPreload`: the run that finds out what the event at the
    /// position needs asks for what the entries after it name, and waits for it. Nothing else is
    /// told of that run.
    LooksUpFor,
    /// The same for the run that counts, once all runs before it are told.
    LooksUpAtItsTurn,
    /// JavaScript passed over the events before this one that never ran, because early runs of their
    /// handlers are of no use lately.
    LeavesThoseBefore,
}

/// What became of a call. Its place here is its number in `calls_over`, as `EffectsFromRust.res`
/// has it too.
#[derive(Clone, Copy, Debug, strum::FromRepr)]
#[repr(u32)]
enum EndOfCall {
    ReturnedToBeStored,
    Returned,
    Failed,
    Aborted,
    /// The output was found in storage, or it wasn't.
    IsStored,
    IsNotStored,
}

/// Events that ran in order, with the rows and outputs told of them. Each row comes once, with the
/// last event that left it.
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
            self.effects.add_awaiter(CallId(awaited), CallId(caller));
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
            self.effects.let_go_of(id);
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

    /// Takes a cell that stands for nothing any more, or else a new one.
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
            // JavaScript may still tell of calls from before a rollback.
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
            self.runs.go_on_without(*cell, front);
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
        self.given_up_run = None;
        self.on_own_rows = None;
        self.lookups.clear();
        if let Some(at_their_turn) = &mut self.at_their_turn {
            at_their_turn.clear();
        }
        self.rows_found.clear();
        self.on_their_way.clear();
        self.refused.clear();
        self.filters.clear();
        self.filters_to_compare.clear();
        self.may_start_until = self.runs.front().saturating_sub(1);
        self.is_told_every_run_counts = false;
        // JavaScript expects no answer to what it handed over before.
        self.answers = 0;
        self.numbers.clear();
    }

    /// The cells of what the hand-over names. JavaScript is told their numbers.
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
        self.compare_events_with(&new_filters)?;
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
        // The run that the next entries are about.
        let mut current: Option<RunUnderWay> = None;
        let mut stretch: Option<Stretch> = None;
        // The event of the last `LooksUpFor` or `LooksUpAtItsTurn`, and whether it was the latter.
        let mut looks_up: Option<(u64, bool)> = None;
        // The filters `current` read by, each with the rows it matched.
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
                    // An event that isn't fresh may have put back rows that later events had left.
                    // JavaScript starts no fresh event before it hears that this was taken in.
                    self.is_answer_due |= position < self.runs.fresh_from();
                    // JavaScript doesn't go on in order, or no more. It starts no fresh event before
                    // it is told what to do instead.
                    self.is_answer_due |= std::mem::take(&mut self.is_told_every_run_counts);
                    self.runs.started(position);
                    if matches!(kind, LogEntry::StartsInItsTurn) {
                        self.runs.ran_at_its_turn(position);
                    }
                    let before = self.under_way.remove(&position);
                    if matches!(kind, LogEntry::GoesOnWith) {
                        current = Some(before.unwrap_or_default());
                        continue;
                    }
                    current = Some(RunUnderWay::default());
                    self.given_up_run.take_if(|left| *left == position);
                    // JavaScript puts these at hand as the run starts.
                    for (cell, version) in self.rows_told.remove(&position).unwrap_or_default() {
                        self.is_at_hand(cell, version);
                    }
                    continue;
                }
                LogEntry::LeavesThoseBefore => {
                    let until = first_position + u64::from(of);
                    self.runs.leave_for_their_turn(until);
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
                    self.runs.row_arrived(cell, version);
                    self.is_at_hand(cell, version);
                    if let Some(run) = &mut self.on_own_rows
                        && run.position == position
                    {
                        // The row from memory is the stored one, though the versions of the two
                        // may differ by how a value is written.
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
                LogEntry::AwaitsOwnWork => {
                    let run = current.get_or_insert_default();
                    run.awaits_own_work = true;
                    self.runs.awaits_own_work(position);
                    self.is_told_every_run_counts = false;
                    continue;
                }
                LogEntry::LetsGoOf => {
                    let CellId(number) = cell();
                    self.at_hand[number as usize] = None;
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
                        self.effects.run_calls(position, id, true);
                        continue;
                    }
                    let run = current.get_or_insert_default();
                    run.calls.retain(|&other| other != id);
                    match &mut self.on_own_rows {
                        Some(run) if run.position == position && run.awaits_answers => {
                            run.asked.push(cell);
                            self.effects.run_calls(position, id, true);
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
                            self.effects.run_calls_at_its_turn(position, id);
                        } else {
                            self.effects.run_calls(position, id, true);
                        }
                        continue;
                    }
                    current.get_or_insert_default().calls.push(id);
                    // It is called now, because the run may go on for long.
                    let may_call = self.runs.may_call_effects(position);
                    self.effects.run_calls(position, id, may_call);
                    continue;
                }
                LogEntry::ForgetsRows => {
                    self.is_told_every_run_counts = false;
                    self.at_hand.fill(None);
                    self.runs.rows_are_forgotten();
                    self.forgets_done += 1;
                    // JavaScript asks again for what its runs still wait for.
                    self.lookups.clear();
                    self.free_unused_cells(named, current.as_ref(), wanted)?;
                    continue;
                }
                LogEntry::IsOver => RunEnd::Over,
                LogEntry::IsAborted => RunEnd::AskedForWhatIsMissing,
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
            if self.given_up_run == Some(position) {
                continue;
            }
            // This comes before the rows the run left are compared with the filters.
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
                self.is_told_every_run_counts = false;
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
                self.effects.run_called(position, missed, calls, may_call);
            }
        }
        if let Some(mut run) = current {
            self.keep_filtered(position, &mut filtered, &mut run.record);
            self.under_way.insert(position, run);
        }
        self.compare_events_with_new_filters()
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

    /// Pairs of a filter and a row of `written` that it matches.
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

    /// All runs of the stretch count.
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
            self.under_way.remove(&position);
            self.rows_told.remove(&position);
            let event = self.event(position)?;
            // For handlers that read `context.isPreload` it already has the calls the run made.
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

    /// JavaScript let go of all numbers, so cells that nothing here uses either are free to stand
    /// for something else. `wanted` has those whose rows are about to be found.
    fn free_unused_cells(
        &mut self,
        named: &[CellId],
        current: Option<&RunUnderWay>,
        wanted: &[(CellId, u64)],
    ) -> Result<()> {
        let mut is_used = self.runs.named_cells();
        let mut use_cell = |CellId(number): CellId| is_used[number as usize] = true;
        named.iter().copied().for_each(&mut use_cell);
        wanted.iter().for_each(|&(cell, _)| use_cell(cell));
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
        // A row has to keep its cell as long as a filter that matches it is there.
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
