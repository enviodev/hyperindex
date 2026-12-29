//! What JavaScript hands over of its runs, as `event_runs` takes it, and what that decides,
//! as JavaScript is told: rows by their number, and where each is found.
//!
//! JavaScript has one version of each row at hand, and runs one handler at a time on them.
//! So what it hands over is a log: played back, it tells which version every read saw. Of
//! events it ran in order, on rows it was told are right, the log has only what they left.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::hash::{BuildHasher, DefaultHasher, Hash, Hasher, RandomState};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use hashbrown::hash_table::Entry;
use hashbrown::{DefaultHashBuilder, HashMap, HashTable};

use super::commits::{StagedPart, StagedTable};
use super::entities::filter::Shape;
use super::entities::value::{Key, KeyRef, Row};
use super::entities::{Changes, Found, Held, Table};
use super::entity_rows::{BatchChange, StagedChanges, gather_changes};
use super::entity_rows::{hash_row, write_key, write_row};
use super::event_runs::{
    CellId, EventRuns, FilterAnswer, Front, OUTPUT, RowsSeen, RunEnd, RunRecord, RunToStart,
    StartedRuns, Version, version_of_members,
};
use super::host::{self, FiltersToRuns, HostRequest, Refusal, RefusedLookup, RunsAhead, Settled};
use super::row_loader::NamedRow;
use super::run_effects::{
    AttemptEnd, CallId, EffectSettings, EffectsToDo, FailedForCaller, RetriedCall, RunEffects,
    WaitingForLimit,
};
use super::run_filters::{FiltersLanded, FiltersWanted, NamedFilter, RunFilters};
use super::state::StagedRows;
use crate::entity_filter::Condition;
use crate::js_number::u64_to_js;
use crate::js_value::JsTape;
use crate::storage::schema::Schema;

mod batch;
mod hand_over;
mod rows;
mod tell;

use batch::StoredChange;
pub(crate) use batch::{RowsStored, WrittenRow};
use rows::Lookup;

/// A row, or none where it is deleted or there never was one.
pub(crate) type FoundRow = Option<Held<StagedChanges>>;

/// One for each event that may run ahead.
const MOST_CALLS_AT_ONCE: usize = 50_000;

/// What a run read that JavaScript wasn't known to have: right for none.
const UNKNOWN: Version = Version([u64::MAX; 2]);

/// What JavaScript names in a table.
pub(crate) enum Named {
    Row(Key, String),
    /// With a text no other filter has.
    Filter(String, Result<NamedFilter, Refusal>),
}

/// `host::HandedOver`, out of JavaScript's hands.
pub(crate) struct RunsHandedOver {
    pub(crate) epoch: u32,
    pub(crate) starts_over_at: Option<u64>,
    pub(crate) is_rolled_back: bool,
    pub(crate) added_events: Vec<(u64, Vec<u32>)>,
    pub(crate) batch_end: Option<u64>,
    pub(crate) added_tables: Vec<(Table, Vec<Condition>)>,
    pub(crate) named: Vec<(u32, Named)>,
    pub(crate) first_position: u64,
    pub(crate) log: Vec<u32>,
    /// Of the rows JavaScript found, in order.
    pub(crate) found: VecDeque<FoundRow>,
    /// By entity.
    pub(crate) written: BTreeMap<u32, Arc<StagedChanges>>,
    /// Numbered on from those before.
    pub(crate) added_effects: Vec<EffectSettings>,
    /// The number of the first call that is new, and of which effect each is from there on.
    pub(crate) first_added_call: u32,
    pub(crate) added_calls: Vec<u32>,
    /// See `host::HandedOver`.
    pub(crate) awaited_outputs: Vec<u32>,
    pub(crate) calls_over: Vec<u32>,
    pub(crate) outputs_let_go_of: Vec<u32>,
}

/// What the planner hears of.
pub(crate) enum PlannerInput {
    HandedOver(Box<RunsHandedOver>),
    /// These rows storage was asked for are in memory.
    RowsLanded(Vec<CellId>),
    /// The row of the cell and key. Since it was asked for the cell may be another one's.
    RowRefused(CellId, Key, Refusal),
    /// What storage has for a read of `Plan::filters_wanted`.
    FiltersLanded(u32, Vec<(Key, Row)>),
    FiltersRefused(u32, Refusal),
    /// It is as late as `Plan::wake_at_ms` said, or runs may go further ahead.
    PlanOn,
}

/// Rows of one table to bring from storage.
pub(crate) struct RowsWanted {
    pub(crate) table: Table,
    pub(crate) conditions: Vec<Condition>,
    /// Each with the event that wants it. It may be on its way for one further away.
    pub(crate) rows: Vec<(NamedRow, u64)>,
}

