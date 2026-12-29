//! What the Solana sources share: the query they take, and the page their rows
//! become. HyperSync's row types are the common form of every table but the
//! instructions, which are matched before anything is copied out of an answer.

use std::collections::HashMap;
use std::ops::Range;

use anyhow::Result;
use hypersync_client_solana::simple_types as simple;

use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::matching::svm::SvmMatcher;
use crate::chain_buffer::page::PageData;
use crate::chain_buffer::selection::svm as selection;
use crate::chain_buffer::tables::svm::{
    InstructionRow, InstructionView, SvmTransactionCounts, encode_path, push_block,
    push_instruction, push_transaction,
};
use crate::ecosystems::svm::types;

/// The whole per-query input for `get_items`: the slot range and what it
/// selects from each table. Instruction selections and field selection are
/// derived internally from the registrations passed at construction.
pub(crate) struct ItemsQuery {
    pub from_slot: i64,
    /// Inclusive; `None` queries to the end of available data.
    pub to_slot: Option<i64>,
    /// The instruction registrations selecting instructions, by index. Empty
    /// selects no instructions.
    pub on_event_registration_indexes: Vec<i64>,
    /// The slot handlers selecting blocks, by index.
    pub on_block_registration_indexes: Vec<i64>,
    /// Slots at or above this one can still be reorged on the chain. A
    /// page reaching them must link to the page before it for reorg
    /// detection, so it reads every slot of its range. Absent when the whole
    /// range is final.
    pub reorgable_from: Option<i64>,
}

/// What a page covered. Its rows are in the `Page` returned beside it.
pub(crate) struct ItemsResponse {
    pub next_slot: i64,
}

/// An instruction of a succeeded transaction, read where the source's answer
/// has it, and its path in the call tree.
pub(crate) type SourceInstruction<'a> = (InstructionView<'a>, &'a [u32]);

/// The run of `rows`, sorted by key, that has `key`.
fn rows_of<Key: Ord, Row>(rows: &[(Key, Row)], key: Key) -> &[(Key, Row)] {
    let start = rows.partition_point(|(found, _)| *found < key);
    let length = rows[start..].partition_point(|(found, _)| *found == key);
    &rows[start..start + length]
}

/// A slot and a transaction's index in it.
type TransactionKey = (u64, u32);

