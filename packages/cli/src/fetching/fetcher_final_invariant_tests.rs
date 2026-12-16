//! Invariants a fetch tick across chains (`check_and_fetch`) and the run's
//! stop and staleness rules are relied on for, checked on real chains built
//! the way `indexer/runtime.rs` builds them, their sources stubs nothing asks.
//! Indexed from `crate::final_c_invariant_tests`.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use futures_util::future::BoxFuture;
use parking_lot::Mutex;
use proptest::prelude::*;

use super::{Action, FetchEvent, Fetcher};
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

struct IdleSource;

impl HeightSource for IdleSource {
    fn name(&self) -> &str {
        "idle"
    }
    fn polling_interval_millis(&self) -> u32 {
        1_000
    }
    fn request_height(&self, _clock: &Arc<dyn crate::clock::Clock>, _done: HeightDone) {
        unreachable!("a tick plans; it asks no source")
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
        unreachable!("a tick plans; it fetches nothing")
    }
    fn get_block_hashes(
        &self,
        _block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        unreachable!("a tick plans; it fetches nothing")
    }
    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(IdleSource)
    }
}

/// A chain from block 0 with one wildcard event, nothing processed.
fn chain(chain_id: i64, known_height: i64) -> Arc<ChainFetch> {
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
            chain_id,
            start_block: 0,
            end_block: None,
            on_event_registrations: vec![EventRegistration {
                index: 0,
                contract_name: "A".to_string(),
                depends_on_addresses: false,
                start_block: None,
            }],
            max_addr_in_partition: 5_000,
            known_height,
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
    Arc::new(ChainFetch::new(
        config,
        logger,
        fetch_state,
        chain_buffer,
        address_store,
        source_manager,
        facts,
    ))
}

struct Harness {
    fetcher: Arc<Fetcher>,
    spawned: Arc<AtomicUsize>,
    events: Arc<Mutex<Vec<FetchEvent>>>,
}

fn harness(chains: &[(i64, i64)], target_buffer_size: f64) -> Harness {
    let spawned = Arc::new(AtomicUsize::new(0));
    let events = Arc::new(Mutex::new(Vec::new()));
    let (counting, recording) = (spawned.clone(), events.clone());
    let fetcher = Fetcher::new(
        chains
            .iter()
            .map(|&(chain_id, known_height)| chain(chain_id, known_height))
            .collect(),
        target_buffer_size,
        false,
        false,
        // The task is dropped unpolled: these checks are about planning.
        Box::new(move |_task| {
            counting.fetch_add(1, Ordering::SeqCst);
        }),
        Box::new(move |event| recording.lock().push(event)),
    );
    Harness {
        fetcher,
        spawned,
        events,
    }
}

#[derive(Debug, PartialEq)]
enum Planned {
    Wait,
    Ready(Vec<i64>),
}

fn tick(fetcher: &Fetcher) -> Vec<(u64, Planned)> {
    fetcher
        .check_and_fetch()
        .into_iter()
        .map(|(chain, action)| {
            let planned = match action {
                Action::WaitingForNewBlock => Planned::Wait,
                Action::Ready(queries) => {
                    Planned::Ready(queries.iter().map(|query| query.items_est).collect())
                }
            };
            (chain.config.chain_id, planned)
        })
        .collect()
}

fn in_flight(fetcher: &Fetcher) -> f64 {
    fetcher
        .chains
        .iter()
        .map(|chain| chain.fetch_state().in_flight_items_est())
        .sum()
}

