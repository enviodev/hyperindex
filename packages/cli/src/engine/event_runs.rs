//! Decides which events JavaScript runs next, and which of their runs count.
//!
//! An event is a call of a handler that has to be made, named by its position among all of them.
//! JavaScript may run its handler many times and before its turn, on whatever version of the
//! rows it has. It hands over what each run did: the version of every row it read, the rows it
//! wrote and those it lacked. A run counts if it read what handling all events one after another
//! would have shown it. Any other run leaves nothing behind, and its event runs again once
//! what it needs is there. So neither the order of the runs nor their number changes the result.
//!
//! The words used here:
//! - The front is the first event that isn't stored. Every event before it is.
//! - A cell stands for whatever a run can ask for: a row, a filter of rows, or the output of an
//!   effect. A version tells two contents of a cell apart.
//! - An event is settled if its last run leaves what the event is to leave, as far as is known.
//!
//! Events that JavaScript runs in order, each after all before it ended on the right rows, need
//! no such comparison. It hands over from which event to which it did so, and the rows they left.
//!
//! This is a state machine without any I/O. Each event is in one `EventState`, which only
//! `change_state` changes, and `plan_next_runs` alone decides what JavaScript does next:
//!
//! ```text
//! NeverStarted           -> Running | passed over: LeftForItsTurn, WaitingForEarlierEvent
//! Running                -> Finished | FailedOnRightRows | RunsOnlyAtItsTurn
//!                         | WaitingForRows | WaitingForOutputs | WaitingForSettledRows
//! Waiting for rows, outputs or an earlier event, once that is there   -> ReadyToRun
//! ReadyToRun             -> Running | WaitingForEarlierEvent | WaitingForRows
//! Finished               -> stored, at the front | WaitingForSettledRows, if a row it read changed
//! LeftForItsTurn         -> Finished, in order | WaitingForSettledRows
//! WaitingForSettledRows  -> Running | Finished, if it read the right rows after all
//! ```

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use hashbrown::{HashMap, HashSet};

/// A row by its table and id, or a filter of a table's rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// A hash of what a cell holds, so a run that read a row equal to the right one is right. For a
/// filter it covers which rows match and not what they hold: a run that reads by a filter also
/// reads each row that matches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Version(pub(crate) [u64; 2]);

/// The version of a filter that these rows match. Their order makes no difference.
pub(crate) fn version_of_members(members: impl Iterator<Item = CellId>) -> Version {
    let mut parts = [0_u64; 2];
    for CellId(id) in members {
        // This is splitmix64 from two places in its sequence. Nobody outside chooses the ids, so
        // it needs no secret key.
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

/// The version of every output of an effect. An output never changes once it is there.
pub(crate) const OUTPUT: Version = Version([0; 2]);

/// How a run ended.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum RunEnd {
    #[default]
    Over,
    /// It was aborted because JavaScript lacked the rows, filters or outputs in `misses`.
    AskedForWhatIsMissing,
    Failed,
    /// It was aborted because it read more than any handler does. Its rows may be of different
    /// times, and lead a handler that follows them in a circle.
    ReadTooMuch,
}

/// What one run did, but for reads of rows it had written itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct RunRecord {
    pub(crate) reads: Vec<(CellId, Version)>,
    /// Each row once, as the run left it.
    pub(crate) writes: Vec<(CellId, Version)>,
    /// Pairs of a filter and a row of `writes` that it matches, for the filters known so far.
    pub(crate) matched: Vec<(CellId, CellId)>,
    pub(crate) misses: Vec<CellId>,
    pub(crate) end: RunEnd,
}

impl RunRecord {
    pub(crate) fn cells_asked_for(&self) -> impl Iterator<Item = CellId> {
        let reads = self.reads.iter().map(|&(cell, _)| cell);
        reads.chain(self.misses.iter().copied())
    }

    pub(crate) fn cells(&self) -> impl Iterator<Item = CellId> {
        let writes = self.writes.iter().map(|&(cell, _)| cell);
        self.cells_asked_for().chain(writes)
    }
}

/// An event to run, and the rows JavaScript is to have for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RunToStart<R> {
    pub(crate) position: u64,
    pub(crate) rows: Vec<(CellId, Version, R)>,
    /// For each filter the last run read by.
    pub(crate) answers: Vec<FilterAnswer>,
    pub(crate) sees: RowsSeen,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FilterAnswer {
    pub(crate) filter: CellId,
    /// The rows that match as the events before the run leave them.
    pub(crate) matching: Vec<CellId>,
    /// The rows that this event or a later one may have left so that they match.
    pub(crate) left_later: Vec<CellId>,
}

/// Which rows a run sees.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RowsSeen {
    /// All that JavaScript has, some of which later events may have written.
    AtHand,
    /// Only the `rows` told with it. They are all that the last run asked for, and right, because
    /// every event before this one is stored. The run is aborted if it asks for more, so the
    /// one that counts waits for nothing. That way the branches of a handler always go on in the
    /// same order, however long storage took.
    OnlyItsOwn,
    /// The same rows, and it waits for whatever else it asks for. This is for handlers that ask for
    /// something new in every run, such as a row by a random id.
    ItsOwnAndAnswers,
}

/// The place of an event among those that wait for the same cell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Want {
    /// So storage is to be asked for the cell, or sooner than for the events after this one.
    IsNearest,
    ComesAfterOthers,
}

/// What became of the event at the front.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Front {
    Stored,
    /// Its handler failed on the right rows, and not only ahead of its turn.
    Failed,
    NotYet,
}

/// So many runs of the event at the front may be aborted for what they lack, before one gets
/// answers. Each is for one more row where a handler follows rows that name one another, and a
/// long chain of those would take too many runs.
const MOST_ABORTED_RUNS_AT_ITS_TURN: u32 = 20;

/// Saves runs where many events need the same outputs of effects, such as a price per block. Then
/// only one new event in so many starts early, as a probe. The ones it leaves out start once the
/// probe is done, when what they need is likely to be there.
#[derive(Debug)]
struct Probing {
    events_per_probe: u64,
    /// The share of first runs lately that were worth starting early: they asked for an output that
    /// nobody had asked for, or needed nothing. A run that only asked for rows doesn't count, since
    /// rows come soon and may name others.
    share_to_start: f64,
}

const MOST_EVENTS_PER_PROBE: u64 = 16;
/// How much one run counts in that share, and how much one does that needed nothing.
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

/// Limits how many events run again at once because rows they read changed. Each runs on what the
/// one before it left. If one of them reads other rows this time, all after it have to run once
/// more. So few start where that happens, and more where it doesn't.
#[derive(Debug)]
struct LimitOnReruns {
    counted_from_event: u64,
    /// Events further than this from `counted_from_event` have to wait.
    most: u64,
    last_started: u64,
}

const FEWEST_RERUNS: u64 = 16;

/// How many of the events that read a row are searched for the last that isn't done.
const MOST_READERS_BEFORE: usize = 32;

impl Default for LimitOnReruns {
    fn default() -> LimitOnReruns {
        LimitOnReruns {
            counted_from_event: 0,
            most: u64::MAX,
            last_started: 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EventState {
    /// No run of it was handed over. JavaScript starts such events without being told.
    NeverStarted,
    /// What its last run asked for is there.
    ReadyToRun,
    /// A row it read has changed since. It waits until every event before it is settled, or the
    /// row might change once more.
    WaitingForSettledRows,
    Running {
        /// Every event before it was settled as this run started.
        on_settled_rows: bool,
        started_by: StartedBy,
    },
    WaitingForRows {
        missing: u32,
    },
    /// It has every row it asked for, and waits for outputs of effects. That may take long, so
    /// unlike one that waits for rows it runs again as soon as a row it read changes.
    WaitingForOutputs {
        missing: u32,
    },
    /// An event before it, whose rows it reads, has to run first.
    WaitingForEarlierEvent,
    /// It never ran. JavaScript passed it over, because early runs of its handler are of no use.
    LeftForItsTurn,
    /// A run before its turn is of no use: see `MayRun::AtItsTurn` and `RunEnd::ReadTooMuch`.
    RunsOnlyAtItsTurn,
    /// Its last run ended, and read what the events before it leave as far as they ran.
    Finished,
    /// The same, but its handler failed.
    FailedOnRightRows,
}

impl EventState {
    /// Whether the event leaves what its last run left, or what the run that goes on will leave.
    fn is_settled(self) -> bool {
        matches!(
            self,
            EventState::Running {
                on_settled_rows: true,
                ..
            } | EventState::Finished
                | EventState::FailedOnRightRows
        )
    }
}

/// Who had a run start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StartedBy {
    /// It took the next event by itself.
    JavaScript,
    /// It named the event.
    Rust {
        /// The run doesn't see the rows at hand: see `RowsSeen`.
        has_own_rows: bool,
        /// The row that the event before is likely to leave otherwise than before, if this run
        /// started right after that one.
        row_likely_to_change_before_it: Option<CellId>,
    },
}

/// The runs of an event since every event before it is stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RunsAtItsTurn {
    None,
    /// Some were aborted for what they lacked.
    Aborted {
        runs: u32,
    },
    /// It waited for outputs. So its runs wait for answers, and go on without an output as far as
    /// they can.
    WaitForAnswers,
}

impl RunsAtItsTurn {
    fn with_one_more(self) -> RunsAtItsTurn {
        match self {
            RunsAtItsTurn::None => RunsAtItsTurn::Aborted { runs: 1 },
            RunsAtItsTurn::Aborted { runs } => RunsAtItsTurn::Aborted { runs: runs + 1 },
            RunsAtItsTurn::WaitForAnswers => RunsAtItsTurn::WaitForAnswers,
        }
    }
}

/// Whether an event may run before its turn, which comes once every event before it is stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum MayRun {
    BeforeItsTurn,
    /// It may, but not again because a row it read changed. Its handler waits for something other
    /// than `context`, such as a timer, and later events change the rows at hand meanwhile.
    BeforeItsTurnUntilRowsChange,
    /// It may not. Two runs on the same rows asked for different ones, so what one run asked for is
    /// of no use to the next.
    AtItsTurn,
}

