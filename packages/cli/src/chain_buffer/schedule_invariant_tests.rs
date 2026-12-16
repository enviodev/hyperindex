//! Invariants the block handler schedule and the buffer walk are relied on
//! for, checked against brute-force reference models: exhaustively where the
//! domain is small, otherwise with proptest.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use hypersync_client::simple_types::Transaction;
use proptest::prelude::*;

use super::decoded::DecodedEvent;
use super::matching::transactions::OnTransactionRegistrationInput;
use super::page::{Page, PageData};
use super::schedule::{BlockHandlerInput, Schedule};
use super::tables::evm::push_transaction;
use super::walk::{self, Item};
use super::{ChainBuffer, ChainBufferConfig, Ecosystem, RegistrationsInput};
use crate::address_store::test_support::evm_store;
use crate::js_value::JsTape;

pub(crate) fn input(
    index: i64,
    start: Option<i64>,
    end: Option<i64>,
    interval: i64,
) -> BlockHandlerInput {
    BlockHandlerInput {
        index,
        start_block: start,
        end_block: end,
        interval,
        block_field_mask: Some(1.0),
    }
}

/// The reference: whether a handler runs on `block`, from its input alone.
fn reference_runs_on(input: &BlockHandlerInput, chain_start: i64, block: u64) -> bool {
    let start = input.start_block.unwrap_or(chain_start) as u64;
    block >= start
        && input
            .end_block
            .is_none_or(|end| i128::from(block) <= i128::from(end))
        && (block - start).is_multiple_of(input.interval as u64)
}

const START: [Option<i64>; 4] = [None, Some(0), Some(3), Some(5)];
const END: [Option<i64>; 6] = [None, Some(-1), Some(0), Some(4), Some(7), Some(12)];
const BLOCKS: u64 = 16;

/// Every single handler of the small domain, with the chain starting at 1.
fn every_handler() -> Vec<BlockHandlerInput> {
    let mut all = Vec::new();
    for start in START {
        for end in END {
            for interval in 1..=5 {
                all.push(input(0, start, end, interval));
            }
        }
    }
    all
}

// S1: `first_from`, `handlers_on` and `count_runs` agree with the runs a
// handler's start, end and interval define.
#[test]
fn schedule_queries_match_the_reference_exhaustively() {
    let chain_start = 1;
    for handler in every_handler() {
        let schedule = Schedule::new(std::slice::from_ref(&handler), chain_start).unwrap();
        let runs = |b: u64| reference_runs_on(&handler, chain_start, b);
        for from in 0..BLOCKS {
            // A handler with no end runs again within `start + interval`.
            let expected_first = (from..from + 32).find(|b| runs(*b));
            assert_eq!(
                schedule.first_from(from),
                expected_first,
                "{handler:?} from {from}"
            );
            assert_eq!(schedule.handlers_on(from).count(), usize::from(runs(from)));
            for to in 0..BLOCKS {
                let expected = (from..=to).filter(|b| runs(*b)).count() as u64;
                assert_eq!(
                    schedule.count_runs(from, to, |_| true),
                    expected,
                    "{handler:?} [{from}, {to}]"
                );
            }
        }
    }
}

// S2: `select` keeps exactly the handlers running on a block of the range,
// and a selection's `first_from`, `blocks_run_on` and `range_end` match.
#[test]
fn selection_matches_the_reference_exhaustively() {
    let chain_start = 1;
    let all = every_handler();
    // Pairs of handlers, indexes 0 and 1.
    for (a, first) in all.iter().enumerate().step_by(3) {
        for second in all.iter().skip(a % 7).step_by(11) {
            let mut second = second.clone();
            second.index = 1;
            let inputs = [first.clone(), second];
            let schedule = Schedule::new(&inputs, chain_start).unwrap();
            for from in 0..BLOCKS {
                for to in from..BLOCKS {
                    let selection = schedule.select(&[0, 1], from, Some(to)).unwrap();
                    let runs_any =
                        |b: u64| inputs.iter().any(|i| reference_runs_on(i, chain_start, b));
                    let expected_runs: Vec<u64> = (from..=to).filter(|b| runs_any(*b)).collect();
                    let any_selected = inputs
                        .iter()
                        .any(|i| (from..=to).any(|b| reference_runs_on(i, chain_start, b)));
                    assert_eq!(selection.is_empty(), !any_selected);
                    assert_eq!(selection.blocks_run_on(from..to + 1), expected_runs);
                    for max_blocks in 1..4 {
                        let end = selection.range_end(from, to, max_blocks);
                        let expected_end = expected_runs.get(max_blocks - 1).copied().unwrap_or(to);
                        assert_eq!(end, expected_end, "{inputs:?} [{from},{to}] {max_blocks}");
                    }
                }
            }
        }
    }
}

