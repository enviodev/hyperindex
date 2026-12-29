//! Reads the rows by id that runs of handlers wait for, and decides how far ahead events run.
//!
//! The rows for the nearest events come first, a few queries at a time. Rows asked for while all
//! queries are under way are read together by the next one of their table.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap};

use super::entities::Table;
use super::entities::value::Key;
use super::event_runs::CellId;
use super::host::RunsAhead;

/// The most ids one query names.
pub(crate) const MAX_IDS_PER_QUERY: usize = 1_000;
const MAX_QUERIES: usize = 4;

/// How many events past the front run ahead at least. More than that only pays off if the front
/// waits otherwise: the rows events leave take memory until the front gets there.
pub(crate) const LEAST_EVENTS_AHEAD: u64 = 5_000;
/// How many events run ahead at most, however slow the effects are that the front waits for. The
/// items of all of them are in memory.
const MOST_EVENTS_AHEAD: u64 = 50_000;
/// The same if the front waits for storage. More events would ask for more rows at once, which
/// take storage longer.
const MOST_EVENTS_AHEAD_OF_STORAGE: u64 = 15_000;

/// How many events past the front run ahead. The number grows by half each time the front waits for
/// something that a run further ahead would have asked for in time. It shrinks a little after as
/// many events in which that never happened.
struct Reach {
    events: u64,
    /// The position of the front when `events` last changed.
    changed_at: u64,
    /// The front waited for a row that it had asked for before its turn.
    was_late: bool,
    /// The number of the last hand-over when `events` last grew. It doesn't grow again before
    /// another one, because no run went further ahead until then.
    grown_after: Option<u32>,
}

impl Default for Reach {
    fn default() -> Self {
        Reach {
            events: LEAST_EVENTS_AHEAD,
            changed_at: 0,
            was_late: false,
            grown_after: None,
        }
    }
}

impl Reach {
    fn grow(&mut self, front: u64, most: u64, hand_over: u32) {
        if self.grown_after == Some(hand_over) {
            return;
        }
        self.grown_after = Some(hand_over);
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

/// A row to read, with its id as a query names it, and the cell that stands for it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct NamedRow {
    pub(crate) cell: CellId,
    pub(crate) key: Key,
    pub(crate) id: String,
}

/// One query for rows of a table.
#[derive(Debug, PartialEq)]
pub(crate) struct RowsQuery {
    pub(crate) number: u64,
    pub(crate) table: Table,
    pub(crate) rows: Vec<NamedRow>,
}

struct Wanted {
    /// The cell that stands for the row now. It may have been another one when the row was queued.
    cell: CellId,
    /// Its place in the queue: the position of the nearest event that needs it, then how many rows
    /// were asked for before.
    place: (u64, u64),
    /// The last event that needs it.
    until: u64,
}

#[derive(Default)]
struct TableQueue {
    queued: BTreeMap<(u64, u64), NamedRow>,
    rows: HashMap<Key, Wanted>,
}

struct InFlight {
    table: Table,
    rows: Vec<NamedRow>,
    /// It counts as one of the `turns` that run at once.
    takes_turn: bool,
}

/// A row that storage answered for.
#[derive(Debug, PartialEq)]
pub(crate) struct Landed {
    pub(crate) cell: CellId,
    pub(crate) key: Key,
    /// The last event that needs it.
    pub(crate) until: u64,
}

pub(crate) struct RowLoader {
    tables: BTreeMap<Table, TableQueue>,
    in_flight: BTreeMap<u64, InFlight>,
    /// Queries to make in place of ones that storage refused.
    halves: Vec<(Table, Vec<NamedRow>)>,
    asked: u64,
    next_query: u64,
    turns_taken: usize,
    turns: usize,
    /// The position of the first event that isn't stored, or of the one before it.
    front: u64,
    reach: Reach,
}

impl RowLoader {
    /// If there is more than one connection, one of them is left for the front and for writes.
    pub(crate) fn new(connections: usize) -> RowLoader {
        RowLoader {
            tables: BTreeMap::new(),
            in_flight: BTreeMap::new(),
            halves: Vec::new(),
            asked: 0,
            next_query: 0,
            turns_taken: 0,
            turns: connections.saturating_sub(1).clamp(1, MAX_QUERIES),
            front: 0,
            reach: Reach::default(),
        }
    }

    /// How many rows are asked for and not there yet.
    pub(crate) fn rows_owed(&self) -> usize {
        self.tables.values().map(|table| table.rows.len()).sum()
    }

    /// How many events past the front run ahead.
    pub(crate) fn events_ahead(&self) -> u64 {
        self.reach.events
    }