#[derive(Debug)]
struct Event {
    state: EventState,
    /// Whether that run counts or not: the next one is likely to do the same.
    last_run: RunRecord,
    /// Later events in the state `WaitingForEarlierEvent`.
    waited_for_by: Vec<u64>,
    runs_at_its_turn: RunsAtItsTurn,
    may_run: MayRun,
    /// Some run before its turn asked for rows that weren't there.
    asked_for_rows_before_its_turn: bool,
}

impl Event {
    fn new() -> Event {
        Event {
            state: EventState::NeverStarted,
            last_run: RunRecord::default(),
            waited_for_by: Vec::new(),
            runs_at_its_turn: RunsAtItsTurn::None,
            may_run: MayRun::BeforeItsTurn,
            asked_for_rows_before_its_turn: false,
        }
    }
}

/// Events in order, each with what it has to do with a cell. Most often there are few, and the
/// first one is removed once it is stored.
#[derive(Debug)]
struct ByEvent<T>(VecDeque<(u64, T)>);

impl<T> Default for ByEvent<T> {
    fn default() -> ByEvent<T> {
        ByEvent(VecDeque::new())
    }
}

impl<T: Copy> ByEvent<T> {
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

    /// The nearest event before `position`.
    fn before(&self, position: u64) -> Option<(u64, T)> {
        let (Ok(place) | Err(place)) = self.place_of(position);
        self.0.get(place.checked_sub(1)?).copied()
    }

    /// The events before `position`, the nearest first.
    fn last_before(&self, position: u64) -> impl Iterator<Item = u64> {
        let (Ok(place) | Err(place)) = self.place_of(position);
        self.0.range(..place).rev().map(|&(event, _)| event)
    }

    fn after(&self, position: u64) -> impl Iterator<Item = u64> {
        let (Ok(place) | Err(place)) = self.place_of(position + 1);
        self.0.range(place..).map(|&(event, _)| event)
    }

    fn insert(&mut self, position: u64, what: T) {
        match self.place_of(position) {
            Ok(place) => self.0[place].1 = what,
            Err(place) => self.0.insert(place, (position, what)),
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
    /// What the last stored event left in it. None as long as storage wasn't asked.
    stored: Option<Version>,
    /// What events that aren't stored yet leave in it.
    written_by: ByEvent<Version>,
    read_by: ByEvent<()>,
    wanted_by: Vec<u64>,
    /// Some event read the row and then wrote it, as one that counts does.
    is_rewritten: bool,
    /// An event that read another version of the row than before asked for other rows then, as one
    /// does that finds the id of the next row here.
    decides_what_is_read_next: bool,
    /// The version JavaScript has at hand, as far as is known from its runs.
    in_javascript: Option<Version>,
    filter: Option<Box<Filter>>,
    /// It stands for the output of an effect.
    is_output: bool,
    /// The filters that match the row as storage has it or as some event left it.
    in_filters: Vec<CellId>,
}

/// Which rows match a filter.
#[derive(Debug, Default)]
struct Filter {
    /// The rows that match as the last stored event left them. None as long as storage wasn't
    /// asked.
    stored: Option<BTreeSet<CellId>>,
    /// By row, the events that aren't stored yet and leave it so that it matches.
    left_by: BTreeMap<CellId, ByEvent<()>>,
}

/// How JavaScript goes on from here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum OrderOfRuns {
    /// It starts events ahead of their turn, and Rust names those that are to run again.
    #[default]
    AheadOfTheirTurn,
    /// It runs one event after another, each on right rows. Any that Rust named would interrupt it.
    OneAfterAnother,
}

/// What follows, for JavaScript to do.
pub(crate) enum NextRuns<R> {
    /// Nothing until it tells more.
    AreUpToJavaScript,
    /// It runs all events from this one on in order, after it let go of the wrong rows.
    GoInOrder {
        from: u64,
        wrong_rows: Vec<CellId>,
        /// Events after `from` ran already. Those here are as if they never did.
        goes_back: bool,
        dropped: Vec<u64>,
    },
    AreNamed {
        runs: Vec<RunToStart<R>>,
        /// Cells to read from storage, each with the event that waits for it.
        wanted: Vec<(CellId, u64)>,
    },
}

#[derive(Debug, Default)]
pub(crate) struct EventRuns {
    order_of_runs: OrderOfRuns,
    front: u64,
    events: VecDeque<Event>,
    cells: Vec<Cell>,
    /// No event from here on ever started.
    first_never_started: u64,
    ready_to_run: BTreeSet<u64>,
    waiting_for_settled_rows: BTreeSet<u64>,
    first_unsettled: u64,
    /// JavaScript let go of its rows when this was `first_never_started`. Until all before it are
    /// stored, it finds older versions of some rows in memory than those events left.
    rows_forgotten_before: u64,
    /// How many events are neither `NeverStarted` nor `Finished`.
    unfinished_events: usize,
    probing: Probing,
    last_event_started_early: u64,
    /// The events that probes left out, some of which may have run since.
    passed_over_by_probes: BTreeSet<u64>,
    limit_on_reruns: LimitOnReruns,
    events_left_for_their_turn: usize,
    /// The events Rust named, until JavaScript tells of their start.
    named_but_not_started: BTreeSet<u64>,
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

    pub(crate) fn make_filter(&mut self, id: CellId) {
        self.cell(id).filter = Some(Box::default());
    }

    pub(crate) fn is_filter(&self, CellId(id): CellId) -> bool {
        self.cells[id as usize].filter.is_some()
    }

    pub(crate) fn make_output(&mut self, id: CellId) {
        self.cell(id).is_output = true;
    }

    fn is_output(&self, CellId(id): CellId) -> bool {
        self.cells[id as usize].is_output
    }

    pub(crate) fn output_arrived(&mut self, id: CellId) {
        self.row_arrived(id, OUTPUT);
    }

    /// The event no longer waits for the cell: its handler hears of a failure in place of the
    /// output, or won't ask for that row on the right rows.
    pub(crate) fn go_on_without(&mut self, id: CellId, position: u64) {
        let wanted_by = &mut self.cell(id).wanted_by;
        let before = wanted_by.len();
        wanted_by.retain(|&other| other != position);
        if wanted_by.len() < before {
            self.count_one_arrived_for(position);
        }
    }

    /// Whether effects may be called for the last run of the event, or for the one that goes on.
    ///
    /// Before its turn an event may see rows that an earlier one is about to change, and call an
    /// effect with an input nobody needs. Where the rows are right, the output is there by its
    /// turn, which is worth more.
    pub(crate) fn may_call_effects(&self, position: u64) -> bool {
        position == self.front || self.events[self.index_of(position)].may_run != MayRun::AtItsTurn
    }

    /// The filter, which nobody asked for before, matches the row as the event left it.
    pub(crate) fn add_match_with_new_filter(&mut self, position: u64, filter: CellId, row: CellId) {
        let last_run = &mut self.event(position).last_run;
        debug_assert!(last_run.writes.iter().any(|&(written, _)| written == row));
        last_run.matched.push((filter, row));
        self.add_match_left_by(position, filter, row);
    }

    /// Whether no event reads the filter or waits for it.
    pub(crate) fn is_unread(&self, CellId(id): CellId) -> bool {
        let cell = &self.cells[id as usize];
        cell.read_by.is_empty() && cell.wanted_by.is_empty()
    }

    /// What the last runs of all events missed, whether it is there by now or not.
    pub(crate) fn missed_cells(&self) -> impl Iterator<Item = CellId> {
        let events = self.events.iter();
        events.flat_map(|event| event.last_run.misses.iter().copied())
    }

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

