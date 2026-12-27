//! Which events JavaScript runs next, and which of their runs count.
//!
//! JavaScript runs handlers on the rows it has, whatever version of them, and hands over
//! what a run did in one go: the version of each row it read, the rows it wrote and those
//! it had none of. Nothing of the run is left there. Here it is compared with what handling
//! the events one after another would have shown it. A run that saw something else, or missed
//! something, is forgotten, and its event runs again once what it needs is known.
//!
//! So how many threads run handlers, and in which order, changes nothing about the result.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};

/// A row by its table and id, or anything else a run can read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// What a cell holds, by a hash of it: a run that read a row equal to the right one is right.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Version(pub(crate) u128);

/// How a run ended.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum RunEnd {
    #[default]
    Over,
    /// At `misses`.
    AskedForMissingRows,
    Failed,
    /// It read more than any handler does: the rows it saw may never have been together,
    /// and lead it in a circle.
    ReadTooMuch,
}

/// What one run did. A read of what the run wrote itself is none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct RunRecord {
    pub(crate) reads: Vec<(CellId, Version)>,
    /// The last of each cell.
    pub(crate) writes: Vec<(CellId, Version)>,
    /// What it asked for that JavaScript didn't have, which ended it.
    pub(crate) misses: Vec<CellId>,
    pub(crate) end: RunEnd,
}

/// An event to run, once JavaScript has `rows`: those its last run asked for that
/// JavaScript has another version of, or none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RunToStart<R> {
    pub(crate) position: u64,
    pub(crate) rows: Vec<(CellId, Version, R)>,
    pub(crate) sees: RowsSeen,
}

/// What a run finds at hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RowsSeen {
    /// Whatever JavaScript has, which later events may have written.
    AtHand,
    /// `rows` alone, which are all its last run asked for, at hand already or not. Every event before it is stored,
    /// so they are right.
    OnlyItsOwn,
    /// The same, and it gets an answer to whatever else it asks for: that is something new
    /// in every run, such as a row by a random id.
    ItsOwnAndAnswers,
}

pub(crate) struct StartedRuns<R> {
    pub(crate) runs: Vec<RunToStart<R>>,
    /// To bring from storage, with the event that wants it.
    pub(crate) wanted: Vec<(CellId, u64)>,
}

/// What the event at the front leaves.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Front {
    /// It is stored: these are its writes.
    Stored(Vec<(CellId, Version)>),
    /// Its handler fails on the right rows, not for the first time.
    Failed,
    NotYet,
}

/// Runs of an event at the front that may ask for what isn't at hand, each for more than the
/// one before. A long way along rows that each name the next takes too many.
const MOST_RUNS_AT_FRONT: u32 = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EventState {
    /// It never ran, or the rows its last run asked for are there.
    ReadyToRun,
    /// It read a row that has changed since. It runs once every event before it saw what it
    /// should: sooner, that may change again, and every event after it with it.
    Stale,
    Running {
        /// Every event before it saw what it should as it started.
        on_settled_rows: bool,
    },
    WaitingForRows {
        missing: u32,
    },
    /// The last event before it that writes a row it reads has to run first.
    WaitingForEvent,
    /// It read too much for a run on rows that may be wrong.
    WaitingForItsTurn,
    /// It saw what the events before it leave, as far as they ran.
    Finished,
    /// The same, and failed.
    FailedOnRightRows,
}

#[derive(Debug)]
struct Event {
    state: EventState,
    /// Of its last run, whether that counts or not: the next is likely to do the same.
    last_run: RunRecord,
    /// Later events that wait for it.
    waited_for_by: Vec<u64>,
    /// How many of its runs started with every event before it stored.
    runs_at_front: u32,
    /// Its latest run sees no rows but its own.
    has_own_rows: bool,
    /// So did the one before it.
    had_own_rows_before: bool,
    /// Its latest run started right after one likely to leave another version of this row,
    /// which it read before.
    follows: Option<CellId>,
    /// On the same rows it asked for others than before.
    asks_at_random: bool,
}

