//! What JavaScript hands over of its runs, as `event_runs` takes it, and what that decides,
//! as JavaScript is told: rows by their number, and where each is found.
//!
//! JavaScript has one version of each row at hand, and runs one handler at a time on them.
//! So what it hands over is a log: played back, it tells which version every read saw.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::hash::{BuildHasher, Hash, Hasher, RandomState};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use hashbrown::HashTable;
use hashbrown::hash_table::Entry;

use super::commits::{StagedPart, StagedTable};
use super::entities::value::{Key, KeyRef};
use super::entities::{Changes, Found, Held, Table};
use super::entity_rows::{BatchChange, StagedChanges, gather_changes};
use super::entity_rows::{hash_row, write_key, write_row};
use super::event_runs::{
    CellId, EventRuns, Front, RowsSeen, RunEnd, RunRecord, RunToStart, StartedRuns, Version,
};
use super::host::{HostRequest, Refusal, RunsAhead};
use super::state::StagedRows;
use crate::entity_filter::Condition;
use crate::js_number::u64_to_js;
use crate::js_value::JsTape;
use crate::storage::schema::Schema;

/// A row, or none where it is deleted or there never was one.
pub(crate) type FoundRow = Option<Held<StagedChanges>>;

/// Numbers of rows from here on are places among those the hand-over names.
const FIRST_NAMED: u32 = 1 << 31;

/// Runs JavaScript is told of and hasn't done yet: so many times what it does between two
/// hand-overs, for it to find some while the next ones are planned.
const TURNS_TOLD: usize = 3;
const LEAST_RUNS_A_TURN: usize = 8;
const MOST_RUNS_A_TURN: usize = 1_500;

/// An entry of the log. Its place here is its number there.
#[derive(Clone, Copy, Debug)]
enum LogEntry {
    /// The run of the event at the position starts. What follows is of it.
    Starts,
    /// What follows is of the run of that event, which went on by itself.
    GoesOnWith,
    Reads,
    AsksFor,
    /// JavaScript took the row from memory, by `find_row`.
    Finds,
    /// The next row of its table among those handed over is what the run leaves in this one.
    Writes,
    /// The run failed on what it wrote there, which others may have read.
    Spoils,
    IsOver,
    /// It asked for rows that aren't at hand.
    IsAborted,
    Fails,
    ReadsTooMuch,
    /// It waits for something of its own.
    GoesOnByItself,
    ForgetsRows,
}

const LOG_ENTRIES: [LogEntry; 13] = [
    LogEntry::Starts,
    LogEntry::GoesOnWith,
    LogEntry::Reads,
    LogEntry::AsksFor,
    LogEntry::Finds,
    LogEntry::Writes,
    LogEntry::Spoils,
    LogEntry::IsOver,
    LogEntry::IsAborted,
    LogEntry::Fails,
    LogEntry::ReadsTooMuch,
    LogEntry::GoesOnByItself,
    LogEntry::ForgetsRows,
];

/// What a run read that no event leaves.
const SPOILED: Version = Version(u128::MAX);

/// `host::HandedOver`, out of JavaScript's hands.
pub(crate) struct RunsHandedOver {
    pub(crate) epoch: u32,
    pub(crate) starts_over_at: Option<u64>,
    pub(crate) added_events: Vec<(u64, Vec<u32>)>,
    pub(crate) batch_end: Option<u64>,
    pub(crate) added_tables: Vec<(Table, Vec<Condition>)>,
    pub(crate) named: Vec<(u32, Key, String)>,
    pub(crate) first_position: u64,
    pub(crate) log: Vec<u32>,
    /// Of the rows JavaScript found, in order.
    pub(crate) found: VecDeque<Version>,
    /// By entity.
    pub(crate) written: BTreeMap<u32, Arc<StagedChanges>>,
}

/// What the planner hears of.
pub(crate) enum PlannerInput {
    HandedOver(Box<RunsHandedOver>),
    /// All rows of these reads are in memory.
    RowsLanded(Vec<u32>),
    RowsRefused(Vec<u32>, Refusal),
}

