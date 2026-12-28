//! What JavaScript hands over of its runs, as `event_runs` takes it, and what that decides,
//! as JavaScript is told: rows by their number, and where each is found.
//!
//! JavaScript has one version of each row at hand, and runs one handler at a time on them.
//! So what it hands over is a log: played back, it tells which version every read saw. Of
//! events it ran in order, on rows it was told are right, the log has only what they left.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::hash::{BuildHasher, Hash, Hasher, RandomState};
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

/// A row, or none where it is deleted or there never was one.
pub(crate) type FoundRow = Option<Held<StagedChanges>>;

/// Numbers of rows from here on are places among those the hand-over names.
const FIRST_NAMED: u32 = 1 << 31;

/// An entry of the log. Its place here is its number there.
#[derive(Clone, Copy, Debug)]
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

const LOG_ENTRIES: [LogEntry; 24] = [
    LogEntry::Starts,
    LogEntry::StartsInItsTurn,
    LogEntry::GoesOnWith,
    LogEntry::Reads,
    LogEntry::AsksFor,
    LogEntry::Finds,
    LogEntry::Filters,
    LogEntry::Matches,
    LogEntry::Writes,
    LogEntry::IsOver,
    LogEntry::IsAborted,
    LogEntry::Fails,
    LogEntry::ReadsTooMuch,
    LogEntry::GoesOnByItself,
    LogEntry::ForgetsRows,
    LogEntry::LetsGoOf,
    LogEntry::RanInOrderFrom,
    LogEntry::LeftBy,
    LogEntry::RanInOrderUntil,
    LogEntry::ReadsOutput,
    LogEntry::AsksForOutput,
    LogEntry::Calls,
    LogEntry::LooksUpFor,
    LogEntry::LooksUpAtItsTurn,
];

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

/// What became of a call. Its place here is its number in `calls_over`.
const ENDS_OF_CALLS: [EndOfCall; 6] = [
    EndOfCall::Attempt(AttemptEnd::Returned {
        is_to_be_stored: true,
    }),
    EndOfCall::Attempt(AttemptEnd::Returned {
        is_to_be_stored: false,
    }),
    EndOfCall::Attempt(AttemptEnd::Failed),
    EndOfCall::Attempt(AttemptEnd::Aborted),
    EndOfCall::Read { is_there: true },
    EndOfCall::Read { is_there: false },
];

#[derive(Clone, Copy, Debug)]
enum EndOfCall {
    Attempt(AttemptEnd),
    Read { is_there: bool },
}

