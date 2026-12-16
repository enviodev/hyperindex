//! Executable checks for the indexer loop invariants X6 to X8 that
//! `crate::final_c_invariant_tests` argued: `Indexer` itself needs a napi
//! `Env`, so each is checked on the pure pieces it rests on, called the way
//! `indexer.rs` calls them.
//!
//! - X6 (`indexer.rs` prebuild_next_batch): `inputs` maps `self.chains` in
//!   order, so `self.chains[first]` and `inputs[first]` name one chain when
//!   `batch::sort_for_batch` returns a permutation of `0..inputs.len()`.
//! - X7 (`indexer.rs` last_known_valid_block, drain_registered_addresses):
//!   `stored_height` passes exactly the heights at or below
//!   `MAX_STORED_BLOCK`, every block at or below it converts to `u32` and
//!   `i32` losslessly, and the buffer reads back scanned blocks near that
//!   bound unchanged. That a page holds no block past its response's known
//!   height is the sources' contract (`sources/source.rs` builds
//!   `latest_fetched_block_number` from the requested range), not checked
//!   here.
//! - X8 (`indexer.rs` run_contract_register): with a sorted, unique backlog,
//!   the backlog blocks at or below the built `last_block` are exactly the
//!   blocks the build walked, a prefix of the backlog, and the built items
//!   are exactly the contractRegister items of those blocks.
#![expect(
    clippy::cast_possible_truncation,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::sync::Arc;

use futures_util::future::BoxFuture;
use proptest::prelude::*;

use super::batch::{ChainOrderInput, sort_for_batch};
use crate::address_store::test_support::evm_store;
use crate::address_store::{AddressSet, AddressStore, AddressStoreContract};
use crate::chain_buffer::decoded::DecodedEvent;
use crate::chain_buffer::page::{ObservedBlock, Page, PageData};
use crate::chain_buffer::schedule_invariant_tests::walk_buffer;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, Ecosystem, RegistrationsInput};
use crate::clock::SystemClock;
use crate::fetching::chain::ChainFetch;
use crate::fetching::chain_parts::{ChainFetchParams, make_chain_parts};
use crate::fetching::fetch_state::{EventRegistration, SeedRows};
use crate::fetching::source_manager::{SourceManager, Timing};
use crate::js_value::JsTape;
use crate::logger::{BoundLogger, Logger};
use crate::sources::data_source::{DataSource, SourceBug};
use crate::sources::heights::feed::{HeightDone, HeightSource, HeightStream};
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};
use crate::storage::types::MAX_STORED_BLOCK;

// --- X6 ---------------------------------------------------------------------

/// One transaction at block 1, matched by a transaction handler: from
/// progress 0 with a target of one item, a chain has a full batch exactly
/// when its ready range reaches block 1.
fn one_row_buffer() -> ChainBuffer {
    walk_buffer(&[], &[(1, 0)], &[])
}

/// The reference: a stable sort of the indexes, full batches first, then
/// lower progress.
fn reference_order(chains: &[(bool, f64)]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..chains.len()).collect();
    order.sort_by(|&a, &b| {
        let ((a_full, a_progress), (b_full, b_progress)) = (chains[a], chains[b]);
        b_full
            .cmp(&a_full)
            .then(a_progress.partial_cmp(&b_progress).unwrap())
    });
    order
}

fn order_of(buffer: &ChainBuffer, chains: &[(bool, f64)]) -> Vec<usize> {
    let inputs: Vec<ChainOrderInput> = chains
        .iter()
        .map(|&(full, progress_percentage)| ChainOrderInput {
            buffer,
            buffer_block_number: i64::from(full),
            progress_percentage,
            progress_block_number: 0,
        })
        .collect();
    sort_for_batch(&inputs, 1)
}

