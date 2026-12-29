//! A page joins the buffer: its block hashes are checked against the stored
//! ones first, and on a mismatch nothing of it is merged.

use super::matching::transactions::TransactionView;
use super::page::PageData;
use super::tables::table::{LAST_BLOCK, SortKey, Table, block_of_key, make_key, position_of_key};
use super::{Ecosystem, SeenBlock, Shared, Tables};
use crate::js_number::u64_to_js;

/// The lowest block two reads of the chain disagree on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HashMismatch {
    pub block_number: i64,
    /// Absent for a slot that was read as skipped.
    pub stored_hash: Option<String>,
    /// Absent for a slot the chain now skips.
    pub received_hash: Option<String>,
}

/// The lowest block at or above `from_block` that both tables have read and
/// disagree on: its hash, or whether the chain skipped it.
pub(crate) fn first_hash_mismatch(
    stored: &Table,
    incoming: &Table,
    from_block: u64,
    ecosystem: Ecosystem,
) -> Option<HashMismatch> {
    let hash_text = |seen| match seen {
        SeenBlock::Hash(hash) => Some(ecosystem.hash_text(hash)),
        SeenBlock::Skipped => None,
    };
    incoming
        .rows_in_block_range(from_block, LAST_BLOCK)
        .find_map(|row| {
            let received = ecosystem.seen_block(&row)?;
            let stored = stored.find(make_key(row.block_number(), 0), 0)?;
            let stored = ecosystem.seen_block(&stored)?;
            (stored != received).then(|| HashMismatch {
                block_number: u64_to_js(row.block_number()),
                stored_hash: hash_text(stored),
                received_hash: hash_text(received),
            })
        })
}

/// The page's transactions a transaction handler runs on that the store holds
/// no running copy of yet: rows like any other for the density a partition is
/// priced by, counted once however many pages bring them.
fn count_newly_matched_transactions(shared: &Shared, stored: &Table, incoming: &Table) -> usize {
    let matcher = &shared.transaction_matcher;
    if matcher.is_empty() {
        return 0;
    }
    incoming
        .rows_in_block_range(0, LAST_BLOCK)
        .filter(|row| {
            matcher.matches_any(&TransactionView::of_row(row))
                && !stored
                    .find(row.key(), 0)
                    .is_some_and(|stored| matcher.matches_any(&TransactionView::of_row(&stored)))
        })
        .count()
}

/// The blocks `incoming` holds under a hash other than the stored one: a
/// different block at the same number, whose row replaces the stored one.
fn blocks_with_other_hash(stored: &Table, incoming: &Table, ecosystem: Ecosystem) -> Vec<u64> {
    let column = ecosystem.hash_column();
    incoming
        .rows_in_block_range(0, LAST_BLOCK)
        .filter(|row| {
            let Some(received) = row.bytes_at(column) else {
                return false;
            };
            stored
                .find(make_key(row.block_number(), 0), 0)
                .and_then(|stored| stored.bytes_at(column))
                .is_some_and(|stored| stored != received)
        })
        .map(|row| row.block_number())
        .collect()
}

/// A log dropped because the source gave a different one the same block,
/// transactionIndex and logIndex.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct LostLog {
    pub(crate) block_number: u64,
    pub(crate) transaction_index: u32,
    pub(crate) log_index: u64,
}

impl LostLog {
    fn of_sort_key((key, log_index): SortKey) -> LostLog {
        LostLog {
            block_number: block_of_key(key),
            transaction_index: position_of_key(key),
            log_index,
        }
    }
}

pub(crate) struct Merged {
    pub(crate) mismatch: Option<HashMismatch>,
    pub(crate) rows_kept: usize,
    /// Set by the one page that brought the chain's first such log.
    pub(crate) first_lost_log: Option<LostLog>,
    pub(crate) registering_blocks: Vec<u64>,
}

/// Merges `page` into `tables` unless its blocks at or above
/// `reorg_threshold` disagree with the stored ones; `report_only` merges it
/// even then.
pub(crate) fn merge_page(
    shared: &Shared,
    tables: &mut Tables,
    mut page: PageData,
    reorg_threshold: u64,
    report_only: bool,
) -> Merged {
    let mismatch = first_hash_mismatch(
        &tables.blocks,
        &page.blocks,
        reorg_threshold,
        page.ecosystem,
    );
    if mismatch.is_some() && !report_only {
        return Merged {
            mismatch,
            rows_kept: 0,
            first_lost_log: None,
            registering_blocks: Vec::new(),
        };
    }
    let had_lost_log = tables.events.first_dropped().is_some();
    let rows_kept = tables.events.merge_table(&page.events)
        + tables.decoded.merge(&page.decoded)
        + count_newly_matched_transactions(shared, &tables.transactions, &page.transactions);
    tables.transactions.merge_table(&page.transactions);
    for block_number in blocks_with_other_hash(&tables.blocks, &page.blocks, page.ecosystem) {
        tables.blocks.remove_block_range(block_number, block_number);
    }
    tables.blocks.merge_table(&page.blocks);
    let mut registering_blocks = std::mem::take(&mut page.registering_blocks);
    registering_blocks.extend(
        page.decoded
            .registering_blocks(|registration| shared.has_contract_register(registration)),
    );
    registering_blocks.sort_unstable();
    registering_blocks.dedup();
    Merged {
        rows_kept,
        // After a reorg the same key holds another log, and nothing is lost. An
        // SVM row's cells depend on the fields its query asked for.
        first_lost_log: (page.ecosystem == Ecosystem::Evm && !had_lost_log && mismatch.is_none())
            .then(|| tables.events.first_dropped().map(LostLog::of_sort_key))
            .flatten(),
        mismatch,
        registering_blocks,
    }
}