impl Event {
    fn new() -> Event {
        Event {
            state: EventState::ReadyToRun,
            last_run: RunRecord::default(),
            waited_for_by: Vec::new(),
            runs_at_front: 0,
            has_own_rows: false,
            had_own_rows_before: false,
            follows: None,
            asks_at_random: false,
        }
    }
}

#[derive(Debug, Default)]
struct Cell {
    /// As the last stored event left it. None as long as nobody read it from storage.
    stored: Option<Version>,
    /// What the events not stored yet leave in it.
    written_by: BTreeMap<u64, Version>,
    read_by: BTreeSet<u64>,
    wanted_by: Vec<u64>,
    /// Some event wrote what it read here.
    is_rewritten: bool,
    /// The last run that found another version here than the one before it asked for other
    /// rows then: what a handler reads next depends on this one.
    misleads: bool,
    /// What JavaScript has, as far as the runs told.
    in_javascript: Option<Version>,
}

#[derive(Debug, Default)]
pub(crate) struct EventRuns {
    /// The position of the first event not stored.
    front: u64,
    events: VecDeque<Event>,
    cells: Vec<Cell>,
    ready: BTreeSet<u64>,
    stale: BTreeSet<u64>,
    /// The events that may leave other rows than their last run did.
    unsettled: BTreeSet<u64>,
}

impl EventRuns {
    pub(crate) fn add_events(&mut self, count: u64) {
        for _ in 0..count {
            let position = self.front + self.events.len() as u64;
            self.ready.insert(position);
            self.unsettled.insert(position);
            self.events.push_back(Event::new());
        }
    }

    pub(crate) fn add_cell(&mut self) -> CellId {
        let id = u32::try_from(self.cells.len()).expect("fewer than 2^32 rows in memory");
        self.cells.push(Cell::default());
        CellId(id)
    }

    /// No event before `front` is to come.
    pub(crate) fn starting_at(front: u64) -> EventRuns {
        EventRuns {
            front,
            ..EventRuns::default()
        }
    }

    /// Forgets every run and what the cells hold, and the events from `end` on.
    pub(crate) fn start_over(&mut self, end: u64) {
        let count = end.saturating_sub(self.front);
        let cells = self.cells.len();
        *self = EventRuns::starting_at(self.front);
        self.cells.resize_with(cells, Cell::default);
        self.add_events(count);
    }

    pub(crate) fn front(&self) -> u64 {
        self.front
    }

    /// The first event that may leave other rows than its last run did, if it had one.
    pub(crate) fn settled_until(&self) -> u64 {
        let end = self.front + self.events.len() as u64;
        self.unsettled.first().copied().unwrap_or(end)
    }

    pub(crate) fn is_front_done(&self) -> bool {
        self.events
            .front()
            .is_some_and(|event| event.state == EventState::Finished)
    }

    /// The nearest event that waits for nothing but a turn to run.
    pub(crate) fn next_ready(&self) -> Option<u64> {
        self.ready.first().copied()
    }

    /// Whether an event waits for a row, the one at `position`.
    pub(crate) fn is_waiting_for_rows(&self, position: u64) -> bool {
        self.events
            .get(self.index_of(position))
            .is_some_and(|event| matches!(event.state, EventState::WaitingForRows { .. }))
    }

    /// Whether the event at `position` is among those that wait for the cell.
    pub(crate) fn is_wanted_by(&self, CellId(id): CellId, position: u64) -> bool {
        self.cells[id as usize].wanted_by.contains(&position)
    }

    /// JavaScript lets go of every row it has once it did all it was told so far.
    pub(crate) fn javascript_forgets_rows(&mut self) {
        for cell in &mut self.cells {
            cell.in_javascript = None;
        }
    }

    /// By cell, whether some event's last run names it.
    pub(crate) fn named_cells(&self) -> Vec<bool> {
        let mut is_named = vec![false; self.cells.len()];
        for event in &self.events {
            let RunRecord {
                reads,
                writes,
                misses,
                ..
            } = &event.last_run;
            let cells = reads.iter().chain(writes).map(|(cell, _)| cell);
            for &CellId(cell) in cells.chain(misses) {
                is_named[cell as usize] = true;
            }
        }
        is_named
    }

