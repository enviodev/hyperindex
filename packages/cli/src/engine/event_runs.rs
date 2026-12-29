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

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};

/// A row by its table and id, or a filter of a table's rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// What a cell holds, by a hash of it: a run that read a row equal to the right one is right.
/// Of a filter, which rows match. A run that reads one reads each of those rows as well.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Version(pub(crate) [u64; 2]);

/// The version of a filter these rows match, whatever their order.
pub(crate) fn version_of_members(members: impl Iterator<Item = CellId>) -> Version {
    let mut parts = [0_u64; 2];
    for CellId(id) in members {
        // As splitmix64 does, from two places in its sequence. An id is no user's to choose.
        for (part, start) in parts
            .iter_mut()
            .zip([0x9e37_79b9_7f4a_7c15, 0x3c6e_f372_fe94_f82a])
        {
            let mut mixed = (u64::from(id) + 1).wrapping_mul(start);
            mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            *part = part.wrapping_add(mixed ^ (mixed >> 31));
        }
    }
    Version(parts)
}

/// The version of every output of an effect: it never changes once it is there.
pub(crate) const OUTPUT: Version = Version([0; 2]);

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
    /// Which filters match those, as filter and row, as far as anyone asked for them.
    pub(crate) matched: Vec<(CellId, CellId)>,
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
    /// All its last run filtered by.
    pub(crate) answers: Vec<FilterAnswer>,
    pub(crate) sees: RowsSeen,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FilterAnswer {
    pub(crate) filter: CellId,
    /// The rows that match as the events before the run leave them.
    pub(crate) matching: Vec<CellId>,
    /// Those an event from it on may have left so that they match.
    pub(crate) left_later: Vec<CellId>,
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

/// How an event that starts to wait for a cell stands to the others that do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Want {
    /// Storage is to be asked for it, or sooner than it would be.
    IsNearest,
    ComesAfterOthers,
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

/// Where most events wait for outputs that others asked for already, one in so many finds out
/// what is needed, and those after it run once that is there.
#[derive(Debug)]
struct Probing {
    events_per_probe: u64,
    /// Of the first runs that called effects, the share that asked for an output nobody had, along
    /// with those that lacked nothing: then all may as well run.
    share_to_start: f64,
}

const MOST_EVENTS_PER_PROBE: u64 = 16;
/// How much one run counts in that share, and one that lacked nothing.
const PROBE_WEIGHT: f64 = 0.05;
const COMPLETE_PROBE_WEIGHT: f64 = 0.2;

impl Default for Probing {
    fn default() -> Probing {
        Probing {
            events_per_probe: 1,
            share_to_start: 0.5,
        }
    }
}

impl Probing {
    fn learn(&mut self, is_worth_it: bool, weight: f64) {
        self.share_to_start += (f64::from(u8::from(is_worth_it)) - self.share_to_start) * weight;
        if self.share_to_start < 0.25 && self.events_per_probe < MOST_EVENTS_PER_PROBE {
            self.events_per_probe *= 2;
        } else if self.share_to_start > 0.75 && self.events_per_probe > 1 {
            self.events_per_probe /= 2;
        } else {
            return;
        }
        self.share_to_start = 0.5;
    }
}

/// How many events run again at once that read rows changed since. They run one after another,
/// each on what the one before it left. But an event may read other rows this time: then one that
/// is left out may have to run again too, and all those after it with it.
#[derive(Debug)]
struct Reruns {
    from: u64,
    /// No event past so many from there on.
    reach: u64,
    /// The last of them.
    last: u64,
}

const FEWEST_RERUNS: u64 = 16;

/// How many events that read a row are looked through for the last that isn't done.
const MOST_READERS_BEFORE: usize = 32;

impl Default for Reruns {
    fn default() -> Reruns {
        Reruns {
            from: 0,
            reach: u64::MAX,
            last: 0,
        }
    }
}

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
    /// It had every row it asked for, and waits for outputs of effects. That may take long, so it
    /// runs again as soon as a row it read turns out wrong.
    WaitingForOutputs {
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
    is_first_run: bool,
    /// It asked for rows before it was at the front.
    asked_ahead: bool,
    /// On the same rows it asked for others than before.
    asks_at_random: bool,
    /// Its runs go on at outputs that aren't there, as far as they can without.
    awaits_outputs: bool,
    /// Its handler waits for something of its own, while later events change the rows at hand.
    waits_by_itself: bool,
    /// The rows its runs that called effects saw.
    called_on: Option<Vec<(CellId, Version)>>,
    /// One of them saw others than those before.
    called_on_others: bool,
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
            is_first_run: false,
            asked_ahead: false,
            asks_at_random: false,
            awaits_outputs: false,
            waits_by_itself: false,
            called_on: None,
            called_on_others: false,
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

    /// Those before `position`, the last first.
    fn last_before(&self, position: u64) -> impl Iterator<Item = u64> {
        let (Ok(place) | Err(place)) = self.place_of(position);
        self.0.range(..place).rev().map(|&(event, _)| event)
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

    fn has(&self, position: u64) -> bool {
        self.place_of(position).is_ok()
    }

    fn last(&self) -> Option<u64> {
        self.0.back().map(|&(event, _)| event)
    }

    /// Returns whether it was there.
    fn remove(&mut self, position: u64) -> bool {
        let place = self.place_of(position);
        if let Ok(place) = place {
            self.0.remove(place);
        }
        place.is_ok()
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
    filter: Option<Box<Filter>>,
    /// It stands for the output of an effect.
    is_output: bool,
    /// The filters the row matches, as some event or storage left it.
    in_filters: Vec<CellId>,
}

/// Which rows match a filter.
#[derive(Debug, Default)]
struct Filter {
    /// As the last stored event left them. None as long as nobody read it from storage.
    stored: Option<BTreeSet<CellId>>,
    /// The events not stored yet that leave a row so that it matches.
    left_by: BTreeMap<CellId, ByEvent<()>>,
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
    probing: Probing,
    /// The last event that ran for the first time without being named.
    last_probe: u64,
    /// Those left out to run after one, some of which did.
    left_out: BTreeSet<u64>,
    reruns: Reruns,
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

    /// The cell stands for a filter.
    pub(crate) fn make_filter(&mut self, id: CellId) {
        self.cell(id).filter = Some(Box::default());
    }

    pub(crate) fn is_filter(&self, CellId(id): CellId) -> bool {
        self.cells[id as usize].filter.is_some()
    }

    /// The cell stands for the output of an effect, which `row_arrived` tells of.
    pub(crate) fn make_output(&mut self, id: CellId) {
        self.cell(id).is_output = true;
    }

    fn is_output(&self, CellId(id): CellId) -> bool {
        self.cells[id as usize].is_output
    }

    pub(crate) fn output_arrived(&mut self, id: CellId) {
        self.row_arrived(id, OUTPUT);
    }

    /// The event is told the error of an effect in place of the output.
    pub(crate) fn output_failed(&mut self, id: CellId, position: u64) {
        let wanted_by = &mut self.cell(id).wanted_by;
        let before = wanted_by.len();
        wanted_by.retain(|&other| other != position);
        if wanted_by.len() < before {
            self.one_less_missing(position);
        }
    }

    /// Whether the last run of the event may call effects, or the one that goes on.
    ///
    /// One ahead of the front may see rows an earlier event is about to change, and what it
    /// calls an effect with may come of them. That is made up for by what is gained where the
    /// rows are right, once per event: each later run could call with yet another input. So an
    /// event may call as long as its runs see the rows the first that did saw, and otherwise once
    /// no event before it that ran is to change what it read. At the front every row is right.
    pub(crate) fn may_call_effects(&self, position: u64) -> bool {
        let event = &self.events[self.index_of(position)];
        position == self.front
            || !event.asks_at_random && (!event.called_on_others || self.saw_final_rows(position))
    }

    /// The last run of the event left the row so that the filter, asked for only now, matches.
    pub(crate) fn add_match(&mut self, position: u64, filter: CellId, row: CellId) {
        self.event(position).last_run.matched.push((filter, row));
        self.leaves_match(position, filter, row);
    }

    /// Whether no event reads the filter or waits for it.
    pub(crate) fn is_unread(&self, CellId(id): CellId) -> bool {
        let cell = &self.cells[id as usize];
        cell.read_by.is_empty() && cell.wanted_by.is_empty()
    }

    /// What the last run of some event asked for in vain, there by now or not.
    pub(crate) fn missed_cells(&self) -> impl Iterator<Item = CellId> {
        let events = self.events.iter();
        events.flat_map(|event| event.last_run.misses.iter().copied())
    }

    /// Nobody asks for these filters any more.
    pub(crate) fn remove_filters(&mut self, filters: &BTreeSet<CellId>) {
        for &id in filters {
            let Some(filter) = self.cell(id).filter.take() else {
                continue;
            };
            let stored = filter.stored.into_iter().flatten();
            for row in filter.left_by.into_keys().chain(stored) {
                self.cell(row).in_filters.retain(|&other| other != id);
            }
        }
        for event in &mut self.events {
            let matched = &mut event.last_run.matched;
            matched.retain(|(filter, _)| !filters.contains(filter));
        }
    }

    /// The rows some filter may match, by cell.
    pub(crate) fn matching_cells(&self) -> impl Iterator<Item = CellId> {
        let cells = (0..).map(CellId).zip(&self.cells);
        cells
            .filter(|(_, cell)| !cell.in_filters.is_empty())
            .map(|(id, _)| id)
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

    /// JavaScript started the event by itself, and left out those before it that never ran.
    pub(crate) fn started(&mut self, position: u64) {
        if position < self.fresh_from {
            return;
        }
        while self.fresh_from < position {
            let left_out = self.fresh_from;
            self.leaves_fresh();
            let probe = self.last_probe;
            if probe < self.front || self.event(probe).state == EventState::Finished {
                self.set_state(left_out, EventState::ReadyToRun);
            } else {
                self.set_state(left_out, EventState::WaitingForEvent);
                self.event(probe).waited_for_by.push(left_out);
                self.left_out.insert(left_out);
            }
        }
        self.starts_fresh();
        self.last_probe = position;
    }

    fn leaves_fresh(&mut self) {
        self.fresh_from += 1;
        self.unfinished += 1;
    }

    fn starts_fresh(&mut self) {
        let position = self.fresh_from;
        self.leaves_fresh();
        let on_settled_rows = self.is_settled_before(position);
        self.set_state(position, EventState::Running { on_settled_rows });
        self.event(position).is_first_run = true;
    }

    /// Of the events that never ran and are to start ahead, one in so many is.
    pub(crate) fn events_per_probe(&self) -> u64 {
        self.probing.events_per_probe
    }

    pub(crate) fn waits_by_itself(&mut self, position: u64) {
        if position >= self.front {
            self.event(position).waits_by_itself = true;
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
        matched: &[(u64, (CellId, CellId))],
    ) {
        while self.fresh_from <= until {
            self.starts_fresh();
        }
        let mut before: BTreeMap<u64, RunRecord> = BTreeMap::new();
        for position in from..=until {
            let last_run = std::mem::take(&mut self.event(position).last_run);
            if last_run != RunRecord::default() {
                for &(cell, _) in &last_run.reads {
                    self.cell(cell).read_by.remove(position);
                }
                before.insert(position, last_run);
            }
            self.set_state(position, EventState::Finished);
        }
        for &(position, cell, version) in writes {
            self.event(position).last_run.writes.push((cell, version));
            self.cell(cell).in_javascript = Some(version);
        }
        for &(position, matched) in matched {
            self.event(position).last_run.matched.push(matched);
        }
        let mut changed_by: Vec<u64> = writes.iter().map(|&(position, ..)| position).collect();
        changed_by.extend(before.keys());
        changed_by.sort_unstable();
        changed_by.dedup();
        for position in changed_by {
            let now = std::mem::take(&mut self.event(position).last_run);
            let before = before.remove(&position).unwrap_or_default();
            self.replace_writes(position, &before, &now);
            self.event(position).last_run = now;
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

    /// Whether the event at the front waits for rows it asked for before its turn.
    pub(crate) fn is_front_late(&self) -> bool {
        self.events.front().is_some_and(|event| {
            event.asked_ahead && matches!(event.state, EventState::WaitingForRows { .. })
        })
    }

    /// Whether the event at the front waits for rows or outputs.
    pub(crate) fn is_front_waiting(&self) -> bool {
        self.events.front().is_some_and(|event| {
            matches!(
                event.state,
                EventState::WaitingForRows { .. } | EventState::WaitingForOutputs { .. }
            )
        })
    }

    /// Whether an event waits for the outputs of effects, the one at `position`.
    pub(crate) fn is_waiting_for_outputs(&self, position: u64) -> bool {
        self.events
            .get(self.index_of(position))
            .is_some_and(|event| matches!(event.state, EventState::WaitingForOutputs { .. }))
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

    /// The events up to this one run whatever the ones before them found out: what they alone ask
    /// for would come late otherwise.
    pub(crate) fn start_all_until(&mut self, near: u64) {
        while let Some(&position) = self.left_out.first()
            && position <= near
        {
            self.left_out.pop_first();
            if position >= self.front && self.event(position).state == EventState::WaitingForEvent {
                self.make_ready(position);
            }
        }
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
        let mut may_rerun = true;
        while started.len() < most {
            let stale = self.stale.first().copied().filter(|_| may_rerun);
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
            if stale == Some(position) && self.saw_right_rows_after_all(position) {
                match self.event(position).last_run.end {
                    RunEnd::Over => {
                        self.set_state(position, EventState::Finished);
                        self.wake_waiting(position);
                        continue;
                    }
                    RunEnd::AskedForMissingRows => {
                        self.waits_for_outputs(position);
                        continue;
                    }
                    RunEnd::Failed | RunEnd::ReadTooMuch => {}
                }
            }
            if stale == Some(position) && !self.may_rerun(position) {
                may_rerun = false;
                continue;
            }
            let follows = self.unfinished_rewriter(position);
            let is_misled = |&(rewriter, cell): &(u64, CellId)| {
                self.cell_at(cell).misleads && !likely_over.contains(&rewriter)
            };
            let waits_for = self
                .unfinished_writer(position, &started)
                .max(follows.filter(is_misled).map(|(event, _)| event));
            if let Some(event) = waits_for {
                self.set_state(position, EventState::WaitingForEvent);
                self.event(event).waited_for_by.push(position);
                continue;
            }
            let RunRecord { reads, misses, .. } = &self.event(position).last_run;
            let cells = reads.iter().map(|&(cell, _)| cell);
            asked.clear();
            asked.extend(cells.chain(misses.iter().copied()));
            let answers: Vec<FilterAnswer> = asked
                .iter()
                .filter(|&&id| self.is_filter(id))
                .filter_map(|&id| self.answer_of(id, position))
                .collect();
            if !answers.is_empty() {
                // It reads those as well.
                asked.extend(answers.iter().flat_map(|answer| &answer.matching));
                asked.sort_unstable();
                asked.dedup();
            }
            let is_at_front = position == self.front;
            let event = self.event(position);
            let sees = if is_at_front && event.awaits_outputs {
                RowsSeen::ItsOwnAndAnswers
            } else if !is_at_front
                || event.runs_at_front == 0
                    && event.last_run.end != RunEnd::ReadTooMuch
                    && !event.waits_by_itself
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
                // JavaScript keeps every output.
                if self.is_filter(id) || self.is_output(id) {
                    continue;
                }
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
                    if self.wants(id, position) == Some(Want::IsNearest) {
                        wanted.push((id, position));
                    }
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
                answers,
                sees,
            });
        }
        StartedRuns {
            runs: started,
            wanted,
        }
    }

    /// Whether the event, which read a row that changed since, is to run again now. Every one
    /// before it did, as far as they have to.
    fn may_rerun(&mut self, position: u64) -> bool {
        // The rows at hand are others' by the time it goes on, and its turn waits for it.
        if position != self.front && self.event(position).waits_by_itself {
            return false;
        }
        let Reruns { from, reach, last } = self.reruns;
        if position <= last {
            // So many turned out right.
            self.reruns.reach = (2 * position.saturating_sub(from)).max(FEWEST_RERUNS);
            self.reruns.from = position;
        } else if position - from >= reach {
            if last >= self.front && matches!(self.event(last).state, EventState::Running { .. }) {
                return false;
            }
            self.reruns.reach = reach.saturating_mul(2);
            self.reruns.from = position;
        }
        self.reruns.last = position;
        true
    }

    /// Takes what the run of the event did. Returns the cells to bring from storage for it.
    pub(crate) fn finish_run(&mut self, position: u64, record: RunRecord) -> Vec<CellId> {
        if position < self.front
            || !matches!(self.event(position).state, EventState::Running { .. })
        {
            return Vec::new();
        }
        let is_over = record.end == RunEnd::Over;
        // What was sent for one run may have come after another wrote the row, so what the runs
        // saw tells better which version JavaScript has.
        if !self.event(position).has_own_rows {
            for &(cell, version) in &record.reads {
                if !self.is_filter(cell) {
                    self.cell(cell).in_javascript = Some(version);
                }
            }
        }
        for &(cell, version) in &record.writes {
            self.cell(cell).in_javascript = Some(version);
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
        for &(cell, _) in &before.reads {
            self.cell(cell).read_by.remove(position);
        }
        let mut now = std::mem::take(&mut self.event(position).last_run);
        if let Some(cell) = self.event(position).follows.take() {
            self.cell(cell).misleads =
                now.end == RunEnd::AskedForMissingRows && !still_asks_for_all(&before.misses, &now);
        }
        self.note_asks(position, &before, &now);
        if std::mem::take(&mut self.event(position).is_first_run) {
            self.learn_from_first_run(&now);
        }
        for &(id, _) in &now.reads {
            let is_rewritten = is_over && now.writes.iter().any(|&(cell, _)| cell == id);
            let cell = self.cell(id);
            cell.read_by.insert(position, ());
            cell.is_rewritten |= is_rewritten;
        }
        // What a run that ended early wrote so far is no word on what the event leaves. Until
        // it runs again, its last whole run tells which events are to wait for it.
        if is_over {
            self.replace_writes(position, &before, &now);
        } else {
            now.writes = before.writes;
            now.matched = before.matched;
        }
        if now.end == RunEnd::AskedForMissingRows
            && position != self.front
            && self.event(position).asks_at_random
        {
            // Whatever came for it, it would ask for something else.
            self.event(position).last_run = now;
            self.set_state(position, EventState::WaitingForItsTurn);
            return Vec::new();
        }
        let mut wanted = Vec::new();
        let mut missing = 0;
        let mut lacks_output = false;
        // A row it read may be one only a later event left so far.
        let read = now.reads.iter().map(|&(cell, _)| cell);
        for cell in read.chain(now.misses.iter().copied()) {
            if self.version_before(cell, position).is_none() {
                if self.is_output(cell) {
                    lacks_output = true;
                    continue;
                }
                match self.wants(cell, position) {
                    Some(Want::IsNearest) => wanted.push(cell),
                    Some(Want::ComesAfterOthers) => {}
                    None => continue,
                }
                missing += 1;
            }
        }
        let end = now.end;
        self.event(position).last_run = now;
        if missing > 0 {
            let is_ahead = position != self.front;
            self.event(position).asked_ahead |= is_ahead;
            self.set_state(position, EventState::WaitingForRows { missing });
        } else if end == RunEnd::ReadTooMuch {
            self.set_state(position, EventState::WaitingForItsTurn);
        } else if end == RunEnd::AskedForMissingRows && lacks_output {
            if self.saw_right_rows(position) {
                self.waits_for_outputs(position);
            } else {
                self.set_state(position, EventState::Stale);
            }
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

    /// Rows come soon, and may name others. So who asks for rows alone tells nothing.
    fn learn_from_first_run(&mut self, now: &RunRecord) {
        let asked = now
            .misses
            .iter()
            .map(|&CellId(id)| &self.cells[id as usize]);
        let mut outputs = asked.filter(|cell| cell.is_output).peekable();
        if now.misses.is_empty() {
            self.probing.learn(true, COMPLETE_PROBE_WEIGHT);
        } else if outputs.peek().is_some() {
            let asks_for_news =
                outputs.any(|cell| cell.stored.is_none() && cell.wanted_by.is_empty());
            self.probing.learn(asks_for_news, PROBE_WEIGHT);
        }
    }

    /// The event waits for the cell from now on. None where it does already: a run may ask for the
    /// same twice.
    fn wants(&mut self, id: CellId, position: u64) -> Option<Want> {
        let wanted_by = &mut self.cell(id).wanted_by;
        if wanted_by.last() == Some(&position) {
            return None;
        }
        let is_nearest = wanted_by.iter().all(|&other| other > position);
        wanted_by.push(position);
        Some(if is_nearest {
            Want::IsNearest
        } else {
            Want::ComesAfterOthers
        })
    }

    /// Compares a run that asked for what isn't there with the one before it.
    fn note_asks(&mut self, position: u64, before: &RunRecord, now: &RunRecord) {
        if now.end != RunEnd::AskedForMissingRows {
            return;
        }
        let asks_others =
            now.reads.starts_with(&before.reads) && !still_asks_for_all(&before.misses, now);
        self.event(position).asks_at_random |= asks_others;
        if !now.misses.iter().any(|&cell| self.is_output(cell)) {
            return;
        }
        let rows: Vec<(CellId, Version)> = now
            .reads
            .iter()
            .filter(|&&(cell, _)| !self.is_output(cell))
            .copied()
            .collect();
        let event = self.event(position);
        event.called_on_others |= event
            .called_on
            .as_ref()
            .is_some_and(|called_on| !rows.starts_with(called_on));
        event.called_on = Some(rows);
    }

    fn waits_for_outputs(&mut self, position: u64) {
        let mut missing = 0;
        for cell in self.event(position).last_run.misses.clone() {
            if self.is_output(cell)
                && self.version_before(cell, position).is_none()
                && self.wants(cell, position).is_some()
            {
                missing += 1;
            }
        }
        if missing > 0 {
            self.set_state(position, EventState::WaitingForOutputs { missing });
        } else {
            self.make_ready(position);
        }
    }

    /// The event runs again without the outputs it waits for: they may be of no use to it.
    fn stops_waiting_for_outputs(&mut self, position: u64) {
        for cell in self.event(position).last_run.misses.clone() {
            self.cell(cell).wanted_by.retain(|&other| other != position);
        }
    }

    /// Storage told what the cell holds.
    pub(crate) fn row_arrived(&mut self, id: CellId, version: Version) {
        let cell = self.cell(id);
        // An event stored meanwhile knows better.
        cell.stored.get_or_insert(version);
        self.has_arrived(id);
    }

    /// Storage told which rows match the filter, but for those events stored since left.
    pub(crate) fn filter_arrived(&mut self, id: CellId, members: impl Iterator<Item = CellId>) {
        let members: BTreeSet<CellId> = members.collect();
        for &row in &members {
            self.joins(id, row);
        }
        if let Some(filter) = &mut self.cell(id).filter {
            filter.stored.get_or_insert(members);
        }
        self.has_arrived(id);
    }

    fn has_arrived(&mut self, id: CellId) {
        for position in std::mem::take(&mut self.cell(id).wanted_by) {
            if position >= self.front {
                self.one_less_missing(position);
            }
        }
    }

    /// Storage refuses to read the cell. Where the event at the front asked for it on rows events
    /// before it changed since, it runs again without.
    pub(crate) fn is_refused(&mut self, id: CellId) {
        let front = self.front;
        if self.is_wanted_by(id, front) && !self.saw_right_rows(front) {
            self.cell(id)
                .wanted_by
                .retain(|&position| position != front);
            self.one_less_missing(front);
        }
    }

    fn one_less_missing(&mut self, position: u64) {
        if let EventState::WaitingForRows { missing } | EventState::WaitingForOutputs { missing } =
            &mut self.event(position).state
        {
            *missing -= 1;
            if *missing == 0 {
                self.make_ready(position);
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
            // Its handler may go on where something else is over before the effect is, such as a
            // timer.
            EventState::WaitingForOutputs { .. } => {
                self.stops_waiting_for_outputs(position);
                self.event(position).awaits_outputs = true;
                self.set_state(position, EventState::ReadyToRun);
                return Front::NotYet;
            }
        }
        let RunRecord { reads, writes, .. } = std::mem::take(&mut self.events[0].last_run);
        for (cell, _) in reads {
            self.cell(cell).read_by.remove(position);
        }
        for &(cell, version) in &writes {
            let stored = self.cell(cell);
            stored.written_by.remove(position);
            stored.stored = Some(version);
            if !stored.in_filters.is_empty() {
                self.stores_matches(position, cell);
            }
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

    fn cell_at(&self, CellId(id): CellId) -> &Cell {
        &self.cells[id as usize]
    }

    fn cell(&mut self, CellId(id): CellId) -> &mut Cell {
        &mut self.cells[id as usize]
    }

    pub(crate) fn last_writer(&self, CellId(id): CellId, position: u64) -> Option<u64> {
        let (writer, _) = self.cells[id as usize].written_by.before(position)?;
        Some(writer)
    }

    /// What the events before `position` leave in the cell, as far as they ran.
    pub(crate) fn version_before(&self, CellId(id): CellId, position: u64) -> Option<Version> {
        let cell = &self.cells[id as usize];
        if let Some(filter) = &cell.filter {
            return Some(version_of_members(self.members_before(filter, position)?));
        }
        cell.written_by
            .before(position)
            .map(|(_, version)| version)
            .or(cell.stored)
    }

    /// The rows that match the filter as the events before `position` leave them.
    fn members_before<'a>(
        &'a self,
        Filter { stored, left_by }: &'a Filter,
        position: u64,
    ) -> Option<impl Iterator<Item = CellId> + 'a> {
        let stored = stored.as_ref()?;
        let left = left_by.iter().filter(move |&(&row, by)| {
            let writer = self.last_writer(row, position);
            writer.is_some_and(|writer| by.has(writer))
        });
        let untouched = stored
            .iter()
            .filter(move |&&row| self.last_writer(row, position).is_none());
        Some(left.map(|(&row, _)| row).chain(untouched.copied()))
    }

    pub(crate) fn answer_of(&self, id: CellId, position: u64) -> Option<FilterAnswer> {
        let CellId(number) = id;
        let filter = self.cells[number as usize].filter.as_ref()?;
        let left = filter.left_by.iter();
        Some(FilterAnswer {
            filter: id,
            matching: self.members_before(filter, position)?.collect(),
            left_later: left
                .filter(|(_, by)| by.last().is_some_and(|event| event >= position))
                .map(|(&row, _)| row)
                .collect(),
        })
    }

    fn joins(&mut self, filter: CellId, row: CellId) {
        let filters = &mut self.cell(row).in_filters;
        if !filters.contains(&filter) {
            filters.push(filter);
        }
    }

    fn leaves_match(&mut self, position: u64, filter: CellId, row: CellId) {
        self.joins(filter, row);
        if let Some(filter) = &mut self.cell(filter).filter {
            filter.left_by.entry(row).or_default().insert(position, ());
        }
    }

    fn takes_match_back(&mut self, position: u64, filter: CellId, row: CellId) {
        if let Some(filter) = &mut self.cell(filter).filter
            && let Some(by) = filter.left_by.get_mut(&row)
        {
            by.remove(position);
        }
        self.leaves_if_unmatched(filter, row);
    }

    fn leaves_if_unmatched(&mut self, id: CellId, row: CellId) {
        let Some(filter) = &mut self.cell(id).filter else {
            return;
        };
        if filter.left_by.get(&row).is_some_and(ByEvent::is_empty) {
            filter.left_by.remove(&row);
        }
        let is_stored = filter
            .stored
            .as_ref()
            .is_some_and(|stored| stored.contains(&row));
        if !is_stored && !filter.left_by.contains_key(&row) {
            self.cell(row).in_filters.retain(|&other| other != id);
        }
    }

    /// The event is stored: the filters its row matches are those it left it in.
    fn stores_matches(&mut self, position: u64, row: CellId) {
        for id in self.cell(row).in_filters.clone() {
            let Some(filter) = &mut self.cell(id).filter else {
                continue;
            };
            let by = filter.left_by.get_mut(&row);
            let matches = by.is_some_and(|by| by.remove(position));
            if let Some(stored) = &mut filter.stored {
                if matches {
                    stored.insert(row);
                } else {
                    stored.remove(&row);
                }
            }
            self.leaves_if_unmatched(id, row);
        }
    }

    fn saw_right_rows(&self, position: u64) -> bool {
        let RunRecord { reads, .. } = &self.events[self.index_of(position)].last_run;
        self.are_right(position, reads)
    }

    /// Whether the events before `position` leave these, as far as they ran.
    pub(crate) fn are_right(&self, position: u64, reads: &[(CellId, Version)]) -> bool {
        reads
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
        let last_run = &self.event(position).last_run;
        let state = match last_run.end {
            RunEnd::AskedForMissingRows => EventState::ReadyToRun,
            // It never ran.
            RunEnd::Over if *last_run == RunRecord::default() => EventState::ReadyToRun,
            RunEnd::Over | RunEnd::Failed | RunEnd::ReadTooMuch => EventState::Stale,
        };
        self.set_state(position, state);
    }

    fn set_state(&mut self, position: u64, state: EventState) {
        if matches!(
            (self.event(position).state, state),
            (EventState::WaitingForOutputs { .. }, EventState::Stale)
        ) {
            self.stops_waiting_for_outputs(position);
        }
        let before = std::mem::replace(&mut self.event(position).state, state);
        self.unfinished += usize::from(before == EventState::Finished);
        self.unfinished -= usize::from(state == EventState::Finished);
        match before {
            EventState::ReadyToRun => self.ready.remove(&position),
            EventState::Stale => self.stale.remove(&position),
            EventState::Fresh
            | EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::WaitingForOutputs { .. }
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

    /// The event leaves other rows than before: whoever read one of them runs again, or filtered
    /// by what one matches from now on, or doesn't any more.
    fn replace_writes(&mut self, position: u64, before: &RunRecord, now: &RunRecord) {
        let mut touched: Vec<CellId> = Vec::new();
        for &(id, version) in &before.writes {
            if !now.writes.contains(&(id, version)) {
                touched.push(id);
            }
        }
        for &(id, version) in &now.writes {
            if !before.writes.contains(&(id, version)) && !touched.contains(&id) {
                touched.push(id);
            }
        }
        if touched.is_empty() {
            return;
        }
        let mut memberships: Vec<(CellId, CellId, bool)> = Vec::new();
        for &row in &touched {
            let known = self.cell(row).in_filters.clone();
            let new = now
                .matched
                .iter()
                .filter(|&&(filter, other)| other == row && !known.contains(&filter));
            let filters = known.iter().copied().chain(new.map(|&(filter, _)| filter));
            memberships.extend(
                filters.map(|filter| (filter, row, self.is_member_after(filter, row, position))),
            );
        }
        for &(filter, row) in &before.matched {
            self.takes_match_back(position, filter, row);
        }
        for &(id, _) in &before.writes {
            if !now.writes.iter().any(|&(cell, _)| cell == id) {
                self.cell(id).written_by.remove(position);
            }
        }
        for &(id, version) in &now.writes {
            self.cell(id).written_by.insert(position, version);
        }
        for &(filter, row) in &now.matched {
            self.leaves_match(position, filter, row);
        }
        for id in touched {
            self.rerun_misled_readers(id, position);
        }
        for (filter, row, was_member) in memberships {
            if self.is_member_after(filter, row, position) != was_member {
                // Until another event writes the row.
                let CellId(number) = row;
                let until = self.cells[number as usize]
                    .written_by
                    .after(position)
                    .next();
                for reader in self.finished_readers_until(filter, position, until) {
                    self.set_state(reader, EventState::Stale);
                }
            }
        }
    }

    /// Whether the filter matches the row as the event at `position` and those before leave it.
    /// Not where nobody knows, and nobody relies on it.
    fn is_member_after(&self, CellId(filter): CellId, row: CellId, position: u64) -> bool {
        let Some(Filter { stored, left_by }) = self.cells[filter as usize].filter.as_deref() else {
            return false;
        };
        match self.last_writer(row, position + 1) {
            Some(writer) => left_by.get(&row).is_some_and(|by| by.has(writer)),
            None => stored.as_ref().is_some_and(|stored| stored.contains(&row)),
        }
    }

    /// The event leaves something else in the cell than before.
    fn rerun_misled_readers(&mut self, id: CellId, position: u64) {
        for reader in self.finished_readers(id, position) {
            if !self.saw_right_rows(reader) {
                self.set_state(reader, EventState::Stale);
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
                if !cell.is_rewritten {
                    return None;
                }
                // Those done that ran on what one before them left run again with it.
                let mut readers = cell.read_by.last_before(position).take(MOST_READERS_BEFORE);
                let is_done = |&reader: &u64| {
                    self.events[self.index_of(reader)].state == EventState::Finished
                };
                let reader = readers.find(|reader| !is_done(reader))?;
                Some((reader, id))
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
    fn saw_right_rows_after_all(&self, position: u64) -> bool {
        let RunRecord { reads, .. } = &self.events[self.index_of(position)].last_run;
        // Which events left what a filter matches is not looked up here.
        !reads.iter().any(|&(cell, _)| self.is_filter(cell)) && self.saw_final_rows(position)
    }

    /// No event before it that ran is to leave another version of a row it read.
    fn saw_final_rows(&self, position: u64) -> bool {
        let RunRecord { reads, .. } = &self.events[self.index_of(position)].last_run;
        self.saw_right_rows(position)
            && reads.iter().all(|&(cell, _)| {
                self.last_writer(cell, position).is_none_or(|writer| {
                    self.events[self.index_of(writer)].state == EventState::Finished
                })
            })
    }

    /// The events done that read what the one at `position` leaves in the cell, or left.
    fn finished_readers(&self, id: CellId, position: u64) -> Vec<u64> {
        let CellId(number) = id;
        let next_writer = self.cells[number as usize]
            .written_by
            .after(position)
            .next();
        self.finished_readers_until(id, position, next_writer)
    }

    fn finished_readers_until(
        &self,
        CellId(id): CellId,
        position: u64,
        next_writer: Option<u64>,
    ) -> Vec<u64> {
        let cell = &self.cells[id as usize];
        let readers = cell.read_by.after(position);
        let readers =
            readers.take_while(|&reader| next_writer.is_none_or(|writer| reader <= writer));
        readers
            .filter(|&reader| {
                matches!(
                    self.events[self.index_of(reader)].state,
                    EventState::Finished
                        | EventState::FailedOnRightRows
                        | EventState::WaitingForOutputs { .. }
                )
            })
            .collect()
    }
}

/// Whether the run found or missed all of these as well.
fn still_asks_for_all(cells: &[CellId], run: &RunRecord) -> bool {
    let still_asks =
        |cell: &CellId| run.misses.contains(cell) || run.reads.iter().any(|(read, _)| read == cell);
    cells.iter().all(still_asks)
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
    use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

    use proptest::prelude::*;

    use super::{
        CellId, EventRuns, FilterAnswer, Front, OUTPUT, RowsSeen, RunEnd, RunRecord, RunToStart,
        Version, version_of_members,
    };

    /// A handler over `CELLS` rows of one number each.
    #[derive(Clone, Debug)]
    enum Step {
        Read(usize),
        /// The row the sum of what it read so far names.
        ReadNamed(usize),
        /// Writes that sum and one more, where the sum isn't a multiple of the number.
        Write(usize, u64),
        /// The rows whose number leaves this over.
        ReadWhere(usize),
        /// An effect with an input that sum names.
        Call(usize),
    }
    const CELLS: usize = 6;
    /// Cells past those of the rows, one for each number left over.
    const FILTERS: usize = 3;
    /// And for each input of the effect.
    const INPUTS: usize = 8;

    fn output_of(input: usize) -> CellId {
        id_of(CELLS + FILTERS + input)
    }

    fn id_of(cell: usize) -> CellId {
        CellId(u32::try_from(cell).expect("a few cells"))
    }

    fn filter_of(value: u64) -> usize {
        usize::try_from(value).expect("a small number") % FILTERS
    }

    fn matches_of(cell: usize, value: u64) -> (CellId, CellId) {
        (id_of(CELLS + filter_of(value)), id_of(cell))
    }

    fn step() -> impl Strategy<Value = Step> {
        prop_oneof![
            (0..CELLS).prop_map(Step::Read),
            (0..CELLS).prop_map(Step::ReadNamed),
            (0..CELLS, 1..4_u64).prop_map(|(cell, unless)| Step::Write(cell, unless)),
            (0..FILTERS).prop_map(Step::ReadWhere),
            (0..INPUTS).prop_map(Step::Call),
        ]
    }

    /// Runs the handler. `read` is None where the row isn't at hand, which ends the run, and so
    /// is `find_where`, which tells the rows a filter matches. `has_output` is whether that of the
    /// input is there.
    fn run(
        steps: &[Step],
        read: impl Fn(usize) -> Option<u64>,
        find_where: impl Fn(usize) -> Option<Vec<usize>>,
        has_output: impl Fn(usize) -> bool,
    ) -> (RunRecord, Vec<(usize, u64)>) {
        let mut record = RunRecord::default();
        let mut written: Vec<(usize, u64)> = Vec::new();
        let mut sum = 0_u64;
        'steps: for step in steps {
            let see = |cell: usize, record: &mut RunRecord| {
                let id = id_of(cell);
                let Some(value) = read(cell) else {
                    record.misses.push(id);
                    record.end = RunEnd::AskedForMissingRows;
                    return None;
                };
                if !record.reads.iter().any(|&(other, _)| other == id) {
                    record.reads.push((id, version(value)));
                }
                Some(value)
            };
            let own = |cell: usize| {
                let mut written = written.iter();
                written
                    .find(|&&(other, _)| other == cell)
                    .map(|&(_, own)| own)
            };
            let cell = match *step {
                Step::Write(cell, unless) => {
                    if !sum.is_multiple_of(unless + 1) || unless == 1 {
                        written.retain(|&(other, _)| other != cell);
                        written.push((cell, sum % 1_000 + 1));
                    }
                    continue;
                }
                Step::ReadWhere(left_over) => {
                    let id = id_of(CELLS + left_over);
                    let Some(matching) = find_where(left_over) else {
                        record.misses.push(id);
                        record.end = RunEnd::AskedForMissingRows;
                        break;
                    };
                    if !record.reads.iter().any(|&(other, _)| other == id) {
                        let ids = matching.iter().map(|&cell| id_of(cell));
                        record.reads.push((id, version_of_members(ids)));
                    }
                    for cell in matching {
                        let Some(value) = see(cell, &mut record) else {
                            break 'steps;
                        };
                        if own(cell).is_none() {
                            sum += value * (cell as u64 + 2);
                        }
                    }
                    let own = written
                        .iter()
                        .filter(|&&(_, value)| filter_of(value) == left_over);
                    sum += own
                        .map(|&(cell, value)| value * (cell as u64 + 2))
                        .sum::<u64>();
                    continue;
                }
                Step::Call(input) => {
                    let input = (input + usize::try_from(sum % 5).expect("below 5")) % INPUTS;
                    if !has_output(input) {
                        record.misses.push(output_of(input));
                        record.end = RunEnd::AskedForMissingRows;
                        break;
                    }
                    record.reads.push((output_of(input), OUTPUT));
                    sum += input as u64 * 5 + 1;
                    continue;
                }
                Step::Read(cell) => cell,
                Step::ReadNamed(cell) => {
                    (cell + usize::try_from(sum % 7).expect("below 7")) % CELLS
                }
            };
            if let Some(own) = own(cell) {
                sum += own;
            } else if let Some(value) = see(cell, &mut record) {
                sum += value;
            } else {
                break;
            }
        }
        for &(cell, value) in &written {
            record.writes.push((id_of(cell), version(value)));
            record.matched.push(matches_of(cell, value));
        }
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
        /// With the turn whose doings Rust knew.
        Run(RunToStart<()>, usize),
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
        /// As if learned before.
        events_per_probe: u64,
    }

    /// What JavaScript hands over of what it did, in order.
    enum Did {
        Start { position: u64, in_its_turn: bool },
        Finish(u64, RunRecord),
        RunInOrder(u64, u64, Vec<(u64, usize, u64)>),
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
        outputs: BTreeSet<usize>,
        /// The rows at hand each filter it knows matches.
        known: BTreeMap<usize, BTreeSet<usize>>,
        /// The rows its runs left, each with the turn that told of it.
        left_in: Vec<(usize, usize)>,
        turn: usize,
        told: VecDeque<Told>,
        did: Vec<Did>,
        front: u64,
        next_fresh: u64,
        may_start_before: u64,
        events_per_probe: u64,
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
            let turn = self.turn;
            self.left_in
                .extend(changed.keys().map(|&cell| (cell, turn)));
            if until > from {
                let writes = changed
                    .into_iter()
                    .map(|(cell, (position, value))| (position, cell, value));
                self.did
                    .push(Did::RunInOrder(from, until - 1, writes.collect()));
            }
        }

        /// Whether each filter it knows matches the row changes with it.
        fn put(&mut self, cell: usize, value: u64) {
            self.rows.insert(cell, value);
            for (&left_over, matching) in &mut self.known {
                if filter_of(value) == left_over {
                    matching.insert(cell);
                } else {
                    matching.remove(&cell);
                }
            }
        }

        /// Knows the filter from now on, whose matches the run was told, with those later events
        /// may have left.
        fn learn(&mut self, answer: &FilterAnswer, known_until: usize) {
            let left_over = answer.filter.0 as usize - CELLS;
            if self.known.contains_key(&left_over) {
                return;
            }
            let told = answer.matching.iter().chain(&answer.left_later);
            let left = self.left_in.iter();
            let untold = left.filter(|&&(_, turn)| turn > known_until);
            let may_match: Vec<usize> = told
                .map(|&CellId(cell)| cell as usize)
                .chain(untold.map(|&(cell, _)| cell))
                .chain(self.changed.keys().copied())
                .collect();
            if may_match.iter().any(|cell| !self.rows.contains_key(cell)) {
                // It let go of the row.
                return;
            }
            let matching = may_match
                .into_iter()
                .filter(|cell| filter_of(self.rows[cell]) == left_over)
                .collect();
            self.known.insert(left_over, matching);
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
                    Some(Told::Run(start, known_until)) => break Some((start, known_until)),
                    Some(Told::ForgetRows) => {
                        self.end_stretch(self.next_fresh);
                        self.rows.clear();
                        self.known.clear();
                        self.did.push(Did::ForgetRows);
                        self.irregular_in = turn;
                    }
                    None => break None,
                }
            };
            self.turn = turn;
            let (start, known_until) = match told {
                Some(told) => {
                    assert!(
                        self.in_order_from.is_none(),
                        "an event before is to run again"
                    );
                    self.irregular_in = turn;
                    told
                }
                None if self
                    .next_to_start(handlers.len() as u64)
                    .is_some_and(|next| next < self.may_start_before) =>
                {
                    let next = self.next_to_start(handlers.len() as u64);
                    let next = next.expect("just looked at");
                    if next > self.next_fresh {
                        self.irregular_in = turn;
                    }
                    self.next_fresh = next + 1;
                    let start = RunToStart {
                        position: self.next_fresh - 1,
                        rows: Vec::new(),
                        answers: Vec::new(),
                        sees: RowsSeen::AtHand,
                    };
                    (start, 0)
                }
                None => return false,
            };
            self.runs += 1;
            for &(CellId(cell), version, ()) in &start.rows {
                self.put(cell as usize, value_of(version));
                self.written_at.insert(cell as usize, 0);
            }
            for answer in &start.answers {
                self.learn(answer, known_until);
            }
            let position = usize::try_from(start.position).expect("a few events");
            let finds = self.in_order_from.is_some() || position.is_multiple_of(pace.finds);
            let this = RefCell::new(&mut *self);
            let found = RefCell::new(Vec::new());
            let stored = |cell: usize| in_memory[cell].unwrap_or_else(|| initial(cell));
            let read = |cell: usize| match start.sees {
                RowsSeen::AtHand => {
                    let mut this = this.borrow_mut();
                    this.rows.get(&cell).copied().or_else(|| {
                        let row = in_memory[cell].filter(|_| finds)?;
                        found
                            .borrow_mut()
                            .push(Did::Find(id_of(cell), version(row)));
                        this.put(cell, row);
                        Some(row)
                    })
                }
                RowsSeen::OnlyItsOwn => {
                    let mut own = start.rows.iter();
                    own.find(|(CellId(own), ..)| *own as usize == cell)
                        .map(|&(_, version, ())| value_of(version))
                }
                RowsSeen::ItsOwnAndAnswers => Some(stored(cell)),
            };
            let find_where = |left_over: usize| {
                let id = id_of(CELLS + left_over);
                let told = start.answers.iter().find(|answer| answer.filter == id);
                let told = told.map(|answer| {
                    let matching = answer.matching.iter();
                    matching.map(|&CellId(cell)| cell as usize).collect()
                });
                match start.sees {
                    RowsSeen::AtHand => told.or_else(|| {
                        let this = this.borrow();
                        let known = this.known.get(&left_over)?;
                        Some(known.iter().copied().collect())
                    }),
                    RowsSeen::OnlyItsOwn => told,
                    RowsSeen::ItsOwnAndAnswers => Some(
                        (0..CELLS)
                            .filter(|&cell| filter_of(stored(cell)) == left_over)
                            .collect(),
                    ),
                }
            };
            let has_output = |input: usize| {
                start.sees == RowsSeen::ItsOwnAndAnswers || this.borrow().outputs.contains(&input)
            };
            let (mut record, written) = run(&handlers[position], read, find_where, has_output);
            if start.sees == RowsSeen::ItsOwnAndAnswers {
                // Every event before it is stored, and Rust answered what it read.
                record.reads.clear();
            }
            self.did.append(&mut found.into_inner());
            let is_over = record.misses.is_empty();
            // One that ended early is likely to leave the same in the end.
            for &(cell, value) in &written {
                self.put(cell, value);
                self.written_at.insert(cell, start.position);
                if self.in_order_from.is_none() || !is_over {
                    self.left_in.push((cell, turn));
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

        /// One in so many, unless in order.
        fn next_to_start(&self, end: u64) -> Option<u64> {
            let fresh = Some(self.next_fresh).filter(|&next| next < end);
            if self.in_order_from.is_some() {
                return fresh;
            }
            let probe = self
                .next_fresh
                .next_multiple_of(self.events_per_probe.max(1));
            Some(probe)
                .filter(|&probe| probe < end && self.next_fresh > self.front)
                .or(fresh)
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
                    // Which of them match the right row it can't tell.
                    self.known.clear();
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

    /// Some run asks for the filter, if it is one, for the first time.
    fn name_filter(runs: &mut EventRuns, id: CellId) {
        if (id.0 as usize) < CELLS || runs.is_filter(id) || runs.is_output(id) {
            return;
        }
        runs.make_filter(id);
        let events = runs.events.iter().zip(runs.front..);
        let matching: Vec<(u64, CellId)> = events
            .flat_map(|(event, position)| {
                let writes = event.last_run.writes.iter();
                writes.map(move |&(row, version)| (position, row, value_of(version)))
            })
            .filter(|&(_, row, value)| matches_of(row.0 as usize, value).0 == id)
            .map(|(position, row, _)| (position, row))
            .collect();
        for (position, row) in matching {
            runs.add_match(position, id, row);
        }
    }

    /// Handles the events at that pace.
    fn handle(handlers: &[Vec<Step>], pace: &Pace) -> Handled {
        let mut runs = EventRuns::default();
        runs.probing.events_per_probe = pace.events_per_probe;
        for _ in 0..CELLS {
            runs.add_cell();
        }
        for _ in 0..FILTERS {
            runs.add_cell();
        }
        for _ in 0..INPUTS {
            let id = runs.add_cell();
            runs.make_output(id);
        }
        // Those calls that wait for leave to be made, by the event, and those on their way.
        let mut held_back: Vec<(u64, CellId)> = Vec::new();
        let mut called: BTreeMap<CellId, usize> = BTreeMap::new();
        let count = handlers.len() as u64;
        runs.add_events(count);
        let mut javascript = JavaScript::default();
        let mut handed_over: VecDeque<HandedOver> = VecDeque::new();
        let mut asked: Vec<(usize, CellId)> = Vec::new();
        let mut looked_up = 0;
        let mut known_until = 0;
        for turn in 1.. {
            assert!(turn < 5_000, "it never ends");
            let is_taken_in = |handed: &mut HandedOver| handed.turn + pace.behind < turn;
            let mut last = None;
            while let Some(mut handed) = handed_over.pop_front_if(is_taken_in) {
                for did in &mut handed.did {
                    if let Did::Finish(_, record) = did {
                        let read = record.reads.iter().map(|&(cell, _)| cell);
                        read.chain(record.misses.iter().copied())
                            .for_each(|cell| name_filter(&mut runs, cell));
                    }
                }
                for did in &mut handed.did {
                    if let Did::Finish(_, record) = did {
                        record.matched.retain(|&(filter, _)| runs.is_filter(filter));
                    }
                }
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
                            held_back.retain(|&(event, _)| event != position);
                            let missed = record.misses.iter().filter(|&&cell| runs.is_output(cell));
                            held_back.extend(missed.map(|&cell| (position, cell)));
                            let cells = runs.finish_run(position, record);
                            asked.extend(cells.into_iter().map(|cell| (turn + pace.late, cell)));
                        }
                        Did::RunInOrder(from, until, writes) => {
                            let versions = writes
                                .iter()
                                .map(|&(position, cell, value)| {
                                    (position, id_of(cell), version(value))
                                })
                                .collect::<Vec<_>>();
                            let matched = writes
                                .iter()
                                .map(|&(position, cell, value)| (position, matches_of(cell, value)))
                                .filter(|&(_, (filter, _))| runs.is_filter(filter))
                                .collect::<Vec<_>>();
                            runs.finish_in_order(from, until, &versions, &matched);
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
                if let Some(left_over) = (id as usize).checked_sub(CELLS) {
                    let row = |cell: usize| {
                        runs.cells[cell]
                            .stored
                            .map_or_else(|| initial(cell), value_of)
                    };
                    let matching: Vec<(CellId, Version)> = (0..CELLS)
                        .filter(|&cell| filter_of(row(cell)) == left_over)
                        .map(|cell| (id_of(cell), version(row(cell))))
                        .collect();
                    for &(cell, version) in &matching {
                        runs.row_arrived(cell, version);
                    }
                    runs.filter_arrived(cell, matching.iter().map(|&(cell, _)| cell));
                } else {
                    runs.row_arrived(cell, version(initial(id as usize)));
                }
            }
            let front = runs.front();
            held_back.retain(|&(event, cell)| {
                let may_call = event >= front && runs.may_call_effects(event);
                if may_call {
                    called.entry(cell).or_insert(turn + pace.late * 3);
                }
                event >= front && !may_call
            });
            for (&cell, _) in called.iter().filter(|&(_, &at)| at == turn) {
                runs.output_arrived(cell);
                let CellId(id) = cell;
                javascript.outputs.insert(id as usize - CELLS - FILTERS);
            }
            let a_batch = pace.a_batch as u64;
            let batch_end = (runs.front() / a_batch + 1) * a_batch;
            while runs.front() < batch_end && matches!(runs.store_front(), Front::Stored(_)) {}
            if runs.front() == count {
                break;
            }
            runs.start_all_until(runs.settled_until() + pace.ahead as u64 / 2);
            let started = runs.start_runs(pace.a_turn, u64::MAX, |_, writer, _| {
                looked_up = (looked_up * 25_173 + 13_849) % 65_536;
                (writer.is_some() || looked_up / 64 % (pace.forgets * 8) != 0).then_some(())
            });
            let wanted = started.wanted.iter();
            asked.extend(wanted.map(|&(cell, _)| (turn + pace.late, cell)));
            if let Some((after, ..)) = last {
                known_until = after;
            }
            let told = started.runs.into_iter();
            let told = told.map(|start| Told::Run(start, known_until));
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
            javascript.events_per_probe = runs.events_per_probe();
            javascript.may_start_before = (runs.fresh_from() + pace.ahead as u64)
                .max(javascript.may_start_before)
                .min(count);
            let in_memory: Vec<Option<u64>> = runs
                .cells
                .iter()
                .take(CELLS)
                .map(|cell| cell.stored.map(value_of))
                .collect();
            for _ in 0..pace.a_turn {
                if !javascript.step(&in_memory, handlers, pace, turn) {
                    break;
                }
            }
            handed_over.push_back(javascript.hand_over(turn));
        }
        let rows = runs.cells.iter().take(CELLS).enumerate();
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
            let find_where = |left_over| {
                let matching = (0..CELLS).filter(|&cell| filter_of(rows[cell]) == left_over);
                Some(matching.collect())
            };
            let (_, written) = run(steps, |cell| Some(rows[cell]), find_where, |_| true);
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
            events_per_probe in 1..5_u64,
        ) {
            let pace = Pace { ahead, a_turn, late, forgets, a_batch, behind, finds, events_per_probe };
            prop_assert_eq!(handle(&handlers, &pace).rows, handle_in_order(&handlers));
        }
    }

    #[test]
    fn events_go_on_past_one_that_waits_where_the_row_they_share_names_none_of_the_others() {
        let mut runs = EventRuns::default();
        let [shared, late, named] = [(); 3].map(|()| runs.add_cell());
        runs.add_events(4);
        (0..4).for_each(|position| runs.started(position));
        runs.row_arrived(shared, version(0));
        runs.finish_run(
            0,
            RunRecord {
                reads: vec![(shared, version(0))],
                writes: vec![(shared, version(1))],
                ..RunRecord::default()
            },
        );
        for (position, row) in [(1, late), (2, named), (3, named)] {
            let record = RunRecord {
                reads: vec![(shared, version(1))],
                misses: vec![row],
                end: RunEnd::AskedForMissingRows,
                ..RunRecord::default()
            };
            runs.finish_run(position, record);
        }
        runs.row_arrived(named, version(0));
        let started = runs.start_runs(usize::MAX, u64::MAX, |_, _, _| Some(()));
        let started: Vec<u64> = started.runs.iter().map(|run| run.position).collect();
        assert_eq!(started, [2, 3]);
    }

    #[test]
    fn a_row_is_asked_for_again_as_soon_as_a_nearer_event_wants_it() {
        let mut runs = EventRuns::default();
        let (row, other) = (runs.add_cell(), runs.add_cell());
        runs.add_events(3);
        (0..3).for_each(|position| runs.started(position));
        let mut asks = |position, misses| {
            let end = RunEnd::AskedForMissingRows;
            let record = RunRecord {
                misses,
                end,
                ..RunRecord::default()
            };
            runs.finish_run(position, record)
        };
        assert_eq!(
            [
                asks(1, vec![row, row]),
                asks(2, vec![row, other]),
                asks(0, vec![other]),
            ],
            [vec![row], vec![other], vec![other]]
        );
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
            events_per_probe: 1,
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

    /// Which row an event reads next depends on a value every event changes, so what it read last
    /// tells little about what it reads once those before it ran again. One event in twenty waits.
    #[test]
    fn runs_an_event_a_few_times_where_it_seldom_reads_the_same_rows_again() {
        let events = 2_000;
        let handlers: Vec<Vec<Step>> = (0..events)
            .map(|event| {
                let row = event % CELLS;
                let mut steps = vec![Step::Read(row), Step::ReadNamed(1), Step::Write(row, 1)];
                if event % 20 == 0 {
                    steps.insert(0, Step::Call(event / 20));
                }
                steps
            })
            .collect();
        let pace = Pace {
            ahead: 1_000,
            a_turn: 2_000,
            late: 1,
            forgets: 1_000_000,
            a_batch: 100,
            behind: 1,
            finds: 1,
            events_per_probe: 1,
        };
        let Handled { rows, runs, .. } = handle(&handlers, &pace);
        assert_eq!(
            (rows, runs.min(4 * events)),
            (handle_in_order(&handlers), runs),
            "at most four runs an event"
        );
    }
}