/// X6: `sort_for_batch` returns the indexes of its input, each once, in the
/// stable order of full batch first then lower progress. Exhaustive over up
/// to four chains, each full or not, at progress 0, 0.5 or 1.
#[test]
fn x6_sort_for_batch_is_the_stable_order_of_its_input_indexes() {
    let buffer = one_row_buffer();
    let kinds: Vec<(bool, f64)> = [false, true]
        .into_iter()
        .flat_map(|full| [0., 0.5, 1.].map(|progress| (full, progress)))
        .collect();
    let mut mismatches = Vec::new();
    let mut cases = 0;
    for length in 0..=4u32 {
        for code in 0..kinds.len().pow(length) {
            let chains: Vec<(bool, f64)> = (0..length)
                .map(|position| kinds[code / kinds.len().pow(position) % kinds.len()])
                .collect();
            let actual = order_of(&buffer, &chains);
            if actual != reference_order(&chains) {
                mismatches.push((chains, actual));
            }
            cases += 1;
        }
    }
    assert_eq!((mismatches, cases), (Vec::new(), 1 + 6 + 36 + 216 + 1296));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// X6, any progress a chain reports (`fetch_state.rs`
    /// get_progress_percentage, a ratio of finite integers, so never NaN)
    /// and up to sixteen chains: the order is a permutation of the indexes.
    #[test]
    fn x6_sort_for_batch_permutes_the_indexes_for_any_finite_progress(
        chains in prop::collection::vec((any::<bool>(), -1e6f64..1e6), 0..16),
    ) {
        let buffer = one_row_buffer();
        let mut order = order_of(&buffer, &chains);
        order.sort_unstable();
        prop_assert_eq!(order, (0..chains.len()).collect::<Vec<_>>());
    }
}

// --- X7 ---------------------------------------------------------------------

/// A sync source no test calls: building a chain needs one.
struct IdleSource;

impl HeightSource for IdleSource {
    fn name(&self) -> &str {
        "idle"
    }
    fn polling_interval_millis(&self) -> u32 {
        1_000
    }
    fn request_height(&self, _clock: &Arc<dyn crate::clock::Clock>, _done: HeightDone) {
        unreachable!("no test polls the idle source")
    }
    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        None
    }
}

impl DataSource for IdleSource {
    fn name(&self) -> &str {
        "idle"
    }
    fn source_for(&self) -> SourceFor {
        SourceFor::Sync
    }
    fn powered_by_hyper_sync(&self) -> bool {
        false
    }
    fn can_read_block_hashes(&self) -> bool {
        false
    }
    fn on_reorg(&self) {}
    fn get_items(
        &self,
        _query: ItemsQuery,
        _address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        unreachable!("no test fetches from the idle source")
    }
    fn get_block_hashes(
        &self,
        _block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        unreachable!("no test fetches from the idle source")
    }
    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(IdleSource)
    }
}

/// A chain built the way `indexer/runtime.rs` builds one, from block 0 with
/// one wildcard event.
fn chain_fetch() -> ChainFetch {
    let address_store = AddressStore::with_ecosystem(
        Ecosystem::Evm,
        vec![AddressStoreContract {
            name: "A".to_string(),
            start_block: None,
            depends_on_addresses: false,
        }],
    )
    .unwrap();
    let logger: BoundLogger = Logger::make_in_memory().bind(Vec::new());
    let (config, facts, fetch_state) = make_chain_parts(
        ChainFetchParams {
            chain_id: 1,
            start_block: 0,
            end_block: None,
            on_event_registrations: vec![EventRegistration {
                index: 0,
                contract_name: "A".to_string(),
                depends_on_addresses: false,
                start_block: None,
            }],
            max_addr_in_partition: 5_000,
            known_height: 20,
            stored_progress_block_number: -1,
            on_block_registrations: Vec::new(),
            on_transaction_registrations: Vec::new(),
            block_lag: 0,
            block_throttle: 0,
            first_event_block: None,
            client_filter_address_threshold: 5_000,
            should_rollback_on_reorg: true,
            max_reorg_depth: 5,
            has_contract_register: false,
            contract_start_blocks: Vec::new(),
            reorg_threshold_ready_tolerance: 0,
        },
        false,
        0.,
        &address_store,
        SeedRows {
            addresses: &[],
            lengths: &[],
            contract_ids: &[],
            registration_blocks: &[],
        },
        &mut |_| {},
    )
    .unwrap();
    let chain_buffer = ChainBuffer::make(
        ChainBufferConfig::without_handlers(Ecosystem::Evm, false),
        &address_store,
    )
    .unwrap();
    let source_manager = SourceManager::new(
        vec![Arc::new(IdleSource)],
        logger.clone(),
        Timing::default(),
        Arc::new(SystemClock::new()),
    )
    .unwrap();
    ChainFetch::new(
        config,
        logger,
        fetch_state,
        chain_buffer,
        address_store,
        source_manager,
        facts,
    )
}