const INTERVALS: [i64; 8] = [1, 2, 3, 7, 400, 999, 1500, 5000];

fn handlers_strategy() -> impl Strategy<Value = Vec<BlockHandlerInput>> {
    prop::collection::vec(
        (
            prop::sample::select(INTERVALS.to_vec()),
            0i64..3000,
            prop::option::of(0i64..15_000),
        ),
        1..4,
    )
    .prop_map(|handlers| {
        handlers
            .into_iter()
            .enumerate()
            .map(|(index, (interval, start, end))| input(index as i64, Some(start), end, interval))
            .collect()
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(300))]

    // S3: a blocks-only query plan answers for no block a handler runs on
    // that the buffer lacks and the request does not read: every such block
    // in `[from, fetched_until)` is held or read, for any page end.
    #[test]
    fn a_planned_query_claims_only_blocks_it_read_or_the_buffer_holds(
        handlers in handlers_strategy(),
        from in 0i64..8000,
        length in 0i64..12_000,
        held_seed in any::<u64>(),
        cut in 0u64..10_000,
    ) {
        let to = from + length;
        let indexes: Vec<i64> = handlers.iter().map(|h| h.index).collect();
        let schedule = Schedule::new(&handlers, 0).unwrap();
        // Hold a pseudo-random half of the blocks.
        let held = |block: u64| (block.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ held_seed).is_multiple_of(2);
        let runs_any = |b: u64| handlers.iter().any(|h| reference_runs_on(h, 0, b));
        let lacking = |b: u64| runs_any(b) && !held(b);
        let query = schedule
            .plan(&indexes, from, Some(to), true, None, |b, _| held(b))
            .unwrap();
        let (from, to) = (from as u64, to as u64);
        if let Some(until) = query.unread_until() {
            prop_assert_eq!(until, to + 1);
            prop_assert!((from..until).all(|b| !lacking(b)));
        } else {
            let read_from = query.from_block;
            let read_to = query.to_block.unwrap();
            prop_assert!(from <= read_from && read_from <= read_to && read_to <= to);
            // A page read up to some block of the request, or all of it.
            let next_block = (read_from + cut).min(read_to + 1);
            let fetched_until = query.fetched_until(next_block);
            prop_assert!(fetched_until <= to + 1);
            for b in from..fetched_until {
                prop_assert!(
                    !lacking(b) || (read_from..next_block).contains(&b),
                    "block {} claimed unread", b
                );
            }
        }
    }
}

// S4 counterexample: the doc of `PAGE_RUNS` says a read of every block covers
// at most 5,000 handler runs. Three handlers every 3 blocks run once a block
// together, so the page is 5,000 blocks long, and each runs on blocks 0, 3,
// .., 4998: 1,667 runs each, 5,001 in all.
#[test]
#[ignore = "counterexample: a page of three every-3-blocks handlers covers 5001 runs, over PAGE_RUNS"]
fn a_read_of_every_block_covers_at_most_a_page_of_handler_runs() {
    let handlers = [
        input(0, Some(0), None, 3),
        input(1, Some(0), None, 3),
        input(2, Some(0), None, 3),
    ];
    let schedule = Schedule::new(&handlers, 0).unwrap();
    let query = schedule
        .plan(&[0, 1, 2], 0, Some(100_000), true, None, |_, _| false)
        .unwrap();
    let to = query.to_block.unwrap();
    assert!(
        schedule.count_runs(query.from_block, to, |_| true) <= 5000,
        "{} runs in [{}, {to}]",
        schedule.count_runs(query.from_block, to, |_| true),
        query.from_block
    );
}

// The same bound over every set of up to three handlers starting at block 0
// with intervals 1 to 12: the overshoot is at most one run per handler, but
// common. Kept ignored with S4.
#[test]
#[ignore = "counterexample search for S4: lists every overshooting interval set"]
fn every_planned_page_holds_at_most_page_runs() {
    let mut overshooting = Vec::new();
    for a in 1..=12 {
        for b in a..=13 {
            for c in b..=14 {
                // 13 and 14 stand for no second or third handler.
                let intervals: Vec<i64> = [a, b, c].into_iter().filter(|i| *i <= 12).collect();
                let handlers: Vec<_> = intervals
                    .iter()
                    .enumerate()
                    .map(|(index, interval)| input(index as i64, Some(0), None, *interval))
                    .collect();
                let indexes: Vec<i64> = (0..handlers.len() as i64).collect();
                let schedule = Schedule::new(&handlers, 0).unwrap();
                let query = schedule
                    .plan(&indexes, 0, Some(10_000_000), true, Some(0), |_, _| false)
                    .unwrap();
                let runs = schedule.count_runs(query.from_block, query.to_block.unwrap(), |_| true);
                if runs > 5000
                    && !overshooting
                        .iter()
                        .any(|(i, _): &(Vec<i64>, u64)| *i == intervals)
                {
                    overshooting.push((intervals, runs));
                }
            }
        }
    }
    assert_eq!(overshooting, vec![]);
}

