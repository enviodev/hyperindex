//! Invariants `merge_page` (through `ChainBuffer::merge_page`) and the var
//! columns of a chunk are relied on for, checked against a reference model of
//! the buffer's keys. A counterexample stays as an ignored test naming what it
//! breaks.
#![expect(
    clippy::cast_possible_truncation,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};

use hypersync_client::format::{Address, Hex};
use hypersync_client::simple_types::Transaction;
use proptest::prelude::*;

use super::decoded::DecodedEvent;
use super::matching::transactions::OnTransactionRegistrationInput;
use super::page::{Page, PageData};
use super::tables::evm::{self, LogRow, log_column};
use super::tables::table::{ColumnKind, LAST_BLOCK, Schema, Table, make_key};
use super::{ChainBuffer, ChainBufferConfig, Ecosystem, RegistrationsInput};
use crate::address_store::test_support::evm_store;
use crate::ecosystems::evm::fields::EvmTxField;
use crate::js_value::JsTape;

const SENDER: &str = "0x1111111111111111111111111111111111111111";
/// The registration whose events a `contractRegister` runs on.
const REGISTERING: u32 = 0;

/// An EVM buffer with a transaction handler on `SENDER`'s transactions and a
/// `contractRegister` on registration 0.
fn buffer() -> ChainBuffer {
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm {
                registrations: vec![],
            },
            should_checksum: false,
            contract_register_indexes: vec![i64::from(REGISTERING)],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![OnTransactionRegistrationInput {
                index: 0,
                from: Some(vec![SENDER.to_string()]),
                to: None,
                status: None,
                transaction_field_mask: 0.0,
                block_field_mask: 0.0,
            }],
            dispatch: Default::default(),
        },
        &evm_store(&[]),
    )
    .unwrap()
}

fn hash_of(id: u8) -> [u8; 32] {
    [id; 32]
}

/// What a source returns, by key.
#[derive(Clone, Debug, Default)]
struct PageSpec {
    /// Block -> the id of its hash, if the page carries one.
    blocks: BTreeMap<u64, Option<u8>>,
    /// (block, log index) -> a tag the log's data holds.
    logs: BTreeMap<(u64, u64), u8>,
    /// (block, log index, registration).
    decoded: BTreeSet<(u64, u64, u32)>,
    /// (block, transaction index) -> whether its `from` was fetched, which
    /// is what the transaction handler's filter reads.
    transactions: BTreeMap<(u64, u64), bool>,
    registering: Vec<u64>,
}

fn page_of(spec: &PageSpec) -> Page {
    let mut page = PageData::new(Ecosystem::Evm);
    let mut blocks = page.blocks.builder();
    for (number, hash) in &spec.blocks {
        evm::push_observed_block(
            &mut blocks,
            *number,
            hash.map(hash_of).as_ref().map(|hash| &hash[..]),
            None,
        );
    }
    page.add_blocks(blocks.finish());
    let mut logs = page.events.builder();
    for ((block_number, log_index), tag) in &spec.logs {
        evm::push_log_row(
            &mut logs,
            &LogRow {
                block_number: *block_number,
                log_index: Some(*log_index),
                transaction_index: 0,
                address: &[0; 20],
                topics: [None; 4],
                data: &[*tag],
            },
        )
        .unwrap();
    }
    page.add_events(logs.finish());
    let mut transactions = page.transactions.builder();
    for ((block_number, index), with_from) in &spec.transactions {
        let transaction = Transaction {
            block_number: Some((*block_number).into()),
            transaction_index: Some((*index).into()),
            from: with_from.then(|| Address::decode_hex(SENDER).unwrap()),
            ..Default::default()
        };
        let mask = if *with_from {
            1 << EvmTxField::From as u64
        } else {
            0
        };
        evm::push_transaction(&mut transactions, &transaction, mask).unwrap();
    }
    page.add_transactions(transactions.finish());
    for (block_number, log_index, registration) in &spec.decoded {
        let mut tape = JsTape::new();
        tape.obj(0);
        page.decoded.insert(DecodedEvent {
            block_number: *block_number,
            is_block: false,
            log_index: *log_index,
            order_path: Vec::new(),
            registration: *registration,
            tape,
            transaction_index: None,
            block_from_store: false,
        });
    }
    page.add_registering_blocks(spec.registering.iter().copied());
    Page::from_data(page)
}

/// Every row the buffer holds, by table.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
struct Described {
    blocks: BTreeMap<u64, Option<Vec<u8>>>,
    logs: BTreeMap<(u64, u32), Vec<u8>>,
    decoded: BTreeSet<(u64, u64, u32)>,
    transactions: BTreeMap<(u64, u32), bool>,
}