/// The two conversions the indexer makes of a block it stored: the hash
/// request's `u32` (saturating) and the registration column's `i32`.
fn conversions(block: i64) -> (u32, Option<i32>) {
    (
        u32::try_from(block).unwrap_or(u32::MAX),
        i32::try_from(block).ok(),
    )
}

/// X7: `stored_height` passes a height unchanged exactly when it is at or
/// below `MAX_STORED_BLOCK`, and every block from 0 to a passed height
/// converts losslessly both ways. Both conversions are monotone, so their
/// ends decide the whole range; checked exhaustively on a window around the
/// bound and at both ends of `i64`.
#[test]
fn x7_stored_height_passes_exactly_the_heights_every_block_below_converts_losslessly() {
    let chain = chain_fetch();
    let window = (MAX_STORED_BLOCK - 1_000)..=(MAX_STORED_BLOCK + 1_000);
    let ends = [i64::MIN, -1, 0, 1, i64::from(u32::MAX), i64::MAX];
    let mut mismatches = Vec::new();
    for height in window.chain(ends) {
        let passed = chain.stored_height(height);
        let expected_pass = height <= MAX_STORED_BLOCK;
        if passed.as_ref().ok() != expected_pass.then_some(&height) {
            mismatches.push(("stored_height", height));
        }
        if (0..=MAX_STORED_BLOCK).contains(&height) {
            let (as_u32, as_i32) = conversions(height);
            if i64::from(as_u32) != height || as_i32.map(i64::from) != Some(height) {
                mismatches.push(("conversion", height));
            }
        }
    }
    assert_eq!(mismatches, Vec::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// X7 against the model "pass iff at or below the bound", over all of
    /// `i64`.
    #[test]
    fn x7_stored_height_matches_the_bound_for_any_height(height: i64) {
        let passed = chain_fetch().stored_height(height).ok();
        prop_assert_eq!(passed, (height <= MAX_STORED_BLOCK).then_some(height));
    }

    /// X7: blocks near the bound that a page merged into the buffer read
    /// back (`ChainBuffer::get_block_hashes`, what
    /// `threshold_block_numbers_below` scans) as the same numbers, so the
    /// hash request asks for exactly the scanned blocks.
    #[test]
    fn x7_scanned_blocks_near_the_bound_read_back_and_convert_unchanged(
        offsets in prop::collection::btree_set(0i64..64, 1..12),
    ) {
        let blocks: Vec<i64> = offsets.iter().map(|offset| MAX_STORED_BLOCK - offset).collect();
        let buffer = ChainBuffer::make(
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
            &crate::address_store::test_support::svm_store(&[]),
        )
        .unwrap();
        let observed: Vec<ObservedBlock> = blocks
            .iter()
            .map(|&block_number| ObservedBlock {
                block_number,
                block_hash: Some(format!("h{block_number}")),
                block_timestamp: None,
            })
            .collect();
        buffer.merge_page(
            &Page::from_data(PageData::of_observed_blocks(Ecosystem::Svm, &observed).unwrap()),
            0,
            false,
        );
        let scanned = buffer
            .get_block_hashes(0, MAX_STORED_BLOCK + 1)
            .block_numbers;
        let requested: Vec<i64> = scanned
            .iter()
            .map(|block| i64::from(conversions(*block).0))
            .collect();
        let mut expected = blocks;
        expected.sort_unstable();
        prop_assert_eq!((scanned, requested), (expected.clone(), expected));
    }
}

// --- X8 ---------------------------------------------------------------------

/// Registration 0 has a contractRegister, registration 1 doesn't.
fn contract_register_buffer(events: &[(u64, u32)]) -> ChainBuffer {
    let buffer = ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm {
                registrations: vec![],
            },
            should_checksum: false,
            contract_register_indexes: vec![0],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Default::default(),
        },
        &evm_store(&[]),
    )
    .unwrap();
    let mut page = PageData::new(Ecosystem::Evm);
    for (log_index, &(block, registration)) in events.iter().enumerate() {
        let mut tape = JsTape::new();
        tape.obj(0);
        page.decoded.insert(DecodedEvent {
            block_number: block,
            is_block: false,
            log_index: log_index as u64,
            order_path: Vec::new(),
            registration,
            tape,
            transaction_index: None,
            block_from_store: false,
        });
    }
    buffer.merge_page(&Page::from_data(page), 0, false);
    buffer
}