fn chains_strategy() -> impl Strategy<Value = Vec<(i64, i64)>> {
    prop::collection::btree_map(1i64..50, prop_oneof![Just(0i64), 1i64..200_000], 1..5)
        .prop_map(|chains| chains.into_iter().collect::<Vec<_>>())
        .prop_shuffle()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// F1: a tick's actions come out once per chain, by chain id ascending
    /// (`fetcher.rs` "Indexed like `self.chains`"), a chain with no height yet
    /// always waits for one, and the queries two back-to-back ticks start
    /// never hold more of the shared pool than `target_buffer_size`
    /// (`fetcher.rs` check_and_fetch: "one shared pool of about
    /// target_buffer_size").
    #[test]
    fn f1_a_tick_plans_each_chain_once_in_id_order_within_the_shared_pool(
        chains in chains_strategy(),
        target in prop_oneof![Just(0u32), 1u32..20_000],
    ) {
        let target = f64::from(target);
        let harness = harness(&chains, target);
        let first = tick(&harness.fetcher);
        let second = tick(&harness.fetcher);
        let mut problems = Vec::new();
        for planned in [&first, &second] {
            let ids: Vec<u64> = planned.iter().map(|(id, _)| *id).collect();
            if !ids.windows(2).all(|pair| pair[0] < pair[1]) {
                problems.push(format!("ids out of order: {ids:?}"));
            }
            for (id, action) in planned.iter() {
                let known = chains.iter().find(|(chain_id, _)| u64::try_from(*chain_id).unwrap() == *id).unwrap().1;
                if known == 0 && *action != Planned::Wait {
                    problems.push(format!("chain {id} with no height planned {action:?}"));
                }
            }
        }
        for (id, known) in &chains {
            if *known == 0 && !first.iter().any(|(planned, _)| *planned == u64::try_from(*id).unwrap()) {
                problems.push(format!("chain {id} with no height was left out"));
            }
        }
        let held = in_flight(&harness.fetcher);
        if held > target.max(0.) {
            problems.push(format!("{held} items in flight against a pool of {target}: {first:?} then {second:?}"));
        }
        prop_assert_eq!(problems, Vec::<String>::new());
    }
}

/// F2: `stop` reports true to its first caller only, so only the first fatal
/// error is reported (`error_exit`), and a stopped run spawns no fetch.
/// Exhaustive over how many times each is called, up to three.
#[test]
fn f2_only_the_first_stop_reports_and_a_stopped_run_plans_nothing() {
    let mut outcomes = Vec::new();
    for errors in 0..=3usize {
        let harness = harness(&[(1, 1_000)], 1_000.);
        for error in 0..errors {
            harness.fetcher.error_exit(format!("error {error}"), None);
        }
        let stops: Vec<bool> = (0..2).map(|_| harness.fetcher.stop()).collect();
        harness.fetcher.schedule_fetch();
        outcomes.push((
            harness.events.lock().clone(),
            stops,
            harness.spawned.load(Ordering::SeqCst),
        ));
    }
    let failed = |message: &str| FetchEvent::Failed {
        message: message.to_string(),
        cause: None,
    };
    assert_eq!(
        outcomes,
        vec![
            (vec![], vec![true, false], 0),
            (vec![failed("error 0")], vec![false, false], 0),
            (vec![failed("error 0")], vec![false, false], 0),
            (vec![failed("error 0")], vec![false, false], 0),
        ]
    );
}

/// F3: while a reorg resolves, `schedule_fetch` plans nothing ("a query
/// planned then is never sent"), and once the reorg ends it does; every
/// epoch an `invalidate_inflight` leaves behind reads stale, and it drops the
/// in-flight reservations with the queries.
#[test]
fn f3_a_resolving_reorg_plans_nothing_and_invalidation_makes_older_epochs_stale() {
    let harness = harness(&[(1, 1_000), (2, 0)], 1_000.);
    harness.fetcher.run().resolving_reorg = true;
    harness.fetcher.schedule_fetch();
    let while_resolving = harness.spawned.load(Ordering::SeqCst);
    harness.fetcher.end_reorg();
    harness.fetcher.schedule_fetch();
    let after = harness.spawned.load(Ordering::SeqCst);
    let held_before = in_flight(&harness.fetcher) > 0.;
    let epochs: Vec<u64> = (0..3)
        .map(|_| {
            let epoch = harness.fetcher.run().epoch;
            harness.fetcher.invalidate_inflight();
            epoch
        })
        .collect();
    let current = harness.fetcher.run().epoch;
    assert_eq!(
        (
            while_resolving,
            after,
            held_before,
            epochs
                .iter()
                .map(|epoch| harness.fetcher.is_stale(*epoch))
                .collect::<Vec<_>>(),
            harness.fetcher.is_stale(current),
            in_flight(&harness.fetcher),
        ),
        (0, 2, true, vec![true, true, true], false, 0.)
    );
}
