//! Which events JavaScript runs next, and which of their runs count.
//!
//! JavaScript runs handlers on the rows it has, whatever version of them, and hands over
//! what a run did in one go: the version of each row it read, the rows it wrote and those
//! it had none of. Nothing of the run is left there. Here it is compared with what handling
//! the events one after another would have shown it. A run that saw something else, or missed
//! something, is forgotten, and its event runs again once what it needs is known.
//!
//! So how many threads run handlers, and in which order, changes nothing about the result.
//!
//! Events run one after another, each once every event before it ran to its end on the rows
//! those left, need no such comparison. Whoever runs them says from which to which it did, and
//! what the last of them left.

use std::collections::{BTreeSet, HashSet, VecDeque};

/// A row by its table and id, or anything else a run can read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// What a cell holds, by a hash of it: a run that read a row equal to the right one is right.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Version(pub(crate) [u64; 2]);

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
    /// It never ran, as far as told: JavaScript starts such events by itself.
    Fresh,
    /// The rows its last run asked for are there.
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

impl EventState {
    /// What the event leaves is as its last run did, or will be as the one that goes on does.
    fn is_settled(self) -> bool {
        matches!(
            self,
            EventState::Running {
                on_settled_rows: true
            } | EventState::Finished
                | EventState::FailedOnRightRows
        )
    }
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
            state: EventState::Fresh,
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

/// Events in order, each with what it has to do with a row. Most often there are few, and the
/// first goes as it is stored.
#[derive(Debug)]
struct ByEvent<T>(VecDeque<(u64, T)>);

impl<T> Default for ByEvent<T> {
    fn default() -> ByEvent<T> {
        ByEvent(VecDeque::new())
    }
}

impl<T: Copy + PartialEq> ByEvent<T> {
    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn place_of(&self, position: u64) -> Result<usize, usize> {
        match self.0.back() {
            Some(&(last, _)) if last >= position => {
                self.0.binary_search_by_key(&position, |&(event, _)| event)
            }
            _ => Err(self.0.len()),
        }
    }

    /// The last before `position`.
    fn before(&self, position: u64) -> Option<(u64, T)> {
        let (Ok(place) | Err(place)) = self.place_of(position);
        self.0.get(place.checked_sub(1)?).copied()
    }

    /// Those after `position`.
    fn after(&self, position: u64) -> impl Iterator<Item = u64> {
        let (Ok(place) | Err(place)) = self.place_of(position + 1);
        self.0.range(place..).map(|&(event, _)| event)
    }

    /// Returns whether there was something else, or nothing.
    fn insert(&mut self, position: u64, what: T) -> bool {
        match self.place_of(position) {
            Ok(place) => std::mem::replace(&mut self.0[place].1, what) != what,
            Err(place) => {
                self.0.insert(place, (position, what));
                true
            }
        }
    }