/// Rows of one table to bring from storage.
pub(crate) struct RowsWanted {
    pub(crate) table: Table,
    pub(crate) conditions: Vec<Condition>,
    pub(crate) rows: Vec<(Key, String)>,
    /// The nearest event that wants one, and the last.
    pub(crate) first: u64,
    pub(crate) last: u64,
    pub(crate) read: u32,
}

/// What follows from what the planner heard.
pub(crate) struct Plan {
    pub(crate) request: Option<HostRequest>,
    pub(crate) wanted: Vec<RowsWanted>,
    pub(crate) runs_ahead: RunsAhead,
    pub(crate) last_stored: u64,
    /// The event at the front waits for rows.
    pub(crate) is_front_late: bool,
    /// What the batch changed, once it is over.
    pub(crate) batch: Option<Vec<StagedRows>>,
}

/// The blocks of the batch that runs, as columns, each with its checkpoint.
#[derive(Clone, Default)]
pub(crate) struct BatchBlocks {
    pub(crate) chain_ids: Vec<u64>,
    pub(crate) block_numbers: Vec<i64>,
    pub(crate) checkpoint_ids: Vec<i64>,
    /// The chains whose rows keep history.
    pub(crate) history_chain_ids: Vec<u64>,
}

struct PlannedEvent {
    chain_id: u64,
    block_number: u32,
    /// What its last whole run left in memory.
    written: Vec<(CellId, WrittenRow)>,
}

/// Where a run's row is among those handed over with it.
#[derive(Clone)]
pub(crate) struct WrittenRow {
    changes: Arc<StagedChanges>,
    index: usize,
}

impl WrittenRow {
    pub(crate) fn row(&self) -> FoundRow {
        (!self.changes.is_delete(self.index)).then(|| Held::Staged {
            changes: self.changes.clone(),
            index: self.index,
        })
    }
}