    /// The rows that some filter may match.
    pub(crate) fn matching_cells(&self) -> impl Iterator<Item = CellId> {
        let cells = (0..).map(CellId).zip(&self.cells);
        cells
            .filter(|(_, cell)| !cell.in_filters.is_empty())
            .map(|(id, _)| id)
    }

    pub(crate) fn starting_at(front: u64) -> EventRuns {
        EventRuns {
            front,
            first_never_started: front,
            first_unsettled: front,
            ..EventRuns::default()
        }
    }

    /// Forgets every run, the contents of all cells, and the events from `end` on.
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

    pub(crate) fn first_unsettled(&self) -> u64 {
        self.first_unsettled
    }

    pub(crate) fn end(&self) -> u64 {
        self.front + self.events.len() as u64
    }

    /// The first event from which JavaScript can run all in order, each counting as it ends, and the
    /// rows it has to let go of before.
    ///
    /// Once all events that started are done that is the next one. Where events were left for their
    /// turn it is the first that isn't done, though later ones ran: they run once more then.
    ///
    /// None if that isn't possible yet: that event waits for something, or JavaScript may lack a row
    /// that an event left and storage doesn't have. Or it can't tell which filters match the rows
    /// that later events left, as `may_go_back` says.
    fn wrong_rows_at_hand(
        &self,
        front_known_to_javascript: u64,
        may_go_back: bool,
        at_hand: impl Fn(CellId) -> Option<Version>,
    ) -> Option<(u64, Vec<CellId>)> {
        let from = if self.unfinished_events == 0 {
            self.first_never_started
        } else if !may_go_back {
            return None;
        } else {
            self.first_left_for_its_turn()?
        };
        if front_known_to_javascript < self.rows_forgotten_before {
            return None;
        }
        let mut wrong = Vec::new();
        for (id, cell) in (0..).map(CellId).zip(&self.cells) {
            let is_stored = cell.written_by.before(from).is_none();
            match at_hand(id) {
                Some(version) if self.version_before(id, from) == Some(version) => {}
                Some(_) if is_stored => wrong.push(id),
                None if is_stored => {}
                Some(_) | None => return None,
            }
        }
        Some((from, wrong))
    }

    /// The first event that isn't done, where events were left for their turn and it may run.
    fn first_left_for_its_turn(&self) -> Option<u64> {
        let first = self.first_unsettled;
        // JavaScript would start those it was told of once more, after it ran them in order.
        if self.events_left_for_their_turn == 0
            || !self.named_but_not_started.is_empty()
            || first >= self.first_never_started
        {
            return None;
        }
        let place = self.index_of(first);
        let event = &self.events[place];
        // One that ran at its turn before asked for more then, and may do so each time.
        let may_run = event.runs_at_its_turn == RunsAtItsTurn::None
            && matches!(
                event.state,
                EventState::LeftForItsTurn
                    | EventState::WaitingForSettledRows
                    | EventState::ReadyToRun
            );
        let mut before = self.events.range(..place);
        (may_run && before.all(|event| event.state == EventState::Finished)).then_some(first)
    }

    /// JavaScript is told to run the events from this one on in order. So the runs they had don't
    /// count, but those that wait for something still say what to bring. Returns the events that
    /// are as if they never ran.
    fn drop_runs_from(&mut self, from: u64) -> Vec<u64> {
        let mut dropped = Vec::new();
        // The last goes first, so that none has to run again for what an earlier one takes back.
        for position in (from..self.first_never_started).rev() {
            if !matches!(
                self.event(position).state,
                EventState::Running { .. }
                    | EventState::WaitingForSettledRows
                    | EventState::Finished
                    | EventState::FailedOnRightRows
            ) {
                continue;
            }
            let last_run = std::mem::take(&mut self.event(position).last_run);
            for &(cell, _) in &last_run.reads {
                self.cell(cell).read_by.remove(position);
            }
            self.replace_rows_left(position, &last_run, &RunRecord::default());
            self.change_state(position, EventState::LeftForItsTurn);
            dropped.push(position);
        }
        dropped
    }

    /// Has the events left for their turn run like any other, as soon as every event before them is
    /// settled, because JavaScript can't run them in order now.
    ///
    /// It may be able to once it started all that were named. So the turn of an event has to wait
    /// for that: this returns false, and no more may be named, or it might wait for ever.
    fn run_left_for_their_turn(&mut self) -> bool {
        let mut position = self.first_unsettled;
        while self.events_left_for_their_turn > 0 && position < self.first_never_started {
            let state = self.event(position).state;
            if !self.named_but_not_started.is_empty() {
                return state != EventState::LeftForItsTurn;
            }
            if state == EventState::LeftForItsTurn {
                self.change_state(position, EventState::WaitingForSettledRows);
            } else if !matches!(
                state,
                EventState::WaitingForSettledRows | EventState::Finished
            ) {
                break;
            }
            position += 1;
        }
        true
    }

    /// Decides what follows. This is the only place that does.
    ///
    /// `front_known_to_javascript` is the front it knew of before it did what it handed over last,
    /// and `at_hand` tells which rows it has. See `start_runs` for `until` and `find_row`.
    pub(crate) fn plan_next_runs<R>(
        &mut self,
        until: u64,
        front_known_to_javascript: u64,
        may_go_back: bool,
        at_hand: impl Fn(CellId) -> Option<Version>,
        find_row: impl FnMut(CellId, Option<u64>, u64) -> Option<R>,
    ) -> NextRuns<R> {
        if self.order_of_runs == OrderOfRuns::OneAfterAnother {
            return NextRuns::AreUpToJavaScript;
        }
        match self.wrong_rows_at_hand(front_known_to_javascript, may_go_back, at_hand) {
            Some((from, _)) if from == self.end() => NextRuns::AreUpToJavaScript,
            Some((from, wrong_rows)) => {
                self.order_of_runs = OrderOfRuns::OneAfterAnother;
                NextRuns::GoInOrder {
                    from,
                    wrong_rows,
                    goes_back: from < self.first_never_started,
                    dropped: self.drop_runs_from(from),
                }
            }
            None if self.run_left_for_their_turn() => self.start_runs(until, find_row),
            None => NextRuns::AreUpToJavaScript,
        }
    }

    /// JavaScript did something other than to run the next event to its end on right rows.
    pub(crate) fn javascript_left_the_order(&mut self) {
        self.order_of_runs = OrderOfRuns::AheadOfTheirTurn;
    }

    /// JavaScript let go of all its rows.
    pub(crate) fn javascript_forgot_rows(&mut self) {
        self.javascript_left_the_order();
        self.rows_forgotten_before = self.first_never_started;
    }

    /// A run of the event started, maybe without being named. The events between it and the last that
    /// ever started were passed over: see `Probing`.
    pub(crate) fn run_started(&mut self, position: u64) {
        self.javascript_left_the_order();
        if position < self.front {
            return;
        }
        if position < self.first_never_started {
            self.named_but_not_started.remove(&position);
            if !matches!(self.event(position).state, EventState::Running { .. }) {
                // JavaScript started it as the next one in order.
                self.stop_waiting(position);
                self.start_run(position, StartedBy::JavaScript);
            }
            return;
        }
        while self.first_never_started < position {
            let passed_over_by_probes = self.first_never_started;
            self.first_never_started += 1;
            let probe = self.last_event_started_early;
            if probe < self.front || self.event(probe).state == EventState::Finished {
                self.change_state(passed_over_by_probes, EventState::ReadyToRun);
            } else {
                self.change_state(passed_over_by_probes, EventState::WaitingForEarlierEvent);
                self.event(probe).waited_for_by.push(passed_over_by_probes);
                self.passed_over_by_probes.insert(passed_over_by_probes);
            }
        }
        self.start_next_never_started();
        self.last_event_started_early = position;
    }

    /// JavaScript passed over the next events, up to this one, because early runs of their handlers
    /// are of no use.
    pub(crate) fn leave_events_for_their_turn(&mut self, until: u64) {
        while self.first_never_started < until {
            let position = self.first_never_started;
            self.first_never_started += 1;
            self.change_state(position, EventState::LeftForItsTurn);
        }
    }

    fn start_next_never_started(&mut self) {
        let position = self.first_never_started;
        self.first_never_started += 1;
        self.start_run(position, StartedBy::JavaScript);
    }

    fn start_run(&mut self, position: u64, started_by: StartedBy) {
        let on_settled_rows = self.is_settled_before(position);
        self.change_state(
            position,
            EventState::Running {
                on_settled_rows,
                started_by,
            },
        );
    }

    pub(crate) fn events_per_probe(&self) -> u64 {
        self.probing.events_per_probe
    }

    fn restrict_early_runs(&mut self, position: u64, may_run: MayRun) {
        let event = self.event(position);
        event.may_run = event.may_run.max(may_run);
    }

