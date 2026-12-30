//! Plans the runs of handlers. It takes in what JavaScript hands over of the runs it did, has
//! `event_runs` decide which of them count and which events run next, and answers with the rows
//! those need.
//!
//! JavaScript has one version of each row at hand, and runs one handler at a time on them. So a
//! hand-over is a log: played back in order, it tells which version every read saw. For events
//! that JavaScript ran in order on rows it was told are right, the log has only what they left.
//!
//! Both sides name rows, filters and calls of effects by number. The number of a row or filter is
//! its `CellId`, which JavaScript learns with the answer to the hand-over that first names it.
//! From time to time JavaScript lets go of all numbers, and those nobody uses are given to others.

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
    CellId, EventRuns, EventState, FilterAnswer, Front, NextRuns, OUTPUT, RowsSeen, RunEnd,
    RunRecord, RunToStart, Version, version_of_members,
};
use super::host::{
    self, EffectToCall, EveryRunCounts, FilterKind, FiltersToRuns, HostRequest, Refusal,
    RefusedLookup, RunsAhead,
};
use super::row_loader::NamedRow;
use super::run_effects::{AttemptEnd, CallId, EffectsToDo, FailedForCaller, RunEffects};
use super::run_filters::{FiltersLanded, FiltersWanted, NamedFilter, RunFilters};
use super::state::StagedRows;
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

/// None for a row that is deleted or never was there.
pub(crate) type FoundRow = Option<Held<StagedChanges>>;

/// As many as events may run ahead, for each to have one.
const MOST_CALLS_AT_ONCE: usize = 50_000;

/// The version of a row that JavaScript read without being known to have it. No row ever has it, so
/// the run doesn't count.
const UNKNOWN: Version = Version([u64::MAX; 2]);

/// What JavaScript numbered itself.
#[derive(Default)]
pub(crate) struct NumberedByHost {
    pub(crate) tables: Vec<Table>,
    pub(crate) filter_kinds: Vec<FilterKind>,
}

/// What JavaScript names in a table.
pub(crate) enum Named {
    Row(Key),
    /// With a text that no other filter of the table has.
    Filter(String, Result<NamedFilter, Refusal>),
}

/// `host::HandedOver`, as the planner takes it.
pub(crate) struct RunsHandedOver {
    pub(crate) epoch: u32,
    pub(crate) starts_over_at: Option<u64>,
    pub(crate) is_rolled_back: bool,
    pub(crate) added_events: Vec<(u64, Vec<u32>)>,
    pub(crate) batch_end: Option<u64>,
    pub(crate) named: Vec<(u32, Named)>,
    pub(crate) first_position: u64,
    pub(crate) log: Vec<u32>,
    /// The rows JavaScript looked up in memory itself since the last hand-over, in order.
    pub(crate) found: VecDeque<FoundRow>,
    /// The rows the runs wrote, by entity.
    pub(crate) written: BTreeMap<u32, Arc<StagedChanges>>,
    pub(crate) added_effects: Vec<EffectToCall>,
    /// The number of the first new call, and the effect of each from there on.
    pub(crate) first_added_call: u32,
    pub(crate) added_calls: Vec<u32>,
    pub(crate) awaited_outputs: Vec<u32>,
    pub(crate) calls_over: Vec<u32>,
    pub(crate) outputs_let_go_of: Vec<u32>,
}

pub(crate) enum PlannerInput {
    HandedOver(Box<RunsHandedOver>),
    /// These rows storage was asked for are in memory.
    RowsLanded(Vec<CellId>),
    /// Storage refuses to read the row. The key tells whether the cell still stands for it.
    RowRefused(CellId, Key, Refusal),
    /// What storage has for a read of `Plan::filters_wanted`.
    FiltersLanded(u32, Vec<(Key, Row)>),
    FiltersRefused(u32, Refusal),
    /// The time of `Plan::wake_at_ms` came, or runs may go further ahead.
    PlanOn,
}

/// Rows of one table to read from storage.
pub(crate) struct RowsWanted {
    pub(crate) table: Table,
    /// Each with the event that waits for it. Storage may have been asked for the row already, for
    /// a later event.
    pub(crate) rows: Vec<(NamedRow, u64)>,
}