/// What follows from what the planner heard.
pub(crate) struct Plan {
    pub(crate) request: Option<HostRequest>,
    pub(crate) wanted: Vec<RowsWanted>,
    pub(crate) filters_wanted: Vec<FiltersWanted>,
    pub(crate) runs_ahead: RunsAhead,
    /// How often JavaScript told what runs did.
    pub(crate) hand_overs: u32,
    pub(crate) last_stored: u64,
    /// The event at the front waits for rows.
    pub(crate) is_front_late: bool,
    /// What the batch changed, once it is over.
    pub(crate) batch: Option<Vec<StagedRows>>,
    /// Then there is more to do for effects.
    pub(crate) wake_at_ms: Option<u64>,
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
    /// The outputs that run used, or called for without waiting.
    outputs: Vec<CallId>,
}

/// What names the row or the filter of a cell, or the call whose output it stands for.
struct NamedCell {
    call: Option<CallId>,
    table: u32,
    is_filter: bool,
    key: Key,
    id: String,
    /// The last time JavaScript let go of its numbers before it learned this one, if it did.
    known_since: Option<u32>,
}

#[derive(Default)]
struct RunUnderWay {
    record: RunRecord,
    written: Vec<(CellId, WrittenRow)>,
    outputs: Vec<CallId>,
    calls: Vec<CallId>,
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

/// What runs are told while they go on: what they filtered by, and rows.
#[derive(Default)]
struct Answers {
    filters: Vec<FilterAnswer>,
    rows: Vec<(CellId, FoundRow)>,
    refused: Vec<RefusedLookup>,
}

pub(crate) struct RunPlanner {
    epoch: u32,
    runs: EventRuns,
    /// From the front on.
    events: VecDeque<PlannedEvent>,
    tables: Vec<(Table, Vec<Condition>)>,
    cells: Vec<NamedCell>,
    cells_by_key: HashTable<CellId>,
    key_hasher: DefaultHashBuilder,
    free_cells: Vec<CellId>,
    /// The version of each cell JavaScript has, as far as its log is played back.
    at_hand: Vec<Option<Version>>,
    /// The rows the runs it was told of start with.
    rows_told: HashMap<u64, Vec<(CellId, Version)>>,
    under_way: BTreeMap<u64, RunUnderWay>,
    /// The run of this event went on by itself on wrong rows. It is left behind, and nothing it did
    /// counts, until JavaScript starts another in its place.
    left_run: Option<u64>,
    on_own_rows: Option<RunOnOwnRows>,
    lookups: Vec<Lookup>,
    /// JavaScript waits to hear that a lookup was taken in.
    is_answer_due: bool,
    /// The events whose run that counts looked something up, where runs do.
    at_their_turn: Option<BTreeSet<u64>>,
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
    /// The rows storage is asked for, each with the nearest event that wants it.
    on_their_way: HashMap<CellId, u64>,
    refused: BTreeMap<CellId, Refusal>,
    filters: RunFilters,
    /// Not compared yet with what events left. Storage is yet to tell what they match, and
    /// nothing goes by them before.
    woken_filters: BTreeSet<CellId>,
    effects: RunEffects,
    cells_of_calls: HashMap<CallId, CellId>,
    /// JavaScript starts the events that never ran by itself, up to this one.
    may_start_until: u64,
    /// Counts what JavaScript handed over.
    hand_overs: u32,
    /// The front as JavaScript had heard before it did what it last handed over.
    front_heard: u64,
    /// JavaScript was told since it last did anything else that it may go on in order.
    is_settled_told: bool,
    answers: u32,
    numbers: Vec<u32>,
    told_front: u64,
    told_waiting: bool,
    hashers: RowHashers,
}

/// Tells rows apart.
pub(crate) type RowHashers = [RandomState; 2];

pub(crate) fn version_of(
    row: Option<&Held<StagedChanges>>,
    hashers: &RowHashers,
) -> Result<Version> {
    let mut both = BothHashers(hashers.each_ref().map(BuildHasher::build_hasher));
    row.is_some().hash(&mut both);
    if let Some(row) = row {
        hash_row(row, &mut both)?;
    }
    let BothHashers(hashers) = both;
    Ok(Version(hashers.map(|hasher| hasher.finish())))
}

/// Hears a row once: reading its fields takes longer than hashing them.
struct BothHashers([DefaultHasher; 2]);

impl Hasher for BothHashers {
    fn write(&mut self, bytes: &[u8]) {
        let BothHashers(hashers) = self;
        for hasher in hashers {
            hasher.write(bytes);
        }
    }