    /// The handler waits for something other than `context`.
    pub(crate) fn handler_awaits_own_work(&mut self, position: u64) {
        self.javascript_left_the_order();
        if position >= self.front {
            self.restrict_early_runs(position, MayRun::BeforeItsTurnUntilRowsChange);
        }
    }

    /// The event ran in order, with every event before it done.
    pub(crate) fn count_run_at_its_turn(&mut self, position: u64) {
        let event = self.event(position);
        event.runs_at_its_turn = event.runs_at_its_turn.with_one_more();
    }

    /// The events ran in order, and all of their runs count. `writes` has each row once, with the
    /// last event that wrote it, and `matched` the filters that match those rows.
    pub(crate) fn finish_events_run_in_order(
        &mut self,
        from: u64,
        until: u64,
        writes: &[(u64, CellId, Version)],
        matched: &[(u64, (CellId, CellId))],
    ) {
        while self.first_never_started <= until {
            self.start_next_never_started();
        }
        let mut before: BTreeMap<u64, RunRecord> = BTreeMap::new();
        for position in from..=until {
            self.stop_waiting(position);
            let last_run = std::mem::take(&mut self.event(position).last_run);
            if last_run != RunRecord::default() {
                for &(cell, _) in &last_run.reads {
                    self.cell(cell).read_by.remove(position);
                }
                before.insert(position, last_run);
            }
            self.change_state(position, EventState::Finished);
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
            self.replace_rows_left(position, &before, &now);
            self.event(position).last_run = now;
        }
        for position in from..=until {
            self.wake_events_waiting_for(position);
        }
    }

    /// None if every event is stored.
    pub(crate) fn state_of_front(&self) -> Option<EventState> {
        self.events.front().map(|event| event.state)
    }

    /// The nearest event that could run if more were allowed to. JavaScript starts new ones
    /// up to `may_start_until` without being told.
    pub(crate) fn next_event_that_could_run(&self, may_start_until: u64) -> Option<u64> {
        let next = self.first_never_started.max(may_start_until + 1);
        let next = Some(next).filter(|&next| next < self.end());
        self.ready_to_run.first().copied().or(next)
    }

    /// Whether the event at the front still waits for rows it asked for before its turn.
    pub(crate) fn is_front_late(&self) -> bool {
        self.events.front().is_some_and(|event| {
            event.asked_for_rows_before_its_turn
                && matches!(event.state, EventState::WaitingForRows { .. })
        })
    }

    pub(crate) fn is_wanted_by(&self, CellId(id): CellId, position: u64) -> bool {
        self.cells[id as usize].wanted_by.contains(&position)
    }

    /// JavaScript is told to let go of all its rows once it did what it was told before.
    pub(crate) fn javascript_will_forget_rows(&mut self) {
        for cell in &mut self.cells {
            cell.in_javascript = None;
        }
    }

    /// For each cell, whether the last run of some event names it.
    pub(crate) fn named_cells(&self) -> Vec<bool> {
        let mut is_named = vec![false; self.cells.len()];
        for CellId(cell) in self.events.iter().flat_map(|event| event.last_run.cells()) {
            is_named[cell as usize] = true;
        }
        is_named
    }

    /// The cell, which no event names, stands for something else from now on.
    pub(crate) fn reuse_cell(&mut self, id: CellId) {
        *self.cell(id) = Cell::default();
    }

    pub(crate) fn stored_version(&self, CellId(id): CellId) -> Option<Version> {
        self.cells[id as usize].stored
    }

    /// Has the events up to this one start that a probe left out. If they need something that no other
    /// event asked for, it would come too late otherwise.
    pub(crate) fn start_events_passed_over_until(&mut self, near: u64) {
        while let Some(&position) = self.passed_over_by_probes.first()
            && position <= near
        {
            self.passed_over_by_probes.pop_first();
            if position >= self.front
                && self.event(position).state == EventState::WaitingForEarlierEvent
            {
                self.make_ready_to_run(position);
            }
        }
    }

    /// Starts the nearest events that are to run again, none past `until`. `find_row` finds the row
    /// of a cell as the event at a position left it, or else as stored, for the event at another
    /// position. Where it finds none any more, the row is to be brought from storage first.
    fn start_runs<R>(
        &mut self,
        until: u64,
        mut find_row: impl FnMut(CellId, Option<u64>, u64) -> Option<R>,
    ) -> NextRuns<R> {
        let mut wanted = Vec::new();
        let mut started: Vec<RunToStart<R>> = Vec::new();
        // Those of `started` whose rows the events after them can count on.
        let mut likely_to_end: HashSet<u64> = HashSet::new();
        let mut may_run_again_now = true;
        while let Some(position) = self
            .next_to_start(may_run_again_now)
            .filter(|&next| next <= until)
        {
            if self.event(position).state == EventState::WaitingForSettledRows {
                if self.is_right_after_all(position) {
                    continue;
                }
                if !self.may_run_again_now(position) {
                    may_run_again_now = false;
                    continue;
                }
            }
            let rewriter = self.unfinished_reader_that_rewrites(position);
            let waits_for = rewriter
                .map(|(event, _)| event)
                .filter(|event| !likely_to_end.contains(event))
                .max(self.unfinished_writer(position, &started));
            if let Some(event) = waits_for {
                self.change_state(position, EventState::WaitingForEarlierEvent);
                self.event(event).waited_for_by.push(position);
                continue;
            }
            let sees = self.rows_seen(position);
            let (asked, answers) = self.asked_by_last_run(position);
            let rows = self.rows_to_send(position, &asked, sees, &started, &mut find_row);
            let rows = match rows {
                Ok(rows) => rows,
                Err(lost) => {
                    let missing = u32::try_from(lost.len());
                    let missing = missing.expect("a run reads fewer than 2^32 rows");
                    self.change_state(position, EventState::WaitingForRows { missing });
                    for id in lost {
                        if self.wait_for_cell(id, position) == Some(Want::IsNearest) {
                            wanted.push((id, position));
                        }
                    }
                    continue;
                }
            };
            for &(id, version, _) in &rows {
                self.cell(id).in_javascript = Some(version);
            }
            if position == self.front {
                self.count_run_at_its_turn(position);
            }
            let started_by = StartedBy::Rust {
                has_own_rows: sees != RowsSeen::AtHand,
                row_likely_to_change_before_it: rewriter.map(|(_, cell)| cell),
            };
            self.start_run(position, started_by);
            self.named_but_not_started.insert(position);
            self.rerun_readers_of_last_run(position);
            if rewriter.is_none_or(|(_, cell)| !self.cell(cell).decides_what_is_read_next) {
                likely_to_end.insert(position);
                self.wake_events_waiting_for(position);
            }
            started.push(RunToStart {
                position,
                rows,
                answers,
                sees,
            });
        }
        NextRuns::AreNamed {
            runs: started,
            wanted,
        }
    }

    fn next_to_start(&self, may_run_again_now: bool) -> Option<u64> {
        let stale = self.waiting_for_settled_rows.first().copied();
        let stale = stale.filter(|&stale| may_run_again_now && self.is_settled_before(stale));
        self.ready_to_run
            .first()
            .copied()
            .into_iter()
            .chain(stale)
            .min()
    }

    /// Whether the last run of the event saw the right rows all the same: the events it read from
    /// ran again and left the same. Then there is no need for another.
    fn is_right_after_all(&mut self, position: u64) -> bool {
        if self.event(position).last_run == RunRecord::default() {
            return false;
        }
        let end = self.event(position).last_run.end;
        if matches!(end, RunEnd::Failed | RunEnd::ReadTooMuch)
            || !self.last_run_saw_final_rows(position)
        {
            return false;
        }
        if end == RunEnd::Over {
            self.change_state(position, EventState::Finished);
            self.wake_events_waiting_for(position);
        } else {
            self.wait_for_outputs(position);
        }
        true
    }

    fn rows_seen(&self, position: u64) -> RowsSeen {
        let event = &self.events[self.index_of(position)];
        if position != self.front {
            return RowsSeen::AtHand;
        }
        match event.runs_at_its_turn {
            RunsAtItsTurn::WaitForAnswers => RowsSeen::ItsOwnAndAnswers,
            RunsAtItsTurn::Aborted { runs }
                if event.may_run == MayRun::AtItsTurn || runs >= MOST_ABORTED_RUNS_AT_ITS_TURN =>
            {
                RowsSeen::ItsOwnAndAnswers
            }
            RunsAtItsTurn::Aborted { .. } => RowsSeen::OnlyItsOwn,
            RunsAtItsTurn::None
                if event.last_run.end == RunEnd::ReadTooMuch
                    || event.may_run == MayRun::BeforeItsTurnUntilRowsChange =>
            {
                RowsSeen::OnlyItsOwn
            }
            RunsAtItsTurn::None => RowsSeen::AtHand,
        }
    }