/// What is to be done after some inputs were taken in.
pub(crate) struct Plan {
    pub(crate) request: Option<HostRequest>,
    pub(crate) wanted: Vec<RowsWanted>,
    pub(crate) filters_wanted: Vec<FiltersWanted>,
    pub(crate) runs_ahead: RunsAhead,
    /// How many hand-overs were taken in so far.
    pub(crate) hand_overs: u32,
    pub(crate) last_stored: u64,
    /// The event at the front waits for rows that a run before its turn asked for.
    pub(crate) is_front_late: bool,
    /// The rows the batch changed, once all its events are stored.
    pub(crate) batch: Option<Vec<StagedRows>>,
    /// When the planner has to go on without any input, for the timeouts and retries of effects.
    pub(crate) wake_at_ms: Option<u64>,
}

/// The blocks of the running batch in columns, each with its checkpoint.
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
    /// The rows its last run left that got to its end.
    written: Vec<(CellId, WrittenRow)>,
    /// The outputs that run used, and those it called for and didn't wait for.
    outputs: Vec<CallId>,
}

/// The row, the filter or the output of a call that a cell stands for.
struct NamedCell {
    call: Option<CallId>,
    table: u32,
    is_filter: bool,
    key: Key,
    /// None if JavaScript doesn't know the number. Otherwise how often it had let go of all numbers
    /// when it learned this one.
    known_since: Option<u32>,
}

#[derive(Default)]
struct RunUnderWay {
    record: RunRecord,
    written: Vec<(CellId, WrittenRow)>,
    outputs: Vec<CallId>,
    calls: Vec<CallId>,
    awaits_own_work: bool,
}

/// The run at the front that doesn't see the rows at hand. See `RowsSeen`.
struct RunOnOwnRows {
    position: u64,
    rows: BTreeMap<CellId, Version>,
    /// It waits for whatever else it asks for, which is in `asked`.
    awaits_answers: bool,
    asked: Vec<CellId>,
}

/// What runs that wait are told.
#[derive(Default)]
struct Answers {
    filters: Vec<FilterAnswer>,
    rows: Vec<(CellId, FoundRow)>,
    refused: Vec<RefusedLookup>,
}

pub(crate) struct RunPlanner {
    epoch: u32,
    runs: EventRuns,
    /// Those that aren't stored, in order.
    events: VecDeque<PlannedEvent>,
    pub(crate) numbered: NumberedByHost,
    cells: Vec<NamedCell>,
    cells_by_key: HashTable<CellId>,
    key_hasher: DefaultHashBuilder,
    free_cells: Vec<CellId>,
    /// The version of each cell that JavaScript had at the point where the log is played back.
    at_hand: Vec<Option<Version>>,
    /// The rows JavaScript was told to run each event on.
    rows_told: HashMap<u64, Vec<(CellId, Version)>>,
    under_way: BTreeMap<u64, RunUnderWay>,
    /// The run of this event was given up while its handler waited, because it had read wrong rows.
    /// Nothing the log tells of it counts until another run of the event starts.
    given_up_run: Option<u64>,
    on_own_rows: Option<RunOnOwnRows>,
    lookups: Vec<Lookup>,
    /// JavaScript waits to hear that its last hand-over was taken in, even if nothing follows.
    is_answer_due: bool,
    /// For handlers that read `context.isPreload`, the events whose run that counts looked
    /// something up. None for other handlers.
    at_their_turn: Option<BTreeSet<u64>>,
    /// How often JavaScript was told to let go of its rows and numbers, and how often it did.
    forgets_told: u32,
    forgets_done: u32,
    cells_since_forgotten: usize,
    /// After so many new cells JavaScript is told to let go of all it has.
    most_cells: usize,
    batch_end: u64,
    is_batch_over: bool,
    batch: Vec<StoredChange>,
    /// Rows read from storage or memory that the next run asking for them gets.
    rows_found: HashMap<CellId, FoundRow>,
    /// The rows storage was asked for, each with the nearest event that waits for it.
    on_their_way: HashMap<CellId, u64>,
    refused: BTreeMap<CellId, Refusal>,
    filters: RunFilters,
    /// Filters that still have to be compared with the rows events left before they were asked for.
    filters_to_compare: BTreeSet<CellId>,
    effects: RunEffects,
    cells_of_calls: HashMap<CallId, CellId>,
    /// JavaScript may start fresh events up to this one without being told.
    may_start_until: u64,
    hand_overs: u32,
    /// The front that JavaScript knew of as it did what it handed over last.
    front_heard: u64,
    answers: u32,
    numbers: Vec<u32>,
    told_front: u64,
    told_waiting: bool,
    hashers: RowHashers,
}