    fn finish(&self) -> u64 {
        let BothHashers([first, _]) = self;
        first.finish()
    }
}

/// The rows as the last event stored left them.
pub(crate) trait StoredRows {
    /// `until` is the last event the row is wanted for.
    fn find(&mut self, table: Table, key: &Key, until: u64) -> Found<StagedChanges>;
    /// Events of the running batch left these, in order.
    fn store(&mut self, rows: &mut dyn Iterator<Item = (Table, &Key, &WrittenRow)>);
}

impl RunPlanner {
    pub(crate) fn new(
        front: u64,
        most_cells: usize,
        hashers: RowHashers,
        shapes: impl Iterator<Item = (u32, Arc<Shape>)>,
    ) -> RunPlanner {
        RunPlanner {
            epoch: 0,
            runs: EventRuns::starting_at(front),
            events: VecDeque::new(),
            tables: Vec::new(),
            cells: Vec::new(),
            cells_by_key: HashTable::new(),
            key_hasher: DefaultHashBuilder::default(),
            free_cells: Vec::new(),
            at_hand: Vec::new(),
            rows_told: HashMap::new(),
            under_way: BTreeMap::new(),
            left_run: None,
            on_own_rows: None,
            lookups: Vec::new(),
            is_answer_due: false,
            at_their_turn: None,
            forgets_told: 0,
            forgets_done: 0,
            cells_since_forgotten: 0,
            most_cells,
            batch_end: front,
            is_batch_over: true,
            batch: Vec::new(),
            rows_found: HashMap::new(),
            on_their_way: HashMap::new(),
            refused: BTreeMap::new(),
            filters: RunFilters::new(shapes),
            woken_filters: BTreeSet::new(),
            effects: RunEffects::new(MOST_CALLS_AT_ONCE, most_cells),
            cells_of_calls: HashMap::new(),
            may_start_until: front.saturating_sub(1),
            hand_overs: 0,
            front_heard: front,
            is_settled_told: false,
            answers: 0,
            numbers: Vec::new(),
            told_front: front,
            told_waiting: false,
            hashers,
        }
    }