    /// All the last run of the event read or missed, with the rows the filters among it match, each
    /// once.
    fn asked_by_last_run(&self, position: u64) -> (Vec<CellId>, Vec<FilterAnswer>) {
        let last_run = &self.events[self.index_of(position)].last_run;
        let mut asked: Vec<CellId> = last_run.cells_asked_for().collect();
        let answers: Vec<FilterAnswer> = asked
            .iter()
            .filter_map(|&id| self.answer_of(id, position))
            .collect();
        asked.extend(answers.iter().flat_map(|answer| &answer.matching));
        asked.sort_unstable();
        asked.dedup();
        (asked, answers)
    }

    /// Those of the rows that JavaScript has another version of or none, or all of them where the
    /// run sees no others. Those `find_row` finds no more are the error.
    fn rows_to_send<R>(
        &self,
        position: u64,
        asked: &[CellId],
        sees: RowsSeen,
        started: &[RunToStart<R>],
        find_row: &mut impl FnMut(CellId, Option<u64>, u64) -> Option<R>,
    ) -> Result<Vec<(CellId, Version, R)>, Vec<CellId>> {
        let mut rows: Vec<(CellId, Version, R)> = Vec::new();
        let mut lost = Vec::new();
        for &id in asked {
            // JavaScript keeps every output.
            if self.is_filter(id) || self.is_output(id) {
                continue;
            }
            let writer = self.last_writer(id, position);
            // JavaScript runs these in order, so it has that event's row by then.
            if writer.is_some_and(|writer| was_just_named(started, writer)) {
                continue;
            }
            let Some(version) = self.version_before(id, position) else {
                continue;
            };
            let CellId(number) = id;
            let in_javascript = self.cells[number as usize].in_javascript;
            if sees == RowsSeen::AtHand && in_javascript == Some(version) {
                continue;
            }
            match find_row(id, writer, position) {
                Some(row) => rows.push((id, version, row)),
                None => lost.push(id),
            }
        }
        if lost.is_empty() { Ok(rows) } else { Err(lost) }
    }

    /// The run that starts is likely to leave other rows than the last one of the event. So those
    /// who read what that wrote run again right after it, rather than one after another, each once
    /// Rust heard of the one before.
    fn rerun_readers_of_last_run(&mut self, position: u64) {
        let writes = std::mem::take(&mut self.event(position).last_run.writes);
        for &(id, _) in &writes {
            for reader in self.readers_that_ran(id, position) {
                self.change_state(reader, EventState::WaitingForSettledRows);
            }
        }
        self.event(position).last_run.writes = writes;
    }

    /// Whether the nearest `WaitingForSettledRows` event is to run again now. See `LimitOnReruns`.
    fn may_run_again_now(&mut self, position: u64) -> bool {
        if position != self.front && self.event(position).may_run != MayRun::BeforeItsTurn {
            return false;
        }
        let LimitOnReruns {
            counted_from_event,
            most,
            last_started,
        } = self.limit_on_reruns;
        if position <= last_started {
            // It has to run once more, so the ones since `counted_from_event` are as many as turned out
            // right.
            self.limit_on_reruns.most =
                (2 * position.saturating_sub(counted_from_event)).max(FEWEST_RERUNS);
            self.limit_on_reruns.counted_from_event = position;
        } else if position - counted_from_event >= most {
            if last_started >= self.front
                && matches!(self.event(last_started).state, EventState::Running { .. })
            {
                return false;
            }
            self.limit_on_reruns.most = most.saturating_mul(2);
            self.limit_on_reruns.counted_from_event = position;
        }
        self.limit_on_reruns.last_started = position;
        true
    }