fn describe(buffer: &ChainBuffer) -> Described {
    let tables = buffer.tables();
    let hash_column = Ecosystem::Evm.hash_column();
    Described {
        blocks: tables
            .blocks
            .rows_in_block_range(0, LAST_BLOCK)
            .map(|row| {
                (
                    row.block_number(),
                    row.bytes_at(hash_column).map(<[u8]>::to_vec),
                )
            })
            .collect(),
        logs: tables
            .events
            .rows_in_block_range(0, LAST_BLOCK)
            .map(|row| {
                (
                    (row.block_number(), row.position()),
                    row.bytes_at(log_column::DATA).unwrap().to_vec(),
                )
            })
            .collect(),
        decoded: tables
            .decoded
            .copy_range(0, LAST_BLOCK)
            .into_iter()
            .map(|event| (event.block_number, event.log_index, event.registration))
            .collect(),
        transactions: tables
            .transactions
            .rows_in_block_range(0, LAST_BLOCK)
            .map(|row| {
                (
                    (row.block_number(), row.position()),
                    row.bytes_at(EvmTxField::From as usize).is_some(),
                )
            })
            .collect(),
    }
}

/// The reference merge: what `merge_page` reports and leaves, from the keys
/// alone.
struct Expected {
    mismatch_block: Option<u64>,
    rows_kept: u32,
    registering_blocks: Vec<i64>,
    after: Described,
}

fn reference_merge(
    before: &Described,
    page: &PageSpec,
    reorg_threshold: u64,
    report_only: bool,
) -> Expected {
    let mismatch_block = page.blocks.iter().find_map(|(number, received)| {
        let received = hash_of((*received)?).to_vec();
        let stored = before.blocks.get(number)?.as_ref()?;
        (*number >= reorg_threshold && *stored != received).then_some(*number)
    });
    if mismatch_block.is_some() && !report_only {
        return Expected {
            mismatch_block,
            rows_kept: 0,
            registering_blocks: Vec::new(),
            after: before.clone(),
        };
    }
    let mut after = before.clone();
    let mut rows_kept = 0;
    for ((block_number, log_index), tag) in &page.logs {
        if let std::collections::btree_map::Entry::Vacant(entry) =
            after.logs.entry((*block_number, *log_index as u32))
        {
            entry.insert(vec![*tag]);
            rows_kept += 1;
        }
    }
    for event in &page.decoded {
        if after.decoded.insert(*event) {
            rows_kept += 1;
        }
    }
    for ((block_number, index), with_from) in &page.transactions {
        let stored = after
            .transactions
            .entry((*block_number, *index as u32))
            .or_insert(false);
        if *with_from && !*stored {
            rows_kept += 1;
        }
        *stored |= *with_from;
    }
    // A stored hash stays unless the page brings one: the same one, or
    // another whose row replaces the stored block.
    for (number, received) in &page.blocks {
        let received = received.map(|id| hash_of(id).to_vec());
        let stored = after.blocks.entry(*number).or_default();
        if received.is_some() {
            *stored = received;
        }
    }
    let mut registering: Vec<u64> = page
        .registering
        .iter()
        .copied()
        .chain(
            page.decoded
                .iter()
                .filter(|(_, _, registration)| *registration == REGISTERING)
                .map(|(block_number, _, _)| *block_number),
        )
        .collect();
    registering.sort_unstable();
    registering.dedup();
    Expected {
        mismatch_block,
        rows_kept,
        registering_blocks: registering
            .into_iter()
            .map(|block| i64::try_from(block).unwrap())
            .collect(),
        after,
    }
}

fn page_spec() -> impl Strategy<Value = PageSpec> {
    (
        proptest::collection::btree_map(0u64..5, proptest::option::of(0u8..2), 0..5),
        proptest::collection::btree_map((0u64..5, 0u64..3), 0u8..4, 0..6),
        proptest::collection::btree_set((0u64..5, 0u64..3, 0u32..2), 0..5),
        proptest::collection::btree_map((0u64..5, 0u64..2), any::<bool>(), 0..5),
        proptest::collection::vec(0u64..5, 0..4),
    )
        .prop_map(
            |(blocks, logs, decoded, transactions, registering)| PageSpec {
                blocks,
                logs,
                decoded,
                transactions,
                registering,
            },
        )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// G1: on a hash mismatch at or above the threshold nothing of the page
    /// merges (every table unchanged, nothing kept, no registering block)
    /// unless the merge only reports.
    /// G2: `rows_kept` is the page's new logs, plus its new decoded events,
    /// plus its transactions the handler matches that no stored copy matched.
    /// G3: `registering_block_numbers` is ascending and unique: the page's
    /// own plus the blocks of its decoded events a `contractRegister` runs on.
    /// G4: the tables hold the union of keys; a stored cell wins over an
    /// incoming one, and a block stored under another hash takes the
    /// incoming row.
    #[test]
    fn g1_to_g4_merge_page_matches_the_reference_model(
        pages in proptest::collection::vec((page_spec(), 0u64..6, any::<bool>()), 1..5),
    ) {
        let buffer = buffer();
        for (spec, reorg_threshold, report_only) in &pages {
            let before = describe(&buffer);
            let expected = reference_merge(&before, spec, *reorg_threshold, *report_only);
            let merged = buffer.merge_page(
                &page_of(spec),
                i64::try_from(*reorg_threshold).unwrap(),
                *report_only,
            );
            prop_assert_eq!(
                (
                    merged.mismatch.map(|mismatch| mismatch.block_number),
                    merged.rows_kept,
                    merged.registering_block_numbers,
                    describe(&buffer),
                ),
                (
                    expected.mismatch_block.map(|block| i64::try_from(block).unwrap()),
                    expected.rows_kept,
                    expected.registering_blocks,
                    expected.after,
                )
            );
        }
    }
}