/// What the planner hears of.
pub(crate) enum PlannerInput {
    HandedOver(Box<RunsHandedOver>),
    /// All rows of these reads are in memory.
    RowsLanded(Vec<u32>),
    RowsRefused(Vec<u32>, Refusal),
    /// What storage has for a read of `Plan::filters_wanted`.
    FiltersLanded(u32, Vec<(Key, Row)>),
    FiltersRefused(u32, Refusal),
    /// It is as late as `Plan::wake_at_ms` said.
    TimeCame,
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
    pub(crate) filters_wanted: Vec<FiltersWanted>,
    pub(crate) runs_ahead: RunsAhead,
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

/// `host::FiltersToRuns`, as it is put together.
#[derive(Default)]
struct FiltersTold {
    run_ends: Vec<u32>,
    numbers: Vec<u32>,
    row_ends: Vec<u32>,
    rows: Vec<u32>,
    introduced: Vec<(u32, u32, String)>,
}

impl FiltersTold {
    fn push(&mut self, answer: FilterAnswer) -> Result<()> {
        let CellId(number) = answer.filter;
        self.numbers.push(number);
        for rows in [answer.matching, answer.left_later] {
            self.rows.extend(rows.into_iter().map(|CellId(row)| row));
            self.row_ends.push(u32::try_from(self.rows.len())?);
        }
        Ok(())
    }
}

impl From<FiltersTold> for FiltersToRuns {
    fn from(told: FiltersTold) -> FiltersToRuns {
        let introduced = || told.introduced.iter();
        FiltersToRuns {
            run_ends: told.run_ends.into(),
            numbers: told.numbers.into(),
            row_ends: told.row_ends.into(),
            rows: told.rows.into(),
            introduced_numbers: introduced()
                .map(|&(number, ..)| number)
                .collect::<Vec<_>>()
                .into(),
            introduced_tables: introduced()
                .map(|&(_, table, _)| table)
                .collect::<Vec<_>>()
                .into(),
            introduced_texts: introduced().map(|(.., text)| text.clone()).collect(),
        }
    }
}

impl From<EffectsToDo> for host::EffectsToDo {
    fn from(to_do: EffectsToDo) -> host::EffectsToDo {
        let numbers = |calls: Vec<CallId>| -> Vec<u32> {
            let calls = calls.into_iter();
            calls.map(|CallId(number)| number).collect()
        };
        let attempts = |calls: Vec<(CallId, u32)>| -> Vec<u32> {
            let calls = calls.into_iter();
            calls
                .flat_map(|(CallId(number), attempt)| [number, attempt])
                .collect()
        };
        let retried = to_do.retried.into_iter().map(|retried| {
            let RetriedCall {
                call: CallId(call),
                failures,
                failing_for_ms,
                wait_ms,
            } = retried;
            host::RetriedCall {
                call,
                failures,
                failing_for_ms: u64_to_js(failing_for_ms),
                wait_ms: u64_to_js(wait_ms),
            }
        });
        let failed_for_callers = to_do.failed_for_callers.into_iter().flat_map(|failed| {
            let FailedForCaller {
                call: CallId(call),
                caller: CallId(caller),
                is_abort,
            } = failed;
            [call, caller, u32::from(is_abort)]
        });
        let waiting = to_do.waiting_for_limits.into_iter().map(|waiting| {
            let WaitingForLimit {
                effect,
                calls,
                waited_ms,
            } = waiting;
            host::WaitingForLimit {
                effect,
                calls,
                waited_ms: u64_to_js(waited_ms),
            }
        });
        host::EffectsToDo {
            reads: numbers(to_do.reads).into(),
            calls: attempts(to_do.calls).into(),
            timed_out: attempts(to_do.timed_out).into(),
            retried: retried.collect(),
            failed_for_callers: failed_for_callers.collect::<Vec<_>>().into(),
            failed_for_front: numbers(to_do.failed_for_front).into(),
            failed_for_stored: numbers(to_do.failed_for_stored).into(),
            to_store: numbers(to_do.to_store).into(),
            to_let_go_of: numbers(to_do.to_let_go_of).into(),
            waiting_for_limits: waiting.collect(),
        }
    }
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

/// Events that ran in order, and the rows they left, each with the event that did last.
struct Stretch {
    from: u64,
    left_by: u64,
    rows: Vec<(u64, CellId, WrittenRow)>,
    outputs: Vec<(u64, CallId)>,
}

/// The run at the front that sees no rows but its own.
struct RunOnOwnRows {
    position: u64,
    rows: BTreeMap<CellId, Version>,
    awaits_answers: bool,
    /// What it waits for.
    asked: Vec<CellId>,
}

/// What a run asked for that goes on until it gets it.
struct Lookup {
    cell: CellId,
    position: u64,
    /// It asked before the turn of its event.
    is_ahead: bool,
}

/// What runs are told while they go on: what they filtered by, and rows.
#[derive(Default)]
struct Answers {
    filters: Vec<FilterAnswer>,
    rows: Vec<(CellId, FoundRow)>,
    refused: Vec<RefusedLookup>,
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
    cells_by_key: HashTable<CellId>,
    key_hasher: DefaultHashBuilder,
    free_cells: Vec<CellId>,
    /// The version of each cell JavaScript has, as far as its log is played back.
    at_hand: Vec<Option<Version>>,
    /// The rows the runs it was told of start with.
    rows_told: HashMap<u64, Vec<(CellId, Version)>>,
    under_way: BTreeMap<u64, RunUnderWay>,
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
    reads: BTreeMap<u32, Vec<(CellId, u64)>>,
    next_read: u32,
    refused: BTreeMap<CellId, Refusal>,
    filters: RunFilters,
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
    let mut parts = [0; 2];
    for (part, hasher) in parts.iter_mut().zip(hashers) {
        let mut hasher = hasher.build_hasher();
        row.is_some().hash(&mut hasher);
        if let Some(row) = row {
            hash_row(row, &mut hasher)?;
        }
        *part = hasher.finish();
    }
    Ok(Version(parts))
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
            reads: BTreeMap::new(),
            next_read: 0,
            refused: BTreeMap::new(),
            filters: RunFilters::new(shapes),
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
                PlannerInput::TimeCame => {}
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
                PlannerInput::FiltersLanded(read, rows) => {
                    if let Some(landed) = self.filters.landed(read, rows) {
                        self.filters_landed(landed)?;
                    }
                }
                PlannerInput::FiltersRefused(read, refusal) => {
                    for cell in self.filters.refused(read) {
                        self.refused.insert(cell, refusal.clone());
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
        let turn = Some(front).filter(|&front| front < self.batch_end);
        // Until the run that counts is there, what the front calls may fail.
        let turn = turn.map(|front| match &mut self.at_their_turn {
            Some(at_their_turn) => {
                *at_their_turn = at_their_turn.split_off(&front);
                front - u64::from(!at_their_turn.contains(&front))
            }
            None => front,
        });
        let (effects, wake_at_ms) = self.effects.plan(now_ms, turn);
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
        let is_batch_waiting = front < self.batch_end;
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
            last_stored: front.saturating_sub(1),
            is_front_late,
            batch,
            wake_at_ms,
        })
    }