// --- The walk ---------------------------------------------------------------

/// A buffer over EVM with block handlers, one transaction handler matching
/// every transaction, decoded events and transactions as given.
pub(crate) fn walk_buffer(
    handlers: &[BlockHandlerInput],
    transactions: &[(u64, u32)],
    events: &[(u64, u64, Option<u32>, u32)],
) -> ChainBuffer {
    let mut handlers = handlers.to_vec();
    for handler in &mut handlers {
        handler.block_field_mask = None;
        // Indexes past the event registrations.
        handler.index += 10;
    }
    let buffer = ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm {
                registrations: vec![],
            },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers: handlers,
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![OnTransactionRegistrationInput {
                index: 0,
                from: None,
                to: None,
                status: None,
                transaction_field_mask: 0.0,
                block_field_mask: 0.0,
            }],
            dispatch: Default::default(),
        },
        &evm_store(&[]),
    )
    .unwrap();
    let mut page = PageData::new(Ecosystem::Evm);
    let mut builder = page.transactions.builder();
    for (block, index) in transactions {
        let row = Transaction {
            block_number: Some((*block).into()),
            transaction_index: Some(u64::from(*index).into()),
            ..Default::default()
        };
        push_transaction(&mut builder, &row, 0).unwrap();
    }
    page.add_transactions(builder.finish());
    for (block, log_index, transaction_index, registration) in events {
        let mut tape = JsTape::new();
        tape.obj(0);
        page.decoded.insert(DecodedEvent {
            block_number: *block,
            is_block: false,
            log_index: *log_index,
            order_path: Vec::new(),
            registration: *registration,
            tape,
            transaction_index: *transaction_index,
            block_from_store: false,
        });
    }
    buffer.merge_page(&Page::from_data(page), 0, false);
    buffer
}

/// An item as the invariants read it: block, kind (0 transaction, 1 event,
/// 2 block), its index within the block, registration.
type Key = (u64, u8, u64, u32);

fn key_of(item: &Item) -> Key {
    match item {
        Item::Transaction {
            block_number,
            transaction_index,
            registration,
        } => (
            *block_number,
            0,
            u64::from(*transaction_index),
            *registration,
        ),
        Item::Decoded {
            block_number,
            log_index,
            registration,
            ..
        } => (*block_number, 1, *log_index, *registration),
        Item::Block {
            block_number,
            registration,
            ..
        } => (*block_number, 2, 0, *registration),
        Item::EvmLog { .. } | Item::Fuel { .. } | Item::Svm { .. } => {
            unreachable!("the walk buffer holds no raw rows")
        }
    }
}

fn walk(buffer: &ChainBuffer, from: u64, max: u64, target: usize) -> (Vec<Key>, Option<u64>) {
    let snapshots = buffer.snapshots(from, max);
    let built = walk::build(
        &buffer.shared,
        &snapshots,
        walk::Range::Handlers {
            from_block: from,
            max_block: max,
        },
        target,
    )
    .unwrap();
    (built.items.iter().map(key_of).collect(), built.last_block)
}

#[derive(Debug, Clone)]
struct WalkCase {
    handlers: Vec<BlockHandlerInput>,
    transactions: Vec<(u64, u32)>,
    /// Block, log index, transaction index, registration; transaction
    /// indexes ascend with log indexes within a block, as on a chain.
    events: Vec<(u64, u64, Option<u32>, u32)>,
    from: u64,
    max: u64,
    target: usize,
}