    /// The event at `position` is the last one stored, after `hand_over` was taken in.
    pub(crate) fn front_reached(&mut self, position: u64, runs_ahead: RunsAhead, hand_over: u32) {
        self.reach.front_reached(position);
        let most = match runs_ahead {
            RunsAhead::GoOn => None,
            // Events further ahead would only ask storage for more, so it has to keep up.
            RunsAhead::AreFarEnough => (self.reach.was_late
                && self.rows_owed() < self.turns * MAX_IDS_PER_QUERY / 2)
                .then_some(MOST_EVENTS_AHEAD_OF_STORAGE),
            // What the front waits for may be another run, which in turn waits for some row.
            RunsAhead::WaitWithTheFront => (self.rows_owed() == 0).then_some(MOST_EVENTS_AHEAD),
        };
        if let Some(most) = most {
            self.reach.grow(position, most, hand_over);
        }
        self.front = self.front.max(position);
    }

    /// The front waits for rows that it had asked for before its turn.
    pub(crate) fn front_waits(&mut self) {
        self.reach.was_late = true;
    }

    /// Queues the row for the event at `position`, or moves it forward if it is queued for a later
    /// one.
    pub(crate) fn want(&mut self, table: Table, row: NamedRow, position: u64) {
        let place = (position, self.asked);
        self.asked += 1;
        let TableQueue { queued, rows } = self.tables.entry(table).or_default();
        match rows.entry(row.key.clone()) {
            Entry::Vacant(wanted) => {
                wanted.insert(Wanted {
                    cell: row.cell,
                    place,
                    until: position,
                });
                queued.insert(place, row);
            }
            Entry::Occupied(mut wanted) => {
                let wanted = wanted.get_mut();
                wanted.cell = row.cell;
                wanted.until = wanted.until.max(position);
                if position < wanted.place.0
                    && let Some(row) = queued.remove(&wanted.place)
                {
                    wanted.place = place;
                    queued.insert(place, row);
                }
            }
        }
    }

    /// The next query to start, if there is a turn for it. A query for the event at the front needs
    /// no turn, but only one such query runs at a time.
    pub(crate) fn next(&mut self) -> Option<RowsQuery> {
        let takes_turn = self.turns_taken < self.turns;
        if takes_turn && let Some((table, rows)) = self.halves.pop() {
            return Some(self.start(table, rows, takes_turn));
        }
        let (&table, (position, _)) = self
            .tables
            .iter()
            .filter_map(|(table, queue)| {
                let (&place, _) = queue.queued.first_key_value()?;
                Some((table, place))
            })
            .min_by_key(|&(_, place)| place)?;
        if !takes_turn
            && (position > self.front + 1 || self.in_flight.values().any(|query| !query.takes_turn))
        {
            return None;
        }
        let queue = self.tables.entry(table).or_default();
        let nearest = std::iter::from_fn(|| queue.queued.pop_first());
        let rows = nearest.map(|(_, row)| row).take(MAX_IDS_PER_QUERY);
        let rows = rows.collect();
        Some(self.start(table, rows, takes_turn))
    }

    fn start(&mut self, table: Table, rows: Vec<NamedRow>, takes_turn: bool) -> RowsQuery {
        let number = self.next_query;
        self.next_query += 1;
        self.turns_taken += usize::from(takes_turn);
        let query = InFlight {
            table,
            rows: rows.clone(),
            takes_turn,
        };
        self.in_flight.insert(number, query);
        RowsQuery {
            number,
            table,
            rows,
        }
    }

    /// Storage answered the query.
    pub(crate) fn landed(&mut self, number: u64) -> Vec<Landed> {
        let Some(query) = self.is_over(number) else {
            return Vec::new();
        };
        self.no_longer_wanted(query)
    }

    /// Storage refused the query, maybe because of a single row. So each half of it is asked for
    /// again. Returns the row once there is only one.
    pub(crate) fn refused(&mut self, number: u64) -> Option<Landed> {
        let mut query = self.is_over(number)?;
        if query.rows.len() < 2 {
            return self.no_longer_wanted(query).pop();
        }
        let further = query.rows.split_off(query.rows.len() / 2);
        self.halves.push((query.table, further));
        self.halves.push((query.table, query.rows));
        None
    }

    fn is_over(&mut self, number: u64) -> Option<InFlight> {
        let query = self.in_flight.remove(&number)?;
        self.turns_taken -= usize::from(query.takes_turn);
        Some(query)
    }