    /// The cell, which no event names, is to be another row's.
    pub(crate) fn reuse_cell(&mut self, id: CellId) {
        *self.cell(id) = Cell::default();
    }

    /// What the events stored so far left in the cell, as far as somebody read it.
    pub(crate) fn stored_version(&self, CellId(id): CellId) -> Option<Version> {
        self.cells[id as usize].stored
    }

    /// The nearest events to run, at most `most`, none past `until`. `row_of` finds the row
    /// of a cell the event at a position left, or the last stored one, for the event at
    /// another. Where it finds none any more, that is to be brought first.
    pub(crate) fn start_runs<R>(
        &mut self,
        most: usize,
        until: u64,
        mut row_of: impl FnMut(CellId, Option<u64>, u64) -> Option<R>,
    ) -> StartedRuns<R> {
        let mut wanted = Vec::new();
        let mut started: Vec<RunToStart<R>> = Vec::new();
        let mut likely_over: HashSet<u64> = HashSet::new();
        while started.len() < most {
            let stale = self.stale.first().copied();
            let next = self
                .ready
                .first()
                .copied()
                .into_iter()
                .chain(stale.filter(|&stale| self.is_settled_before(stale)))
                .min();
            let Some(position) = next.filter(|&next| next <= until) else {
                break;
            };
            if stale == Some(position) && self.is_right_after_all(position) {
                self.set_state(position, EventState::Finished);
                self.wake_waiting(position);
                continue;
            }
            let follows = self.unfinished_rewriter(position);
            let is_ready_to_follow =
                |&(rewriter, _): &(u64, CellId)| !likely_over.contains(&rewriter);
            let waits_for = self
                .unfinished_writer(position, &started)
                .max(follows.filter(is_ready_to_follow).map(|(event, _)| event));
            if let Some(event) = waits_for {
                self.set_state(position, EventState::WaitingForEvent);
                self.event(event).waited_for_by.push(position);
                continue;
            }
            let RunRecord { reads, misses, .. } = &self.event(position).last_run;
            let asked: Vec<CellId> = reads
                .iter()
                .map(|&(cell, _)| cell)
                .chain(misses.iter().copied())
                .collect();
            let is_at_front = position == self.front;
            let event = self.event(position);
            let sees = if !is_at_front
                || event.runs_at_front == 0 && event.last_run.end != RunEnd::ReadTooMuch
            {
                RowsSeen::AtHand
            } else if event.asks_at_random || event.runs_at_front >= MOST_RUNS_AT_FRONT {
                RowsSeen::ItsOwnAndAnswers
            } else {
                RowsSeen::OnlyItsOwn
            };
            let mut rows: Vec<(CellId, Version, R)> = Vec::new();
            let mut lost = Vec::new();
            for id in asked {
                let writer = self.last_writer(id, position);
                // JavaScript has that run's row by then: it runs these in order.
                if writer.is_some_and(|writer| is_among(&started, writer)) {
                    continue;
                }
                let Some(version) = self.version_before(id, position) else {
                    continue;
                };
                if sees == RowsSeen::AtHand && self.cell(id).in_javascript == Some(version)
                    || rows.iter().any(|&(cell, ..)| cell == id)
                {
                    continue;
                }
                match row_of(id, writer, position) {
                    Some(row) => rows.push((id, version, row)),
                    None if !lost.contains(&id) => lost.push(id),
                    None => {}
                }
            }
            if !lost.is_empty() {
                let missing = u32::try_from(lost.len()).expect("a run reads fewer than 2^32 rows");
                self.set_state(position, EventState::WaitingForRows { missing });
                for id in lost {
                    if self.cell(id).wanted_by.is_empty() {
                        wanted.push((id, position));
                    }
                    self.cell(id).wanted_by.push(position);
                }
                continue;
            }
            for &(id, version, _) in &rows {
                self.cell(id).in_javascript = Some(version);
            }
            let event = self.event(position);
            event.runs_at_front += u32::from(is_at_front);
            event.has_own_rows = sees != RowsSeen::AtHand;
            let on_settled_rows = self.is_settled_before(position);
            self.set_state(position, EventState::Running { on_settled_rows });
            // It is likely to leave other rows than before. So those who read them run again
            // right after it, rather than one after another, each once it heard of the last.
            let writes = std::mem::take(&mut self.event(position).last_run.writes);
            for &(id, _) in &writes {
                for reader in self.finished_readers(id, position) {
                    self.set_state(reader, EventState::Stale);
                }
            }
            self.event(position).last_run.writes = writes;
            let follows = follows.map(|(_, cell)| cell);
            self.event(position).follows = follows;
            if follows.is_none_or(|cell| !self.cell(cell).misleads) {
                likely_over.insert(position);
                self.wake_waiting(position);
            }
            started.push(RunToStart {
                position,
                rows,
                sees,
            });
        }
        StartedRuns {
            runs: started,
            wanted,
        }
    }