    /// Takes in what happened, and plans on, up to `events_ahead` events past the front.
    pub(crate) fn plan(
        &mut self,
        inputs: Vec<PlannerInput>,
        now_ms: u64,
        events_ahead: u64,
        schema: &Schema,
        blocks: &BatchBlocks,
        stored: &mut dyn StoredRows,
    ) -> Result<Plan> {
        let mut wanted: Vec<(CellId, u64)> = Vec::new();
        for input in inputs {
            match input {
                PlannerInput::HandedOver(handed) => self.take(*handed, &mut wanted, now_ms)?,
                PlannerInput::PlanOn => {}
                PlannerInput::RowsLanded(cells) => {
                    let on_their_way = &mut self.on_their_way;
                    let rows = cells.into_iter().filter_map(|cell| {
                        let position = on_their_way.remove(&cell)?;
                        Some((cell, position))
                    });
                    wanted.extend(rows);
                }
                PlannerInput::RowRefused(cell, key, refusal) => {
                    let CellId(number) = cell;
                    if self.cells[number as usize].key == key
                        && self.on_their_way.remove(&cell).is_some()
                    {
                        self.refused.insert(cell, refusal);
                    }
                }
                PlannerInput::FiltersLanded(read, rows) => {
                    if let Some(landed) = self.filters.landed(read, rows) {
                        self.filters_landed(landed)?;
                    }
                }
                PlannerInput::FiltersRefused(read, refusal) => {
                    if let Some(cell) = self.filters.refused(read) {
                        self.refused.insert(cell, refusal);
                    }
                }
            }
        }
        self.effects.time_passed(now_ms);
        self.tell_front_of_failures();
        let mut missing: Vec<(CellId, u64)> = Vec::new();
        let mut started: Vec<RunToStart<FoundRow>> = Vec::new();
        self.bring(wanted, &mut missing, stored)?;
        let has_failed = loop {
            if self.store_finished(stored) {
                break true;
            }
            for &cell in self.refused.keys() {
                self.runs.is_refused(cell);
            }
            if let Some(wanted) = self.leave_wrong_run_at_front()? {
                self.bring(wanted, &mut missing, stored)?;
                continue;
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
        let may_start_until = self.runs_until(events_ahead).max(self.may_start_until);
        let reaches_further = may_start_until > self.may_start_until;
        self.may_start_until = may_start_until;
        let settled = self.settled();
        self.rest_filters()?;
        let batch = if !self.is_batch_over && self.runs.front() == self.batch_end {
            self.is_batch_over = true;
            self.effects.let_go_of_unused(self.runs.front());
            Some(self.finish_batch(schema, blocks)?)
        } else {
            None
        };
        let mut answers = self.answer(&mut missing, stored)?;
        self.answer_lookups(&mut answers, &mut missing, stored)?;
        let front = self.runs.front();
        self.effects
            .let_call(|position| self.runs.may_call_effects(position));
        let is_batch_waiting = front < self.batch_end;
        // Until the run that counts is there, what the front calls may fail.
        let is_at_turn = is_batch_waiting
            && self.at_their_turn.as_mut().is_none_or(|at_their_turn| {
                *at_their_turn = at_their_turn.split_off(&front);
                at_their_turn.contains(&front)
            });
        let (effects, wake_at_ms) = self.effects.plan(now_ms, front, is_at_turn);
        let runs_ahead = match self.runs.next_ready(self.may_start_until) {
            Some(next) if next > self.runs_until(events_ahead) => {
                let goes_on = |run: &RunUnderWay| run.goes_on_by_itself;
                if self.under_way.get(&front).is_some_and(goes_on)
                    || self.runs.is_waiting_for_outputs(front)
                    || self.effects.is_waited_for_by(front)
                {
                    RunsAhead::WaitWithTheFront
                } else {
                    RunsAhead::AreFarEnough
                }
            }
            None if started.is_empty() => RunsAhead::AreOver,
            Some(_) | None => RunsAhead::GoOn,
        };
        let is_late = |lookup: &Lookup| lookup.is_ahead && lookup.position == front;
        let is_front_late =
            is_batch_waiting && (self.runs.is_front_late() || self.lookups.iter().any(is_late));
        let refusal = is_batch_waiting.then(|| self.refusal_at_front()).flatten();
        Ok(Plan {
            request: self.tell(
                started,
                answers,
                effects,
                settled,
                reaches_further,
                has_failed,
                refusal,
            )?,
            wanted: self.want(missing),
            filters_wanted: self.start_filter_reads(),
            runs_ahead,
            hand_overs: self.hand_overs,
            last_stored: front.saturating_sub(1),
            is_front_late,
            batch,
            wake_at_ms,
        })
    }

    /// Whatever the run at the front waits for, it won't count once it read what an event before it
    /// changed since. Its event runs again without it. Returns the rows that needs from storage,
    /// if it was so.
    fn leave_wrong_run_at_front(&mut self) -> Result<Option<Vec<(CellId, u64)>>> {
        let front = self.runs.front();
        let is_wrong = |run: &RunUnderWay| {
            run.goes_on_by_itself && !self.runs.are_right(front, &run.record.reads)
        };
        if self.left_run == Some(front) || !self.under_way.get(&front).is_some_and(is_wrong) {
            return Ok(None);
        }
        let Some(RunUnderWay { mut record, .. }) = self.under_way.remove(&front) else {
            return Ok(None);
        };
        self.left_run = Some(front);
        record.end = RunEnd::ReadTooMuch;
        self.asked_for(front, record.reads.iter().map(|&(cell, _)| cell))?;
        self.match_events_with_woken()?;
        let cells = self.runs.finish_run(front, record).into_iter();
        Ok(Some(cells.map(|cell| (cell, front)).collect()))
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

    fn call_of(&self, CellId(number): CellId) -> Option<CallId> {
        self.cells[number as usize].call
    }

    fn cell_of(&self, number: u32) -> Result<(CallId, CellId)> {
        let id = CallId(number);
        let cell = self.cells_of_calls.get(&id);
        let cell = cell.context("JavaScript named a call of an effect it never told of")?;
        Ok((id, *cell))
    }

    fn table_of(&self, CellId(number): CellId) -> Table {
        self.tables[self.cells[number as usize].table as usize].0
    }

    fn is_at_hand(&mut self, CellId(number): CellId, version: Version) {
        self.at_hand[number as usize] = Some(version);
    }

    /// The last event to run for now. Those done wait for their batch, and cost little.
    fn runs_until(&self, events_ahead: u64) -> u64 {
        match events_ahead {
            0 => self.runs.front(),
            events_ahead => self.runs.settled_until().saturating_add(events_ahead - 1),
        }
    }

    fn start_runs(
        &mut self,
        events_ahead: u64,
        stored: &mut dyn StoredRows,
    ) -> StartedRuns<FoundRow> {
        let until = self.runs_until(events_ahead);
        let near = self.runs_until(events_ahead / 2);
        self.runs.start_all_until(near);
        let mut runs = std::mem::take(&mut self.runs);
        let front = runs.front();
        let started = runs.start_runs(usize::MAX, until, |cell, writer, position| match writer {
            Some(writer) => {
                let place = usize::try_from(writer - front).ok()?;
                let mut written = self.events[place].written.iter();
                let (_, row) = written.find(|&&(other, _)| other == cell)?;
                Some(row.row())
            }
            None => self.find_stored(cell, position, stored),
        });
        self.runs = runs;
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
}
