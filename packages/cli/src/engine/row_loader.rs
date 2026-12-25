//! The rows events ahead of the front need, and when to read them.
//!
//! A need waits for others to share its query, until one is worth sending: the
//! front waits for a row of the table, a query is full, the front would get to the
//! need before a query sent any later landed, or there is nothing else to do.
//! Nearest events first, a few queries at a time.

use std::collections::{BTreeMap, HashMap};

use super::entities::Table;
use super::entities::value::Key;
use super::host::RunsAhead;

/// Ids one query names at most.
pub(crate) const MAX_IDS_PER_QUERY: usize = 1_000;
const MAX_QUERIES: usize = 4;

/// How much earlier than it takes a need is read.
const LEAD: f64 = 1.5;
/// The weight of the latest reading in a moving average.
const LATEST: f64 = 0.2;

/// How many events past the front run ahead at least. Further than they have to, more
/// of what they leave outlives a garbage collection for nothing.
pub(crate) const LEAST_EVENTS_AHEAD: u64 = 5_000;

/// Whether the front gets to an event `events_away` before a query sent now is
/// sure to have landed. As long as nobody knows, it may.
fn is_due(events_away: u64, events_per_ms: f64, query_ms: f64) -> bool {
    #[expect(
        clippy::cast_precision_loss,
        reason = "events ahead are far below 2^53"
    )]
    let events_away = events_away as f64;
    events_per_ms == 0. || query_ms == 0. || events_away <= events_per_ms * query_ms * LEAD
}

/// How fast the front goes and how long a query takes, lately.
#[derive(Default)]
struct Pace {
    events_per_ms: f64,
    query_ms: f64,
}

fn moved(average: f64, latest: f64) -> f64 {
    if average == 0. {
        latest
    } else {
        average + (latest - average) * LATEST
    }
}

/// How many events past the front run ahead. It grows by half whenever the front waits
/// for what more of them would have asked for in time, and goes back a little for every
/// stretch of that many events in which it never did.
struct Reach {
    events: u64,
    /// The front was here when it last changed.
    changed_at: u64,
    /// The front asked for a row that was wanted and not there yet.
    was_late: bool,
}

impl Default for Reach {
    fn default() -> Self {
        Reach {
            events: LEAST_EVENTS_AHEAD,
            changed_at: 0,
            was_late: false,
        }
    }
}

impl Reach {
    fn grow(&mut self, front: u64) {
        self.events += self.events / 2;
        self.changed_at = front;
        self.was_late = false;
    }

    fn front_reached(&mut self, front: u64) {
        if front.saturating_sub(self.changed_at) >= self.events {
            self.events = (self.events - self.events / 20).max(LEAST_EVENTS_AHEAD);
            self.changed_at = front;
            self.was_late = false;
        }
    }
}

/// A row by id, with the id as a condition spells it.
pub(crate) type NamedRow = (Key, String);

/// One query for rows of a table.
#[derive(Debug, PartialEq)]
pub(crate) struct RowsQuery {
    pub(crate) number: u64,
    pub(crate) table: Table,
    pub(crate) rows: Vec<NamedRow>,
    /// The first rows, those the front asked for. The rest are for runs ahead.
    pub(crate) for_front: usize,
}

/// What the front waits for: queries in flight already, and one of its own.
pub(crate) struct FrontRead<R> {
    pub(crate) waits: Vec<R>,
    pub(crate) query: Option<RowsQuery>,
}

struct Wanted {
    /// The nearest event that wants it.
    position: u64,
    /// Its place in the queue, None once a query for it is in flight.
    place: Option<(u64, u64)>,
    /// The query that reads it.
    query: u64,
    /// The last event it is wanted for.
    until: u64,
    /// The reads it completes.
    reads: Vec<u32>,
}

#[derive(Default)]
struct TableQueue {
    /// By the position of the nearest event that wants the row, then in the order
    /// asked.
    queued: BTreeMap<(u64, u64), NamedRow>,
    rows: HashMap<Key, Wanted>,
}