    /// Takes what the run of the event did. Returns the cells to bring from storage for it.
    pub(crate) fn finish_run(&mut self, position: u64, record: RunRecord) -> Vec<CellId> {
        if position < self.front
            || !matches!(self.event(position).state, EventState::Running { .. })
        {
            return Vec::new();
        }
        let is_over = record.end == RunEnd::Over;
        if let Some(cell) = self.event(position).follows.take() {
            self.cell(cell).misleads = record.end == RunEnd::AskedForMissingRows;
        }
        // What was sent for one run may have come after another wrote the row, so what the runs
        // saw tells better which version JavaScript has.
        if !self.event(position).has_own_rows {
            for &(cell, version) in &record.reads {
                self.cell(cell).in_javascript = Some(version);
            }
        }
        if is_over {
            for &(cell, version) in &record.writes {
                self.cell(cell).in_javascript = Some(version);
            }
        }
        for &cell in &record.misses {
            self.cell(cell).in_javascript = None;
        }
        let event = self.event(position);
        let before = std::mem::replace(&mut event.last_run, record);
        event.asks_at_random |= event.has_own_rows
            && event.had_own_rows_before
            && before
                .misses
                .iter()
                .any(|&miss| !event.last_run.reads.iter().any(|&(cell, _)| cell == miss));
        event.had_own_rows_before = event.has_own_rows;
        for (cell, _) in before.reads {
            self.cell(cell).read_by.remove(&position);
        }
        let RunRecord {
            reads,
            writes,
            misses,
            end,
        } = std::mem::take(&mut self.event(position).last_run);
        for &(id, _) in &reads {
            let is_rewritten = is_over && writes.iter().any(|&(cell, _)| cell == id);
            let cell = self.cell(id);
            cell.read_by.insert(position);
            cell.is_rewritten |= is_rewritten;
        }
        // What a run that ended early wrote so far is no word on what the event leaves. Until
        // it runs again, its last whole run tells which events are to wait for it.
        let writes = if is_over {
            self.replace_writes(position, &before.writes, &writes);
            writes
        } else {
            before.writes
        };
        let mut wanted = Vec::new();
        let mut missing = 0;
        // A row it read may be one only a later event left so far.
        for cell in reads
            .iter()
            .map(|&(cell, _)| cell)
            .chain(misses.iter().copied())
        {
            if self.version_before(cell, position).is_none() {
                if self.cell(cell).wanted_by.is_empty() {
                    wanted.push(cell);
                }
                self.cell(cell).wanted_by.push(position);
                missing += 1;
            }
        }
        self.event(position).last_run = RunRecord {
            reads,
            writes,
            misses,
            end,
        };
        if missing > 0 {
            self.set_state(position, EventState::WaitingForRows { missing });
        } else if end == RunEnd::ReadTooMuch {
            self.set_state(position, EventState::WaitingForItsTurn);
        } else if end != RunEnd::AskedForMissingRows && self.saw_right_rows(position) {
            let state = if is_over {
                EventState::Finished
            } else {
                EventState::FailedOnRightRows
            };
            self.set_state(position, state);
        } else {
            self.make_ready(position);
        }
        if is_over {
            self.wake_waiting(position);
        }
        wanted
    }