/// Builds a page from a source's rows: the instructions some registration
/// matches now, the transactions they belong to with the accounts those
/// touched, and the blocks of the range. A slot a kept instruction or a block
/// handler reads keeps every field fetched; any other keeps slot, hash and
/// time: the hash backs reorg detection, and the time tells a slot that
/// produced a block from one the chain skipped. The program logs of a kept
/// instruction ride on its row.
pub(crate) fn build_page<'a>(
    resp: &simple::SolanaResponse,
    instructions: impl Iterator<Item = SourceInstruction<'a>>,
    built: &selection::BuiltSelection,
    matcher: &SvmMatcher,
    handler_slots: &[u64],
    transaction_counts: Option<&HashMap<u64, SvmTransactionCounts>>,
) -> Result<PageData> {
    let mut page = PageData::new(Ecosystem::Svm);
    let reads_logs = !built.log_columns.is_empty();
    // By the instruction that emitted them, each one's in the order it did.
    let mut logs: Vec<((TransactionKey, u64), (String, String))> = Vec::new();
    if reads_logs {
        for log in &resp.logs {
            // Logs without an instruction address attach to no instruction.
            let (Some(slot), Some(transaction_index), Some(path)) =
                (log.slot, log.transaction_index, &log.instruction_address)
            else {
                continue;
            };
            // Storing an instruction this deep fails on its own.
            let Ok(path) = encode_path(path) else {
                continue;
            };
            let kind = log.kind.as_ref().map(|kind| kind.as_str().to_string());
            logs.push((
                ((slot, transaction_index), path),
                (
                    kind.unwrap_or_default(),
                    log.message.clone().unwrap_or_default(),
                ),
            ));
        }
        logs.sort_by_key(|(key, _)| *key);
    }

    let mut referenced_transactions: Vec<TransactionKey> = Vec::new();
    let mut registering_slots = Vec::new();
    let mut rows = page.events.builder();
    {
        let store = matcher.read_store();
        for (call, path) in instructions {
            let found = matcher.classify(&call, &store);
            if !found.kept {
                continue;
            }
            if found.registers {
                registering_slots.push(call.slot);
            }
            let transaction = (call.slot, call.transaction_index);
            referenced_transactions.push(transaction);
            let logs: Option<Vec<(String, String)>> = if reads_logs {
                let emitted = rows_of(&logs, (transaction, encode_path(path)?));
                Some(emitted.iter().map(|(_, log)| log.clone()).collect())
            } else {
                None
            };
            push_instruction(
                &mut rows,
                &InstructionRow {
                    call,
                    path,
                    logs: logs.as_deref(),
                },
            )?;
        }
    }
    page.add_events(rows.finish());
    page.add_registering_blocks(registering_slots);
    referenced_transactions.sort_unstable();
    referenced_transactions.dedup();
    let is_referenced = |key: &TransactionKey| referenced_transactions.binary_search(key).is_ok();

    let reads_activity = !built.account_activity_columns.is_empty();
    let mut activities: Vec<(TransactionKey, &simple::AccountActivity)> = resp
        .account_activity
        .iter()
        .filter(|row| row.account.is_some())
        .filter_map(|row| Some(((row.slot?, row.transaction_index?), row)))
        .filter(|(key, _)| is_referenced(key))
        .collect();
    activities.sort_by_key(|(key, _)| *key);
    let activities_of = |key: TransactionKey| -> Vec<&simple::AccountActivity> {
        rows_of(&activities, key)
            .iter()
            .map(|(_, row)| *row)
            .collect()
    };
    let mut kept: Vec<TransactionKey> = Vec::new();
    let mut rows = page.transactions.builder();
    for transaction in &resp.transactions {
        let (Some(slot), Some(index)) = (transaction.slot, transaction.transaction_index) else {
            continue;
        };
        let key = (slot, index);
        if !is_referenced(&key) {
            continue;
        }
        kept.push(key);
        let touched = reads_activity.then(|| activities_of(key));
        push_transaction(&mut rows, transaction, touched.as_deref())?;
    }
    kept.sort_unstable();
    // Matching without it would drop the instruction silently.
    if built.filters_by_transaction()
        && let Some((slot, index)) = referenced_transactions
            .iter()
            .find(|key| kept.binary_search(key).is_err())
    {
        anyhow::bail!(
            "The answer lacks transaction {index} of slot {slot}, which a `where` filters by"
        );
    }
    // Account activity of a transaction the query read no other field of
    // still needs a row to ride on.
    for of_transaction in activities.chunk_by(|a, b| a.0 == b.0) {
        let key = of_transaction[0].0;
        if kept.binary_search(&key).is_ok() {
            continue;
        }
        let bare = simple::Transaction {
            slot: Some(key.0),
            transaction_index: Some(key.1),
            ..Default::default()
        };
        push_transaction(&mut rows, &bare, Some(&activities_of(key)))?;
    }
    page.add_transactions(rows.finish());

    if built.filters_by_block() {
        let mut slots: Vec<u64> = resp.blocks.iter().filter_map(|block| block.slot).collect();
        slots.sort_unstable();
        if let Some((slot, _)) = referenced_transactions
            .iter()
            .find(|(slot, _)| slots.binary_search(slot).is_err())
        {
            anyhow::bail!("The answer lacks the block of slot {slot}, which a `where` filters by");
        }
    }
    let mut referenced_slots: Vec<u64> = referenced_transactions
        .iter()
        .map(|(slot, _)| *slot)
        .chain(handler_slots.iter().copied())
        .collect();
    referenced_slots.sort_unstable();
    let mut rows = page.blocks.builder();
    for block in &resp.blocks {
        let slot = types::required(block.slot, "block.slot")?;
        types::required(block.blockhash.as_ref(), "block.blockhash")?;
        if referenced_slots.binary_search(&slot).is_ok() {
            // A handler counting transactions reads the slot's tally; a block
            // the response holds no transaction of stored none.
            let counts = transaction_counts
                .filter(|_| handler_slots.binary_search(&slot).is_ok())
                .map(|counts| counts.get(&slot).copied().unwrap_or_default());
            push_block(&mut rows, block, counts)?;
        } else {
            let observed = simple::Block {
                slot: block.slot,
                blockhash: block.blockhash,
                block_time: block.block_time,
                ..Default::default()
            };
            push_block(&mut rows, &observed, None)?;
        }
    }
    page.add_blocks(rows.finish());
    Ok(page)
}

