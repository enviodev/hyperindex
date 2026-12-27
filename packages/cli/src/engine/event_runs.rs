//! Which events JavaScript runs next, and which of their runs count.
//!
//! JavaScript runs handlers on the rows it has, whatever version of them, and hands over
//! what a run did in one go: the version of each row it read, the rows it wrote and those
//! it had none of. Nothing of the run is left there. Here it is compared with what handling
//! the events one after another would have shown it. A run that saw something else, or missed
//! something, is forgotten, and its event runs again once what it needs is known.
//!
//! So how many threads run handlers, and in which order, changes nothing about the result.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// A row by its table and id, or anything else a run can read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// What a cell holds, by a hash of it: a run that read a row equal to the right one is right.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Version(pub(crate) u128);

/// What one run did. A read of what the run wrote itself is none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct RunRecord {
    pub(crate) reads: Vec<(CellId, Version)>,
    /// The last of each cell.
    pub(crate) writes: Vec<(CellId, Version)>,
    /// What it asked for that JavaScript didn't have, which ended it.
    pub(crate) misses: Vec<CellId>,
}

/// An event to run, once JavaScript has `rows`: those its last run asked for that
/// JavaScript has another version of, or none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RunToStart {
    pub(crate) position: u64,
    pub(crate) rows: Vec<(CellId, Version)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EventState {
    ReadyToRun,
    Running,
    WaitingForRows {
        missing: u32,
    },
    /// The last event before it that writes a row it reads has to run first.
    WaitingForEvent,
    /// It saw what the events before it leave, as far as they ran.
    Finished,
}

#[derive(Debug)]
struct Event {
    state: EventState,
    /// Of its last run, whether that counts or not: the next is likely to do the same.
    last_run: RunRecord,
    /// Later events that wait for it.
    waited_for_by: Vec<u64>,
}

#[derive(Debug, Default)]
struct Cell {
    /// As the last stored event left it. None as long as nobody read it from storage.
    stored: Option<Version>,
    /// What the events not stored yet leave in it.
    written_by: BTreeMap<u64, Version>,
    read_by: BTreeSet<u64>,
    wanted_by: Vec<u64>,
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
}

impl EventRuns {
    pub(crate) fn add_events(&mut self, count: u64) {
        for _ in 0..count {
            self.ready.insert(self.front + self.events.len() as u64);
            self.events.push_back(Event {
                state: EventState::ReadyToRun,
                last_run: RunRecord::default(),
                waited_for_by: Vec::new(),
            });
        }
    }

    pub(crate) fn add_cell(&mut self) -> CellId {
        let id = u32::try_from(self.cells.len()).expect("fewer than 2^32 rows in memory");
        self.cells.push(Cell::default());
        CellId(id)
    }

    /// The nearest events to run, at most `most`, none past `until`.
    pub(crate) fn start_runs(&mut self, most: usize, until: u64) -> Vec<RunToStart> {
        let mut started: Vec<RunToStart> = Vec::new();
        while started.len() < most {
            let Some(position) = self.ready.first().copied().filter(|&next| next <= until) else {
                break;
            };
            self.ready.remove(&position);
            if let Some(writer) = self.unfinished_writer(position, &started) {
                self.event(position).state = EventState::WaitingForEvent;
                self.event(writer).waited_for_by.push(position);
                continue;
            }
            let RunRecord { reads, misses, .. } = &self.event(position).last_run;
            let asked: Vec<CellId> = reads
                .iter()
                .map(|&(cell, _)| cell)
                .chain(misses.iter().copied())
                .collect();
            let mut rows = Vec::new();
            for id in asked {
                let writer = self.last_writer(id, position);
                // JavaScript has that run's row by then: it runs these in order.
                if writer.is_some_and(|writer| is_among(&started, writer)) {
                    continue;
                }
                let Some(version) = self.version_before(id, position) else {
                    continue;
                };
                let cell = self.cell(id);
                if cell.in_javascript != Some(version) {
                    cell.in_javascript = Some(version);
                    rows.push((id, version));
                }
            }
            self.event(position).state = EventState::Running;
            started.push(RunToStart { position, rows });
        }
        started
    }

