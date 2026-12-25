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

impl BlockRange {
    /// Reads the range a `where` gives under `key`, such as `block.number`.
    /// `skip_handler` tells the user how to have the handler run on no block.
    pub(crate) fn parse(key: &str, given: &Value, skip_handler: &str) -> Result<Self> {
        let operators = given.as_object().with_context(|| {
            format!("`{key}` takes a range of blocks, e.g. {{ _gte: 100, _lte: 200 }}")
        })?;
        let mut range = BlockRange::default();
        for (operator, value) in operators {
            let number_from = |lowest: i64| {
                value
                    .as_i64()
                    .filter(|number| (lowest..=MAX_STORED_BLOCK).contains(number))
                    .with_context(|| {
                        format!(
                            "`{key}.{operator}` must be a whole number from {lowest} to \
                             {MAX_STORED_BLOCK}, not {value}"
                        )
                    })
            };
            let start_at = |block| range.start_block.max(Some(block));
            let end_at = |block| range.end_block.into_iter().chain([block]).min();
            match operator.as_str() {
                "_gte" => range.start_block = start_at(number_from(0)?),
                "_gt" => range.start_block = start_at(number_from(0)? + 1),
                "_lte" => range.end_block = end_at(number_from(0)?),
                "_lt" => range.end_block = end_at(number_from(0)? - 1),
                "_every" => range.interval = number_from(1)?,
                _ => bail!(
                    "`{key}` has no operator \"{operator}\". It takes `_gte`, `_gt`, `_lte`, \
                     `_lt` and `_every`; for a single block, give `_gte` and `_lte` the same number"
                ),
            }
        }
        ensure!(
            range.start_block.unwrap_or(0) <= range.end_block.unwrap_or(MAX_STORED_BLOCK),
            "no block can be in `{key}`, so the handler would never run. Fix its bounds, or \
             {skip_handler}"
        );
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
