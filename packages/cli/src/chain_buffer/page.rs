//! What a source returns: raw rows per table, the blocks among them that
//! hold an event a `contractRegister` runs on, and what validating the
//! response needs.

use parking_lot::Mutex;

use super::to_napi;
use crate::js_number::u64_to_js;

use super::Ecosystem;
use super::decoded::DecodedEvents;
use super::merge::{HashMismatch, first_hash_mismatch};
use super::tables::table::{Chunk, ChunkBuilder, Table, block_of_key};

pub(crate) struct PageData {
    pub(crate) ecosystem: Ecosystem,
    pub(crate) events: Table,
    pub(crate) transactions: Table,
    pub(crate) blocks: Table,
    pub(crate) decoded: DecodedEvents,
    /// Ascending, unique.
    pub(crate) registering_blocks: Vec<u64>,
    /// The lowest block this response reported two hashes for.
    pub(crate) conflict: Option<HashMismatch>,
    /// SVM: half-open ranges the cursor fully processed, where a slot with no
    /// block was skipped by the chain.
    pub(crate) covered: Vec<(u64, u64)>,
}

impl PageData {
    pub(crate) fn new(ecosystem: Ecosystem) -> Self {
        let [events, transactions, blocks] = ecosystem.schemas();
        PageData {
            ecosystem,
            events: Table::new(events),
            transactions: Table::new(transactions),
            blocks: Table::new(blocks),
            decoded: DecodedEvents::default(),
            registering_blocks: Vec::new(),
            conflict: None,
            covered: Vec::new(),
        }
    }

    /// A page of observed blocks.
    pub(crate) fn of_observed_blocks(
        ecosystem: Ecosystem,
        blocks: &[ObservedBlock],
    ) -> napi::Result<Self> {
        let mut data = PageData::new(ecosystem);
        let mut builder = data.blocks.builder();
        for block in blocks {
            let number = u64::try_from(block.block_number)
                .map_err(|_| napi::Error::from_reason("block number can't be negative"))?;
            let hash = block
                .block_hash
                .as_deref()
                .map(|hash| ecosystem.parse_hash(hash))
                .transpose()
                .map_err(to_napi)?;
            let timestamp = block
                .block_timestamp
                .map(u64::try_from)
                .transpose()
                .map_err(|_| napi::Error::from_reason("block timestamp can't be negative"))?;
            ecosystem.push_observed_block(&mut builder, number, hash.as_deref(), timestamp);
        }
        data.add_blocks(builder);
        Ok(data)
    }

    pub(crate) fn add_events(&mut self, chunk: Chunk) {
        self.events.merge(chunk);
    }

    pub(crate) fn add_transactions(&mut self, chunk: Chunk) {
        self.transactions.merge(chunk);
    }

    /// Adds blocks, recording a block this response now holds two hashes
    /// for. Takes the rows before they are folded to one per block, which
    /// keeps a single hash of those `rows` themselves hold two for.
    pub(crate) fn add_blocks(&mut self, rows: ChunkBuilder) {
        let ecosystem = self.ecosystem;
        let column = ecosystem.hash_column();
        let mut conflict = None;
        let chunk = rows.finish_with(|of_one_block| {
            if conflict.is_some() {
                return;
            }
            let mut hashes = of_one_block
                .iter()
                .filter_map(|(chunk, row)| Some((chunk.key(*row), chunk.bytes_at(column, *row)?)));
            let Some((key, first)) = hashes.next() else {
                return;
            };
            conflict = hashes
                .find(|(_, hash)| *hash != first)
                .map(|(_, other)| HashMismatch {
                    block_number: u64_to_js(block_of_key(key)),
                    stored_hash: ecosystem.hash_text(first),
                    received_hash: ecosystem.hash_text(other),
                });
        });
        if let Some(conflict) = conflict {
            self.record_conflict(conflict);
        }
        let mut incoming = Table::new((**self.blocks.schema()).clone());
        incoming.merge(chunk);
        self.add_block_table(incoming);
    }

    fn add_block_table(&mut self, incoming: Table) {
        if let Some(conflict) = first_hash_mismatch(&self.blocks, &incoming, 0, self.ecosystem) {
            self.record_conflict(conflict);
        }
        self.blocks.merge_table(&incoming);
    }