struct InFlight<W> {
    started_ms: f64,
    table: Table,
    keys: Vec<NamedRow>,
    /// It takes one of the few turns runs ahead have.
    takes_turn: bool,
    waiting: Vec<W>,
}

/// What a query that is over completed.
pub(crate) struct Landed<W> {
    /// Its rows, each with the last event it is wanted for.
    pub(crate) rows: Vec<(Key, u64)>,
    pub(crate) reads: Vec<u32>,
    /// Runs at the front that wait for it.
    pub(crate) waiting: Vec<W>,
}

pub(crate) struct RowLoader<W> {
    tables: BTreeMap<Table, TableQueue>,
    in_flight: HashMap<u64, InFlight<W>>,
    /// Rows each read still waits for.
    reads: HashMap<u32, usize>,
    asked: u64,
    next_query: u64,
    turns_taken: usize,
    turns: usize,
    pace: Pace,
    /// The event at the front, and when it was the first time said to be.
    front: u64,
    front_at_ms: Option<f64>,
    /// JavaScript has no event to run until some row landed.
    is_idle: bool,
    reach: Reach,
}

impl<W> RowLoader<W> {
    /// Leaves one of `connections` to the front and the writes.
    pub(crate) fn new(connections: usize) -> RowLoader<W> {
        RowLoader {
            tables: BTreeMap::new(),
            in_flight: HashMap::new(),
            reads: HashMap::new(),
            asked: 0,
            next_query: 0,
            turns_taken: 0,
            turns: connections.saturating_sub(1).clamp(1, MAX_QUERIES),
            pace: Pace::default(),
            front: 0,
            front_at_ms: None,
            is_idle: false,
            reach: Reach::default(),
        }
    }

    /// Rows asked for and not there yet.
    pub(crate) fn rows_owed(&self) -> usize {
        self.tables.values().map(|table| table.rows.len()).sum()
    }

    /// How many events past the front are to run ahead.
    pub(crate) fn events_ahead(&self) -> u64 {
        self.reach.events
    }

    /// The front is at the event at `position`.
    pub(crate) fn front_reached(&mut self, position: u64, runs_ahead: RunsAhead, now_ms: f64) {
        self.is_idle = runs_ahead != RunsAhead::GoOn;
        self.reach.front_reached(position);
        let is_short = match runs_ahead {
            RunsAhead::GoOn | RunsAhead::AreOver => false,
            // Where storage is what holds the front up, more needs only wait longer.
            RunsAhead::AreFarEnough => {
                self.reach.was_late && self.rows_owed() < self.turns * MAX_IDS_PER_QUERY / 2
            }
            // A run ahead that the front waits for may wait for some of them.
            RunsAhead::WaitWithTheFront => self.rows_owed() == 0,
        };
        if is_short {
            self.reach.grow(position);
        }
        if position <= self.front {
            return;
        }
        if let Some(at_ms) = self.front_at_ms
            && now_ms > at_ms
        {
            #[expect(clippy::cast_precision_loss, reason = "events are far below 2^53")]
            let events = (position - self.front) as f64;
            self.pace.events_per_ms = moved(self.pace.events_per_ms, events / (now_ms - at_ms));
        }
        self.front = position;
        self.front_at_ms = Some(now_ms);
    }

    /// Queues the rows for events from `position` to `wanted_until`. `read`, if
    /// any, is complete once all of them landed: false when it already is.
    pub(crate) fn want(
        &mut self,
        table: Table,
        rows: Vec<NamedRow>,
        position: u64,
        wanted_until: u64,
        read: Option<u32>,
    ) -> bool {
        let queue = self.tables.entry(table).or_default();
        let mut owed = 0;
        for (key, text) in rows {
            let wanted = queue.rows.entry(key.clone()).or_insert_with(|| {
                let place = (position, self.asked);
                self.asked += 1;
                queue.queued.insert(place, (key, text));
                Wanted {
                    position,
                    place: Some(place),
                    query: 0,
                    until: wanted_until,
                    reads: Vec::new(),
                }
            });
            wanted.until = wanted.until.max(wanted_until);
            if let Some(read) = read
                && wanted.reads.last() != Some(&read)
            {
                wanted.reads.push(read);
                owed += 1;
            }
        }
        if let Some(read) = read
            && owed > 0
        {
            self.reads.insert(read, owed);
        }
        owed > 0
    }

