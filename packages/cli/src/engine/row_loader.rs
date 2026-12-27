//! The rows events ahead of the front need, and when to read them.
//!
//! Nearest events first, a few queries at a time. What comes while they all run shares
//! the next one of its table.

use std::collections::{BTreeMap, HashMap};

use super::entities::Table;
use super::entities::value::Key;
use super::host::RunsAhead;

/// Ids one query names at most.
pub(crate) const MAX_IDS_PER_QUERY: usize = 1_000;
const MAX_QUERIES: usize = 4;

/// How many events past the front run ahead at least. Further than they have to, more
/// of what they leave outlives a garbage collection for nothing.
pub(crate) const LEAST_EVENTS_AHEAD: u64 = 5_000;
/// However slow the effects the front waits for are, the items of so many events are in
/// memory at most.
const MOST_EVENTS_AHEAD: u64 = 50_000;
/// The same where it waits for storage, which more runs would only ask for more at once.
const MOST_EVENTS_AHEAD_OF_STORAGE: u64 = 15_000;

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
    fn grow(&mut self, front: u64, most: u64) {
        self.events = (self.events + self.events / 2).min(most).max(self.events);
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
    in_flight: BTreeMap<u64, InFlight<W>>,
    /// Rows each read still waits for.
    reads: HashMap<u32, usize>,
    asked: u64,
    next_query: u64,
    turns_taken: usize,
    turns: usize,
    /// The event at the front.
    front: u64,
    reach: Reach,
}