    /// Storage told what the cell holds.
    pub(crate) fn row_arrived(&mut self, id: CellId, version: Version) {
        let cell = self.cell(id);
        // An event stored meanwhile knows better.
        cell.stored.get_or_insert(version);
        for position in std::mem::take(&mut cell.wanted_by) {
            if position < self.front {
                continue;
            }
            if let EventState::WaitingForRows { missing } = &mut self.event(position).state {
                *missing -= 1;
                if *missing == 0 {
                    self.make_ready(position);
                }
            }
        }
    }

    /// Stores the event at the front, once its run counts.
    pub(crate) fn store_front(&mut self) -> Front {
        let Some(event) = self.events.front() else {
            return Front::NotYet;
        };
        let position = self.front;
        match event.state {
            EventState::Finished => {}
            EventState::FailedOnRightRows if event.runs_at_front > 0 => return Front::Failed,
            // What an early run fails on may be of the moment, such as a request of its own.
            EventState::FailedOnRightRows | EventState::WaitingForItsTurn => {
                self.make_ready(position);
                return Front::NotYet;
            }
            EventState::ReadyToRun
            | EventState::Stale
            | EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::WaitingForEvent => return Front::NotYet,
        }
        let RunRecord { reads, writes, .. } = std::mem::take(&mut self.events[0].last_run);
        for (cell, _) in reads {
            self.cell(cell).read_by.remove(&position);
        }
        for &(cell, version) in &writes {
            let cell = self.cell(cell);
            cell.written_by.remove(&position);
            cell.stored = Some(version);
        }
        self.events.pop_front();
        self.front += 1;
        Front::Stored(writes)
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a position past the front by as much as events are in memory"
    )]
    fn index_of(&self, position: u64) -> usize {
        (position - self.front) as usize
    }

    fn event(&mut self, position: u64) -> &mut Event {
        let index = self.index_of(position);
        &mut self.events[index]
    }

    fn cell(&mut self, CellId(id): CellId) -> &mut Cell {
        &mut self.cells[id as usize]
    }

    fn last_writer(&self, CellId(id): CellId, position: u64) -> Option<u64> {
        let (&writer, _) = self.cells[id as usize]
            .written_by
            .range(..position)
            .next_back()?;
        Some(writer)
    }

    /// What the events before `position` leave in the cell, as far as they ran.
    fn version_before(&self, CellId(id): CellId, position: u64) -> Option<Version> {
        let cell = &self.cells[id as usize];
        cell.written_by
            .range(..position)
            .next_back()
            .map(|(_, &version)| version)
            .or(cell.stored)
    }

    fn saw_right_rows(&self, position: u64) -> bool {
        self.events[self.index_of(position)]
            .last_run
            .reads
            .iter()
            .all(|&(cell, version)| self.version_before(cell, position) == Some(version))
    }

    /// The nearest event before it that writes what it read, and is itself to run again,
    /// unless that runs right before it.
    fn unfinished_writer<R>(&self, position: u64, started: &[RunToStart<R>]) -> Option<u64> {
        self.events[self.index_of(position)]
            .last_run
            .reads
            .iter()
            .filter_map(|&(cell, _)| self.last_writer(cell, position))
            .filter(|&writer| {
                self.events[self.index_of(writer)].state != EventState::Finished
                    && !is_among(started, writer)
            })
            .max()
    }

    fn make_ready(&mut self, position: u64) {
        let state = match self.event(position).last_run.end {
            RunEnd::AskedForMissingRows => EventState::ReadyToRun,
            RunEnd::Over | RunEnd::Failed | RunEnd::ReadTooMuch => EventState::Stale,
        };
        self.set_state(position, state);
    }

    fn set_state(&mut self, position: u64, state: EventState) {
        let before = std::mem::replace(&mut self.event(position).state, state);
        match before {
            EventState::ReadyToRun => self.ready.remove(&position),
            EventState::Stale => self.stale.remove(&position),
            EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::WaitingForEvent
            | EventState::WaitingForItsTurn
            | EventState::Finished
            | EventState::FailedOnRightRows => false,
        };
        let is_settled = match state {
            EventState::ReadyToRun => {
                self.ready.insert(position);
                false
            }
            EventState::Stale => {
                self.stale.insert(position);
                false
            }
            EventState::Running { on_settled_rows } => on_settled_rows,
            EventState::WaitingForRows { .. }
            | EventState::WaitingForEvent
            | EventState::WaitingForItsTurn => false,
            EventState::Finished | EventState::FailedOnRightRows => true,
        };
        if is_settled {
            self.unsettled.remove(&position);
        } else {
            self.unsettled.insert(position);
        }
    }

    fn is_settled_before(&self, position: u64) -> bool {
        self.unsettled
            .first()
            .is_none_or(|&unsettled| unsettled >= position)
    }

    /// The event leaves other rows than before: whoever read one of them runs again.
    fn replace_writes(
        &mut self,
        position: u64,
        before: &[(CellId, Version)],
        now: &[(CellId, Version)],
    ) {
        let mut changed = Vec::new();
        for &(id, _) in before {
            if !now.iter().any(|&(cell, _)| cell == id) {
                self.cell(id).written_by.remove(&position);
                changed.push(id);
            }
        }
        for &(id, version) in now {
            if self.cell(id).written_by.insert(position, version) != Some(version) {
                changed.push(id);
            }
        }
        for id in changed {
            for reader in self.finished_readers(id, position) {
                if !self.saw_right_rows(reader) {
                    self.make_ready(reader);
                }
            }
        }
    }

    /// The nearest event before it that isn't done and read a row it read as well, of those
    /// that who reads them writes, for one that ended early: until that event is done, what this
    /// one reads there may lead it to rows it doesn't need.
    fn unfinished_rewriter(&self, position: u64) -> Option<(u64, CellId)> {
        let RunRecord { reads, end, .. } = &self.events[self.index_of(position)].last_run;
        if *end != RunEnd::AskedForMissingRows {
            return None;
        }
        reads
            .iter()
            .filter_map(|&(id, _)| {
                let CellId(number) = id;
                let cell = &self.cells[number as usize];
                let (true, Some(&reader)) = (
                    cell.is_rewritten,
                    cell.read_by.range(..position).next_back(),
                ) else {
                    return None;
                };
                let is_done = self.events[self.index_of(reader)].state == EventState::Finished;
                (!is_done).then_some((reader, id))
            })
            .max()
    }

    fn wake_waiting(&mut self, position: u64) {
        for waiting in std::mem::take(&mut self.event(position).waited_for_by) {
            if self.event(waiting).state == EventState::WaitingForEvent {
                self.make_ready(waiting);
            }
        }
    }

    /// The events it read from ran again, and left the same rows.
    fn is_right_after_all(&self, position: u64) -> bool {
        let RunRecord { reads, end, .. } = &self.events[self.index_of(position)].last_run;
        *end == RunEnd::Over
            && self.saw_right_rows(position)
            && reads.iter().all(|&(cell, _)| {
                self.last_writer(cell, position).is_none_or(|writer| {
                    self.events[self.index_of(writer)].state == EventState::Finished
                })
            })
    }

    /// The events done that read what the one at `position` leaves in the cell, or left.
    fn finished_readers(&self, CellId(id): CellId, position: u64) -> Vec<u64> {
        let cell = &self.cells[id as usize];
        let next_writer = cell
            .written_by
            .range(position + 1..)
            .next()
            .map_or(u64::MAX, |(&writer, _)| writer);
        let readers = cell.read_by.range(position + 1..=next_writer).copied();
        readers
            .filter(|&reader| {
                matches!(
                    self.events[self.index_of(reader)].state,
                    EventState::Finished | EventState::FailedOnRightRows
                )
            })
            .collect()
    }
}