/// What the events of a batch left, by table and key.
#[derive(Default)]
pub(crate) struct RowsStored {
    /// With the hash of each.
    rows: HashTable<(u64, Table, WrittenRow)>,
    hasher: RandomState,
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

/// What names the row of a cell.
struct NamedCell {
    table: u32,
    key: Key,
    id: String,
    /// The last time JavaScript let go of its numbers before it learned this one.
    known_since: u32,
}

#[derive(Default)]
struct RunUnderWay {
    record: RunRecord,
    written: Vec<(CellId, WrittenRow)>,
    goes_on_by_itself: bool,
}

/// The run at the front that sees no rows but its own.
struct RunOnOwnRows {
    position: u64,
    rows: BTreeMap<CellId, Version>,
    awaits_answers: bool,
    /// What it waits for.
    asked: Vec<CellId>,
}

struct StoredChange {
    cell: CellId,
    chain_id: u64,
    block_number: u32,
    row: WrittenRow,
}

pub(crate) struct RunPlanner {
    epoch: u32,
    runs: EventRuns,
    /// From the front on.
    events: VecDeque<PlannedEvent>,
    tables: Vec<(Table, Vec<Condition>)>,
    cells: Vec<NamedCell>,
    cells_by_key: Vec<HashMap<Key, CellId>>,
    free_cells: Vec<CellId>,
    /// The version of each cell JavaScript has, as far as its log is played back.
    at_hand: Vec<Option<Version>>,
    /// The rows the runs it was told of start with.
    rows_told: HashMap<u64, Vec<(CellId, Version)>>,
    under_way: BTreeMap<u64, RunUnderWay>,
    on_own_rows: Option<RunOnOwnRows>,
    /// Counts how often JavaScript was told to let go of its rows, and how often it did.
    forgets_told: u32,
    forgets_done: u32,
    cells_since_forgotten: usize,
    /// So many new ones are too much for JavaScript to keep.
    most_cells: usize,
    batch_end: u64,
    is_batch_over: bool,
    batch: Vec<StoredChange>,
    /// Rows found that a run is to start with.
    rows_found: HashMap<CellId, FoundRow>,
    reads: BTreeMap<u32, Vec<(CellId, u64)>>,
    next_read: u32,
    refused: BTreeMap<CellId, Refusal>,
    /// Told of, and neither over nor waiting for something of their own.
    runs_told: usize,
    /// The most it lately did between two hand-overs.
    runs_a_turn: usize,
    answers: u32,
    numbers: Vec<u32>,
    told_front: u64,
    hashers: RowHashers,
}

/// Tells rows apart.
pub(crate) type RowHashers = [RandomState; 2];

pub(crate) fn version_of(
    row: Option<&Held<StagedChanges>>,
    hashers: &RowHashers,
) -> Result<Version> {
    let mut parts = [0; 2];
    for (part, hasher) in parts.iter_mut().zip(hashers) {
        let mut hasher = hasher.build_hasher();
        row.is_some().hash(&mut hasher);
        if let Some(row) = row {
            hash_row(row, &mut hasher)?;
        }
        *part = hasher.finish();
    }
    Ok(Version(u128::from(parts[0]) << 64 | u128::from(parts[1])))
}

/// The rows as the last event stored left them.
pub(crate) trait StoredRows {
    /// `until` is the last event the row is wanted for.
    fn find(&mut self, table: Table, key: &Key, until: u64) -> Found<StagedChanges>;
    /// An event of the running batch left this one.
    fn store(&mut self, table: Table, key: &Key, row: &WrittenRow);
}

impl RunPlanner {
    pub(crate) fn new(front: u64, most_cells: usize, hashers: RowHashers) -> RunPlanner {
        RunPlanner {
            epoch: 0,
            runs: EventRuns::starting_at(front),
            events: VecDeque::new(),
            tables: Vec::new(),
            cells: Vec::new(),
            cells_by_key: Vec::new(),
            free_cells: Vec::new(),
            at_hand: Vec::new(),
            rows_told: HashMap::new(),
            under_way: BTreeMap::new(),
            on_own_rows: None,
            forgets_told: 0,
            forgets_done: 0,
            cells_since_forgotten: 0,
            most_cells,
            batch_end: front,
            is_batch_over: true,
            batch: Vec::new(),
            rows_found: HashMap::new(),
            reads: BTreeMap::new(),
            next_read: 0,
            refused: BTreeMap::new(),
            runs_told: 0,
            runs_a_turn: LEAST_RUNS_A_TURN,
            answers: 0,
            numbers: Vec::new(),
            told_front: front,
            hashers,
        }
    }