/// Adds what `blocks`, read over all of `read`, show of the chain: the slots
/// skipped before each, up to its parent, and after the last. Each page's first
/// block was built on the last one read before it, so that parent is added too:
/// a fork the chain left between two pages shows as another block there, or as
/// a block in a slot read as skipped. HyperSync's rollback guard can't show it:
/// it describes the server's recent slots, whatever range was asked for.
pub(crate) fn add_skipped_slots_and_parent(
    page: &mut PageData,
    blocks: &[simple::Block],
    read: Range<u64>,
) -> Result<()> {
    let mut skipped = Vec::new();
    let mut after_last_block = read.start;
    for block in blocks {
        let slot = types::required(block.slot, "block.slot")?;
        let parent_slot = types::required(block.parent_slot, "block.parent_slot")?;
        skipped.extend(parent_slot + 1..slot);
        after_last_block = after_last_block.max(slot + 1);
    }
    skipped.extend(after_last_block..read.end);
    page.add_skipped_slots(skipped);
    if let Some(first) = blocks.iter().min_by_key(|block| block.slot)
        // The chain's first block names itself as its parent.
        && first.parent_slot != first.slot
    {
        let parent = simple::Block {
            slot: first.parent_slot,
            blockhash: Some(types::required(
                first.parent_blockhash,
                "block.parent_blockhash",
            )?),
            ..Default::default()
        };
        let mut rows = page.blocks.builder();
        push_block(&mut rows, &parent, None)?;
        page.add_blocks(rows.finish());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;
    use crate::address_store::test_support::svm_store;
    use crate::chain_buffer::page::Page;
    use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, RegistrationsInput};

    /// The first slot read. The block below it is on every fork.
    const START: u64 = 10;

    /// By slot from `START - 1`: the number of the block there, unique to it,
    /// or none where the chain skipped the slot.
    type Chain = Vec<Option<u64>>;

    fn at(chain: &Chain, slot: u64) -> Option<u64> {
        chain[usize::try_from(slot + 1 - START).unwrap()]
    }

    fn block_hash(number: u64) -> [u8; 32] {
        let mut hash = [7; 32];
        hash[..8].copy_from_slice(&number.to_le_bytes());
        hash
    }

    /// The page a source makes of slots `read`.
    fn page_of(chain: &Chain, read: Range<u64>) -> Page {
        let blocks: Vec<simple::Block> = read
            .clone()
            .filter_map(|slot| {
                let number = at(chain, slot)?;
                let parent_slot = (START - 1..slot)
                    .rev()
                    .find(|slot| at(chain, *slot).is_some())?;
                Some(simple::Block {
                    slot: Some(slot),
                    blockhash: Some(block_hash(number).into()),
                    parent_slot: Some(parent_slot),
                    parent_blockhash: at(chain, parent_slot)
                        .map(|number| block_hash(number).into()),
                    ..Default::default()
                })
            })
            .collect();
        let mut page = PageData::new(Ecosystem::Svm);
        let mut rows = page.blocks.builder();
        for block in &blocks {
            push_block(&mut rows, block, None).unwrap();
        }
        page.add_blocks(rows.finish());
        add_skipped_slots_and_parent(&mut page, &blocks, read).unwrap();
        Page::from_data(page)
    }

    fn buffer() -> ChainBuffer {
        ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Svm { programs: vec![] },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &svm_store(&[]),
        )
        .unwrap()
    }

    proptest! {
        /// Between any two pages the chain may leave for a fork from any slot
        /// on, with other blocks and other skipped slots. A page with a block
        /// merges only onto what the chain still holds: what was read before it
        /// is then the chain's, skipped slots included.
        #[test]
        fn a_page_merges_only_onto_the_chain_its_first_block_was_built_on(
            steps in prop::collection::vec(
                (
                    prop::option::weighted(0.4, 0u64..12),
                    prop::collection::vec(prop::bool::weighted(0.6), 40),
                    1u64..5,
                ),
                1..12,
            ),
        ) {
            let mut next_number = 1;
            let mut chain: Chain = vec![Some(0)];
            chain.resize_with(41, || {
                next_number += 1;
                Some(next_number)
            });
            let buffer = buffer();
            // What was read of each slot from `START` on.
            let mut read: Chain = Vec::new();
            for (fork_depth, has_block, page_slots) in steps {
                let next_slot = START + read.len() as u64;
                if let Some(depth) = fork_depth {
                    let from = next_slot.saturating_sub(depth).max(START);
                    for slot in from..START + 40 {
                        next_number += 1;
                        let index = usize::try_from(slot + 1 - START).unwrap();
                        chain[index] = has_block[index - 1].then_some(next_number);
                    }
                }
                let end = (next_slot + page_slots).min(START + 40);
                let range = next_slot..end;
                let merged = buffer.merge_page(&page_of(&chain, range.clone()), 0, false);
                match merged.mismatch {
                    None => {
                        read.extend(range.clone().map(|slot| at(&chain, slot)));
                        if range.into_iter().any(|slot| at(&chain, slot).is_some()) {
                            prop_assert_eq!(&read[..], &chain[1..=read.len()]);
                        }
                    }
                    Some(mismatch) => {
                        let slot = u64::try_from(mismatch.block_number).unwrap();
                        prop_assert!(slot < next_slot);
                        prop_assert_ne!(
                            read.get(usize::try_from(slot.saturating_sub(START)).unwrap()),
                            Some(&at(&chain, slot))
                        );
                        // The rollback, as the engine finds how deep it goes.
                        let scanned = buffer
                            .get_block_hashes(0, mismatch.block_number)
                            .block_numbers;
                        let kept = buffer
                            .find_latest_block_with_matching_hash(
                                &page_of(&chain, START..slot),
                                scanned,
                            )
                            .map_or(START - 1, |block| u64::try_from(block).unwrap());
                        read.truncate(usize::try_from(kept + 1 - START).unwrap());
                        buffer.remove_blocks_in_block_range(
                            i64::try_from(kept + 1).unwrap(),
                            i64::MAX,
                        );
                    }
                }
            }
        }
    }
}
