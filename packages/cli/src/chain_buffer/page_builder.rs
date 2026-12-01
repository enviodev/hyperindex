//! Which of a response's rows a page keeps, for every ecosystem alike. A
//! source decodes each row into a view over its own memory and offers it; only
//! a row some registration matches now is written, in the buffer's layout, so
//! a row the page drops costs no allocation.

use std::collections::HashSet;
use std::sync::RwLockReadGuard;

use anyhow::Result;
use hypersync_client::simple_types::Transaction;

use super::matching::fuel::{FuelMatcher, FuelRegistration, ReceiptMatchFields};
use super::matching::svm::SvmMatcher;
use super::matching::transactions::{TransactionMatcher, TransactionView};
use super::matching::EvmMatcher;
use super::page::PageData;
use super::tables::evm::{push_log_row, push_transaction, LogRow, LogView};
use super::tables::fuel::{push_receipt, ReceiptInput};
use super::tables::svm::{push_instruction, InstructionRow, InstructionView};
use super::tables::table::ChunkBuilder;
use crate::address_store::StoreInner;

/// A row some registration matches now, to be kept.
#[must_use]
pub(crate) struct Kept {
    block: u64,
    /// A contract register runs on its block.
    registers: bool,
}

/// The rows a page keeps and the blocks a contract register runs on.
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

pub(crate) struct EvmLogKeeper<'a> {
    matcher: &'a EvmMatcher,
    store: RwLockReadGuard<'a, StoreInner>,
    rows: KeptRows,
    /// (block, log index) of every log kept, so a log two selections both
    /// returned is stored once.
    kept: HashSet<(u64, u64)>,
}

impl<'a> EvmLogKeeper<'a> {
    pub(crate) fn new(matcher: &'a EvmMatcher, page: &PageData) -> Self {
        EvmLogKeeper {
            matcher,
            store: matcher.read_store(),
            rows: KeptRows::new(page),
            kept: HashSet::new(),
        }
    }

    /// Whether a registration matches the log now, calling `on_match` with
    /// each one it matches, in index order.
    pub(crate) fn offer(&self, log: &LogView, mut on_match: impl FnMut(u32)) -> Option<Kept> {
        let mut kept = false;
        let mut registers = false;
        let matcher = self.matcher;
        matcher.for_each_match(log, &self.store, |registration| {
            kept = true;
            registers |= matcher.contract_registers.has(registration.index);
            on_match(registration.index);
        });
        kept.then_some(Kept {
            block: log.block_number,
            registers,
        })
    }

    /// A log offered again is stored once.
    pub(crate) fn keep(&mut self, kept: Kept, log: &LogRow) -> Result<()> {
        let first_copy = log
            .log_index
            .is_none_or(|log_index| self.kept.insert((log.block_number, log_index)));
        if !first_copy {
            return Ok(());
        }
        self.rows.keep(kept, |rows| push_log_row(rows, log))
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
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

    pub(crate) fn keep(&mut self, kept: Kept, receipt: &ReceiptInput) -> Result<()> {
        self.rows.keep(kept, |rows| push_receipt(rows, receipt))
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

    /// Whether a registration matches the instruction now.
    pub(crate) fn offer(&self, instruction: &InstructionView) -> Option<Kept> {
        let found = self.matcher.classify(instruction, &self.store);
        found.kept.then_some(Kept {
            block: instruction.slot,
            registers: found.registers,
        })
    }

    pub(crate) fn keep(&mut self, kept: Kept, instruction: &InstructionRow) -> Result<()> {
        self.rows
            .keep(kept, |rows| push_instruction(rows, instruction))
    }

    pub(crate) fn finish(self, page: &mut PageData) {
        self.rows.finish(page);
    }
}

/// (block number, transaction index).
type TransactionKey = (u64, u32);

/// A transaction some kept row reads, or one a transaction handler runs on.
#[must_use]
pub(crate) struct KeptTransaction;

/// Which of a response's transactions an EVM page keeps.
pub(crate) struct EvmTransactionKeeper<'a> {
    /// Sorted: the transactions the page's kept logs belong to.
    referenced: Vec<TransactionKey>,
    matcher: Option<&'a TransactionMatcher>,
    fetched: u64,
    rows: ChunkBuilder,
    kept: Vec<TransactionKey>,
    handled: Vec<TransactionKey>,
}

/// What the page kept of the response's transactions.
pub(crate) struct KeptTransactions {
    /// The transactions a handler runs on.
    pub(crate) handled: Vec<TransactionKey>,
    /// A kept log's transaction wasn't in the response.
    pub(crate) misses_a_referenced_one: bool,
}

impl<'a> EvmTransactionKeeper<'a> {
    /// `referenced` sorted and deduplicated.
    pub(crate) fn new(
        page: &PageData,
        referenced: Vec<TransactionKey>,
        matcher: Option<&'a TransactionMatcher>,
        fetched: u64,
    ) -> Self {
        EvmTransactionKeeper {
            referenced,
            matcher,
            fetched,
            rows: page.transactions.builder(),
            kept: Vec::new(),
            handled: Vec::new(),
        }
    }

    fn is_referenced(&self, key: TransactionKey) -> bool {
        self.referenced.binary_search(&key).is_ok()
    }

    /// Whether the page could keep the transaction, so it is worth reading
    /// whole.
    pub(crate) fn may_keep(&self, key: TransactionKey) -> bool {
        self.matcher.is_some() || self.is_referenced(key)
    }

    pub(crate) fn offer(
        &mut self,
        key: TransactionKey,
        transaction: &Transaction,
    ) -> Option<KeptTransaction> {
        let handled = self.matcher.is_some_and(|matcher| {
            matcher.matches_any(&TransactionView::of_transaction(transaction, self.fetched))
        });
        if handled {
            self.handled.push(key);
        } else if !self.is_referenced(key) {
            return None;
        }
        Some(KeptTransaction)
    }

    pub(crate) fn keep(
        &mut self,
        _kept: KeptTransaction,
        key: TransactionKey,
        transaction: &Transaction,
    ) -> Result<()> {
        self.kept.push(key);
        push_transaction(&mut self.rows, transaction, self.fetched)
    }

    pub(crate) fn finish(mut self, page: &mut PageData) -> KeptTransactions {
        page.add_transactions(self.rows.finish());
        self.kept.sort_unstable();
        self.kept.dedup();
        let misses_a_referenced_one = self
            .referenced
            .iter()
            .any(|key| self.kept.binary_search(key).is_err());
        KeptTransactions {
            handled: self.handled,
            misses_a_referenced_one,
        }
    }
}