/// G5: a page merging a block under a hash other than the stored one leaves
/// none of the stored fork's rows of that block beside the new block row.
/// Fails: `merge_page` swaps only the block row (`blocks_with_other_hash`),
/// while logs, transactions and decoded events of the replaced block merge
/// by key, the stored cells winning. Reached in detect-only mode
/// (`should_rollback_on_reorg: false`, which `ChainFetch::merge_page` turns
/// into `report_only`) and, in rollback mode, for a block below the reorg
/// threshold.
fn replaced_block_keeps_only_the_new_forks_rows(reorg_threshold: i64, report_only: bool) {
    let buffer = buffer();
    let old_fork = PageSpec {
        blocks: BTreeMap::from([(10, Some(0xa))]),
        logs: BTreeMap::from([((10, 0), 0xa), ((10, 1), 0xa)]),
        ..PageSpec::default()
    };
    let new_fork = PageSpec {
        blocks: BTreeMap::from([(10, Some(0xb))]),
        logs: BTreeMap::from([((10, 0), 0xb)]),
        ..PageSpec::default()
    };
    buffer.merge_page(&page_of(&old_fork), 0, false);
    buffer.merge_page(&page_of(&new_fork), reorg_threshold, report_only);
    let described = describe(&buffer);
    assert_eq!(
        (described.blocks, described.logs),
        (
            BTreeMap::from([(10, Some(hash_of(0xb).to_vec()))]),
            BTreeMap::from([((10, 0), vec![0xb])]),
        )
    );
}

#[test]
#[ignore = "counterexample: in detect-only mode block 10's new hash sits beside the old fork's logs, its own log 0 dropped for the old one"]
fn g5_counterexample_detect_only_keeps_the_old_forks_logs_of_a_replaced_block() {
    replaced_block_keeps_only_the_new_forks_rows(0, true);
}

#[test]
#[ignore = "counterexample: below the reorg threshold block 10's new hash sits beside the old fork's logs, its own log 0 dropped for the old one"]
fn g5_counterexample_below_the_threshold_keeps_the_old_forks_logs_of_a_replaced_block() {
    replaced_block_keeps_only_the_new_forks_rows(11, false);
}

/// G5 holds in rollback mode at or above the threshold: the page is refused
/// whole, so neither fork's rows mix.
#[test]
fn g5_rollback_mode_above_the_threshold_keeps_the_stored_fork_whole() {
    let buffer = buffer();
    buffer.merge_page(
        &page_of(&PageSpec {
            blocks: BTreeMap::from([(10, Some(0xa))]),
            logs: BTreeMap::from([((10, 0), 0xa), ((10, 1), 0xa)]),
            ..PageSpec::default()
        }),
        0,
        false,
    );
    let before = describe(&buffer);
    let merged = buffer.merge_page(
        &page_of(&PageSpec {
            blocks: BTreeMap::from([(10, Some(0xb))]),
            logs: BTreeMap::from([((10, 0), 0xb)]),
            ..PageSpec::default()
        }),
        10,
        false,
    );
    assert_eq!(
        (
            merged.mismatch.map(|mismatch| mismatch.block_number),
            describe(&buffer)
        ),
        (Some(10), before)
    );
}

/// V1: a var column's cell ends are u32 (`var_end` in `tables/table.rs`), so
/// a chunk whose var column passes 4 GiB loses its cells. Four 1 GiB cells
/// end at 4 GiB, stored as 0; the next cell's `set_bytes` starts at that
/// end, truncating the column's bytes to nothing, and reading the first cell
/// back slices past them. Nothing bounds a chunk's bytes: the fetch budget
/// counts rows (`fetching/fetcher.rs` `target_buffer_size`), and
/// `merge_slice` rebuilds every stored row between an incoming slice's first
/// and last key into one chunk. Needs about 4 GiB of memory.
#[test]
#[ignore = "counterexample: four 1 GiB var cells and a fifth wrap the u32 ends; reading cell 0 panics out of range"]
fn v1_counterexample_a_var_column_past_4_gib_loses_its_cells() {
    const GIB: usize = 1 << 30;
    let table = Table::new(Schema {
        columns: vec![ColumnKind::Var],
        has_tiebreak: false,
        has_fetched: false,
    });
    let big = vec![0u8; GIB];
    let mut builder = table.builder();
    for position in 0..4 {
        builder.push_row(make_key(1, position), 0, 0);
        builder.set_bytes(0, &big);
    }
    builder.push_row(make_key(1, 4), 0, 0);
    builder.set_bytes(0, &[7; 16]);
    let chunk = builder.finish();
    assert_eq!(
        (0..5)
            .map(|row| chunk.bytes_at(0, row).map(<[u8]>::len))
            .collect::<Vec<_>>(),
        [Some(GIB), Some(GIB), Some(GIB), Some(GIB), Some(16)]
    );
}