/// What a run reads of one build: the built `last_block`, the block of each
/// built item, and the backlog blocks `run_contract_register` counts as
/// covered (those at or below `last_block`).
type RunOutcome = (Option<i64>, Vec<u64>, Vec<i64>);

fn run_outcome(
    runtime: &tokio::runtime::Runtime,
    buffer: &ChainBuffer,
    backlog: &[i64],
    target_items: u32,
) -> RunOutcome {
    let built = runtime
        .block_on(buffer.build_contract_registers(backlog, target_items))
        .unwrap();
    let last_block = built.last_block();
    let items = built.meta.iter().map(|meta| meta.block_number).collect();
    // As `run_contract_register` filters.
    let covered = match last_block {
        Some(last_block) => backlog
            .iter()
            .copied()
            .filter(|block| *block <= last_block)
            .collect(),
        None => Vec::new(),
    };
    (last_block, items, covered)
}

/// The reference: walk the backlog in order, a block at a time, stopping
/// after the first block that brings the items to the target.
fn reference_outcome(events: &[(u64, u32)], backlog: &[i64], target_items: u32) -> RunOutcome {
    let mut walked = Vec::new();
    let mut items = Vec::new();
    for &block in backlog {
        walked.push(block);
        items.extend(
            events
                .iter()
                .filter(|(event_block, registration)| {
                    i64::try_from(*event_block) == Ok(block) && *registration == 0
                })
                .map(|(event_block, _)| *event_block),
        );
        if items.len() >= target_items as usize {
            break;
        }
    }
    (walked.last().copied(), items, walked)
}

fn current_thread_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
}

/// X8: for a sorted, unique backlog, the blocks a run counts as covered are
/// exactly the blocks it walked, a prefix of the backlog, and its items are
/// the contractRegister events of those blocks. Exhaustive over three
/// blocks, each holding 0 to 2 contractRegister events and 0 or 1 other
/// event, every backlog over them, and targets 1 to 3.
#[test]
fn x8_a_run_covers_exactly_the_backlog_prefix_it_walked() {
    let runtime = current_thread_runtime();
    let mut mismatches = Vec::new();
    let mut cases = 0;
    for layout in 0..6usize.pow(3) {
        let mut events = Vec::new();
        for block in 0..3u64 {
            let kind = layout / 6usize.pow(block as u32) % 6;
            events.extend((0..kind % 3).map(|_| (block, 0)));
            events.extend((0..kind / 3).map(|_| (block, 1)));
        }
        let buffer = contract_register_buffer(&events);
        for subset in 0..(1u32 << 3) {
            let backlog: Vec<i64> = (0..3).filter(|block| subset & (1 << block) != 0).collect();
            for target_items in 1..=3 {
                let actual = run_outcome(&runtime, &buffer, &backlog, target_items);
                let expected = reference_outcome(&events, &backlog, target_items);
                if actual != expected {
                    mismatches.push((events.clone(), backlog.clone(), target_items, actual));
                }
                cases += 1;
            }
        }
    }
    assert_eq!((mismatches, cases), (Vec::new(), 216 * 8 * 3));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    /// X8 on larger buffers and backlogs, which may name blocks holding no
    /// event at all.
    #[test]
    fn x8_a_run_covers_exactly_the_backlog_prefix_it_walked_on_larger_inputs(
        events in prop::collection::vec((0u64..30, 0u32..2), 0..40),
        backlog in prop::collection::btree_set(0i64..30, 0..15),
        target_items in 1u32..10,
    ) {
        let runtime = current_thread_runtime();
        let buffer = contract_register_buffer(&events);
        let backlog: Vec<i64> = backlog.into_iter().collect();
        prop_assert_eq!(
            run_outcome(&runtime, &buffer, &backlog, target_items),
            reference_outcome(&events, &backlog, target_items)
        );
    }
}
