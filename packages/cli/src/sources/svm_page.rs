//! What the Solana sources share: the query they take, and the page their rows
//! become. HyperSync's row types are the common form, so an RPC block is read
//! into them too and both sources build a page the same way.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use anyhow::Result;
use hypersync_client_solana::simple_types as simple;

use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::matching::svm::SvmMatcher;
use crate::chain_buffer::page::PageData;
use crate::chain_buffer::selection::svm as selection;
use crate::chain_buffer::tables::svm::{
    InstructionRow, InstructionView, SvmTransactionCounts, push_block, push_instruction,
    push_transaction,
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

type CallKey = (u64, u32, Vec<u32>);

/// Builds a page from a source's rows: the instructions some registration
/// matches now, the transactions they belong to with the accounts those
/// touched, and the blocks of the range. A slot a kept instruction or a block
/// handler reads keeps every field fetched; any other keeps slot, hash and
/// time: the hash backs reorg detection, and the time tells a slot that
/// produced a block from one the chain skipped. The program logs of a kept
/// instruction ride on its row.
pub(crate) fn build_page(
    resp: &mut simple::SolanaResponse,
    built: &selection::BuiltSelection,
    matcher: &SvmMatcher,
    handler_slots: &[u64],
    transaction_counts: Option<&HashMap<u64, SvmTransactionCounts>>,
) -> Result<PageData> {
    let mut page = PageData::new(Ecosystem::Svm);
    let reads_logs = !built.log_columns.is_empty();
    let mut logs_by_call: HashMap<CallKey, Vec<(String, String)>> = HashMap::new();
    if reads_logs {
        for log in std::mem::take(&mut resp.logs) {
            // Logs without an instruction address attach to no instruction.
            let (Some(slot), Some(transaction_index), Some(path)) =
                (log.slot, log.transaction_index, log.instruction_address)
            else {
                continue;
            };
            logs_by_call
                .entry((slot, transaction_index, path))
                .or_default()
                .push((
                    log.kind
                        .map(|kind| kind.as_str().to_string())
                        .unwrap_or_default(),
                    log.message.unwrap_or_default(),
                ));
        }
    }

    let mut referenced_transactions: HashSet<(u64, u32)> = HashSet::new();
    let mut registering_slots = Vec::new();
    let mut rows = page.events.builder();
    {
        let store = matcher.read_store();
        for raw in &resp.instruction_calls {
            let call = selection::InstructionCall::try_from(raw)?;
            // A source leaves out a failed transaction's instructions; the
            // guard keeps a store that ignores the query's `tx_success` from
            // leaking rolled-back state changes into a handler.
            if !call.tx_success {
                continue;
            }
            let view = InstructionView {
                slot: call.slot,
                transaction_index: call.transaction_index,
                path: 0,
                program_id: &call.executing_account,
                accounts: call.account_arguments.clone(),
                data: &call.data,
                is_inner: call.is_inner,
                logs: None,
            };
            let found = matcher.classify(&view, &store);
            if !found.kept {
                continue;
            }
            if found.registers {
                registering_slots.push(call.slot);
            }
            referenced_transactions.insert((call.slot, call.transaction_index));
            let logs = reads_logs.then(|| {
                logs_by_call
                    .get(&(
                        call.slot,
                        call.transaction_index,
                        call.instruction_address.clone(),
                    ))
                    .cloned()
                    .unwrap_or_default()
            });
            push_instruction(
                &mut rows,
                &InstructionRow {
                    slot: call.slot,
                    transaction_index: call.transaction_index,
                    path: &call.instruction_address,
                    program_id: &call.executing_account,
                    accounts: raw
                        .account_arguments
                        .is_some()
                        .then_some(call.account_arguments.as_slice()),
                    data: &call.data,
                    is_inner: call.is_inner,
                    logs: logs.as_deref(),
                },
            )?;
        }
    }
    page.add_events(rows.finish());
    page.add_registering_blocks(registering_slots);

    let reads_activity = !built.account_activity_columns.is_empty();
    let mut activities: HashMap<(u64, u32), Vec<&simple::AccountActivity>> = HashMap::new();
    for row in &resp.account_activity {
        if let (Some(slot), Some(index), Some(_)) = (row.slot, row.transaction_index, row.account)
            && referenced_transactions.contains(&(slot, index))
        {
            activities.entry((slot, index)).or_default().push(row);
        }
    }
    let mut kept: HashSet<(u64, u32)> = HashSet::new();
    let mut rows = page.transactions.builder();
    for transaction in &resp.transactions {
        let (Some(slot), Some(index)) = (transaction.slot, transaction.transaction_index) else {
            continue;
        };
        if !referenced_transactions.contains(&(slot, index)) || !kept.insert((slot, index)) {
            continue;
        }
        let touched = reads_activity.then(|| activities.remove(&(slot, index)).unwrap_or_default());
        push_transaction(&mut rows, transaction, touched.as_deref())?;
    }
    // Account activity of a transaction the query read no other field of
    // still needs a row to ride on.
    #[expect(
        clippy::iter_over_hash_type,
        reason = "the builder sorts its rows by key when it finishes"
    )]
    for ((slot, index), touched) in activities {
        if kept.contains(&(slot, index)) {
            continue;
        }
        let bare = simple::Transaction {
            slot: Some(slot),
            transaction_index: Some(index),
            ..Default::default()
        };
        push_transaction(&mut rows, &bare, Some(&touched))?;
    }
    page.add_transactions(rows.finish());

    #[expect(
        clippy::disallowed_methods,
        reason = "collected into a set, the same in any order"
    )]
    let mut referenced_slots: HashSet<u64> = referenced_transactions
        .iter()
        .map(|(slot, _)| *slot)
        .collect();
    referenced_slots.extend(handler_slots.iter().copied());
    let mut rows = page.blocks.builder();
    for block in &resp.blocks {
        let slot = types::required(block.slot, "block.slot")?;
        types::required(block.blockhash.as_ref(), "block.blockhash")?;
        if referenced_slots.contains(&slot) {
            // A handler counting transactions reads the slot's tally; a block
            // the tally lacks held no transaction besides votes.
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
pub(crate) fn add_covered_slots(
    page: &mut PageData,
    blocks: &[simple::Block],
    read: Range<u64>,
) -> Result<()> {
    let mut after_last_block = read.start;
    for block in blocks {
        let slot = types::required(block.slot, "block.slot")?;
        let parent_slot = types::required(block.parent_slot, "block.parent_slot")?;
        page.covered.add(parent_slot + 1, slot + 1);
        after_last_block = after_last_block.max(slot + 1);
    }
    page.covered.add(after_last_block, read.end);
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
