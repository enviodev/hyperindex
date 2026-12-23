//! The range of blocks a handler's `where` keeps it to: `block.number` on
//! EVM, `block.height` on Fuel and `slot` on SVM, for event, instruction and
//! block handlers alike.

use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

use crate::storage::types::MAX_STORED_BLOCK;

/// A range as a `where` gives it. Both ends are inclusive.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BlockRange {
    pub(crate) start_block: Option<i64>,
    pub(crate) end_block: Option<i64>,
    /// 1 for every block.
    pub(crate) interval: i64,
}

impl Default for BlockRange {
    fn default() -> Self {
        BlockRange {
            start_block: None,
            end_block: None,
            interval: 1,
        }
    }
}

fn whole_number(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| {
        // JavaScript's -0 crosses as a float.
        value.as_f64().filter(|number| *number == 0.).map(|_| 0)
    })
}

impl BlockRange {
    /// Reads the range a `where` gives under `key`, such as `block.number`.
    /// `skip_handler` tells the user how to have the handler run on no block.
    pub(crate) fn parse(key: &str, given: &Value, skip_handler: &str) -> Result<Self> {
        let operators = given.as_object().with_context(|| {
            format!("`{key}` takes a range of blocks, e.g. {{ _gte: 100, _lte: 200 }}")
        })?;
        let mut range = BlockRange::default();
        for (operator, value) in operators {
            let lowest = match operator.as_str() {
                "_gte" | "_gt" | "_lte" | "_lt" => 0,
                "_every" => 1,
                _ => bail!(
                    "`{key}` has no operator \"{operator}\". It takes `_gte`, `_gt`, `_lte`, \
                     `_lt` and `_every`; for a single block, give `_gte` and `_lte` the same number"
                ),
            };
            let number = whole_number(value)
                .filter(|number| (lowest..=MAX_STORED_BLOCK).contains(number))
                .with_context(|| {
                    // A float prints as JavaScript writes it, with no `.0`.
                    let given = value
                        .as_f64()
                        .map_or_else(|| value.to_string(), |number| number.to_string());
                    format!(
                        "`{key}.{operator}` must be a whole number from {lowest} to \
                         {MAX_STORED_BLOCK}, not {given}"
                    )
                })?;
            let mut start_at = |block: i64| range.start_block = range.start_block.max(Some(block));
            match operator.as_str() {
                "_gte" => start_at(number),
                "_gt" => start_at(number + 1),
                "_every" => range.interval = number,
                upper => {
                    let end = if upper == "_lt" { number - 1 } else { number };
                    range.end_block = Some(range.end_block.map_or(end, |other| other.min(end)));
                }
            }
        }
        ensure!(
            range.start_block <= Some(MAX_STORED_BLOCK) && range.end_block != Some(-1),
            "no block can be in `{key}`. Fix its bounds, or {skip_handler}"
        );
        if let (Some(start), Some(end)) = (range.start_block, range.end_block) {
            ensure!(
                start <= end,
                "no block can be in `{key}`: it starts at block {start} and ends at block {end}. \
                 Fix its bounds, or {skip_handler}"
            );
        }
        Ok(range)
    }
}

/// The blocks an event registration accepts an item at. Matching checks it per
/// registration: the address store's own start block is the contract's, which a
/// sibling registration without one holds open for all of them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AcceptedBlocks {
    /// Inclusive; absent is unrestricted.
    pub start_block: Option<i64>,
    /// Inclusive; absent is unrestricted.
    pub end_block: Option<i64>,
    /// Absent accepts every block of the range.
    pub interval: Option<BlockInterval>,
}

/// One block in `blocks`, counted from `origin`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BlockInterval {
    pub blocks: i64,
    pub origin: i64,
}

impl AcceptedBlocks {
    pub(crate) fn contain(&self, block_number: i64) -> bool {
        self.start_block.is_none_or(|start| block_number >= start)
            && self.end_block.is_none_or(|end| block_number <= end)
            && self
                .interval
                .is_none_or(|BlockInterval { blocks, origin }| {
                    (block_number - origin).rem_euclid(blocks) == 0
                })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_ends_are_inclusive_and_the_interval_counts_from_its_origin() {
        let kept = |blocks: AcceptedBlocks| -> Vec<i64> {
            (0..10).filter(|&block| blocks.contain(block)).collect()
        };
        assert_eq!(
            [
                kept(AcceptedBlocks::default()),
                kept(AcceptedBlocks {
                    start_block: Some(3),
                    end_block: Some(5),
                    interval: None,
                }),
                // A contract's start block, which the interval doesn't count from.
                kept(AcceptedBlocks {
                    start_block: Some(3),
                    end_block: None,
                    interval: Some(BlockInterval {
                        blocks: 4,
                        origin: 1,
                    }),
                }),
            ],
            [(0..10).collect(), vec![3, 4, 5], vec![5, 9]]
        );
    }
}
