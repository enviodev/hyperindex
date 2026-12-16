//! Invariants a chain's `rollback` is relied on for, checked exhaustively
//! over a small domain on a real `Chain` built the way `indexer/runtime.rs`
//! builds one, its source a stub nothing asks.

use std::sync::Arc;

use futures_util::future::BoxFuture;

use super::chain::{Chain, ChainStart, RolledBackTo};
use crate::address_store::{AddressSet, AddressStore, AddressStoreContract};
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, Ecosystem};
use crate::clock::SystemClock;
use crate::fetching::chain::ChainFetch;
use crate::fetching::chain_parts::{ChainFetchParams, make_chain_parts};
use crate::fetching::fetch_state::{EventRegistration, SeedRows};
use crate::fetching::source_manager::{SourceManager, Timing};
use crate::logger::{BoundLogger, Logger};
use crate::sources::data_source::{DataSource, SourceBug};
use crate::sources::heights::feed::{HeightDone, HeightSource, HeightStream};
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};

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

const KNOWN_HEIGHT: i64 = 20;

/// A chain starting at block 0 with one wildcard event, whose processing
/// has taken blocks up to `processing` and committed up to `committed`.
fn chain(committed: i64, processing: i64) -> Chain {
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
            known_height: KNOWN_HEIGHT,
            stored_progress_block_number: committed,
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
        true,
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
    let clock = Arc::new(SystemClock::new());
    let source_manager = SourceManager::new(
        vec![Arc::new(IdleSource)],
        logger.clone(),
        Timing::default(),
        clock,
    )
    .unwrap();
    let fetch = Arc::new(ChainFetch::new(
        config,
        logger,
        fetch_state,
        chain_buffer,
        address_store,
        source_manager,
        facts,
    ));
    let chain = Chain::new(
        fetch,
        ChainStart {
            committed_progress_block_time: None,
            num_events_processed: 0.,
            ready_at: None,
            safe_checkpoint_tracking: None,
            simulate_delivery: None,
        },
    );
    chain
        .fetch
        .set_facts(|facts| facts.processing_block_number = processing);
    chain
}

/// R1: after a rollback to `target`, processing progress is at or past
/// committed progress and neither is past the target, for every pre-state
/// where processing (the last block a batch took) is at or past committed
/// progress (the last block a batch wrote), and every target. A
/// `RecomputedProgress` target is `block_number`; a `ForkBlock` one the fork.
#[test]
fn r1_a_rollback_leaves_committed_at_or_below_processing_at_or_below_the_target() {
    let mut violations = Vec::new();
    for committed in -1..=6 {
        for processing in committed..=6 {
            for target in -1..=7 {
                for recomputed in [true, false] {
                    let chain = chain(committed, processing);
                    chain
                        .rollback(if recomputed {
                            RolledBackTo::RecomputedProgress {
                                block_number: target,
                                events_processed: 0.,
                            }
                        } else {
                            RolledBackTo::ForkBlock(target)
                        })
                        .unwrap();
                    let after = (
                        chain.state().committed_progress_block_number,
                        chain.processing_block_number(),
                    );
                    if !(after.0 <= after.1 && after.1 <= target) {
                        violations.push((committed, processing, target, recomputed, after));
                    }
                }
            }
        }
    }
    assert_eq!(violations, Vec::new());
}

/// H3 reachability: a run enters the reorg threshold, and starts keeping
/// history, once its buffer reaches `known_height - block_lag - tolerance`
/// (`FetchState::is_ready_to_enter_reorg_threshold`, the non-end-block arm),
/// with nothing left to process, so progress equals that block. A restart
/// decides the same thing from stored progress with
/// `is_progress_in_reorg_threshold` (`indexer/runtime.rs:171-179`). Where
/// the second says "outside" for a progress the first admitted, the restarted
/// run writes batches without history after batches with it: the gap
/// `storage/invariant_tests_2.rs` `h3_…` shows a rollback restoring a stale
/// value across. The default tolerance is 100 (`Config.res:541`) and
/// `max_reorg_depth` is configurable per chain, so a depth at or below
/// `block_lag + tolerance` opens the gap.
#[test]
#[ignore = "counterexample: a restart leaves the reorg threshold a run entered when max_reorg_depth <= block_lag + 100"]
fn a_restart_stays_in_the_reorg_threshold_a_run_entered() {
    const TOLERANCE: i64 = 100;
    let known_height = 10_000;
    let leaves: Vec<(i64, i64)> = (1..=300)
        .flat_map(|max_reorg_depth| (0..=50).map(move |block_lag| (max_reorg_depth, block_lag)))
        .filter(|&(max_reorg_depth, block_lag)| {
            let entered_at = known_height - block_lag - TOLERANCE;
            !super::chain::is_progress_in_reorg_threshold(entered_at, known_height, max_reorg_depth)
        })
        .collect();
    assert_eq!(
        leaves.first(),
        None,
        "{} (depth, lag) pairs leave",
        leaves.len()
    );
}