/// `started` is in the order of positions.
fn is_among<R>(started: &[RunToStart<R>], position: u64) -> bool {
    started
        .binary_search_by_key(&position, |run| run.position)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, VecDeque};

    use proptest::prelude::*;

    use super::{CellId, EventRuns, Front, RowsSeen, RunEnd, RunRecord, RunToStart, Version};

    /// A handler over `CELLS` rows of one number each.
    #[derive(Clone, Debug)]
    enum Step {
        Read(usize),
        /// The row the sum of what it read so far names.
        ReadNamed(usize),
        /// Writes that sum and one more, where the sum isn't a multiple of the number.
        Write(usize, u64),
    }
    const CELLS: usize = 6;

    fn step() -> impl Strategy<Value = Step> {
        prop_oneof![
            (0..CELLS).prop_map(Step::Read),
            (0..CELLS).prop_map(Step::ReadNamed),
            (0..CELLS, 1..4_u64).prop_map(|(cell, unless)| Step::Write(cell, unless)),
        ]
    }

    /// Runs the handler. `read` is None where the row isn't at hand, which ends the run.
    fn run(steps: &[Step], read: impl Fn(usize) -> Option<u64>) -> (RunRecord, Vec<(usize, u64)>) {
        let mut record = RunRecord::default();
        let mut written: Vec<(usize, u64)> = Vec::new();
        let mut sum = 0_u64;
        for step in steps {
            let cell = match *step {
                Step::Write(cell, unless) => {
                    if !sum.is_multiple_of(unless + 1) || unless == 1 {
                        written.retain(|&(other, _)| other != cell);
                        written.push((cell, sum % 1_000 + 1));
                    }
                    continue;
                }
                Step::Read(cell) => cell,
                Step::ReadNamed(cell) => {
                    (cell + usize::try_from(sum % 7).expect("below 7")) % CELLS
                }
            };
            let id = CellId(u32::try_from(cell).expect("a few cells"));
            if let Some(&(_, own)) = written.iter().find(|&&(other, _)| other == cell) {
                sum += own;
            } else if let Some(value) = read(cell) {
                sum += value;
                if !record.reads.iter().any(|&(other, _)| other == id) {
                    record.reads.push((id, Version(u128::from(value))));
                }
            } else {
                record.misses.push(id);
                record.end = RunEnd::AskedForMissingRows;
                break;
            }
        }
        record.writes = written
            .iter()
            .map(|&(cell, value)| {
                let id = CellId(u32::try_from(cell).expect("a few cells"));
                (id, Version(u128::from(value)))
            })
            .collect();
        (record, written)
    }

    fn value_of(Version(version): Version) -> u64 {
        u64::try_from(version).expect("versions of the test are its values")
    }

    /// What JavaScript was told and hasn't done yet.
    enum Told {
        Run(RunToStart<()>),
        ForgetRows,
    }

    struct Pace {
        /// Events JavaScript is told to run and hasn't yet, at most.
        at_a_time: usize,
        /// Those it runs before it hands over.
        a_turn: usize,
        /// Turns a row takes to come from storage.
        late: usize,
        /// Of eight times so many rows, one has left memory by the time it is asked for, and after so
        /// many turns JavaScript lets go of its rows.
        forgets: usize,
    }

    /// Handles the events at that pace. Returns the rows left and how many runs it took.
    fn handle(handlers: &[Vec<Step>], pace: &Pace) -> (Vec<u64>, usize) {
        let mut runs = EventRuns::default();
        for _ in 0..CELLS {
            runs.add_cell();
        }
        runs.add_events(handlers.len() as u64);
        let mut in_javascript: HashMap<usize, u64> = HashMap::new();
        let mut asked: Vec<(usize, CellId)> = Vec::new();
        let mut told: VecDeque<Told> = VecDeque::new();
        let mut looked_up = 0;
        let mut count = 0;
        for turn in 1.. {
            assert!(turn < 5_000, "it never ends");
            let left_to_run = told
                .iter()
                .filter(|told| matches!(told, Told::Run(_)))
                .count();
            let started = runs.start_runs(
                pace.at_a_time.saturating_sub(left_to_run),
                u64::MAX,
                |_, writer, _| {
                    looked_up = (looked_up * 25_173 + 13_849) % 65_536;
                    (writer.is_some() || looked_up / 64 % (pace.forgets * 8) != 0).then_some(())
                },
            );
            told.extend(started.runs.into_iter().map(Told::Run));
            asked.extend(
                started
                    .wanted
                    .iter()
                    .map(|&(cell, _)| (turn + pace.late, cell)),
            );
            if turn % pace.forgets == 0 {
                runs.javascript_forgets_rows();
                told.push_back(Told::ForgetRows);
            }
            let mut ran = 0;
            while ran < pace.a_turn {
                let start = match told.pop_front() {
                    Some(Told::Run(start)) => start,
                    Some(Told::ForgetRows) => {
                        in_javascript.clear();
                        continue;
                    }
                    None => break,
                };
                ran += 1;
                for &(CellId(cell), version, ()) in &start.rows {
                    in_javascript.insert(cell as usize, value_of(version));
                }
                let position = usize::try_from(start.position).expect("a few events");
                if start.sees == RowsSeen::ItsOwnAndAnswers {
                    for (cell, initial) in (0..).map(CellId).zip(10..).take(CELLS) {
                        runs.row_arrived(cell, Version(initial));
                    }
                }
                let (record, written) = run(&handlers[position], |cell| match start.sees {
                    RowsSeen::AtHand => in_javascript.get(&cell).copied(),
                    RowsSeen::OnlyItsOwn => {
                        let mut own = start.rows.iter();
                        own.find(|(CellId(own), ..)| *own as usize == cell)
                            .map(|&(_, version, ())| value_of(version))
                    }
                    RowsSeen::ItsOwnAndAnswers => runs.cells[cell].stored.map(value_of),
                });
                // What a run that ended early wrote is dropped with it.
                if record.misses.is_empty() {
                    in_javascript.extend(written);
                }
                for cell in runs.finish_run(start.position, record) {
                    asked.push((turn + pace.late, cell));
                }
            }
            count += ran;
            let (arrived, waiting) = asked.into_iter().partition(|&(at, _)| at <= turn);
            asked = waiting;
            for (_, cell) in arrived {
                let CellId(id) = cell;
                runs.row_arrived(cell, Version(u128::from(id) + 10));
            }
            while matches!(runs.store_front(), Front::Stored(_)) {}
            if runs.front() == handlers.len() as u64 {
                break;
            }
        }
        let left = runs
            .cells
            .iter()
            .zip(10..)
            .map(|(cell, initial)| cell.stored.map_or(initial, value_of))
            .collect();
        (left, count)
    }

    fn handle_in_order(handlers: &[Vec<Step>]) -> Vec<u64> {
        let mut rows: Vec<u64> = (10..).take(CELLS).collect();
        for steps in handlers {
            let (_, written) = run(steps, |cell| Some(rows[cell]));
            for (cell, value) in written {
                rows[cell] = value;
            }
        }
        rows
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2_000))]
        #[test]
        fn leaves_what_handling_the_events_in_order_does(
            handlers in prop::collection::vec(prop::collection::vec(step(), 0..7), 1..40),
            at_a_time in 1..50_usize,
            a_turn in 1..30_usize,
            late in 0..4_usize,
            forgets in 2..40_usize,
        ) {
            let pace = Pace { at_a_time, a_turn, late, forgets };
            prop_assert_eq!(handle(&handlers, &pace).0, handle_in_order(&handlers));
        }
    }

    #[test]
    fn runs_an_event_once_where_its_rows_are_at_hand_and_few_times_where_they_name_others() {
        let events = 1_000;
        // A hundred at a time, of which those of the first four turns wait for storage.
        let pace = Pace {
            at_a_time: 100,
            a_turn: 100,
            late: 3,
            forgets: 1_000_000,
        };
        let count = |steps: Vec<Step>| handle(&vec![steps; events], &pace).1;
        let counter = vec![Step::Read(0), Step::Write(0, 1)];
        // Each row names the next, and every event changes all of them.
        let chain = vec![
            Step::Read(0),
            Step::ReadNamed(1),
            Step::ReadNamed(2),
            Step::Write(0, 1),
            Step::Write(1, 1),
            Step::Write(2, 1),
        ];
        assert_eq!((count(counter), count(chain)), (1_400, 2_200));
    }
}