    /// The query to start, if one is worth it and there is a turn for it.
    pub(crate) fn next(&mut self, now_ms: f64) -> Option<RowsQuery> {
        if self.turns_taken >= self.turns {
            return None;
        }
        let has_nothing_else = self.is_idle && self.in_flight.is_empty();
        let (&table, _) = self
            .tables
            .iter()
            .filter_map(|(table, queue)| {
                let (&place, (key, _)) = queue.queued.first_key_value()?;
                // The run that waits for it finds out what else its event needs.
                let holds_a_run = queue
                    .rows
                    .get(key)
                    .is_some_and(|wanted| !wanted.reads.is_empty());
                let is_worth_it = has_nothing_else
                    || holds_a_run
                    || queue.queued.len() >= MAX_IDS_PER_QUERY
                    || is_due(
                        place.0.saturating_sub(self.front),
                        self.pace.events_per_ms,
                        self.pace.query_ms,
                    );
                is_worth_it.then_some((table, place))
            })
            .min_by_key(|&(_, place)| place)?;
        self.turns_taken += 1;
        Some(self.start(table, Vec::new(), true, now_ms))
    }

    /// The front asks for rows. Those no query reads yet go into one that starts
    /// now. `waiter` makes what a query wakes once it landed, and what waits for
    /// that.
    pub(crate) fn read_at_front<R>(
        &mut self,
        table: Table,
        rows: Vec<NamedRow>,
        now_ms: f64,
        mut waiter: impl FnMut() -> (W, R),
    ) -> FrontRead<R> {
        let queue = self.tables.entry(table).or_default();
        let mut waits = Vec::new();
        let mut waited: Vec<u64> = Vec::new();
        let mut own = Vec::new();
        for (key, text) in rows {
            match queue.rows.get(&key) {
                Some(Wanted {
                    place: None, query, ..
                }) => {
                    self.reach.was_late = true;
                    if !waited.contains(query)
                        && let Some(in_flight) = self.in_flight.get_mut(query)
                    {
                        waited.push(*query);
                        let (woken, waits_for) = waiter();
                        in_flight.waiting.push(woken);
                        waits.push(waits_for);
                    }
                }
                Some(Wanted {
                    place: Some(place), ..
                }) => {
                    self.reach.was_late = true;
                    queue.queued.remove(place);
                    own.push((key, text));
                }
                None => {
                    queue.rows.insert(
                        key.clone(),
                        Wanted {
                            position: self.front,
                            place: None,
                            query: 0,
                            until: 0,
                            reads: Vec::new(),
                        },
                    );
                    own.push((key, text));
                }
            }
        }
        let query = (!own.is_empty()).then(|| self.start(table, own, false, now_ms));
        FrontRead { waits, query }
    }

    /// A query for `rows` and the nearest wanted ones of the table.
    fn start(
        &mut self,
        table: Table,
        mut rows: Vec<NamedRow>,
        takes_turn: bool,
        now_ms: f64,
    ) -> RowsQuery {
        let number = self.next_query;
        self.next_query += 1;
        let for_front = rows.len();
        let queue = self.tables.entry(table).or_default();
        while rows.len() < MAX_IDS_PER_QUERY
            && let Some((_, row)) = queue.queued.pop_first()
        {
            let is_past = queue
                .rows
                .get(&row.0)
                .is_some_and(|wanted| wanted.until < self.front && wanted.reads.is_empty());
            if is_past {
                queue.rows.remove(&row.0);
            } else {
                rows.push(row);
            }
        }
        for (key, _) in &rows {
            if let Some(wanted) = queue.rows.get_mut(key) {
                wanted.place = None;
                wanted.query = number;
            }
        }
        self.in_flight.insert(
            number,
            InFlight {
                started_ms: now_ms,
                table,
                keys: rows.clone(),
                takes_turn,
                waiting: Vec::new(),
            },
        );
        RowsQuery {
            number,
            table,
            rows,
            for_front,
        }
    }