    /// Takes what the run of the event did. Returns the cells to bring from storage for it.
    pub(crate) fn finish_run(&mut self, position: u64, record: RunRecord) -> Vec<CellId> {
        if position < self.front || self.event(position).state != EventState::Running {
            return Vec::new();
        }
        let is_over = record.misses.is_empty();
        // What was sent for one run may have come after another wrote the row, so what the runs
        // saw tells better which version JavaScript has.
        for &(cell, version) in &record.reads {
            self.cell(cell).in_javascript = Some(version);
        }
        if is_over {
            for &(cell, version) in &record.writes {
                self.cell(cell).in_javascript = Some(version);
            }
        }
        let before = std::mem::replace(&mut self.event(position).last_run, record);
        for (cell, _) in before.reads {
            self.cell(cell).read_by.remove(&position);
        }
        let RunRecord {
            reads,
            writes,
            misses,
        } = self.event(position).last_run.clone();
        for &(cell, _) in &reads {
            self.cell(cell).read_by.insert(position);
        }
        // What a run that ended early wrote so far is no word on what the event leaves. Until
        // it runs again, its last whole run tells which events are to wait for it.
        if is_over {
            self.replace_writes(position, &before.writes, &writes);
        } else {
            self.event(position).last_run.writes = before.writes;
        }
        let mut wanted = Vec::new();
        let mut missing = 0;
        // A row it read may be one only a later event left so far.
        for cell in reads.iter().map(|&(cell, _)| cell).chain(misses) {
            if self.version_before(cell, position).is_none() {
                if self.cell(cell).wanted_by.is_empty() {
                    wanted.push(cell);
                }
                self.cell(cell).wanted_by.push(position);
                missing += 1;
            }
        }
        if missing > 0 {
            self.event(position).state = EventState::WaitingForRows { missing };
        } else if is_over && self.saw_right_rows(position) {
            self.event(position).state = EventState::Finished;
        } else {
            self.make_ready(position);
        }
        if is_over {
            for waiting in std::mem::take(&mut self.event(position).waited_for_by) {
                if self.event(waiting).state == EventState::WaitingForEvent {
                    self.make_ready(waiting);
                }
            }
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

    /// Stores the events at the front whose runs count. Returns the position of the next.
    pub(crate) fn store_finished(&mut self) -> u64 {
        while self
            .events
            .front()
            .is_some_and(|event| event.state == EventState::Finished)
        {
            let position = self.front;
            let RunRecord { reads, writes, .. } = std::mem::take(&mut self.events[0].last_run);
            for (cell, _) in reads {
                self.cell(cell).read_by.remove(&position);
            }
            for (cell, version) in writes {
                let cell = self.cell(cell);
                cell.written_by.remove(&position);
                cell.stored = Some(version);
            }
            self.events.pop_front();
            self.front += 1;
        }
        self.front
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
    fn unfinished_writer(&self, position: u64, started: &[RunToStart]) -> Option<u64> {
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
        self.event(position).state = EventState::ReadyToRun;
        self.ready.insert(position);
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
            let cell = self.cell(id);
            let next_writer = cell
                .written_by
                .range(position + 1..)
                .next()
                .map_or(u64::MAX, |(&writer, _)| writer);
            let readers: Vec<u64> = cell
                .read_by
                .range(position + 1..=next_writer)
                .copied()
                .collect();
            for reader in readers {
                if self.event(reader).state == EventState::Finished && !self.saw_right_rows(reader)
                {
                    self.make_ready(reader);
                }
            }
        }
    }
}

/// `started` is in the order of positions.
fn is_among(started: &[RunToStart], position: u64) -> bool {
    started
        .binary_search_by_key(&position, |run| run.position)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use proptest::prelude::*;

    use super::{CellId, EventRuns, RunRecord, Version};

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

    /// Handles the events with several at a time and rows that take a while. Returns the
    /// rows left and how many runs it took.
    fn handle(handlers: &[Vec<Step>], at_a_time: usize, late: usize) -> (Vec<u64>, usize) {
        let mut runs = EventRuns::default();
        for _ in 0..CELLS {
            runs.add_cell();
        }
        runs.add_events(handlers.len() as u64);
        let mut in_javascript: HashMap<usize, u64> = HashMap::new();
        let mut asked: Vec<(usize, CellId)> = Vec::new();
        let mut count = 0;
        for turn in 0.. {
            assert!(turn < 2_000, "it never ends");
            let started = runs.start_runs(at_a_time, u64::MAX);
            for start in started {
                count += 1;
                for (CellId(cell), version) in start.rows {
                    in_javascript.insert(cell as usize, value_of(version));
                }
                let position = usize::try_from(start.position).expect("a few events");
                let (record, written) = run(&handlers[position], |cell| {
                    in_javascript.get(&cell).copied()
                });
                // What a run that ended early wrote is dropped with it.
                if record.misses.is_empty() {
                    in_javascript.extend(written);
                }
                for cell in runs.finish_run(start.position, record) {
                    asked.push((turn + late, cell));
                }
            }
            let (arrived, waiting) = asked.into_iter().partition(|&(at, _)| at <= turn);
            asked = waiting;
            for (_, cell) in arrived {
                let CellId(id) = cell;
                runs.row_arrived(cell, Version(u128::from(id) + 10));
            }
            if runs.store_finished() == handlers.len() as u64 {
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
            late in 0..4_usize,
        ) {
            prop_assert_eq!(handle(&handlers, at_a_time, late).0, handle_in_order(&handlers));
        }
    }

    #[test]
    fn runs_an_event_once_where_its_rows_are_at_hand_and_few_times_where_they_name_others() {
        let events = 1_000;
        // A hundred at a time, of which those of the first four turns wait for storage.
        let count = |steps: Vec<Step>| handle(&vec![steps; events], 100, 3).1;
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