    fn no_longer_wanted(&mut self, InFlight { table, rows, .. }: InFlight) -> Vec<Landed> {
        let wanted = &mut self.tables.entry(table).or_default().rows;
        rows.into_iter()
            .filter_map(|NamedRow { key, .. }| {
                let Wanted { cell, until, .. } = wanted.remove(&key)?;
                Some(Landed { cell, key, until })
            })
            .collect()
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

    fn row(number: u32) -> NamedRow {
        NamedRow {
            cell: CellId(number),
            key: Key::Text(number.to_string().into()),
            id: number.to_string(),
        }
    }

    /// Each row for the event at a position.
    fn want(loader: &mut RowLoader, entity: u32, rows: impl IntoIterator<Item = (u32, u64)>) {
        for (number, position) in rows {
            loader.want(table(entity), row(number), position);
        }
    }

    fn started(loader: &mut RowLoader) -> Vec<RowsQuery> {
        std::iter::from_fn(|| loader.next()).collect()
    }

    fn numbers(query: &RowsQuery) -> Vec<u32> {
        query.rows.iter().map(|row| row.cell.0).collect()
    }

    fn landed(loader: &mut RowLoader, query: &RowsQuery) -> Vec<(u32, u64)> {
        let landed = loader.landed(query.number).into_iter();
        landed.map(|row| (row.cell.0, row.until)).collect()
    }

    #[test]
    fn the_nearest_go_first_each_once() {
        let mut loader = RowLoader::new(10);
        want(&mut loader, 1, [(1, 30), (2, 30)]);
        want(&mut loader, 1, [(3, 10), (2, 11)]);
        want(&mut loader, 2, [(4, 20)]);
        let queries = started(&mut loader);
        let rows: Vec<_> = queries
            .iter()
            .map(|query| (query.table, landed(&mut loader, query)))
            .collect();
        assert_eq!(
            (rows, loader.rows_owed()),
            (
                vec![
                    (table(1), vec![(3, 10), (2, 30), (1, 30)]),
                    (table(2), vec![(4, 20)]),
                ],
                0
            )
        );
    }

    #[test]
    fn a_row_moves_ahead_of_those_nearer_before_once_a_nearer_event_wants_it() {
        // One turn, taken.
        let mut loader = RowLoader::new(1);
        want(&mut loader, 1, [(0, 5)]);
        let ahead = loader.next().unwrap();
        let count = u32::try_from(MAX_IDS_PER_QUERY).unwrap();
        want(
            &mut loader,
            1,
            (1..=count + 1).map(|row| (row, u64::from(row) + 5)),
        );
        let before = loader.next();
        // The front finds that it needs the last.
        want(&mut loader, 1, [(count + 1, 1)]);
        let front = loader.next().unwrap();
        want(&mut loader, 2, [(9_999, 1)]);
        assert_eq!(
            (
                before,
                numbers(&front),
                // One at a time.
                loader.next(),
                landed(&mut loader, &ahead),
            ),
            (
                None,
                std::iter::once(count + 1).chain(1..count).collect(),
                None,
                vec![(0, 5)],
            )
        );
    }

    #[test]
    fn runs_ahead_have_a_few_turns() {
        let turns = [1, 3, 100].map(|connections| {
            let mut loader = RowLoader::new(connections);
            for entity in 0..10 {
                want(&mut loader, entity, [(entity, 10)]);
            }
            let queries = started(&mut loader);
            loader.landed(queries[0].number);
            (queries.len(), started(&mut loader).len())
        });
        assert_eq!(turns, [(1, 1), (2, 1), (4, 1)]);
    }

    #[test]
    fn the_rows_of_a_query_storage_refuses_are_asked_for_apart_until_it_is_one() {
        let mut loader = RowLoader::new(2);
        want(&mut loader, 1, (0..8).map(|row| (row, 10)));
        let mut queries = Vec::new();
        let mut refused = Vec::new();
        while let Some(query) = loader.next() {
            if numbers(&query).contains(&5) {
                refused.extend(loader.refused(query.number).map(|row| row.cell));
            } else {
                loader.landed(query.number);
            }
            queries.push(numbers(&query));
        }
        assert_eq!(
            (refused, queries, loader.rows_owed()),
            (
                vec![CellId(5)],
                vec![
                    (0..8).collect(),
                    (0..4).collect(),
                    (4..8).collect(),
                    vec![4, 5],
                    vec![4],
                    vec![5],
                    vec![6, 7],
                ],
                0
            )
        );
    }

    #[test]
    fn runs_go_further_ahead_while_the_front_waits_for_what_they_would_have_asked_for() {
        let reach_after = |runs_ahead: RunsAhead, is_late: bool, owed: u32| {
            let mut loader = RowLoader::new(2);
            want(&mut loader, 1, (0..owed).map(|row| (row, 1)));
            if is_late {
                loader.front_waits();
            }
            loader.front_reached(1, runs_ahead, 0);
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
                reach_after(RunsAhead::GoOn, true, 0),
            ],
            [7_500, 5_000, 7_500, 5_000, 5_000, 5_000]
        );
    }

    #[test]
    fn runs_go_no_further_ahead_than_the_items_of_so_many_events_fit_in_memory() {
        let furthest = |runs_ahead: RunsAhead, waits_for_storage: bool| {
            let mut loader = RowLoader::new(2);
            for front in 1..20 {
                if waits_for_storage {
                    loader.front_waits();
                }
                loader.front_reached(front, runs_ahead, u32::try_from(front).unwrap());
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
    fn runs_go_further_ahead_once_for_what_a_hand_over_told() {
        let mut loader = RowLoader::new(2);
        let events_ahead = [0, 0, 1].map(|hand_over| {
            loader.front_reached(1, RunsAhead::WaitWithTheFront, hand_over);
            loader.events_ahead()
        });
        assert_eq!(events_ahead, [7_500, 7_500, 11_250]);
    }

    #[test]
    fn runs_go_less_far_ahead_again_once_the_front_stopped_waiting() {
        let mut loader = RowLoader::new(2);
        let mut reached = |position, runs_ahead| {
            loader.front_reached(position, runs_ahead, 0);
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