    /// The query ended before storage answered. What runs ahead want of it is queued
    /// again, and who waits at the front hears as its end goes.
    pub(crate) fn put_back(&mut self, number: u64) {
        let Some(InFlight {
            table,
            keys,
            takes_turn,
            ..
        }) = self.in_flight.remove(&number)
        else {
            return;
        };
        if takes_turn {
            self.turns_taken -= 1;
        }
        let Some(queue) = self.tables.get_mut(&table) else {
            return;
        };
        for (key, text) in keys {
            let Some(wanted) = queue.rows.get_mut(&key) else {
                continue;
            };
            if wanted.until < self.front.max(1) && wanted.reads.is_empty() {
                queue.rows.remove(&key);
            } else {
                let place = (wanted.position, self.asked);
                self.asked += 1;
                wanted.place = Some(place);
                queue.queued.insert(place, (key, text));
            }
        }
    }

    /// The query is over, whether or not it brought its rows.
    pub(crate) fn landed(&mut self, number: u64, now_ms: f64) -> Landed<W> {
        let mut landed = Landed {
            rows: Vec::new(),
            reads: Vec::new(),
            waiting: Vec::new(),
        };
        let Some(InFlight {
            started_ms,
            table,
            keys,
            takes_turn,
            waiting,
        }) = self.in_flight.remove(&number)
        else {
            return landed;
        };
        landed.waiting = waiting;
        self.pace.query_ms = moved(self.pace.query_ms, now_ms - started_ms);
        if takes_turn {
            self.turns_taken -= 1;
        }
        let Some(queue) = self.tables.get_mut(&table) else {
            return landed;
        };
        for (key, _) in keys {
            let Some(wanted) = queue.rows.remove(&key) else {
                continue;
            };
            landed.rows.push((key, wanted.until));
            for read in wanted.reads {
                if let Some(owed) = self.reads.get_mut(&read) {
                    *owed -= 1;
                    if *owed == 0 {
                        self.reads.remove(&read);
                        landed.reads.push(read);
                    }
                }
            }
        }
        landed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    /// The next query while the front is right behind every need.
    fn next<W>(loader: &mut RowLoader<W>) -> Option<RowsQuery> {
        loader.pace = Pace {
            events_per_ms: 1_000.,
            query_ms: 1_000.,
        };
        loader.next(0.)
    }

    fn table(entity: u32) -> Table {
        Table {
            entity,
            chain_id: None,
        }
    }

    fn row(id: &str) -> NamedRow {
        (Key::Text(id.into()), id.to_owned())
    }

    fn numbered(from: usize, count: usize) -> Vec<NamedRow> {
        (from..from + count)
            .map(|index| row(&index.to_string()))
            .collect()
    }

    fn untils(landed: Landed<()>) -> Vec<u64> {
        landed.rows.into_iter().map(|(_, until)| until).collect()
    }

    fn ids(query: &RowsQuery) -> Vec<&str> {
        query.rows.iter().map(|(_, id)| id.as_str()).collect()
    }

    #[test]
    fn the_nearest_go_first_each_once() {
        let mut loader = RowLoader::<()>::new(10);
        loader.want(table(1), vec![row("far"), row("shared")], 30, 39, None);
        loader.want(table(1), vec![row("near"), row("shared")], 10, 19, None);
        loader.want(table(2), vec![row("other")], 20, 29, None);
        let first = next(&mut loader).unwrap();
        let second = next(&mut loader).unwrap();
        assert_eq!(
            (
                (
                    first.table,
                    ids(&first),
                    untils(loader.landed(first.number, 0.))
                ),
                (
                    second.table,
                    ids(&second),
                    untils(loader.landed(second.number, 0.))
                ),
                next(&mut loader),
            ),
            (
                (table(1), vec!["near", "far", "shared"], vec![19, 39, 39]),
                (table(2), vec!["other"], vec![29]),
                None,
            )
        );
    }

    #[test]
    fn a_read_is_complete_once_every_row_of_it_landed() {
        let mut loader = RowLoader::<()>::new(10);
        let rows = MAX_IDS_PER_QUERY + 1;
        loader.want(table(1), numbered(0, rows), 0, 0, None);
        let is_owed = loader.want(
            table(1),
            vec![row("0"), row(&(rows - 1).to_string())],
            1,
            1,
            Some(7),
        );
        let first = next(&mut loader).unwrap();
        let second = next(&mut loader).unwrap();
        assert_eq!(
            (
                is_owed,
                [first.rows.len(), second.rows.len()],
                loader.landed(first.number, 0.).reads,
                loader.landed(second.number, 0.).reads,
                loader.rows_owed(),
                loader.want(table(1), Vec::new(), 2, 2, Some(8)),
            ),
            (true, [MAX_IDS_PER_QUERY, 1], vec![], vec![7], 0, false)
        );
    }

    #[test]
    fn the_front_waits_for_no_turn_and_takes_the_nearest_along() {
        // One turn, taken.
        let mut loader = RowLoader::<u32>::new(1);
        loader.want(table(1), vec![row("in flight")], 0, 0, None);
        let ahead = next(&mut loader).unwrap();
        loader.want(table(1), vec![row("queued"), row("next")], 1, 1, None);
        let FrontRead { waits, query } = loader.read_at_front(
            table(1),
            vec![row("in flight"), row("queued"), row("unwanted")],
            0.,
            || (1, 2),
        );
        let query = query.unwrap();
        assert_eq!(
            (
                waits,
                loader.landed(ahead.number, 0.).waiting,
                ids(&query),
                query.for_front,
                next(&mut loader),
            ),
            (
                vec![2],
                vec![1],
                vec!["queued", "unwanted", "next"],
                2,
                None,
            )
        );
    }

    #[test]
    fn runs_ahead_have_a_few_turns() {
        let turns = [1, 3, 100].map(|connections| {
            let mut loader = RowLoader::<()>::new(connections);
            for entity in 0..10 {
                loader.want(table(entity), vec![row("a")], 0, 0, None);
            }
            let queries: Vec<_> = std::iter::from_fn(|| next(&mut loader)).collect();
            loader.landed(queries[0].number, 0.);
            (
                queries.len(),
                std::iter::from_fn(|| next(&mut loader)).count(),
            )
        });
        assert_eq!(turns, [(1, 1), (2, 1), (4, 1)]);
    }

    #[test]
    fn a_need_is_due_once_a_query_would_land_too_late() {
        // 10 events a millisecond, 5 ms a query: 50 events pass meanwhile.
        assert_eq!(
            [
                is_due(75, 10., 5.),
                is_due(76, 10., 5.),
                // As long as nobody knows how fast the front goes.
                is_due(1_000, 0., 5.),
            ],
            [true, false, true]
        );
    }

    #[test]
    fn a_need_that_holds_a_run_goes_as_soon_as_there_is_a_turn() {
        let mut loader = RowLoader::<()>::new(2);
        loader.front_reached(100, RunsAhead::GoOn, 0.);
        loader.front_reached(200, RunsAhead::GoOn, 100.);
        loader.want(table(1), vec![row("first")], 200, 200, None);
        let first = loader.next(100.).unwrap();
        loader.landed(first.number, 105.);
        loader.want(table(1), vec![row("wanted")], 9_000, 9_000, None);
        let without = loader.next(105.);
        loader.want(table(1), vec![row("waited for")], 8_000, 8_000, Some(7));
        let with = loader.next(105.).unwrap();
        assert_eq!((without, ids(&with)), (None, vec!["waited for", "wanted"]));
    }

    #[test]
    fn what_runs_ahead_want_of_a_query_that_told_nothing_is_asked_for_again() {
        let mut loader = RowLoader::<()>::new(2);
        loader.want(table(1), vec![row("ahead")], 30, 39, Some(7));
        let front = loader.read_at_front(table(1), vec![row("front")], 0., || ((), ()));
        let asked = front.query.unwrap();
        loader.put_back(asked.number);
        let again = next(&mut loader).unwrap();
        assert_eq!(
            (
                ids(&asked),
                ids(&again),
                loader.landed(again.number, 0.).reads,
                loader.rows_owed()
            ),
            (vec!["front", "ahead"], vec!["ahead"], vec![7], 0)
        );
    }

    #[test]
    fn runs_go_further_ahead_while_the_front_waits_for_what_they_would_have_asked_for() {
        let reach_after = |runs_ahead: RunsAhead, is_late: bool, owed: usize| {
            let mut loader = RowLoader::<()>::new(2);
            loader.want(table(1), numbered(0, owed), 1, 1, None);
            if is_late {
                loader.want(table(2), vec![row("late")], 1, 1, None);
                loader.read_at_front(table(2), vec![row("late")], 0., || ((), ()));
            }
            loader.front_reached(1, runs_ahead, 0.);
            loader.events_ahead()
        };
        assert_eq!(
            [
                reach_after(RunsAhead::WaitWithTheFront, false, 0),
                reach_after(RunsAhead::WaitWithTheFront, false, 1),
                reach_after(RunsAhead::AreFarEnough, true, 0),
                // Storage has enough to do already.
                reach_after(RunsAhead::AreFarEnough, true, 500),
                reach_after(RunsAhead::AreFarEnough, false, 0),
                reach_after(RunsAhead::AreOver, true, 0),
                reach_after(RunsAhead::GoOn, true, 0),
            ],
            [7_500, 5_000, 7_500, 5_000, 5_000, 5_000, 5_000]
        );
    }

    #[test]
    fn runs_go_less_far_ahead_again_once_the_front_stopped_waiting() {
        let mut loader = RowLoader::<()>::new(2);
        let mut reached = |position, runs_ahead| {
            loader.front_reached(position, runs_ahead, 0.);
            loader.events_ahead()
        };
        assert_eq!(
            [
                reached(1, RunsAhead::WaitWithTheFront),
                reached(7_500, RunsAhead::GoOn),
                reached(7_501, RunsAhead::GoOn),
                reached(14_625, RunsAhead::GoOn),
                reached(14_626, RunsAhead::GoOn),
                reached(1_000_000, RunsAhead::GoOn),
            ],
            [7_500, 7_500, 7_125, 7_125, 6_769, 6_431]
        );
    }

    #[test]
    fn a_need_waits_for_others_until_a_query_is_worth_sending() {
        let query_for = |needs: usize, front: u64, runs_ahead: RunsAhead| {
            let mut loader = RowLoader::<()>::new(2);
            // 1 event a millisecond.
            loader.front_reached(100, RunsAhead::GoOn, 0.);
            loader.front_reached(200, RunsAhead::GoOn, 100.);
            loader.want(table(2), vec![row("first")], 200, 200, None);
            let first = loader.next(100.).unwrap();
            // 10 ms a query.
            loader.landed(first.number, 110.);
            loader.want(table(1), numbered(0, needs), 1_000, 1_000, None);
            loader.front_reached(front, runs_ahead, 100. + (front - 200) as f64);
            loader.next(1_000.).map(|query| query.rows.len())
        };
        assert_eq!(
            [
                query_for(10, 900, RunsAhead::GoOn),
                query_for(10, 990, RunsAhead::GoOn),
                query_for(10, 900, RunsAhead::AreOver),
                query_for(1_500, 900, RunsAhead::GoOn),
                // The front passed them.
                query_for(10, 1_001, RunsAhead::GoOn),
            ],
            [None, Some(10), Some(10), Some(1_000), Some(0)]
        );
    }
}