    fn record_conflict(&mut self, conflict: HashMismatch) {
        match &self.conflict {
            Some(kept) if kept.block_number <= conflict.block_number => {}
            _ => self.conflict = Some(conflict),
        }
    }

    pub(crate) fn add_registering_blocks(&mut self, blocks: impl IntoIterator<Item = u64>) {
        self.registering_blocks.extend(blocks);
        self.registering_blocks.sort_unstable();
        self.registering_blocks.dedup();
    }

    pub(crate) fn add_covered(&mut self, from: u64, to_exclusive: u64) {
        if from >= to_exclusive {
            return;
        }
        self.covered.push((from, to_exclusive));
        self.covered.sort_unstable();
        let mut merged: Vec<(u64, u64)> = Vec::new();
        for (from, to) in self.covered.drain(..) {
            match merged.last_mut() {
                Some(last) if last.1 >= from => last.1 = last.1.max(to),
                _ => merged.push((from, to)),
            }
        }
        self.covered = merged;
    }

    fn is_covered(&self, block_number: u64) -> bool {
        self.covered
            .iter()
            .any(|(from, to)| *from <= block_number && block_number < *to)
    }

    /// Appends another response's page.
    pub(crate) fn append(&mut self, mut other: PageData) {
        if let Some(conflict) = other.conflict.take() {
            self.record_conflict(conflict);
        }
        self.events.merge_table(&other.events);
        self.transactions.merge_table(&other.transactions);
        let blocks = std::mem::replace(
            &mut other.blocks,
            Table::new((**self.blocks.schema()).clone()),
        );
        self.add_block_table(blocks);
        self.decoded.merge(&other.decoded);
        self.add_registering_blocks(other.registering_blocks);
        for (from, to) in other.covered {
            self.add_covered(from, to);
        }
    }

    pub(crate) fn first_row_block_number(&self) -> Option<u64> {
        let event = self
            .events
            .rows_in_block_range(0, super::tables::table::LAST_BLOCK)
            .next()
            .map(|row| block_of_key(row.key()));
        [event, self.decoded.first_block()]
            .into_iter()
            .flatten()
            .min()
    }

    pub(crate) fn hash(&self, block_number: u64) -> Option<&[u8]> {
        self.blocks
            .find(super::tables::table::make_key(block_number, 0), 0)
            .and_then(|row| row.bytes_at(self.ecosystem.hash_column()))
    }
}

/// What a source answers a query with, handed to the fetch loop.
pub(crate) struct Page {
    pub(crate) data: Mutex<PageData>,
}

/// A block a source saw, known by its hash and maybe its time.
pub(crate) struct ObservedBlock {
    pub block_number: i64,
    pub block_hash: Option<String>,
    pub block_timestamp: Option<i64>,
}

impl Page {
    pub(crate) fn from_data(data: PageData) -> Self {
        Page {
            data: Mutex::new(data),
        }
    }

    pub(crate) fn take(&self) -> PageData {
        let mut data = self.data.lock();
        let ecosystem = data.ecosystem;
        std::mem::replace(&mut *data, PageData::new(ecosystem))
    }
}

impl Page {
    pub(crate) fn first_row_block_number(&self) -> Option<i64> {
        self.data.lock().first_row_block_number().map(u64_to_js)
    }

    /// A block this response reported two hashes for. Such a response is
    /// retried rather than taken for a reorg.
    pub(crate) fn response_conflict(&self) -> Option<HashMismatch> {
        self.data.lock().conflict.clone()
    }

    /// The requested blocks this response holds no hash for. On SVM a slot
    /// the cursor covered without a block was skipped, and counts as held.
    pub(crate) fn missing_hashes(&self, block_numbers: Vec<i64>) -> Vec<i64> {
        let data = self.data.lock();
        block_numbers
            .into_iter()
            .filter(|number| {
                let Ok(block) = u64::try_from(*number) else {
                    return true;
                };
                data.hash(block).is_none()
                    && !(data.ecosystem == Ecosystem::Svm && data.is_covered(block))
            })
            .collect()
    }
}
