//! Which of a response's rows a page keeps. A source offers each row it read
//! as a view over its own memory; only a row some registration matches now is
//! copied, so a row the page drops costs no allocation.

use std::collections::HashSet;
use std::sync::RwLockReadGuard;

use anyhow::Result;

use super::matching::EvmMatcher;
use super::page::PageData;
use super::tables::evm::{push_log_row, LogRow, LogView};
use super::tables::table::ChunkBuilder;
use crate::address_store::StoreInner;

pub(crate) struct EvmLogKeeper<'a> {
    matcher: &'a EvmMatcher,
    store: RwLockReadGuard<'a, StoreInner>,
    rows: ChunkBuilder,
    registering_blocks: Vec<u64>,
    /// (block, log index) of every log kept, so a log two selections both
    /// returned is stored once.
    kept: HashSet<(u64, u64)>,
}

impl<'a> EvmLogKeeper<'a> {
    pub(crate) fn new(matcher: &'a EvmMatcher, page: &PageData) -> Self {
        EvmLogKeeper {
            matcher,
            store: matcher.read_store(),
            rows: page.events.builder(),
            registering_blocks: Vec::new(),
            kept: HashSet::new(),
        }
    }

    /// Keeps the log when a registration matches it now, calling `on_match`
    /// with each registration it matches, in index order. A log offered again
    /// is matched again but stored once.
    pub(crate) fn offer(&mut self, log: &LogRow, mut on_match: impl FnMut(u32)) -> Result<bool> {
        let view = LogView {
            block_number: log.block_number,
            address: log.address,
            topics: log.topics,
        };
        let mut kept = false;
        let mut registers = false;
        let matcher = self.matcher;
        matcher.for_each_match(&view, &self.store, |registration| {
            kept = true;
            registers |= matcher.contract_registers.has(registration.index);
            on_match(registration.index);
        });
        if !kept {
            return Ok(false);
        }
        let first_copy = log
            .log_index
            .is_none_or(|log_index| self.kept.insert((log.block_number, log_index)));
        if first_copy {
            if registers {
                self.registering_blocks.push(log.block_number);
            }
            push_log_row(&mut self.rows, log)?;
        }
        Ok(true)
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        page.add_events(self.rows.finish());
        page.add_registering_blocks(self.registering_blocks);
    }
}