impl<W> RowLoader<W> {
    /// Leaves one of `connections` to the front and the writes.
    pub(crate) fn new(connections: usize) -> RowLoader<W> {
        RowLoader {
            tables: BTreeMap::new(),
            in_flight: BTreeMap::new(),
            reads: HashMap::new(),
            asked: 0,
            next_query: 0,
            turns_taken: 0,
            turns: connections.saturating_sub(1).clamp(1, MAX_QUERIES),
            front: 0,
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
    pub(crate) fn front_reached(&mut self, position: u64, runs_ahead: RunsAhead) {
        self.reach.front_reached(position);
        let most = match runs_ahead {
            RunsAhead::GoOn | RunsAhead::AreOver => None,
            // Where storage is what holds the front up, more needs only wait longer.
            RunsAhead::AreFarEnough => (self.reach.was_late
                && self.rows_owed() < self.turns * MAX_IDS_PER_QUERY / 2)
                .then_some(MOST_EVENTS_AHEAD_OF_STORAGE),
            // A run ahead that the front waits for may wait for some of them.
            RunsAhead::WaitWithTheFront => (self.rows_owed() == 0).then_some(MOST_EVENTS_AHEAD),
        };
        if let Some(most) = most {
            self.reach.grow(position, most);
        }
        self.front = self.front.max(position);
    }

    /// The front waits for rows that are on their way.
    pub(crate) fn front_waits(&mut self) {
        self.reach.was_late = true;
    }

    /// Queues the rows for events from `position` to `wanted_until`. `read` is
    /// complete once all of them landed: false when it already is.
    pub(crate) fn want(
        &mut self,
        table: Table,
        rows: Vec<NamedRow>,
        position: u64,
        wanted_until: u64,
        read: u32,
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
            if wanted.reads.last() != Some(&read) {
                wanted.reads.push(read);
                owed += 1;
            }
        }
        if owed > 0 {
            self.reads.insert(read, owed);
        }
        owed > 0
    }

    #[cfg(test)]
    pub(crate) fn next(&mut self) -> Option<RowsQuery> {
        self.next_or_for_front(false)
    }

    /// The query to start, if there is a turn for it. Where the event at the front may wait for
    /// rows wanted like any other, those need none, one query at a time.
    pub(crate) fn next_or_for_front(&mut self, may_be_for_front: bool) -> Option<RowsQuery> {
        let has_turn = self.turns_taken < self.turns;
        let (&table, (position, _)) = self
            .tables
            .iter()
            .filter_map(|(table, queue)| {
                let (&place, _) = queue.queued.first_key_value()?;
                Some((table, place))
            })
            .min_by_key(|&(_, place)| place)?;
        if has_turn {
            self.turns_taken += 1;
        } else if !may_be_for_front
            || position > self.front + 1
            || self.in_flight.values().any(|query| !query.takes_turn)
        {
            return None;
        }
        Some(self.start(table, Vec::new(), has_turn))
    }

    /// The front asks for rows. Those no query reads yet go into one that starts
    /// now. `waiter` makes what a query wakes once it landed, and what waits for
    /// that.
    pub(crate) fn read_at_front<R>(
        &mut self,
        table: Table,
        rows: Vec<NamedRow>,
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
        let query = (!own.is_empty()).then(|| self.start(table, own, false));
        FrontRead { waits, query }
    }

    /// A query for `rows` and the nearest wanted ones of the table.
    fn start(&mut self, table: Table, mut rows: Vec<NamedRow>, takes_turn: bool) -> RowsQuery {
        let number = self.next_query;
        self.next_query += 1;
        let for_front = rows.len();
        let queue = self.tables.entry(table).or_default();
        while rows.len() < MAX_IDS_PER_QUERY
            && let Some((_, row)) = queue.queued.pop_first()
        {
            rows.push(row);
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
            if wanted.reads.is_empty() {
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
    pub(crate) fn landed(&mut self, number: u64) -> Landed<W> {
        let mut landed = Landed {
            rows: Vec::new(),
            reads: Vec::new(),
            waiting: Vec::new(),
        };
        let Some(InFlight {
            table,
            keys,
            takes_turn,
            waiting,
        }) = self.in_flight.remove(&number)
        else {
            return landed;
        };
        landed.waiting = waiting;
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
        loader.want(table(1), vec![row("far"), row("shared")], 30, 39, 0);
        loader.want(table(1), vec![row("near"), row("shared")], 10, 19, 0);
        loader.want(table(2), vec![row("other")], 20, 29, 0);
        let first = loader.next().unwrap();
        let second = loader.next().unwrap();
        assert_eq!(
            (
                (
                    first.table,
                    ids(&first),
                    untils(loader.landed(first.number))
                ),
                (
                    second.table,
                    ids(&second),
                    untils(loader.landed(second.number))
                ),
                loader.next(),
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
        loader.want(table(1), numbered(0, rows), 0, 0, 0);
        let is_owed = loader.want(
            table(1),
            vec![row("0"), row(&(rows - 1).to_string())],
            1,
            1,
            7,
        );
        let first = loader.next().unwrap();
        let second = loader.next().unwrap();
        assert_eq!(
            (
                is_owed,
                [first.rows.len(), second.rows.len()],
                loader.landed(first.number).reads,
                loader.landed(second.number).reads,
                loader.rows_owed(),
                loader.want(table(1), Vec::new(), 2, 2, 8),
            ),
            (true, [MAX_IDS_PER_QUERY, 1], vec![], vec![0, 7], 0, false)
        );
    }

    #[test]
    fn the_front_waits_for_no_turn_and_takes_the_nearest_along() {
        // One turn, taken.
        let mut loader = RowLoader::<u32>::new(1);
        loader.want(table(1), vec![row("in flight")], 0, 0, 0);
        let ahead = loader.next().unwrap();
        loader.want(table(1), vec![row("queued"), row("next")], 1, 1, 0);
        let FrontRead { waits, query } = loader.read_at_front(
            table(1),
            vec![row("in flight"), row("queued"), row("unwanted")],
            || (1, 2),
        );
        let query = query.unwrap();
        assert_eq!(
            (
                waits,
                loader.landed(ahead.number).waiting,
                ids(&query),
                query.for_front,
                loader.next(),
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
                loader.want(table(entity), vec![row("a")], 0, 0, 0);
            }
            let queries: Vec<_> = std::iter::from_fn(|| loader.next()).collect();
            loader.landed(queries[0].number);
            (queries.len(), std::iter::from_fn(|| loader.next()).count())
        });
        assert_eq!(turns, [(1, 1), (2, 1), (4, 1)]);
    }

    #[test]
    fn what_runs_ahead_want_of_a_query_that_told_nothing_is_asked_for_again() {
        let mut loader = RowLoader::<()>::new(2);
        loader.want(table(1), vec![row("ahead")], 30, 39, 7);
        let front = loader.read_at_front(table(1), vec![row("front")], || ((), ()));
        let asked = front.query.unwrap();
        loader.put_back(asked.number);
        let again = loader.next().unwrap();
        assert_eq!(
            (
                ids(&asked),
                ids(&again),
                loader.landed(again.number).reads,
                loader.rows_owed()
            ),
            (vec!["front", "ahead"], vec!["ahead"], vec![7], 0)
        );
    }

    #[test]
    fn runs_go_further_ahead_while_the_front_waits_for_what_they_would_have_asked_for() {
        let reach_after = |runs_ahead: RunsAhead, is_late: bool, owed: usize| {
            let mut loader = RowLoader::<()>::new(2);
            loader.want(table(1), numbered(0, owed), 1, 1, 0);
            if is_late {
                loader.want(table(2), vec![row("late")], 1, 1, 0);
                loader.read_at_front(table(2), vec![row("late")], || ((), ()));
            }
            loader.front_reached(1, runs_ahead);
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
    fn runs_go_no_further_ahead_than_the_items_of_so_many_events_fit_in_memory() {
        let furthest = |runs_ahead: RunsAhead, waits_for_storage: bool| {
            let mut loader = RowLoader::<()>::new(2);
            for front in 1..20 {
                if waits_for_storage {
                    loader.want(table(2), vec![row("late")], front, front, 0);
                    loader.read_at_front(table(2), vec![row("late")], || ((), ()));
                }
                loader.front_reached(front, runs_ahead);
            }
            loader.events_ahead()
        };
        assert_eq!(
            [
                furthest(RunsAhead::AreFarEnough, true),
                furthest(RunsAhead::WaitWithTheFront, false)
            ],
            [15_000, 50_000]
        );
    }

    #[test]
    fn runs_go_less_far_ahead_again_once_the_front_stopped_waiting() {
        let mut loader = RowLoader::<()>::new(2);
        let mut reached = |position, runs_ahead| {
            loader.front_reached(position, runs_ahead);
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
}