    /// Takes in what the run of the event did. Returns the cells to read from storage for it, or
    /// None if the run was dropped before JavaScript told of its end.
    pub(crate) fn finish_run(&mut self, position: u64, record: RunRecord) -> Option<Vec<CellId>> {
        self.javascript_left_the_order();
        let state = (position >= self.front).then(|| self.event(position).state);
        let Some(EventState::Running { started_by, .. }) = state else {
            for (cell, version) in record.writes {
                self.cell(cell).in_javascript = Some(version);
            }
            return None;
        };
        let is_over = record.end == RunEnd::Over;
        let (has_own_rows, row_likely_to_change_before_it) = match started_by {
            StartedBy::JavaScript => (false, None),
            StartedBy::Rust {
                has_own_rows,
                row_likely_to_change_before_it,
            } => (has_own_rows, row_likely_to_change_before_it),
        };
        if let Some(cell) = row_likely_to_change_before_it {
            self.cell(cell).decides_what_is_read_next = record.end == RunEnd::AskedForWhatIsMissing;
        }
        // A row sent to JavaScript may be overwritten there by a run it did before the row came. So
        // what runs saw tells better which version it has.
        if !has_own_rows {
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
        let before = std::mem::take(&mut self.event(position).last_run);
        for &(cell, _) in &before.reads {
            self.cell(cell).read_by.remove(position);
        }
        let mut now = record;
        self.note_changing_misses(position, &before, &now);
        if started_by == StartedBy::JavaScript {
            self.learn_from_first_run(&now);
        }
        // An event may read and write many rows, so they aren't compared one by one.
        let written: HashSet<CellId> = match is_over {
            true => now.writes.iter().map(|&(cell, _)| cell).collect(),
            false => HashSet::new(),
        };
        for &(id, _) in &now.reads {
            let is_rewritten = written.contains(&id);
            let cell = self.cell(id);
            cell.read_by.insert(position, ());
            cell.is_rewritten |= is_rewritten;
        }
        // What an aborted run wrote until then doesn't tell what the event will leave. The last run
        // that got to its end still does, for the events that have to wait for this one.
        if is_over {
            self.replace_rows_left(position, &before, &now);
        } else {
            now.writes = before.writes;
            now.matched = before.matched;
        }
        if now.end == RunEnd::AskedForWhatIsMissing
            && position != self.front
            && self.event(position).may_run == MayRun::AtItsTurn
        {
            self.event(position).last_run = now;
            self.change_state(position, EventState::RunsOnlyAtItsTurn);
            return Some(Vec::new());
        }
        let mut wanted = Vec::new();
        let mut missing = 0;
        let mut lacks_output = false;
        // A row it read may be missing too, where only a later event has written it so far.
        for cell in now.cells_asked_for() {
            if self.version_before(cell, position).is_none() {
                if self.is_output(cell) {
                    lacks_output = true;
                    continue;
                }
                match self.wait_for_cell(cell, position) {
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
            self.event(position).asked_for_rows_before_its_turn |= is_ahead;
            self.change_state(position, EventState::WaitingForRows { missing });
        } else if end == RunEnd::ReadTooMuch {
            self.change_state(position, EventState::RunsOnlyAtItsTurn);
        } else if end == RunEnd::AskedForWhatIsMissing && lacks_output {
            if self.last_run_saw_right_rows(position) {
                self.wait_for_outputs(position);
            } else {
                self.change_state(position, EventState::WaitingForSettledRows);
            }
        } else if end != RunEnd::AskedForWhatIsMissing && self.last_run_saw_right_rows(position) {
            let state = if is_over {
                EventState::Finished
            } else {
                EventState::FailedOnRightRows
            };
            self.change_state(position, state);
        } else {
            self.make_ready_to_run(position);
        }
        if is_over {
            self.wake_events_waiting_for(position);
        }
        Some(wanted)
    }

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

    /// Has the event wait for the cell. None if it does already, since a run may ask for the same
    /// cell twice.
    fn wait_for_cell(&mut self, id: CellId, position: u64) -> Option<Want> {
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

    /// Notes whether two runs that read the same rows asked for different ones next.
    fn note_changing_misses(&mut self, position: u64, before: &RunRecord, now: &RunRecord) {
        if now.end != RunEnd::AskedForWhatIsMissing {
            return;
        }
        let still_asks = |cell: &CellId| {
            now.misses.contains(cell) || now.reads.iter().any(|(read, _)| read == cell)
        };
        let asks_others =
            now.reads.starts_with(&before.reads) && !before.misses.iter().all(still_asks);
        if asks_others {
            self.restrict_early_runs(position, MayRun::AtItsTurn);
        }
    }

    /// The event waits for the outputs its last run missed, or is ready if they came meanwhile.
    fn wait_for_outputs(&mut self, position: u64) {
        let mut missing = 0;
        for cell in self.event(position).last_run.misses.clone() {
            if self.is_output(cell)
                && self.version_before(cell, position).is_none()
                && self.wait_for_cell(cell, position).is_some()
            {
                missing += 1;
            }
        }
        if missing > 0 {
            self.change_state(position, EventState::WaitingForOutputs { missing });
        } else {
            self.make_ready_to_run(position);
        }
    }

    /// The event no longer waits for any row or output.
    fn stop_waiting(&mut self, position: u64) {
        if !matches!(
            self.event(position).state,
            EventState::WaitingForRows { .. } | EventState::WaitingForOutputs { .. }
        ) {
            return;
        }
        let last_run = std::mem::take(&mut self.event(position).last_run);
        for cell in last_run.cells_asked_for() {
            self.cell(cell).wanted_by.retain(|&other| other != position);
        }
        self.event(position).last_run = last_run;
    }

    /// Storage told what the cell holds, or an effect returned its output.
    pub(crate) fn row_arrived(&mut self, id: CellId, version: Version) {
        let cell = self.cell(id);
        // What an event stored meanwhile left is newer than the answer.
        cell.stored.get_or_insert(version);
        self.wake_events_waiting_for_cell(id);
    }

    /// Storage told which rows match the filter. The caller corrected `members` for the events that
    /// were stored since storage was asked.
    pub(crate) fn filter_arrived(&mut self, id: CellId, members: impl Iterator<Item = CellId>) {
        let members: BTreeSet<CellId> = members.collect();
        for &row in &members {
            self.note_filter_may_match(id, row);
        }
        if let Some(filter) = &mut self.cell(id).filter {
            filter.stored.get_or_insert(members);
        }
        self.wake_events_waiting_for_cell(id);
    }

    fn wake_events_waiting_for_cell(&mut self, id: CellId) {
        for position in std::mem::take(&mut self.cell(id).wanted_by) {
            if position >= self.front {
                self.count_one_arrived_for(position);
            }
        }
    }

    /// Storage refuses to read the cell. If the event at the front asked for it because of rows
    /// that were wrong, it runs again without waiting for it.
    pub(crate) fn cell_was_refused(&mut self, id: CellId) {
        if self.is_wanted_by(id, self.front) && !self.last_run_saw_right_rows(self.front) {
            self.go_on_without(id, self.front);
        }
    }

    fn count_one_arrived_for(&mut self, position: u64) {
        if let EventState::WaitingForRows { missing } | EventState::WaitingForOutputs { missing } =
            &mut self.event(position).state
        {
            *missing -= 1;
            if *missing == 0 {
                self.make_ready_to_run(position);
            }
        }
    }

    /// Stores the event at the front if its last run counts, or has it run once more if that failed
    /// or stopped before its turn.
    pub(crate) fn store_front(&mut self) -> Front {
        let Some(event) = self.events.front() else {
            return Front::NotYet;
        };
        let position = self.front;
        match event.state {
            EventState::Finished => {}
            EventState::FailedOnRightRows if event.runs_at_its_turn != RunsAtItsTurn::None => {
                return Front::Failed;
            }
            // An early run may fail for a reason of that moment, such as a request the handler
            // makes.
            EventState::FailedOnRightRows | EventState::RunsOnlyAtItsTurn => {
                self.make_ready_to_run(position);
                return Front::NotYet;
            }
            EventState::NeverStarted
            | EventState::ReadyToRun
            | EventState::WaitingForSettledRows
            | EventState::Running { .. }
            | EventState::WaitingForRows { .. }
            | EventState::LeftForItsTurn
            | EventState::WaitingForEarlierEvent => return Front::NotYet,
            // The handler may not need the output, as when it gives up on the effect after some
            // time.
            EventState::WaitingForOutputs { .. } => {
                self.stop_waiting(position);
                self.event(position).runs_at_its_turn = RunsAtItsTurn::WaitForAnswers;
                self.change_state(position, EventState::ReadyToRun);
                return Front::NotYet;
            }
        }
        let RunRecord { reads, writes, .. } = std::mem::take(&mut self.events[0].last_run);
        for (cell, _) in reads {
            self.cell(cell).read_by.remove(position);
        }
        for (cell, version) in writes {
            let stored = self.cell(cell);
            stored.written_by.remove(position);
            stored.stored = Some(version);
            if !stored.in_filters.is_empty() {
                self.store_matches(position, cell);
            }
        }
        self.events.pop_front();
        self.front += 1;
        Front::Stored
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

    pub(crate) fn last_writer(&self, CellId(id): CellId, position: u64) -> Option<u64> {
        let (writer, _) = self.cells[id as usize].written_by.before(position)?;
        Some(writer)
    }

    /// The version the events before `position` leave in the cell, as far as they ran.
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

    /// None if storage is yet to tell which rows match, or the cell stands for no filter.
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

    /// Notes that the filter may match the row.
    fn note_filter_may_match(&mut self, filter: CellId, row: CellId) {
        let filters = &mut self.cell(row).in_filters;
        if !filters.contains(&filter) {
            filters.push(filter);
        }
    }

    fn add_match_left_by(&mut self, position: u64, filter: CellId, row: CellId) {
        self.note_filter_may_match(filter, row);
        if let Some(filter) = &mut self.cell(filter).filter {
            filter.left_by.entry(row).or_default().insert(position, ());
        }
    }

    fn remove_match_left_by(&mut self, position: u64, filter: CellId, row: CellId) {
        if let Some(filter) = &mut self.cell(filter).filter
            && let Some(by) = filter.left_by.get_mut(&row)
        {
            by.remove(position);
        }
        self.forget_filter_if_unmatched(filter, row);
    }

    fn forget_filter_if_unmatched(&mut self, id: CellId, row: CellId) {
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

    /// The event is stored, so what storage has of the row matches the filters it left it in.
    fn store_matches(&mut self, position: u64, row: CellId) {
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
            self.forget_filter_if_unmatched(id, row);
        }
    }

    fn last_run_saw_right_rows(&self, position: u64) -> bool {
        let RunRecord { reads, .. } = &self.events[self.index_of(position)].last_run;
        self.are_right_versions(position, reads)
    }

    /// Whether these are the versions the events before `position` leave, as far as they ran.
    pub(crate) fn are_right_versions(&self, position: u64, reads: &[(CellId, Version)]) -> bool {
        reads
            .iter()
            .all(|&(cell, version)| self.version_before(cell, position) == Some(version))
    }

    /// The nearest event before it that wrote a row it read and isn't done, unless that one just
    /// started.
    fn unfinished_writer<R>(&self, position: u64, started: &[RunToStart<R>]) -> Option<u64> {
        self.events[self.index_of(position)]
            .last_run
            .reads
            .iter()
            .filter_map(|&(cell, _)| self.last_writer(cell, position))
            .filter(|&writer| {
                self.events[self.index_of(writer)].state != EventState::Finished
                    && !was_just_named(started, writer)
            })
            .max()
    }

    fn make_ready_to_run(&mut self, position: u64) {
        let last_run = &self.event(position).last_run;
        let state = match last_run.end {
            RunEnd::AskedForWhatIsMissing => EventState::ReadyToRun,
            // A record without anything in it stands for no run.
            RunEnd::Over if *last_run == RunRecord::default() => EventState::ReadyToRun,
            RunEnd::Over | RunEnd::Failed | RunEnd::ReadTooMuch => {
                EventState::WaitingForSettledRows
            }
        };
        self.change_state(position, state);
    }

    fn change_state(&mut self, position: u64, state: EventState) {
        if matches!(
            (self.event(position).state, state),
            (
                EventState::WaitingForOutputs { .. },
                EventState::WaitingForSettledRows
            )
        ) {
            self.stop_waiting(position);
        }
        let before = std::mem::replace(&mut self.event(position).state, state);
        let count = |count: &mut usize, is_counted: fn(EventState) -> bool| {
            *count += usize::from(is_counted(state));
            *count -= usize::from(is_counted(before));
        };
        count(&mut self.unfinished_events, |state| {
            !matches!(state, EventState::NeverStarted | EventState::Finished)
        });
        count(&mut self.events_left_for_their_turn, |state| {
            state == EventState::LeftForItsTurn
        });
        for (events, of) in [
            (&mut self.ready_to_run, EventState::ReadyToRun),
            (
                &mut self.waiting_for_settled_rows,
                EventState::WaitingForSettledRows,
            ),
        ] {
            if before == of {
                events.remove(&position);
            }
            if state == of {
                events.insert(position);
            }
        }
        if !state.is_settled() {
            self.first_unsettled = self.first_unsettled.min(position);
        } else if position == self.first_unsettled {
            while self.first_unsettled < self.first_never_started
                && self.events[self.index_of(self.first_unsettled)]
                    .state
                    .is_settled()
            {
                self.first_unsettled += 1;
            }
        }
    }

    fn is_settled_before(&self, position: u64) -> bool {
        self.first_unsettled >= position
    }

    /// The event leaves the rows of `now` in place of those of `before`. Events that read a row
    /// that changed run again, and so do those that read by a filter that a row started or stopped
    /// to match.
    fn replace_rows_left(&mut self, position: u64, before: &RunRecord, now: &RunRecord) {
        // An event may leave many rows, so they aren't compared one by one.
        let left_before: HashMap<CellId, Version> = before.writes.iter().copied().collect();
        let left_now: HashMap<CellId, Version> = now.writes.iter().copied().collect();
        let changed = now
            .writes
            .iter()
            .filter(|(id, version)| left_before.get(id) != Some(version));
        let taken_back = before
            .writes
            .iter()
            .filter(|(id, _)| !left_now.contains_key(id));
        let touched: Vec<CellId> = changed.chain(taken_back).map(|&(id, _)| id).collect();
        if touched.is_empty() {
            return;
        }
        let mut matched_now: HashMap<CellId, Vec<CellId>> = HashMap::new();
        for &(filter, row) in &now.matched {
            matched_now.entry(row).or_default().push(filter);
        }
        let mut memberships: Vec<(CellId, CellId, bool)> = Vec::new();
        for &row in &touched {
            let known = self.cell(row).in_filters.clone();
            let matched = matched_now.get(&row).into_iter().flatten().copied();
            let new = matched.filter(|filter| !known.contains(filter));
            let filters = known.iter().copied().chain(new);
            memberships.extend(
                filters.map(|filter| (filter, row, self.is_member_after(filter, row, position))),
            );
        }
        for &(filter, row) in &before.matched {
            self.remove_match_left_by(position, filter, row);
        }
        for &(id, _) in &before.writes {
            if !left_now.contains_key(&id) {
                self.cell(id).written_by.remove(position);
            }
        }
        for &(id, version) in &now.writes {
            self.cell(id).written_by.insert(position, version);
        }
        for &(filter, row) in &now.matched {
            self.add_match_left_by(position, filter, row);
        }
        for id in touched {
            self.rerun_readers_of_changed_row(id, position);
        }
        for (filter, row, was_member) in memberships {
            if self.is_member_after(filter, row, position) != was_member {
                // From the next event on that writes the row, what this one left makes no
                // difference.
                let CellId(number) = row;
                let until = self.cells[number as usize]
                    .written_by
                    .after(position)
                    .next();
                for reader in self.readers_that_ran_until(filter, position, until) {
                    self.change_state(reader, EventState::WaitingForSettledRows);
                }
            }
        }
    }

    /// Whether the filter matches the row as the event at `position` and those before it leave it.
    /// False if storage wasn't asked yet, when no event has read by the filter either.
    fn is_member_after(&self, CellId(filter): CellId, row: CellId, position: u64) -> bool {
        let Some(Filter { stored, left_by }) = self.cells[filter as usize].filter.as_deref() else {
            return false;
        };
        match self.last_writer(row, position + 1) {
            Some(writer) => left_by.get(&row).is_some_and(|by| by.has(writer)),
            None => stored.as_ref().is_some_and(|stored| stored.contains(&row)),
        }
    }

    fn rerun_readers_of_changed_row(&mut self, id: CellId, position: u64) {
        for reader in self.readers_that_ran(id, position) {
            if !self.last_run_saw_right_rows(reader) {
                self.change_state(reader, EventState::WaitingForSettledRows);
            }
        }
    }

    /// The nearest event before it that isn't done and is likely to change a row that this one
    /// read, with that row. None if the last run of this one got to its end: it only matters for
    /// one that is about to ask for more, by what it finds in such a row.
    ///
    /// Events that read the row are taken to write it as well, once one of them did.
    fn unfinished_reader_that_rewrites(&self, position: u64) -> Option<(u64, CellId)> {
        let RunRecord { reads, end, .. } = &self.events[self.index_of(position)].last_run;
        if *end != RunEnd::AskedForWhatIsMissing {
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
                // The events done since the nearest one that isn't run again once that one did.
                let mut readers = cell.read_by.last_before(position).take(MOST_READERS_BEFORE);
                let is_done = |&reader: &u64| {
                    self.events[self.index_of(reader)].state == EventState::Finished
                };
                let reader = readers.find(|reader| !is_done(reader))?;
                Some((reader, id))
            })
            .max()
    }

    fn wake_events_waiting_for(&mut self, position: u64) {
        for waiting in std::mem::take(&mut self.event(position).waited_for_by) {
            if self.event(waiting).state == EventState::WaitingForEarlierEvent {
                self.make_ready_to_run(waiting);
            }
        }
    }

    /// Whether the event read what those before it leave, and each it read from is done.
    fn last_run_saw_final_rows(&self, position: u64) -> bool {
        let RunRecord { reads, .. } = &self.events[self.index_of(position)].last_run;
        self.last_run_saw_right_rows(position)
            && reads.iter().all(|&(cell, _)| {
                // For a filter that would take looking at each row that matches.
                !self.is_filter(cell)
                    && self.last_writer(cell, position).is_none_or(|writer| {
                        self.events[self.index_of(writer)].state == EventState::Finished
                    })
            })
    }

    /// The events that read what the one at `position` left in the cell, and wait for no rows.
    /// Those that do run again anyway.
    fn readers_that_ran(&self, id: CellId, position: u64) -> Vec<u64> {
        let CellId(number) = id;
        let next_writer = self.cells[number as usize]
            .written_by
            .after(position)
            .next();
        self.readers_that_ran_until(id, position, next_writer)
    }

    fn readers_that_ran_until(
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

/// Whether the event at the position is one of `started`, which are in order.
fn was_just_named<R>(started: &[RunToStart<R>], position: u64) -> bool {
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
        CellId, EventRuns, FilterAnswer, Front, NextRuns, OUTPUT, RowsSeen, RunEnd, RunRecord,
        RunToStart, Version, version_of_members,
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
                    record.end = RunEnd::AskedForWhatIsMissing;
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
                        record.end = RunEnd::AskedForWhatIsMissing;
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
                        record.end = RunEnd::AskedForWhatIsMissing;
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
        /// Of eight times so many rows, one has left memory by the time it is asked for, and after
        /// so many turns JavaScript lets go of its rows.
        forgets: usize,
        /// The events of a batch: they are stored once its last one ran in order.
        a_batch: usize,
        /// Turns until what JavaScript handed over is taken in, while it goes on.
        behind: usize,
        /// Of so many runs out of order, one looks in memory for rows not at hand.
        finds: usize,
        /// As if learned before.
        events_per_probe: u64,
        /// JavaScript leaves all but one in so many events for their turn.
        events_per_trial: u64,
        /// One in so many handlers waits for its own timer before it writes, so many turns as this
        /// takes in its position.
        waits_each: u64,
    }

    /// What JavaScript hands over of what it did, in order.
    enum Did {
        Start {
            position: u64,
            in_its_turn: bool,
        },
        /// It passed over those before the event, because they are of no use early.
        LeaveUntil(u64),
        AwaitOwnWork(u64),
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

    struct Waiting {
        /// The turn it ends in.
        until: usize,
        record: RunRecord,
        written: Vec<(usize, u64)>,
    }

    /// JavaScript's rows, and how it runs handlers on them.
    #[derive(Default)]
    struct JavaScript {
        rows: HashMap<usize, u64>,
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
        /// The first event that it neither started nor passed over. It starts none before that early,
        /// unless told to.
        untouched_from: u64,
        may_start_before: u64,
        events_per_probe: u64,
        /// The first event of the stretch it runs in order, and what that left so far.
        in_order_from: Option<u64>,
        changed: BTreeMap<usize, (u64, u64)>,
        /// The turn of the last thing a run did that isn't in a stretch.
        started_in: usize,
        /// The runs whose handlers wait for their own timers.
        waiting: BTreeMap<u64, Waiting>,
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
            let is_told = told.is_some();
            let (start, known_until) = match told {
                Some(told) => {
                    self.end_stretch(self.next_fresh);
                    self.irregular_in = turn;
                    told
                }
                None if self
                    .next_to_start(handlers.len() as u64, pace.events_per_trial)
                    .is_some_and(|next| next < self.may_start_before) =>
                {
                    let next = self.next_to_start(handlers.len() as u64, pace.events_per_trial);
                    let next = next.expect("just looked at");
                    if self.in_order_from.is_none() && next > self.untouched_from {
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
            self.waiting.remove(&start.position);
            self.untouched_from = self.untouched_from.max(start.position + 1);
            for &(CellId(cell), version, ()) in &start.rows {
                self.put(cell as usize, value_of(version));
                self.left_in.push((cell as usize, turn));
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
            let waits = is_over
                && start.sees == RowsSeen::AtHand
                && start.position % pace.waits_each == pace.waits_each - 1;
            if waits {
                let is_in_order = self.in_order_from.is_some();
                self.end_stretch(start.position);
                self.irregular_in = turn;
                self.started_in = turn;
                if pace.events_per_trial > 1 && !is_told && !is_in_order {
                    self.did.push(Did::LeaveUntil(start.position));
                }
                self.did.push(Did::Start {
                    position: start.position,
                    in_its_turn: is_in_order,
                });
                self.did.push(Did::AwaitOwnWork(start.position));
                let until = turn + position % 5;
                let waiting = Waiting {
                    until,
                    record,
                    written,
                };
                self.waiting.insert(start.position, waiting);
                return true;
            }
            // One that ended early is likely to leave the same in the end.
            for &(cell, value) in &written {
                self.put(cell, value);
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
            self.started_in = turn;
            if pace.events_per_trial > 1 && !is_told {
                self.did.push(Did::LeaveUntil(start.position));
            }
            self.did.push(Did::Start {
                position: start.position,
                in_its_turn: is_in_order,
            });
            self.did.push(Did::Finish(start.position, record));
            true
        }

        /// Goes on with the runs whose timers are over.
        fn go_on(&mut self, turn: usize) {
            let over: Vec<u64> = self
                .waiting
                .iter()
                .filter(|(_, waiting)| waiting.until <= turn)
                .map(|(&position, _)| position)
                .collect();
            for position in over {
                let Some(Waiting {
                    record, written, ..
                }) = self.waiting.remove(&position)
                else {
                    continue;
                };
                for (cell, value) in written {
                    self.put(cell, value);
                    self.left_in.push((cell, turn));
                }
                self.started_in = turn;
                self.did.push(Did::Finish(position, record));
            }
        }

        /// One in so many, unless in order.
        fn next_to_start(&self, end: u64, events_per_trial: u64) -> Option<u64> {
            if self.in_order_from.is_some() {
                return Some(self.next_fresh).filter(|&next| next < end);
            }
            let fresh = Some(self.untouched_from).filter(|&next| next < end);
            if events_per_trial > 1 {
                let is_left =
                    |&next: &u64| next != self.front && !next.is_multiple_of(events_per_trial);
                return (self.untouched_from..end).find(|next| !is_left(next));
            }
            let probe = self
                .untouched_from
                .next_multiple_of(self.events_per_probe.max(1));
            Some(probe)
                .filter(|&probe| probe < end && self.untouched_from > self.front)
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

        /// Hears, after what it did up to the end of a turn, from which event it may go on in order,
        /// with the rows it has wrong. If that is one before `next_fresh`, it goes back.
        fn hear(&mut self, after: usize, from: u64, goes_back: bool, wrong: Vec<CellId>) {
            if self.irregular_in > after || self.in_order_from.is_some() {
                return;
            }
            if self.started_in > after && (goes_back || !wrong.is_empty()) {
                // What ran since may have read the wrong rows.
                return;
            }
            for CellId(cell) in wrong {
                self.rows.remove(&(cell as usize));
                // Which of them match the right row it can't tell.
                self.known.clear();
            }
            // Rust doesn't count them any more, and they would change rows at hand.
            self.waiting.retain(|&position, _| position < from);
            // Events up to there may have run since it went back, each as it was told to.
            self.next_fresh = if goes_back {
                from
            } else {
                self.next_fresh.max(from)
            };
            self.in_order_from = Some(self.next_fresh);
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
            runs.add_match_with_new_filter(position, id, row);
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
        // What JavaScript handed over last.
        let mut last: Option<(usize, u64, HashMap<usize, u64>)> = None;
        for turn in 1.. {
            assert!(turn < 5_000, "it never ends");
            let is_taken_in = |handed: &mut HandedOver| handed.turn + pace.behind < turn;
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
                            assert!(position >= runs.front(), "it is stored");
                            runs.run_started(position);
                            if in_its_turn {
                                runs.count_run_at_its_turn(position);
                            }
                        }
                        Did::AwaitOwnWork(position) => runs.handler_awaits_own_work(position),
                        Did::LeaveUntil(position) => runs.leave_events_for_their_turn(position),
                        Did::Finish(position, record) => {
                            held_back.retain(|&(event, _)| event != position);
                            let missed = record.misses.iter().filter(|&&cell| runs.is_output(cell));
                            held_back.extend(missed.map(|&cell| (position, cell)));
                            let cells = runs.finish_run(position, record).unwrap_or_default();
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
                            runs.finish_events_run_in_order(from, until, &versions, &matched);
                        }
                        Did::Find(cell, version) => runs.row_arrived(cell, version),
                        Did::ForgetRows => runs.javascript_forgot_rows(),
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
            while runs.front() < batch_end && runs.store_front() == Front::Stored {}
            if runs.front() == count {
                break;
            }
            runs.start_events_passed_over_until(runs.first_unsettled() + pace.ahead as u64 / 2);
            let is_filtered = (CELLS..CELLS + FILTERS).any(|cell| runs.is_filter(id_of(cell)));
            let find_row = |_, writer: Option<u64>, _| {
                looked_up = (looked_up * 25_173 + 13_849) % 65_536;
                (writer.is_some() || looked_up / 64 % (pace.forgets * 8) != 0).then_some(())
            };
            let mut named: Vec<RunToStart<()>> = Vec::new();
            if let Some((after, front, rows)) = &last {
                let at_hand = |CellId(cell): CellId| {
                    let row = rows.get(&(cell as usize));
                    row.map(|&row| version(row))
                };
                match runs.plan_next_runs(u64::MAX, *front, !is_filtered, at_hand, find_row) {
                    NextRuns::AreNamed { runs, wanted } => {
                        named = runs;
                        let wanted = wanted.into_iter();
                        asked.extend(wanted.map(|(cell, _)| (turn + pace.late, cell)));
                    }
                    NextRuns::AreUpToJavaScript => {}
                    NextRuns::GoInOrder {
                        from,
                        goes_back,
                        wrong_rows,
                        ..
                    } => javascript.hear(*after, from, goes_back, wrong_rows),
                }
            }
            if let Some((after, ..)) = &last {
                known_until = *after;
            }
            let told = named.into_iter();
            let told = told.map(|start| Told::Run(start, known_until));
            javascript.told.extend(told);
            if turn % pace.forgets == 0 {
                runs.javascript_will_forget_rows();
                javascript.told.push_back(Told::ForgetRows);
            }
            javascript.front = runs.front();
            javascript.events_per_probe = runs.events_per_probe();
            javascript.may_start_before = (runs.first_never_started + pace.ahead as u64)
                .max(javascript.may_start_before)
                .min(count);
            let in_memory: Vec<Option<u64>> = runs
                .cells
                .iter()
                .take(CELLS)
                .map(|cell| cell.stored.map(value_of))
                .collect();
            javascript.turn = turn;
            javascript.go_on(turn);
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
            events_per_trial in 1..5_u64,
            waits_each in 2..9_u64,
        ) {
            let pace = Pace {
                ahead, a_turn, late, forgets, a_batch, behind, finds, events_per_probe,
                events_per_trial, waits_each,
            };
            prop_assert_eq!(handle(&handlers, &pace).rows, handle_in_order(&handlers));
        }
    }

    /// Those after it lose the rows they wait for again and again, so there is always one to run.
    #[test]
    fn an_event_left_for_its_turn_runs_though_later_ones_have_to_run_again_all_the_time() {
        let handlers: Vec<Vec<Step>> = vec![
            vec![Step::Write(0, 2)],
            vec![Step::Call(0)],
            vec![Step::ReadWhere(1)],
            vec![],
            vec![Step::ReadWhere(0), Step::Write(3, 3), Step::Write(0, 1)],
            vec![],
            vec![],
            vec![],
            vec![Step::Call(0), Step::ReadWhere(1), Step::Read(1)],
            vec![],
            vec![Step::Read(1), Step::Read(4), Step::ReadWhere(2)],
            vec![],
            vec![Step::Read(4), Step::Write(5, 1)],
            vec![],
            vec![Step::Read(3), Step::Read(0), Step::Write(5, 1)],
            vec![],
            vec![],
            vec![],
            vec![Step::ReadWhere(0), Step::Write(2, 1)],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
            vec![Step::Read(0)],
            vec![],
            vec![Step::Call(0), Step::Read(0), Step::ReadWhere(0)],
            vec![],
            vec![Step::Read(3), Step::Read(2), Step::ReadWhere(0)],
        ];
        let pace = Pace {
            ahead: 11,
            a_turn: 3,
            late: 2,
            forgets: 2,
            a_batch: 1,
            behind: 2,
            finds: 3,
            events_per_probe: 1,
            events_per_trial: 2,
            waits_each: 4,
        };
        assert_eq!(handle(&handlers, &pace).rows, handle_in_order(&handlers));
    }

    #[test]
    fn a_row_is_asked_for_again_as_soon_as_a_nearer_event_wants_it() {
        let mut runs = EventRuns::default();
        let (row, other) = (runs.add_cell(), runs.add_cell());
        runs.add_events(3);
        (0..3).for_each(|position| runs.run_started(position));
        let mut asks = |position, misses| {
            let end = RunEnd::AskedForWhatIsMissing;
            let record = RunRecord {
                misses,
                end,
                ..RunRecord::default()
            };
            runs.finish_run(position, record).unwrap_or_default()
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
            events_per_trial: 1,
            waits_each: u64::MAX,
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
            events_per_trial: 1,
            waits_each: u64::MAX,
        };
        let Handled { rows, runs, .. } = handle(&handlers, &pace);
        assert_eq!(
            (rows, runs.min(4 * events)),
            (handle_in_order(&handlers), runs),
            "at most four runs an event"
        );
    }
}
