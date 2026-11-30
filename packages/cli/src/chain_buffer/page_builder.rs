//! Which of a response's rows a page keeps. A source offers each row it read
//! as a view over its own memory; only a row some registration matches now is
//! copied, so a row the page drops costs no allocation.

use std::collections::HashSet;
use std::sync::RwLockReadGuard;

use anyhow::Result;

use super::matching::fuel::{FuelMatcher, FuelRegistration, ReceiptMatchFields};
use super::matching::svm::SvmMatcher;
use super::matching::EvmMatcher;
use super::page::PageData;
use super::tables::evm::{push_log_row, LogRow, LogView};
use super::tables::svm::InstructionView;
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

/// A row some registration matches now.
pub(crate) struct Kept {
    block: u64,
    /// A contract register runs on it.
    registers: bool,
}

/// The rows a page keeps, each pushed by its source in the source's own
/// shape, and the blocks a contract register runs on.
struct KeptRows {
    rows: ChunkBuilder,
    registering_blocks: Vec<u64>,
}

impl KeptRows {
    fn new(page: &PageData) -> Self {
        KeptRows {
            rows: page.events.builder(),
            registering_blocks: Vec::new(),
        }
    }

    fn keep(
        &mut self,
        kept: Kept,
        push: impl FnOnce(&mut ChunkBuilder) -> Result<()>,
    ) -> Result<()> {
        if kept.registers {
            self.registering_blocks.push(kept.block);
        }
        push(&mut self.rows)
    }

    fn finish(self, page: &mut PageData) {
        page.add_events(self.rows.finish());
        page.add_registering_blocks(self.registering_blocks);
    }
}

pub(crate) struct FuelReceiptKeeper<'a> {
    matcher: &'a FuelMatcher,
    store: &'a StoreInner,
    rows: KeptRows,
}

impl<'a> FuelReceiptKeeper<'a> {
    pub(crate) fn new(matcher: &'a FuelMatcher, store: &'a StoreInner, page: &PageData) -> Self {
        FuelReceiptKeeper {
            matcher,
            store,
            rows: KeptRows::new(page),
        }
    }

    /// Whether a registration matches the receipt now, calling `on_match`
    /// with each one it matches.
    pub(crate) fn offer(
        &self,
        receipt: &ReceiptMatchFields,
        mut on_match: impl FnMut(&FuelRegistration),
    ) -> Option<Kept> {
        let mut kept = false;
        let mut registers = false;
        let matcher = self.matcher;
        matcher.for_each_match_of_fields(receipt, self.store, |registration| {
            kept = true;
            registers |= matcher.contract_registers.has(registration.index());
            on_match(registration);
        });
        kept.then_some(Kept {
            block: receipt.block_height,
            registers,
        })
    }

    pub(crate) fn keep(
        &mut self,
        kept: Kept,
        push: impl FnOnce(&mut ChunkBuilder) -> Result<()>,
    ) -> Result<()> {
        self.rows.keep(kept, push)
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}

pub(crate) struct SvmInstructionKeeper<'a> {
    matcher: &'a SvmMatcher,
    store: RwLockReadGuard<'a, StoreInner>,
    rows: KeptRows,
}

impl<'a> SvmInstructionKeeper<'a> {
    pub(crate) fn new(matcher: &'a SvmMatcher, page: &PageData) -> Self {
        SvmInstructionKeeper {
            matcher,
            store: matcher.read_store(),
            rows: KeptRows::new(page),
        }
    }

    pub(crate) fn offer(&self, instruction: &InstructionView) -> Option<Kept> {
        let found = self.matcher.classify(instruction, &self.store);
        found.kept.then_some(Kept {
            block: instruction.slot,
            registers: found.registers,
        })
    }

    pub(crate) fn keep(
        &mut self,
        kept: Kept,
        push: impl FnOnce(&mut ChunkBuilder) -> Result<()>,
    ) -> Result<()> {
        self.rows.keep(kept, push)
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}