    /// Takes in what happened, and plans on, up to `events_ahead` events past the front.
    pub(crate) fn plan(
        &mut self,
        inputs: Vec<PlannerInput>,
        events_ahead: u64,
        schema: &Schema,
        blocks: &BatchBlocks,
        stored: &mut dyn StoredRows,
    ) -> Result<Plan> {
        let mut wanted: Vec<(CellId, u64)> = Vec::new();
        for input in inputs {
            match input {
                PlannerInput::HandedOver(handed) => self.take(*handed, &mut wanted)?,
                PlannerInput::RowsLanded(reads) => {
                    let rows = reads.iter().filter_map(|read| self.reads.remove(read));
                    wanted.extend(rows.flatten());
                }
                PlannerInput::RowsRefused(reads, refusal) => {
                    for (cell, _) in reads
                        .iter()
                        .filter_map(|read| self.reads.remove(read))
                        .flatten()
                    {
                        self.refused.insert(cell, refusal.clone());
                    }
                }
            }
        }
        let mut missing: Vec<(CellId, u64)> = Vec::new();
        let mut started: Vec<RunToStart<FoundRow>> = Vec::new();
        self.bring(wanted, &mut missing, stored)?;
        let has_failed = loop {
            if self.store_finished(stored) {
                break true;
            }
            let StartedRuns { runs, wanted } = self.start_runs(events_ahead, stored);
            started.extend(runs);
            // An event turns out done as well where it was to run again.
            let is_front_done = self.runs.is_front_done() && self.runs.front() < self.batch_end;
            if wanted.is_empty() && !is_front_done {
                break false;
            }
            self.bring(wanted, &mut missing, stored)?;
        };
        let batch = if !self.is_batch_over && self.runs.front() == self.batch_end {
            self.is_batch_over = true;
            Some(self.finish_batch(schema, blocks)?)
        } else {
            None
        };
        let answers = self.answer(&mut missing, stored)?;
        let front = self.runs.front();
        let runs_ahead = match self.runs.next_ready() {
            Some(next) if next > self.runs_until(events_ahead) => {
                if self
                    .under_way
                    .get(&front)
                    .is_some_and(|run| run.goes_on_by_itself)
                {
                    RunsAhead::WaitWithTheFront
                } else {
                    RunsAhead::AreFarEnough
                }
            }
            None if started.is_empty() => RunsAhead::AreOver,
            Some(_) | None => RunsAhead::GoOn,
        };
        let is_batch_waiting = front < self.batch_end;
        let is_front_late = is_batch_waiting && self.runs.is_waiting_for_rows(front);
        let refusal = is_batch_waiting.then(|| self.refusal_at_front()).flatten();
        Ok(Plan {
            request: self.tell(started, answers, has_failed, refusal)?,
            wanted: self.want(missing),
            runs_ahead,
            last_stored: front.saturating_sub(1),
            is_front_late,
            batch,
        })
    }

    fn refusal_at_front(&self) -> Option<Refusal> {
        let front = self.runs.front();
        let is_awaited = |cell: CellId| {
            self.on_own_rows
                .as_ref()
                .is_some_and(|run| run.asked.contains(&cell))
        };
        self.refused
            .iter()
            .find(|&(&cell, _)| is_awaited(cell) || self.runs.is_wanted_by(cell, front))
            .map(|(_, refusal)| refusal.clone())
    }

    fn event(&mut self, position: u64) -> Result<&mut PlannedEvent> {
        let place = position
            .checked_sub(self.runs.front())
            .and_then(|place| usize::try_from(place).ok())
            .context("JavaScript handed over a run of an event stored before")?;
        self.events
            .get_mut(place)
            .context("JavaScript handed over a run of an event it never told of")
    }

    // --- What JavaScript handed over. ---