    fn refusal_at_front(&self) -> Option<Refusal> {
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

    fn take(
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
        self.tables.extend(handed.added_tables);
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
            id: String::new(),
            known_since: None,
        };
        let cell = match self.free_cells.pop() {
            Some(cell) => {
                let CellId(number) = cell;
                self.runs.reuse_cell(cell);
                self.at_hand[number as usize] = None;
                self.cells[number as usize] = named;
                cell
            }
            None => {
                self.cells.push(named);
                self.at_hand.push(None);
                self.runs.add_cell()
            }
        };
        self.runs.make_output(cell);
        self.cells_of_calls.insert(id, cell);
        self.effects.add_call(id, effect);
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

    fn calls_are_over(&mut self, calls_over: &[u32], now_ms: u64) -> Result<()> {
        let mut left = calls_over;
        while let Some((&[number, attempt, end, uses], after)) = left.split_first_chunk::<4>() {
            let (uses, after) = after
                .split_at_checked(uses as usize)
                .context("The calls that are over end within one")?;
            left = after;
            let id = CallId(number);
            let end = ENDS_OF_CALLS
                .get(end as usize)
                .with_context(|| format!("A call of an effect ended in the way {end}"))?;
            let is_there = match *end {
                EndOfCall::Attempt(end) => {
                    let uses = uses.iter().map(|&number| CallId(number)).collect();
                    self.effects.attempt_ended(id, attempt, end, uses, now_ms)
                }
                EndOfCall::Read { is_there } => self.effects.was_read(id, is_there),
            };
            // One from before a rollback is nobody's.
            if is_there && let Some(&cell) = self.cells_of_calls.get(&id) {
                self.runs.output_arrived(cell);
            }
        }
        Ok(())
    }

    fn tell_front_of_failures(&mut self) {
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
        self.on_own_rows = None;
        self.lookups.clear();
        self.rows_found.clear();
        self.reads.clear();
        self.refused.clear();
        self.filters.clear();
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
                Named::Row(key, id) => self.cell_named(table, key, id, false)?,
                Named::Filter(text, filter) => {
                    let key = Key::Text(text.into());
                    let cell = self.cell_named(table, key, String::new(), true)?;
                    if !self.runs.is_filter(cell) {
                        self.runs.make_filter(cell);
                        let (of, _) = self.tables[table as usize];
                        match filter {
                            Ok(filter) => self.filters.add(cell, (table, of), filter)?,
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

    /// These filters were asked for only now, after events ran.
    fn match_events_with(&mut self, new_filters: &BTreeSet<CellId>) -> Result<()> {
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

    /// The event asked for these. A filter that rests is compared with rows again.
    fn asked_for(&mut self, position: u64, cells: impl Iterator<Item = CellId>) -> Result<()> {
        let mut woken: BTreeSet<CellId> = BTreeSet::new();
        for cell in cells {
            let CellId(number) = cell;
            if self.cells[number as usize].is_filter {
                self.filters.asked(cell, position);
                if !self.runs.is_filter(cell) {
                    self.runs.make_filter(cell);
                    self.filters.wake(cell)?;
                    woken.insert(cell);
                }
            }
        }
        self.match_events_with(&woken)
    }

    fn rest_filters(&mut self) -> Result<()> {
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

    fn table_of(&self, CellId(number): CellId) -> Table {
        self.tables[self.cells[number as usize].table as usize].0
    }

    fn cell_named(&mut self, table: u32, key: Key, id: String, is_filter: bool) -> Result<CellId> {
        if table as usize >= self.tables.len() {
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
            id,
            known_since: None,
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
            let kind = LOG_ENTRIES
                .get(kind as usize)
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
                    self.runs.started(position);
                    if matches!(kind, LogEntry::StartsInItsTurn) {
                        self.runs.runs_in_its_turn(position);
                    }
                    current = Some(self.under_way.remove(&position).unwrap_or_default());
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
            if !self.filters.is_empty() {
                let reads = record.reads.iter().map(|&(cell, _)| cell);
                self.asked_for(position, reads.chain(record.misses.iter().copied()))?;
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
        Ok(())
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

    fn is_at_hand(&mut self, CellId(number): CellId, version: Version) {
        self.at_hand[number as usize] = Some(version);
    }

    /// JavaScript has no number from before any more, so those of rows nothing here names
    /// can be another's.
    fn free_unused_cells(&mut self, named: &[CellId], current: Option<&RunUnderWay>) -> Result<()> {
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

    // --- What that decides. ---

    /// Stores the events of the batch whose runs count. Returns whether the next fails for good.
    fn store_finished(&mut self, stored: &mut dyn StoredRows) -> bool {
        let stored_before = self.batch.len();
        let mut has_failed = false;
        while self.runs.front() < self.batch_end {
            let position = self.runs.front();
            match self.runs.store_front() {
                Front::Stored(_) => {}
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
                (self.tables[*table as usize].0, key, &change.row)
            }));
        }
        has_failed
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
        for change in self.batch.iter().rev() {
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
            let WrittenRow { changes, index } = change.row.clone();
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

    fn row_arrived(&mut self, cell: CellId, row: FoundRow) -> Result<()> {
        let version = match self.runs.stored_version(cell) {
            Some(version) => version,
            None => version_of(row.as_ref(), &self.hashers)?,
        };
        self.rows_found.insert(cell, row);
        self.runs.row_arrived(cell, version);
        Ok(())
    }

    fn start_filter_reads(&mut self) -> Vec<FiltersWanted> {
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

    fn filters_landed(&mut self, landed: FiltersLanded) -> Result<()> {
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

    /// Whether every run JavaScript handed over counts, told once until it does anything but
    /// go on in order: with the rows it has to let go of first.
    fn settled(&mut self) -> Option<Settled> {
        if self.is_settled_told || self.runs.fresh_from() == self.runs.end() {
            return None;
        }
        let at_hand = |CellId(number): CellId| self.at_hand[number as usize];
        let wrong = self.runs.wrong_rows_at_hand(self.front_heard, at_hand)?;
        self.is_settled_told = wrong.is_empty();
        let wrong: Vec<u32> = wrong.iter().map(|&CellId(number)| number).collect();
        Some(Settled {
            position: u64_to_js(self.runs.fresh_from()),
            wrong_rows: wrong.into(),
        })
    }

    /// What the run at the front asked for and is there.
    fn answer(
        &mut self,
        missing: &mut Vec<(CellId, u64)>,
        stored: &mut dyn StoredRows,
    ) -> Result<Answers> {
        let mut answers = Answers::default();
        let Some(mut run) = self.on_own_rows.take() else {
            return Ok(answers);
        };
        self.asked_for(run.position, run.asked.iter().copied())?;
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
    fn answer_lookups(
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
        answers: Answers,
        effects: EffectsToDo,
        settled: Option<Settled>,
        reaches_further: bool,
        has_failed: bool,
        refusal: Option<Refusal>,
    ) -> Result<Option<HostRequest>> {
        let front = self.runs.front();
        let goes_on = |run: &RunUnderWay| run.goes_on_by_itself;
        let is_front_waiting = front < self.batch_end
            && (self.runs.is_front_waiting() || self.under_way.get(&front).is_some_and(goes_on));
        let forgets_rows = self.cells_since_forgotten > self.most_cells;
        let is_answer_due = std::mem::take(&mut self.is_answer_due);
        let is_news = !started.is_empty()
            || !answers.filters.is_empty()
            || !answers.rows.is_empty()
            || !answers.refused.is_empty()
            || !self.numbers.is_empty()
            || front != self.told_front
            || is_front_waiting != self.told_waiting
            || forgets_rows
            || settled.is_some()
            || effects != EffectsToDo::default()
            || reaches_further
            || has_failed
            || refusal.is_some()
            || is_answer_due;
        if !is_news {
            return Ok(None);
        }
        self.told_front = front;
        self.told_waiting = is_front_waiting;
        let positions = started.iter().map(|run| run.position);
        let first_position = positions.min().unwrap_or(front);
        let on_own_rows = started.iter().find(|run| run.sees != RowsSeen::AtHand);
        let awaits_answers = on_own_rows.is_some_and(|run| run.sees == RowsSeen::ItsOwnAndAnswers);
        let on_own_rows = on_own_rows.map(|run| u64_to_js(run.position));
        let mut positions = Vec::with_capacity(started.len());
        let mut row_ends = Vec::with_capacity(started.len());
        let mut rows = Vec::new();
        let mut filters = FiltersTold::default();
        for run in started {
            positions.push(u32::try_from(run.position - first_position)?);
            rows.extend(run.rows.into_iter().map(|(cell, _, row)| (cell, row)));
            row_ends.push(u32::try_from(rows.len())?);
            for answer in run.answers {
                filters.push(answer)?;
            }
            filters.run_ends.push(u32::try_from(filters.numbers.len())?);
        }
        rows.extend(answers.rows);
        for answer in answers.filters {
            filters.push(answer)?;
        }
        let mut introduced_numbers = Vec::new();
        let mut introduced_tables = Vec::new();
        let mut introduced_ids = Vec::new();
        let numbers = rows.iter().map(|&(CellId(number), _)| number);
        let named = numbers
            .chain(filters.rows.iter().copied())
            .chain(filters.numbers.iter().copied());
        for number in named {
            let cell = &mut self.cells[number as usize];
            if cell.known_since >= Some(self.forgets_told) {
                continue;
            }
            cell.known_since = Some(self.forgets_told);
            if cell.is_filter {
                let text = cell.key.text();
                filters.introduced.push((number, cell.table, text));
            } else {
                introduced_numbers.push(number);
                introduced_tables.push(cell.table);
                introduced_ids.push(cell.key.clone());
            }
        }
        let mut tape = JsTape::new();
        tape.arr(rows.len());
        for (_, row) in &rows {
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
            filters: filters.into(),
            effects: (effects != EffectsToDo::default()).then(|| effects.into()),
            hand_overs: self.hand_overs,
            first_position: u64_to_js(first_position),
            on_own_rows,
            awaits_answers,
            forgets_rows,
            may_start_until: u64_to_js(self.may_start_until),
            events_per_probe: u64_to_js(self.runs.events_per_probe()),
            settled,
            front: u64_to_js(front),
            is_front_waiting,
            has_failed,
            refusal,
            refused_lookups: answers.refused,
        }))
    }
}