/// Two of them make up a `Version`.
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

/// Feeds both hashers from one pass over a row, because reading its fields takes longer than
/// hashing them.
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
    /// `until` is the last event known to need the row, so memory keeps it until then.
    fn find(&mut self, table: Table, key: &Key, until: u64) -> Found<StagedChanges>;
    /// Takes the rows that events of the running batch left, in order.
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
            numbered: NumberedByHost::default(),
            cells: Vec::new(),
            cells_by_key: HashTable::new(),
            key_hasher: DefaultHashBuilder::default(),
            free_cells: Vec::new(),
            at_hand: Vec::new(),
            rows_told: HashMap::new(),
            under_way: BTreeMap::new(),
            given_up_run: None,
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
            filters_to_compare: BTreeSet::new(),
            effects: RunEffects::new(MOST_CALLS_AT_ONCE, most_cells),
            cells_of_calls: HashMap::new(),
            may_start_until: front.saturating_sub(1),
            hand_overs: 0,
            front_heard: front,
            answers: 0,
            numbers: Vec::new(),
            told_front: front,
            told_waiting: false,
            hashers,
        }
    }

    /// The one entry of the planner: takes in what happened and says all that is to be done, for up
    /// to `events_ahead` events past the front. It reads no clock and asks nobody but `stored`,
    /// which is in memory.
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
            self.take_in(input, &mut wanted, now_ms)?;
        }
        self.effects.time_passed(now_ms);
        self.tell_front_of_failures();
        let mut missing: Vec<(CellId, u64)> = Vec::new();
        let mut started: Vec<RunToStart<FoundRow>> = Vec::new();
        self.bring(wanted, &mut missing, stored)?;
        let mut every_run_counts = None;
        let has_failed = loop {
            if self.store_finished(stored) {
                break true;
            }
            for &cell in self.refused.keys() {
                self.runs.is_refused(cell);
            }
            if let Some(wanted) = self.give_up_wrong_run_at_front()? {
                self.bring(wanted, &mut missing, stored)?;
                continue;
            }
            let (runs, wanted) = match self.plan_next_runs(events_ahead, stored) {
                NextRuns::AreNamed { runs, wanted } => (runs, wanted),
                NextRuns::AreUpToJavaScript => break false,
                NextRuns::GoInOrder {
                    from,
                    wrong_rows,
                    goes_back,
                    dropped,
                } => {
                    for position in dropped {
                        // Otherwise a filter asked for later would find what the event didn't leave.
                        let event = self.event(position)?;
                        event.written.clear();
                        event.outputs.clear();
                    }
                    let wrong_rows = wrong_rows.iter().map(|&CellId(number)| number);
                    every_run_counts = Some(EveryRunCounts {
                        position: u64_to_js(from),
                        goes_back,
                        wrong_rows: wrong_rows.collect::<Vec<_>>().into(),
                    });
                    break false;
                }
            };
            started.extend(runs);
            // Planning the runs may have found out that the last run of the event at the front is
            // right. Then it is to be stored, or goes on without the outputs it waits for.
            let front = self.runs.front();
            let goes_on = front < self.batch_end
                && matches!(
                    self.runs.state_of_front(),
                    Some(EventState::Finished | EventState::WaitingForOutputs { .. })
                );
            if wanted.is_empty() && !goes_on {
                break false;
            }
            self.bring(wanted, &mut missing, stored)?;
        };
        let may_start_until = self.runs_until(events_ahead).max(self.may_start_until);
        let reaches_further = may_start_until > self.may_start_until;
        self.may_start_until = may_start_until;
        self.stop_comparing_unread_filters()?;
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
        // As long as only a run that finds out what the event needs called an effect, its failure
        // doesn't count.
        let is_at_turn = is_batch_waiting
            && self.at_their_turn.as_mut().is_none_or(|at_their_turn| {
                *at_their_turn = at_their_turn.split_off(&front);
                at_their_turn.contains(&front)
            });
        let (effects, wake_at_ms) = self.effects.plan(now_ms, front, is_at_turn);
        let runs_ahead = match self.runs.next_ready(self.may_start_until) {
            Some(next) if next > self.runs_until(events_ahead) => {
                let goes_on = |run: &RunUnderWay| run.awaits_own_work;
                if self.under_way.get(&front).is_some_and(goes_on)
                    || matches!(
                        self.runs.state_of_front(),
                        Some(EventState::WaitingForOutputs { .. })
                    )
                    || self.effects.is_waited_for_by(front)
                {
                    RunsAhead::WaitWithTheFront
                } else {
                    RunsAhead::AreFarEnough
                }
            }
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
                every_run_counts,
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

    /// What became known since the last plan. `wanted` gets the cells that events wait for now.
    fn take_in(
        &mut self,
        input: PlannerInput,
        wanted: &mut Vec<(CellId, u64)>,
        now_ms: u64,
    ) -> Result<()> {
        match input {
            PlannerInput::HandedOver(handed) => self.take(*handed, wanted, now_ms)?,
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
        Ok(())
    }

    /// Gives up the run at the front if its handler waits for something other than `context` and it
    /// read rows that turned out wrong. Such a run never counts, so its event runs again at once.
    /// Returns the cells that needs from storage, or None if nothing was given up.
    fn give_up_wrong_run_at_front(&mut self) -> Result<Option<Vec<(CellId, u64)>>> {
        let front = self.runs.front();
        let is_wrong = |run: &RunUnderWay| {
            run.awaits_own_work && !self.runs.are_right(front, &run.record.reads)
        };
        if self.given_up_run == Some(front) || !self.under_way.get(&front).is_some_and(is_wrong) {
            return Ok(None);
        }
        let Some(RunUnderWay { mut record, .. }) = self.under_way.remove(&front) else {
            return Ok(None);
        };
        self.given_up_run = Some(front);
        record.end = RunEnd::ReadTooMuch;
        self.asked_for(front, record.reads.iter().map(|&(cell, _)| cell))?;
        self.compare_events_with_new_filters()?;
        let cells = self.runs.finish_run(front, record).unwrap_or_default();
        Ok(Some(cells.into_iter().map(|cell| (cell, front)).collect()))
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
        self.numbered.tables[self.cells[number as usize].table as usize]
    }

    fn is_at_hand(&mut self, CellId(number): CellId, version: Version) {
        self.at_hand[number as usize] = Some(version);
    }

    /// The last event that may run for now. It counts from the first that isn't settled, because
    /// those that are done only wait for their batch.
    fn runs_until(&self, events_ahead: u64) -> u64 {
        match events_ahead {
            0 => self.runs.front(),
            events_ahead => self.runs.settled_until().saturating_add(events_ahead - 1),
        }
    }

    fn plan_next_runs(
        &mut self,
        events_ahead: u64,
        stored: &mut dyn StoredRows,
    ) -> NextRuns<FoundRow> {
        let until = self.runs_until(events_ahead);
        let near = self.runs_until(events_ahead / 2);
        self.runs.start_all_until(near);
        let mut runs = std::mem::take(&mut self.runs);
        let front = runs.front();
        let at_hand = |CellId(number): CellId| self.at_hand[number as usize];
        let row_of = |cell, writer: Option<u64>, position| match writer {
            Some(writer) => {
                let place = usize::try_from(writer - front).ok()?;
                let mut written = self.events[place].written.iter();
                let (_, row) = written.find(|&&(other, _)| other == cell)?;
                Some(row.row())
            }
            None => self.find_stored(cell, position, stored),
        };
        // What JavaScript knows of filters is of the rows it has at hand.
        let may_go_back = self.filters.is_empty();
        let next = runs.plan_next_runs(until, self.front_heard, may_go_back, at_hand, row_of);
        self.runs = runs;
        let NextRuns::AreNamed { runs, .. } = &next else {
            return next;
        };
        for run in runs {
            for (cell, ..) in &run.rows {
                // From now on it is found in memory, or among the rows another run wrote.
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
        next
    }
}