    fn take(&mut self, handed: RunsHandedOver, wanted: &mut Vec<(CellId, u64)>) -> Result<()> {
        if let Some(end) = handed.starts_over_at {
            self.start_over(end);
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
                }));
        }
        if let Some(end) = handed.batch_end {
            self.batch_end = end;
            self.is_batch_over = false;
        }
        self.cells_by_key
            .extend(handed.added_tables.iter().map(|_| HashMap::new()));
        self.tables.extend(handed.added_tables);
        let named: Vec<CellId> = handed
            .named
            .into_iter()
            .map(|(table, key, id)| self.cell_named(table, key, id))
            .collect::<Result<_>>()?;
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
        )
    }

    fn start_over(&mut self, end: u64) {
        self.runs.start_over(end);
        let left = end.saturating_sub(self.runs.front());
        self.events
            .truncate(usize::try_from(left).unwrap_or(usize::MAX));
        for event in &mut self.events {
            event.written.clear();
        }
        self.forgets_told += 1;
        self.forgets_done = self.forgets_told;
        self.cells_since_forgotten = 0;
        self.at_hand.fill(None);
        self.rows_told.clear();
        self.under_way.clear();
        self.on_own_rows = None;
        self.rows_found.clear();
        self.reads.clear();
        self.refused.clear();
        self.runs_told = 0;
        // JavaScript waits for no answer from before.
        self.answers = 0;
        self.numbers.clear();
    }

    fn cell_named(&mut self, table: u32, key: Key, id: String) -> Result<CellId> {
        let cells = self
            .cells_by_key
            .get_mut(table as usize)
            .context("JavaScript named a row of a table it never told of")?;
        if let Some(&cell) = cells.get(&key) {
            let CellId(number) = cell;
            let known_since = &mut self.cells[number as usize].known_since;
            *known_since = self.forgets_done.max(*known_since);
            return Ok(cell);
        }
        let named = NamedCell {
            table,
            key: key.clone(),
            id,
            known_since: self.forgets_done,
        };
        let cell = match self.free_cells.pop() {
            Some(cell) => {
                let CellId(number) = cell;
                self.runs.reuse_cell(cell);
                self.cells[number as usize] = named;
                cell
            }
            None => {
                self.cells.push(named);
                self.at_hand.push(None);
                self.runs.add_cell()
            }
        };
        cells.insert(key, cell);
        self.cells_since_forgotten += 1;
        Ok(cell)
    }

    fn play_back(
        &mut self,
        log: &[u32],
        first_position: u64,
        named: &[CellId],
        written: &BTreeMap<u32, Arc<StagedChanges>>,
        mut found: VecDeque<Version>,
        wanted: &mut Vec<(CellId, u64)>,
    ) -> Result<()> {
        let mut rows_written: BTreeMap<u32, usize> = BTreeMap::new();
        let mut position = 0;
        // None once it is over, or goes on by itself.
        let mut current: Option<RunUnderWay> = None;
        let mut runs_done = 0;
        for &[kind, of] in log.as_chunks::<2>().0 {
            let kind = LOG_ENTRIES
                .get(kind as usize)
                .with_context(|| format!("The log of runs has an entry of kind {kind}"))?;
            let cell = || match of.checked_sub(FIRST_NAMED) {
                Some(place) => named[place as usize],
                None => CellId(of),
            };
            let end = match kind {
                LogEntry::Starts | LogEntry::GoesOnWith => {
                    if let Some(run) = current.take() {
                        self.under_way.insert(position, run);
                    }
                    position = first_position + u64::from(of);
                    current = Some(self.under_way.remove(&position).unwrap_or_default());
                    for (cell, version) in self.rows_told.remove(&position).unwrap_or_default() {
                        self.is_at_hand(cell, version);
                    }
                    continue;
                }
                LogEntry::Reads => {
                    let cell = cell();
                    let CellId(number) = cell;
                    // It found the row as the last event stored left it, which is the one before.
                    let is_awaiting = self
                        .on_own_rows
                        .as_ref()
                        .is_some_and(|run| run.position == position && run.awaits_answers);
                    let version = match &self.on_own_rows {
                        Some(run) if run.position == position => run.rows.get(&cell).copied(),
                        _ => self.at_hand[number as usize],
                    }
                    .unwrap_or(SPOILED);
                    let run = current.get_or_insert_default();
                    if !is_awaiting {
                        run.record.reads.push((CellId(number), version));
                    }
                    continue;
                }
                LogEntry::AsksFor => {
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
                    let version = found
                        .pop_front()
                        .context("JavaScript found a row nobody looked up")?;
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
                    let CellId(number) = cell;
                    let (table, _) = &self.tables[self.cells[number as usize].table as usize];
                    let index = rows_written.entry(table.entity).or_default();
                    let row = WrittenRow {
                        changes: written
                            .get(&table.entity)
                            .context("A run wrote rows that weren't handed over")?
                            .clone(),
                        index: *index,
                    };
                    *index += 1;
                    let version = version_of(row.row().as_ref(), &self.hashers)?;
                    let run = current.get_or_insert_default();
                    run.record.writes.push((cell, version));
                    run.written.push((cell, row));
                    continue;
                }
                LogEntry::Spoils => {
                    self.is_at_hand(cell(), SPOILED);
                    continue;
                }
                LogEntry::GoesOnByItself => {
                    let run = current.get_or_insert_default();
                    run.goes_on_by_itself = true;
                    self.runs_told -= 1;
                    continue;
                }
                LogEntry::ForgetsRows => {
                    self.at_hand.fill(None);
                    self.forgets_done += 1;
                    self.free_unused_cells(named, current.as_ref());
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
                goes_on_by_itself,
            } = current.take().unwrap_or_default();
            if !goes_on_by_itself {
                self.runs_told -= 1;
            }
            runs_done += 1;
            record.end = end;
            if end == RunEnd::Over {
                for &(cell, version) in &record.writes {
                    self.is_at_hand(cell, version);
                }
                self.event(position)?.written = written;
            }
            if self
                .on_own_rows
                .as_ref()
                .is_some_and(|run| run.position == position)
            {
                self.on_own_rows = None;
            }
            let cells = self.runs.finish_run(position, record);
            wanted.extend(cells.into_iter().map(|cell| (cell, position)));
        }
        if let Some(run) = current {
            self.under_way.insert(position, run);
        }
        if runs_done > 0 {
            // It did all it was told of before it had to hand over.
            let has_run_out = self.runs_told == 0;
            self.runs_a_turn = if has_run_out {
                self.runs_a_turn * 2
            } else {
                runs_done.max(self.runs_a_turn - self.runs_a_turn / 8)
            }
            .clamp(LEAST_RUNS_A_TURN, MOST_RUNS_A_TURN);
        }
        Ok(())
    }

    fn is_at_hand(&mut self, CellId(number): CellId, version: Version) {
        self.at_hand[number as usize] = Some(version);
    }

    /// JavaScript has no number from before any more, so those of rows nothing here names
    /// can be another's.
    fn free_unused_cells(&mut self, named: &[CellId], current: Option<&RunUnderWay>) {
        let mut is_used = self.runs.named_cells();
        let mut use_cell = |CellId(number): CellId| is_used[number as usize] = true;
        named.iter().copied().for_each(&mut use_cell);
        self.free_cells.iter().copied().for_each(&mut use_cell);
        self.batch.iter().for_each(|change| use_cell(change.cell));
        let reads = self.reads.values().flatten();
        reads.for_each(|&(cell, _)| use_cell(cell));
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
        for (cell, is_used) in (0..).map(CellId).zip(is_used) {
            let CellId(number) = cell;
            let NamedCell {
                table,
                key,
                known_since,
                ..
            } = &self.cells[number as usize];
            if !is_used && *known_since < self.forgets_done {
                self.cells_by_key[*table as usize].remove(key);
                self.rows_found.remove(&cell);
                self.refused.remove(&cell);
                self.free_cells.push(cell);
            }
        }
    }

    // --- What that decides. ---

    /// Stores the events of the batch whose runs count. Returns whether the next fails for good.
    fn store_finished(&mut self, stored: &mut dyn StoredRows) -> bool {
        while self.runs.front() < self.batch_end {
            match self.runs.store_front() {
                Front::Stored(_) => {}
                Front::Failed => return true,
                Front::NotYet => return false,
            }
            let PlannedEvent {
                chain_id,
                block_number,
                written,
            } = self
                .events
                .pop_front()
                .expect("an event for each that is planned");
            for (cell, row) in written {
                self.rows_found.remove(&cell);
                let CellId(number) = cell;
                let NamedCell { table, key, .. } = &self.cells[number as usize];
                stored.store(self.tables[*table as usize].0, key, &row);
                self.batch.push(StoredChange {
                    cell,
                    chain_id,
                    block_number,
                    row,
                });
            }
        }
        false
    }

    /// What the batch's write takes: of a row that keeps history or that some store keeps
    /// every change of, the last change of each block, and else the last one.
    fn finish_batch(&mut self, schema: &Schema, blocks: &BatchBlocks) -> Result<Vec<StagedRows>> {
        let checkpoint_ids: HashMap<(u64, i64), i64> = blocks
            .chain_ids
            .iter()
            .zip(&blocks.block_numbers)
            .zip(&blocks.checkpoint_ids)
            .map(|((&chain_id, &block_number), &id)| ((chain_id, block_number), id))
            .collect();
        let mut later: HashSet<(CellId, Option<(u64, u32)>)> = HashSet::new();
        let mut by_table: BTreeMap<Table, Vec<BatchChange>> = BTreeMap::new();
        for change in std::mem::take(&mut self.batch).into_iter().rev() {
            let CellId(number) = change.cell;
            let (table, _) = &self.tables[self.cells[number as usize].table as usize];
            let keeps_every_change = schema.entity(table.entity)?.clickhouse.is_some()
                || match table.chain_id {
                    Some(chain_id) => blocks.history_chain_ids.contains(&chain_id),
                    // Any chain's rollback reaches it.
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
            let WrittenRow { changes, index } = change.row;
            by_table
                .entry(*table)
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

    /// Looks the rows up that the events wait for. `missing` gets those only storage has.
    fn bring(
        &mut self,
        wanted: Vec<(CellId, u64)>,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<()> {
        for (cell, position) in wanted {
            match self.find_stored(cell, position, stored) {
                Some(row) => self.row_arrived(cell, row)?,
                None => missing.push((cell, position)),
            }
        }
        Ok(())
    }

    fn row_arrived(&mut self, cell: CellId, row: FoundRow) -> Result<()> {
        let version = match self.runs.stored_version(cell) {
            Some(version) => version,
            None => version_of(row.as_ref(), &self.hashers)?,
        };
        self.rows_found.insert(cell, row);
        self.runs.row_arrived(cell, version);
        Ok(())
    }

    /// The row as the last event stored left it. None where only storage can say.
    fn find_stored(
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

    /// The last event to run for now. Those done wait for their batch, and cost little.
    fn runs_until(&self, events_ahead: u64) -> u64 {
        match events_ahead {
            0 => self.runs.front(),
            events_ahead => self.runs.settled_until().saturating_add(events_ahead),
        }
    }

    fn start_runs(
        &mut self,
        events_ahead: u64,
        stored: &mut dyn StoredRows,
    ) -> StartedRuns<FoundRow> {
        let until = self.runs_until(events_ahead);
        let mut runs = std::mem::take(&mut self.runs);
        let front = runs.front();
        let most = (self.runs_a_turn * TURNS_TOLD).saturating_sub(self.runs_told);
        let started = runs.start_runs(most, until, |cell, writer, position| match writer {
            Some(writer) => {
                let place = usize::try_from(writer - front).ok()?;
                let mut written = self.events[place].written.iter();
                let (_, row) = written.find(|&&(other, _)| other == cell)?;
                Some(row.row())
            }
            None => self.find_stored(cell, position, stored),
        });
        self.runs = runs;
        self.runs_told += started.runs.len();
        for run in &started.runs {
            for (cell, ..) in &run.rows {
                // Memory has it, or another run's writes will be it.
                self.rows_found.remove(cell);
            }
            let rows = || run.rows.iter().map(|&(cell, version, _)| (cell, version));
            if !run.rows.is_empty() {
                self.rows_told.insert(run.position, rows().collect());
            }
            if run.sees != RowsSeen::AtHand {
                self.on_own_rows = Some(RunOnOwnRows {
                    position: run.position,
                    rows: rows().collect(),
                    awaits_answers: run.sees == RowsSeen::ItsOwnAndAnswers,
                    asked: Vec::new(),
                });
            }
        }
        started
    }

    /// What the run at the front asked for and is there.
    fn answer(
        &mut self,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<Vec<(CellId, FoundRow)>> {
        let Some(mut run) = self.on_own_rows.take() else {
            return Ok(Vec::new());
        };
        let mut answers = Vec::new();
        for cell in std::mem::take(&mut run.asked) {
            if let Some(row) = self.find_stored(cell, run.position, stored) {
                self.row_arrived(cell, row.clone())?;
                self.rows_found.remove(&cell);
                let version = self
                    .runs
                    .stored_version(cell)
                    .context("a row that arrived has a version")?;
                run.rows.insert(cell, version);
                answers.push((cell, row));
            } else {
                run.asked.push(cell);
                let is_asked = |&(other, _): &(CellId, u64)| other == cell;
                if !missing.iter().any(is_asked) && !self.reads.values().flatten().any(is_asked) {
                    missing.push((cell, run.position));
                }
            }
        }
        self.on_own_rows = Some(run);
        Ok(answers)
    }

    fn want(&mut self, missing: Vec<(CellId, u64)>) -> Vec<RowsWanted> {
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

    /// None where there is nothing to tell.
    fn tell(
        &mut self,
        started: Vec<RunToStart<FoundRow>>,
        answers: Vec<(CellId, FoundRow)>,
        has_failed: bool,
        refusal: Option<Refusal>,
    ) -> Result<Option<HostRequest>> {
        let front = self.runs.front();
        let forgets_rows = self.cells_since_forgotten > self.most_cells;
        let is_news = !started.is_empty()
            || !answers.is_empty()
            || !self.numbers.is_empty()
            || front != self.told_front
            || forgets_rows
            || has_failed
            || refusal.is_some();
        if !is_news {
            return Ok(None);
        }
        self.told_front = front;
        let positions = started.iter().map(|run| run.position);
        let first_position = positions.min().unwrap_or(front);
        let on_own_rows = started.iter().find(|run| run.sees != RowsSeen::AtHand);
        let awaits_answers = on_own_rows.is_some_and(|run| run.sees == RowsSeen::ItsOwnAndAnswers);
        let on_own_rows = on_own_rows.map(|run| u64_to_js(run.position));
        let mut positions = Vec::with_capacity(started.len());
        let mut row_ends = Vec::with_capacity(started.len());
        let mut rows = Vec::new();
        for run in started {
            positions.push(u32::try_from(run.position - first_position)?);
            rows.extend(run.rows.into_iter().map(|(cell, _, row)| (cell, row)));
            row_ends.push(u32::try_from(rows.len())?);
        }
        rows.extend(answers);
        let mut introduced_numbers = Vec::new();
        let mut introduced_tables = Vec::new();
        let mut introduced_ids = Vec::new();
        let mut tape = JsTape::new();
        tape.arr(rows.len());
        for (CellId(number), row) in &rows {
            let cell = &mut self.cells[*number as usize];
            if cell.known_since < self.forgets_told {
                cell.known_since = self.forgets_told;
                introduced_numbers.push(*number);
                introduced_tables.push(cell.table);
                introduced_ids.push(cell.key.clone());
            }
            match row {
                Some(row) => write_row(&mut tape, row)?,
                None => tape.null(),
            }
        }
        let mut ids = JsTape::new();
        ids.arr(introduced_ids.len());
        for key in &introduced_ids {
            write_key(&mut ids, key);
        }
        if forgets_rows {
            // Last: what is told here is still at hand when JavaScript lets go.
            self.forgets_told += 1;
            self.cells_since_forgotten = 0;
            self.runs.javascript_forgets_rows();
        }
        Ok(Some(HostRequest::RunHandlers {
            epoch: self.epoch,
            answers: std::mem::take(&mut self.answers),
            numbers: std::mem::take(&mut self.numbers).into(),
            introduced_numbers: introduced_numbers.into(),
            introduced_tables: introduced_tables.into(),
            introduced_ids: ids,
            positions: positions.into(),
            row_ends: row_ends.into(),
            row_numbers: rows
                .iter()
                .map(|&(CellId(number), _)| number)
                .collect::<Vec<u32>>()
                .into(),
            rows: tape,
            first_position: u64_to_js(first_position),
            on_own_rows,
            awaits_answers,
            forgets_rows,
            front: u64_to_js(front),
            has_failed,
            refusal,
        }))
    }
}