fn walk_case() -> impl Strategy<Value = WalkCase> {
    let handlers = prop::collection::vec((1i64..6, 0i64..20, prop::option::of(0i64..40)), 0..3)
        .prop_map(|hs| {
            hs.into_iter()
                .enumerate()
                .map(|(i, (interval, start, end))| input(i as i64, Some(start), end, interval))
                .collect::<Vec<_>>()
        });
    let transactions = prop::collection::btree_set((0u64..40, 0u32..4), 0..20);
    let events = prop::collection::btree_set((0u64..40, 0u64..6, 0u32..2), 0..25);
    (
        handlers,
        transactions,
        events,
        0u64..20,
        0u64..45,
        1usize..8,
    )
        .prop_map(
            |(handlers, transactions, events, from, length, target)| WalkCase {
                handlers,
                transactions: transactions.into_iter().collect(),
                events: events
                    .into_iter()
                    // A log's transaction index never decreases with its log index:
                    // the log index over 2. Every third log names no transaction.
                    .map(|(block, log, registration)| {
                        (
                            block,
                            log,
                            (log % 3 != 0).then_some((log / 2) as u32),
                            registration,
                        )
                    })
                    .collect(),
                from,
                max: from + length,
                target,
            },
        )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(400))]

    // W1: a whole walk delivers, per block in ascending order, each matched
    // transaction once, each decoded event once in log order, then each block
    // handler running on the block in registration order; a transaction's
    // items come before the first event naming it or a later transaction,
    // after any event naming an earlier one.
    #[test]
    fn a_walk_delivers_every_item_once_in_order(case in walk_case()) {
        let buffer = walk_buffer(&case.handlers, &case.transactions, &case.events);
        let (items, last) = walk(&buffer, case.from, case.max, usize::MAX);
        prop_assert_eq!(last, Some(case.max));
        let schedule = Schedule::new(&case.handlers, 0).unwrap();
        // The reference: per block, events and transactions merged by the
        // rule, then block handlers.
        let mut expected: Vec<Key> = Vec::new();
        for block in case.from..=case.max {
            let mut txs: Vec<u32> = case
                .transactions
                .iter()
                .filter(|(b, _)| *b == block)
                .map(|(_, i)| *i)
                .collect();
            txs.sort_unstable();
            let mut txs = txs.into_iter().peekable();
            let mut events: Vec<_> = case.events.iter().filter(|e| e.0 == block).collect();
            events.sort_by_key(|e| (e.1, e.3));
            for (_, log, tx, registration) in events {
                if let Some(tx) = tx {
                    while let Some(i) = txs.next_if(|i| i <= tx) {
                        expected.push((block, 0, u64::from(i), 0));
                    }
                }
                expected.push((block, 1, *log, *registration));
            }
            for i in txs {
                expected.push((block, 0, u64::from(i), 0));
            }
            for handler in schedule.handlers_on(block) {
                expected.push((block, 2, 0, handler.index + 10));
            }
        }
        prop_assert_eq!(items, expected);
    }

    // W2: walks with a target, each from the block after the last one ended,
    // deliver exactly the whole walk's items: none twice, none skipped. Each
    // ends at or past `from`, at most at `max`, covers its items whole, and
    // stops at the first block boundary at or past the target.
    #[test]
    fn consecutive_walks_partition_the_whole_walk(case in walk_case()) {
        let buffer = walk_buffer(&case.handlers, &case.transactions, &case.events);
        let (whole, _) = walk(&buffer, case.from, case.max, usize::MAX);
        let mut joined = Vec::new();
        let mut from = case.from;
        let mut walks = 0;
        while from <= case.max {
            walks += 1;
            prop_assert!(walks <= 1000, "the walks make no progress");
            let (items, last) = walk(&buffer, from, case.max, case.target);
            let last = last.unwrap();
            prop_assert!(from <= last && last <= case.max);
            prop_assert!(items.iter().all(|item| from <= item.0 && item.0 <= last));
            if items.len() < case.target {
                prop_assert_eq!(last, case.max);
            } else {
                // Only the last block pushes the walk past its target.
                let last_item_block = items.last().unwrap().0;
                let before_last = items.iter().filter(|item| item.0 < last_item_block).count();
                prop_assert!(before_last < case.target);
            }
            joined.extend(items);
            from = last + 1;
        }
        prop_assert_eq!(joined, whole);
    }

    // W3: `count_items_in_block_range` bounds a walk's items, so a range it
    // counts empty builds nothing, as `batch::make` assumes.
    #[test]
    fn the_item_count_bounds_a_walk(case in walk_case()) {
        let buffer = walk_buffer(&case.handlers, &case.transactions, &case.events);
        let (items, _) = walk(&buffer, case.from, case.max, usize::MAX);
        let counted = buffer.count_items_in_block_range(case.from as i64, case.max as i64);
        prop_assert!(items.len() as u64 <= u64::from(counted));
        prop_assert_eq!(counted == 0, items.is_empty());
    }
}