    fn remove(&mut self, position: u64) {
        if let Ok(place) = self.place_of(position) {
            self.0.remove(place);
        }
    }
}

#[derive(Debug, Default)]
struct Cell {
    /// As the last stored event left it. None as long as nobody read it from storage.
    stored: Option<Version>,
    /// What the events not stored yet leave in it.
    written_by: ByEvent<Version>,
    read_by: ByEvent<()>,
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
    /// The position of the first event that never ran. None after it did either.
    fresh_from: u64,
    ready: BTreeSet<u64>,
    stale: BTreeSet<u64>,
    /// The first event that may leave other rows than its last run did, or never ran.
    settled_until: u64,
    /// JavaScript lacks rows that events before this one left, and finds older ones in memory
    /// as long as those aren't stored.
    rows_lost_before: u64,
    /// How many events ran and aren't finished.
    unfinished: usize,
}

impl EventRuns {
    pub(crate) fn add_events(&mut self, count: u64) {
        for _ in 0..count {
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
            fresh_from: front,
            settled_until: front,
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

    pub(crate) fn settled_until(&self) -> u64 {
        self.settled_until
    }

    pub(crate) fn fresh_from(&self) -> u64 {
        self.fresh_from
    }

    pub(crate) fn end(&self) -> u64 {
        self.front + self.events.len() as u64
    }

    /// The rows JavaScript is to let go of before it goes on with the events that never ran, one
    /// after another in order. `front_heard` is the front as it had heard before it did what it
    /// handed over last. None where an event before those isn't done, or where a run since may
    /// have found a row as it was: JavaScript lacks what one not stored left, or did as it ran.
    pub(crate) fn wrong_rows_at_hand(
        &self,
        front_heard: u64,
        at_hand: impl Fn(CellId) -> Option<Version>,
    ) -> Option<Vec<CellId>> {
        if self.unfinished > 0 || front_heard < self.rows_lost_before {
            return None;
        }
        let mut wrong = Vec::new();
        for (id, cell) in (0..).map(CellId).zip(&self.cells) {
            let is_stored = cell.written_by.is_empty();
            match at_hand(id) {
                Some(version) if self.version_before(id, self.fresh_from) == Some(version) => {}
                Some(_) if is_stored => wrong.push(id),
                None if is_stored => {}
                Some(_) | None => return None,
            }
        }
        Some(wrong)
    }

    /// JavaScript let go of every row it had.
    pub(crate) fn rows_are_forgotten(&mut self) {
        self.rows_lost_before = self.fresh_from;
    }

    /// JavaScript started the event by itself.
    pub(crate) fn started(&mut self, position: u64) {
        while self.fresh_from <= position {
            let fresh = self.fresh_from;
            self.fresh_from += 1;
            self.unfinished += 1;
            let on_settled_rows = self.is_settled_before(fresh);
            self.set_state(fresh, EventState::Running { on_settled_rows });
        }
    }

    /// The event ran as the next of a stretch in order, with every event before it done.
    pub(crate) fn runs_in_its_turn(&mut self, position: u64) {
        self.event(position).runs_at_front += 1;
    }

    /// Each event of these ran to its end once every one before it had, on the rows those
    /// left. `writes` are the last of each row, with the event that made it.
    pub(crate) fn finish_in_order(
        &mut self,
        from: u64,
        until: u64,
        writes: &[(u64, CellId, Version)],
    ) {
        self.started(until);
        let mut before: Vec<(u64, RunRecord)> = Vec::new();
        for position in from..=until {
            let last_run = std::mem::take(&mut self.event(position).last_run);
            if last_run != RunRecord::default() {
                for &(cell, _) in &last_run.reads {
                    self.cell(cell).read_by.remove(position);
                }
                before.push((position, last_run));
            }
            self.set_state(position, EventState::Finished);
        }
        for &(position, cell, version) in writes {
            self.event(position).last_run.writes.push((cell, version));
            self.cell(cell).in_javascript = Some(version);
        }
        for (position, last_run) in before {
            let now = self.event(position).last_run.writes.clone();
            self.replace_writes(position, &last_run.writes, &now);
        }
        for &(position, cell, version) in writes {
            if self.cell(cell).written_by.insert(position, version) {
                self.rerun_misled_readers(cell, position);
            }
        }
        for position in from..=until {
            self.wake_waiting(position);
        }
    }

    pub(crate) fn is_front_done(&self) -> bool {
        self.events
            .front()
            .is_some_and(|event| event.state == EventState::Finished)
    }

    /// The nearest event that waits for nothing but a turn to run, where JavaScript may start
    /// those that never ran up to the one at `may_start_until`.
    pub(crate) fn next_ready(&self, may_start_until: u64) -> Option<u64> {
        let fresh = self.fresh_from.max(may_start_until + 1);
        let fresh = Some(fresh).filter(|&fresh| fresh < self.end());
        self.ready.first().copied().or(fresh)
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

    /// The nearest events to run again, at most `most`, none past `until`. `row_of` finds the row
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
        let mut asked: Vec<CellId> = Vec::new();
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
            let cells = reads.iter().map(|&(cell, _)| cell);
            asked.clear();
            asked.extend(cells.chain(misses.iter().copied()));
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
            for &id in &asked {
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
            self.cell(cell).read_by.remove(position);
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
            cell.read_by.insert(position, ());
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
            EventState::Fresh
            | EventState::ReadyToRun
            | EventState::Stale
            | EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::WaitingForEvent => return Front::NotYet,
        }
        let RunRecord { reads, writes, .. } = std::mem::take(&mut self.events[0].last_run);
        for (cell, _) in reads {
            self.cell(cell).read_by.remove(position);
        }
        for &(cell, version) in &writes {
            let cell = self.cell(cell);
            cell.written_by.remove(position);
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
        let (writer, _) = self.cells[id as usize].written_by.before(position)?;
        Some(writer)
    }

    /// What the events before `position` leave in the cell, as far as they ran.
    fn version_before(&self, CellId(id): CellId, position: u64) -> Option<Version> {
        let cell = &self.cells[id as usize];
        cell.written_by
            .before(position)
            .map(|(_, version)| version)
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
        self.unfinished += usize::from(before == EventState::Finished);
        self.unfinished -= usize::from(state == EventState::Finished);
        match before {
            EventState::ReadyToRun => self.ready.remove(&position),
            EventState::Stale => self.stale.remove(&position),
            EventState::Fresh
            | EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::WaitingForEvent
            | EventState::WaitingForItsTurn
            | EventState::Finished
            | EventState::FailedOnRightRows => false,
        };
        if state == EventState::ReadyToRun {
            self.ready.insert(position);
        } else if state == EventState::Stale {
            self.stale.insert(position);
        }
        if !state.is_settled() {
            self.settled_until = self.settled_until.min(position);
        } else if position == self.settled_until {
            while self.settled_until < self.fresh_from
                && self.events[self.index_of(self.settled_until)]
                    .state
                    .is_settled()
            {
                self.settled_until += 1;
            }
        }
    }

    fn is_settled_before(&self, position: u64) -> bool {
        self.settled_until >= position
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
                self.cell(id).written_by.remove(position);
                changed.push(id);
            }
        }
        for &(id, version) in now {
            if self.cell(id).written_by.insert(position, version) {
                changed.push(id);
            }
        }
        for id in changed {
            self.rerun_misled_readers(id, position);
        }
    }

    /// The event leaves something else in the cell than before.
    fn rerun_misled_readers(&mut self, id: CellId, position: u64) {
        for reader in self.finished_readers(id, position) {
            if !self.saw_right_rows(reader) {
                self.make_ready(reader);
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
                let (true, Some((reader, ()))) = (cell.is_rewritten, cell.read_by.before(position))
                else {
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
        let next_writer = cell.written_by.after(position).next();
        let readers = cell.read_by.after(position);
        let readers =
            readers.take_while(|&reader| next_writer.is_none_or(|writer| reader <= writer));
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
    use std::cell::RefCell;
    use std::collections::{BTreeMap, HashMap, VecDeque};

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
                    record.reads.push((id, version(value)));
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
                (id, version(value))
            })
            .collect();
        (record, written)
    }

    /// Versions of the test are its values.
    fn version(value: u64) -> Version {
        Version([0, value])
    }

    fn value_of(Version([_, value]): Version) -> u64 {
        value
    }

    /// What JavaScript was told and hasn't done yet.
    enum Told {
        Run(RunToStart<()>),
        ForgetRows,
    }

    #[derive(Clone, Copy)]
    struct Pace {
        /// Events that never ran JavaScript may start past those it told of.
        ahead: usize,
        /// Those it runs before it hands over.
        a_turn: usize,
        /// Turns a row takes to come from storage.
        late: usize,
        /// Of eight times so many rows, one has left memory by the time it is asked for, and after so
        /// many turns JavaScript lets go of its rows.
        forgets: usize,
        /// The events of a batch: they are stored once its last one ran in order.
        a_batch: usize,
        /// Turns until what JavaScript handed over is taken in, while it goes on.
        behind: usize,
        /// Of so many runs out of order, one looks in memory for rows not at hand.
        finds: usize,
    }

    /// What JavaScript hands over of what it did, in order.
    enum Did {
        Start { position: u64, in_its_turn: bool },
        Finish(u64, RunRecord),
        RunInOrder(u64, u64, Vec<(u64, CellId, Version)>),
        Find(CellId, Version),
        ForgetRows,
    }

    struct HandedOver {
        turn: usize,
        did: Vec<Did>,
        /// The front as far as it had heard before it did that.
        front: u64,
        rows: HashMap<usize, u64>,
    }

    /// JavaScript's rows, and how it runs handlers on them.
    #[derive(Default)]
    struct JavaScript {
        rows: HashMap<usize, u64>,
        /// The event after which each row at hand was written.
        written_at: HashMap<usize, u64>,
        told: VecDeque<Told>,
        did: Vec<Did>,
        front: u64,
        next_fresh: u64,
        may_start_before: u64,
        /// The first event of the stretch it runs in order, and what that left so far.
        in_order_from: Option<u64>,
        changed: BTreeMap<usize, (u64, u64)>,
        /// The turn it last did anything but run the next event.
        irregular_in: usize,
        runs: usize,
        runs_in_order: usize,
    }

    impl JavaScript {
        fn end_stretch(&mut self, until: u64) {
            let Some(from) = self.in_order_from.take() else {
                return;
            };
            let changed = std::mem::take(&mut self.changed);
            if until > from {
                let writes = changed.into_iter().map(|(cell, (position, value))| {
                    let cell = CellId(u32::try_from(cell).expect("a few cells"));
                    (position, cell, version(value))
                });
                self.did
                    .push(Did::RunInOrder(from, until - 1, writes.collect()));
            }
        }

        /// Runs the next event it may. Returns whether there was one. `in_memory` has the rows
        /// as the last event stored so far left them.
        fn step(
            &mut self,
            in_memory: &[Option<u64>],
            handlers: &[Vec<Step>],
            pace: &Pace,
            turn: usize,
        ) -> bool {
            let told = loop {
                match self.told.pop_front() {
                    Some(Told::Run(start)) => break Some(start),
                    Some(Told::ForgetRows) => {
                        self.end_stretch(self.next_fresh);
                        self.rows.clear();
                        self.did.push(Did::ForgetRows);
                        self.irregular_in = turn;
                    }
                    None => break None,
                }
            };
            let start = match told {
                Some(start) => {
                    assert!(
                        self.in_order_from.is_none(),
                        "an event before is to run again"
                    );
                    self.irregular_in = turn;
                    start
                }
                None if self.next_fresh < self.may_start_before => {
                    self.next_fresh += 1;
                    RunToStart {
                        position: self.next_fresh - 1,
                        rows: Vec::new(),
                        sees: RowsSeen::AtHand,
                    }
                }
                None => return false,
            };
            self.runs += 1;
            for &(CellId(cell), version, ()) in &start.rows {
                self.rows.insert(cell as usize, value_of(version));
                self.written_at.insert(cell as usize, 0);
            }
            let position = usize::try_from(start.position).expect("a few events");
            let finds = self.in_order_from.is_some() || position.is_multiple_of(pace.finds);
            let rows = RefCell::new(&mut self.rows);
            let found = RefCell::new(Vec::new());
            let (record, written) = run(&handlers[position], |cell| match start.sees {
                RowsSeen::AtHand => {
                    let mut rows = rows.borrow_mut();
                    rows.get(&cell).copied().or_else(|| {
                        let row = in_memory[cell].filter(|_| finds)?;
                        let id = CellId(u32::try_from(cell).expect("a few cells"));
                        found.borrow_mut().push(Did::Find(id, version(row)));
                        rows.insert(cell, row);
                        Some(row)
                    })
                }
                RowsSeen::OnlyItsOwn => {
                    let mut own = start.rows.iter();
                    own.find(|(CellId(own), ..)| *own as usize == cell)
                        .map(|&(_, version, ())| value_of(version))
                }
                RowsSeen::ItsOwnAndAnswers => {
                    Some(in_memory[cell].unwrap_or_else(|| initial(cell)))
                }
            });
            self.did.append(&mut found.into_inner());
            let is_over = record.misses.is_empty();
            // What a run that ended early wrote is dropped with it.
            if is_over {
                for &(cell, value) in &written {
                    self.rows.insert(cell, value);
                    self.written_at.insert(cell, start.position);
                }
            }
            let is_in_order = self.in_order_from.is_some();
            if is_in_order {
                if is_over {
                    self.runs_in_order += 1;
                    self.changed.extend(
                        written
                            .into_iter()
                            .map(|(cell, value)| (cell, (start.position, value))),
                    );
                    if (position + 1).is_multiple_of(pace.a_batch) {
                        self.end_stretch(self.next_fresh);
                        self.in_order_from = Some(self.next_fresh);
                    }
                    return true;
                }
                self.end_stretch(start.position);
            }
            if !is_over {
                self.irregular_in = turn;
            }
            self.did.push(Did::Start {
                position: start.position,
                in_its_turn: is_in_order,
            });
            self.did.push(Did::Finish(start.position, record));
            true
        }

        fn hand_over(&mut self, turn: usize) -> HandedOver {
            let is_in_order = self.in_order_from.is_some();
            self.end_stretch(self.next_fresh);
            if is_in_order {
                self.in_order_from = Some(self.next_fresh);
            }
            HandedOver {
                turn,
                did: std::mem::take(&mut self.did),
                front: self.front,
                rows: self.rows.clone(),
            }
        }

        /// Hears that all it did up to the end of a turn counts, with the rows it has wrong.
        fn hear(&mut self, after: usize, position: u64, wrong: Vec<CellId>, turn: usize) {
            let is_since = self.irregular_in <= after;
            if wrong.is_empty() && is_since && self.in_order_from.is_none() {
                self.in_order_from = Some(self.next_fresh);
            }
            for CellId(cell) in wrong {
                let cell = cell as usize;
                let written_at = self.written_at.get(&cell);
                if self.in_order_from.is_none() && written_at.is_none_or(|&at| at < position) {
                    self.rows.remove(&cell);
                    self.irregular_in = turn;
                }
            }
        }
    }

    fn initial(cell: usize) -> u64 {
        cell as u64 + 10
    }

    #[derive(Debug, PartialEq, Eq)]
    struct Handled {
        rows: Vec<u64>,
        runs: usize,
        runs_in_order: usize,
    }

    /// Handles the events at that pace.
    fn handle(handlers: &[Vec<Step>], pace: &Pace) -> Handled {
        let mut runs = EventRuns::default();
        for _ in 0..CELLS {
            runs.add_cell();
        }
        let count = handlers.len() as u64;
        runs.add_events(count);
        let mut javascript = JavaScript::default();
        let mut handed_over: VecDeque<HandedOver> = VecDeque::new();
        let mut asked: Vec<(usize, CellId)> = Vec::new();
        let mut looked_up = 0;
        for turn in 1.. {
            assert!(turn < 5_000, "it never ends");
            let is_taken_in = |handed: &mut HandedOver| handed.turn + pace.behind < turn;
            let mut last = None;
            while let Some(handed) = handed_over.pop_front_if(is_taken_in) {
                for did in handed.did {
                    match did {
                        Did::Start {
                            position,
                            in_its_turn,
                        } => {
                            runs.started(position);
                            if in_its_turn {
                                runs.runs_in_its_turn(position);
                            }
                        }
                        Did::Finish(position, record) => {
                            let cells = runs.finish_run(position, record);
                            asked.extend(cells.into_iter().map(|cell| (turn + pace.late, cell)));
                        }
                        Did::RunInOrder(from, until, writes) => {
                            runs.finish_in_order(from, until, &writes);
                        }
                        Did::Find(cell, version) => runs.row_arrived(cell, version),
                        Did::ForgetRows => runs.rows_are_forgotten(),
                    }
                }
                last = Some((handed.turn, handed.front, handed.rows));
            }
            let (arrived, waiting) = asked.into_iter().partition(|&(at, _)| at <= turn);
            asked = waiting;
            for (_, cell) in arrived {
                let CellId(id) = cell;
                runs.row_arrived(cell, version(initial(id as usize)));
            }
            let a_batch = pace.a_batch as u64;
            let batch_end = (runs.front() / a_batch + 1) * a_batch;
            while runs.front() < batch_end && matches!(runs.store_front(), Front::Stored(_)) {}
            if runs.front() == count {
                break;
            }
            let started = runs.start_runs(pace.a_turn, u64::MAX, |_, writer, _| {
                looked_up = (looked_up * 25_173 + 13_849) % 65_536;
                (writer.is_some() || looked_up / 64 % (pace.forgets * 8) != 0).then_some(())
            });
            let wanted = started.wanted.iter();
            asked.extend(wanted.map(|&(cell, _)| (turn + pace.late, cell)));
            let told = started.runs.into_iter().map(Told::Run);
            javascript.told.extend(told);
            if let Some((after, front, rows)) = last {
                let at_hand = |CellId(cell): CellId| {
                    let row = rows.get(&(cell as usize));
                    row.map(|&row| version(row))
                };
                if let Some(wrong) = runs.wrong_rows_at_hand(front, at_hand) {
                    javascript.hear(after, runs.fresh_from(), wrong, turn);
                }
            }
            if turn % pace.forgets == 0 {
                runs.javascript_forgets_rows();
                javascript.told.push_back(Told::ForgetRows);
            }
            javascript.front = runs.front();
            javascript.may_start_before = (runs.fresh_from() + pace.ahead as u64)
                .max(javascript.may_start_before)
                .min(count);
            let in_memory: Vec<Option<u64>> = runs
                .cells
                .iter()
                .map(|cell| cell.stored.map(value_of))
                .collect();
            for _ in 0..pace.a_turn {
                if !javascript.step(&in_memory, handlers, pace, turn) {
                    break;
                }
            }
            handed_over.push_back(javascript.hand_over(turn));
        }
        let rows = runs.cells.iter().enumerate();
        Handled {
            rows: rows
                .map(|(cell, row)| row.stored.map_or_else(|| initial(cell), value_of))
                .collect(),
            runs: javascript.runs,
            runs_in_order: javascript.runs_in_order,
        }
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
        #![proptest_config(ProptestConfig::with_cases(4_000))]
        #[test]
        fn leaves_what_handling_the_events_in_order_does(
            handlers in prop::collection::vec(prop::collection::vec(step(), 0..7), 1..40),
            ahead in 1..50_usize,
            a_turn in 1..30_usize,
            late in 0..4_usize,
            forgets in 2..40_usize,
            a_batch in 1..20_usize,
            behind in 0..4_usize,
            finds in 1..4_usize,
        ) {
            let pace = Pace { ahead, a_turn, late, forgets, a_batch, behind, finds };
            prop_assert_eq!(handle(&handlers, &pace).rows, handle_in_order(&handlers));
        }
    }

    #[test]
    fn runs_an_event_once_where_its_rows_are_at_hand_and_few_times_where_they_name_others() {
        let events = 1_000;
        // A hundred at a time, of which those of the first turns wait for storage.
        let pace = Pace {
            ahead: 100,
            a_turn: 100,
            late: 3,
            forgets: 1_000_000,
            a_batch: 100,
            behind: 0,
            finds: 3,
        };
        let count = |steps: Vec<Step>| {
            let Handled {
                runs,
                runs_in_order,
                ..
            } = handle(&vec![steps; events], &pace);
            (runs, runs_in_order)
        };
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
        assert_eq!((count(counter), count(chain)), ((1_400, 600), (2_200, 600)));
    }
}
