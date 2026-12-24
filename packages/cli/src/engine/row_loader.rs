//! Which rows to read next, of those runs ahead of the front ask for: nearest
//! events first, a few queries at a time. The front reads what it misses beside
//! this, and waits for nothing here.

use std::collections::BTreeMap;

use super::entities::Table;
use crate::entity_filter::Condition;

/// Ids one query names at most. Those of one request stay together.
const MAX_IDS_PER_QUERY: usize = 1_000;
const MAX_QUERIES: usize = 4;

/// Rows of a table by id, asked for as `read`.
pub(crate) struct WantedRows {
    pub(crate) read: u32,
    pub(crate) table: Table,
    /// The ids, and the chain of a per-chain entity.
    pub(crate) conditions: Vec<Condition>,
}

/// One query for the rows of every read in `reads`.
#[derive(Debug, PartialEq)]
pub(crate) struct RowsQuery {
    pub(crate) reads: Vec<u32>,
    pub(crate) table: Table,
    pub(crate) conditions: Vec<Condition>,
}

impl RowsQuery {
    pub(crate) fn ids_count(&self) -> usize {
        ids_count(&self.conditions)
    }
}

fn ids_count(conditions: &[Condition]) -> usize {
    conditions
        .iter()
        .find(|condition| !condition.is_chain_id)
        .map_or(0, |ids| ids.values.len())
}

pub(crate) struct RowLoader {
    /// By the position of the nearest event that wants them, then in the order
    /// asked.
    wanted: BTreeMap<(u64, u64), WantedRows>,
    asked: u64,
    in_flight: usize,
    max_queries: usize,
}

impl RowLoader {
    /// Leaves one of `connections` to the front and the writes.
    pub(crate) fn new(connections: usize) -> RowLoader {
        RowLoader {
            wanted: BTreeMap::new(),
            asked: 0,
            in_flight: 0,
            max_queries: connections.saturating_sub(1).clamp(1, MAX_QUERIES),
        }
    }

    pub(crate) fn want(&mut self, position: u64, rows: WantedRows) {
        self.wanted.insert((position, self.asked), rows);
        self.asked += 1;
    }

    /// The query to start, if one more may be in flight.
    pub(crate) fn next(&mut self) -> Option<RowsQuery> {
        if self.in_flight >= self.max_queries {
            return None;
        }
        self.take_nearest()
    }

    /// The query to start for what events up to `position` want, however many
    /// are in flight: the front got there.
    pub(crate) fn next_up_to(&mut self, position: u64) -> Option<RowsQuery> {
        let (&(nearest, _), _) = self.wanted.first_key_value()?;
        if nearest > position {
            return None;
        }
        self.take_nearest()
    }

    pub(crate) fn landed(&mut self) {
        self.in_flight -= 1;
    }

    /// What the nearest event wants, with what others want of the same table.
    fn take_nearest(&mut self) -> Option<RowsQuery> {
        let (_, nearest) = self.wanted.pop_first()?;
        let mut query = RowsQuery {
            reads: vec![nearest.read],
            table: nearest.table,
            conditions: nearest.conditions,
        };
        let mut left = MAX_IDS_PER_QUERY.saturating_sub(query.ids_count());
        let mut merged = Vec::new();
        for (&place, rows) in &self.wanted {
            if left == 0 {
                break;
            }
            let count = ids_count(&rows.conditions);
            if rows.table == query.table && count <= left {
                left -= count;
                merged.push(place);
            }
        }
        for place in merged {
            let Some(rows) = self.wanted.remove(&place) else {
                continue;
            };
            query.reads.push(rows.read);
            let ids = rows
                .conditions
                .into_iter()
                .filter(|condition| !condition.is_chain_id)
                .flat_map(|condition| condition.values);
            if let Some(condition) = query
                .conditions
                .iter_mut()
                .find(|condition| !condition.is_chain_id)
            {
                condition.values.extend(ids);
            }
        }
        self.in_flight += 1;
        Some(query)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::entity_filter::{Operator, ValueKind};
    use pretty_assertions::assert_eq;

    fn condition(column: &str, values: Vec<String>, is_chain_id: bool) -> Condition {
        Condition {
            column: column.to_owned(),
            operator: if is_chain_id {
                Operator::Eq
            } else {
                Operator::In
            },
            values: values.into_iter().map(|value| vec![Some(value)]).collect(),
            kind: ValueKind::Text,
            is_list: false,
            enum_name: None,
            is_chain_id,
        }
    }

    fn conditions(chain_id: u64, ids: Vec<String>) -> Vec<Condition> {
        vec![
            condition("id", ids, false),
            condition("chain_id", vec![chain_id.to_string()], true),
        ]
    }

    fn table(chain_id: u64) -> Table {
        Table {
            entity: 0,
            chain_id: Some(chain_id),
        }
    }

    /// Wants `count` rows, named after the read.
    fn want(loader: &mut RowLoader, position: u64, read: u32, chain_id: u64, count: usize) {
        loader.want(
            position,
            WantedRows {
                read,
                table: table(chain_id),
                conditions: conditions(chain_id, ids(read, count)),
            },
        );
    }

    fn ids(read: u32, count: usize) -> Vec<String> {
        (0..count).map(|index| format!("{read}-{index}")).collect()
    }

    #[test]
    fn the_nearest_goes_first_with_what_others_want_of_its_table() {
        let mut loader = RowLoader::new(10);
        want(&mut loader, 30, 1, 1, 1);
        want(&mut loader, 10, 2, 1, 2);
        want(&mut loader, 20, 3, 2, 1);
        assert_eq!(
            [loader.next(), loader.next(), loader.next()],
            [
                Some(RowsQuery {
                    reads: vec![2, 1],
                    table: table(1),
                    conditions: conditions(1, [ids(2, 2), ids(1, 1)].concat()),
                }),
                Some(RowsQuery {
                    reads: vec![3],
                    table: table(2),
                    conditions: conditions(2, ids(3, 1)),
                }),
                None,
            ]
        );
    }

    #[test]
    fn a_query_takes_no_more_ids_than_fit() {
        let mut loader = RowLoader::new(10);
        want(&mut loader, 1, 1, 1, 600);
        want(&mut loader, 2, 2, 1, 600);
        want(&mut loader, 3, 3, 1, 400);
        let reads: Vec<_> = std::iter::from_fn(|| loader.next())
            .map(|query| query.reads)
            .collect();
        assert_eq!(reads, [vec![1, 3], vec![2]]);
    }

    #[test]
    fn a_few_are_in_flight_unless_the_front_waits() {
        let mut started = Vec::new();
        // One connection still reads ahead, and many read no more than a few.
        for connections in [1, 3, 100] {
            let mut loader = RowLoader::new(connections);
            for read in 0..10 {
                want(&mut loader, u64::from(read), read, u64::from(read), 1);
            }
            let at_once = std::iter::from_fn(|| loader.next()).count();
            loader.landed();
            let after_one_landed = std::iter::from_fn(|| loader.next()).count();
            let for_the_front = std::iter::from_fn(|| loader.next_up_to(6)).count();
            started.push((at_once, after_one_landed, for_the_front));
        }
        assert_eq!(started, [(1, 1, 5), (2, 1, 4), (4, 1, 2)]);
    }
}
