//! Final wave C of the implicit-invariant audit: the fetch tick across
//! chains, the indexer loop, the height streams, HyperSync and RPC request
//! building, simulated EVM rows, resolving `latest`, the HTTP surface and
//! the store service with its staged batches.
//!
//! Checks on private items live beside their owners, each registered as
//! `final_invariant_tests`:
//! - `fetching/fetcher_final_invariant_tests.rs`: F1 to F3
//! - `processing/indexer_final_invariant_tests.rs`: X1, X2
//! - `indexer/http_final_invariant_tests.rs`: H1 to H3
//! - `indexer/latest_start_block_final_invariant_tests.rs`: L1
//! - `sources/heights/stream_final_invariant_tests.rs`: T1 to T3
//! - `sources/heights/hypersync_sse_final_invariant_tests.rs`: P1, P2
//! - `sources/heights/rpc_ws_final_invariant_tests.rs`: R1 to R3
//! - `sources/evm_hypersync/field_selection_final_invariant_tests.rs`: Q1
//! - `sources/evm_hypersync/transaction_selection_final_invariant_tests.rs`: Y1
//! - `sources/evm_rpc/inflight_final_invariant_tests.rs`: I1
//! - `sources/evm_rpc/logs_final_invariant_tests.rs`: G1
//! - `chain_buffer/simulate_evm_final_invariant_tests.rs`: M1, M2
//! - `storage/service_final_invariant_tests.rs`: W1, W2
//!
//! This file holds what crate visibility reaches (timing defaults, staged
//! batches) and the indexer loop's invariants that need a napi `Env` to run.
//! `Indexer::new` takes a `JsThread` and a `Host`, and both hold JavaScript
//! functions (`js_thread.rs` `Turn`, a threadsafe function, and
//! `JsCallback`, a `FunctionRef`) that only an `Env` makes, so those are
//! argued here with the line each rests on; the loop end to end runs in
//! `packages/envio-tests`.
//!
//! - X3 (`processing/indexer.rs` start_processing): at most one processing
//!   loop runs. The `is_processing` check and set happen under one lock
//!   acquisition, and a second caller records `is_processing_requested`, which
//!   the running loop reads after each batch (`has_more_work`), so a request
//!   made mid-batch is never lost.
//! - X4 (`processing/indexer.rs` rollback): one reorg executes its rollback
//!   once. `Execute` is reached only from `FoundReorgDepth` with
//!   `is_processing` false, and the same lock acquisition moves the state to
//!   `Executing`, which every later pass reads as `Wait`. Whichever of "depth
//!   found" and "loop idle" happens last schedules the pass that executes:
//!   `start_processing` ends with `schedule_rollback` while the fetcher is
//!   resolving a reorg, and finding the depth schedules one too.
//! - X5 (`processing/indexer.rs` begin_reorg): an events counter a rollback
//!   took from and that no write has committed yet is given back before the
//!   next rollback takes again: `Ready` holds the diff until a batch is
//!   applied (`process_built_batch` resets it to `None` after `ask_to_run`).
//! - X6 (`processing/indexer.rs` prebuild_next_batch): `self.chains[first]`
//!   and `inputs[first]` are the same chain, since `inputs` maps
//!   `self.chains` in order and `sort_for_batch` returns indices into it.
//! - X7 (`processing/indexer.rs` last_known_valid_block): the `u32` cast of a
//!   scanned block saturates rather than wraps; scanned blocks are fetched
//!   blocks, bounded by `MAX_STORED_BLOCK` (`fetching/chain.rs` stored_height),
//!   so it never saturates. `drain_registered_addresses`'s `i32` conversion
//!   rests on the same bound.
//! - X8 (`processing/indexer.rs` run_contract_register): the blocks a run
//!   covered are the backlog blocks up to its last built block, a prefix since
//!   the backlog is kept sorted and unique (`fetching/fetch_state.rs`
//!   `merge_sorted_unique`) and `build_contract_registers` stops at a block
//!   boundary.
//! - K1 (`processing/host.rs` ask): a request id names one waiting request.
//!   Ids come from a wrapping `u32` counter, so two waiting requests share an
//!   id only if one is still waiting after 2^32 later asks; the loops ask one
//!   request at a time per step (each `ask` is awaited before the next), so
//!   at most a handful wait at once. An answer to an id nothing waits for is
//!   dropped (`answer`), and `stop` drops every waiter, which `ask` reads as
//!   `Stopped`.

use std::collections::BTreeMap;

use proptest::prelude::*;

use crate::fetching::source_manager::Timing;
use crate::fetching::source_manager_js::{SourceTiming, timing};
use crate::storage::columnar::js::{Staged, StagedLayout, Stages};
use crate::storage::columnar::{Arena, ColumnKind};

/// C1: a chain's source timing from JavaScript overrides exactly the fields
/// it sets, each onto the field of the same name, and none leaves the
/// production default (`fetching/source_manager_js.rs` timing). Exhaustive
/// over which of the eight fields are set.
#[test]
fn c1_source_timing_overrides_exactly_the_fields_set() {
    let mut mismatches = Vec::new();
    for set in 0u32..(1 << 8) {
        let value = |field: u32| (set & (1 << field) != 0).then_some(1_000 + field);
        let given = SourceTiming {
            new_block_stall_timeout: value(0),
            new_block_stall_timeout_realtime: value(1),
            stalled_polling_interval: value(2),
            reduced_polling_interval: value(3),
            recovery_timeout: value(4).map(f64::from),
            height_retry_initial_millis: value(5),
            height_retry_max_millis: value(6),
            height_poll_timeout: value(7),
        };
        let mut expected = Timing::default();
        let millis = |field: u32, default: u64| value(field).map_or(default, u64::from);
        expected.new_block_stall_timeout = millis(0, expected.new_block_stall_timeout);
        expected.new_block_stall_timeout_realtime =
            millis(1, expected.new_block_stall_timeout_realtime);
        expected.stalled_polling_interval = millis(2, expected.stalled_polling_interval);
        expected.reduced_polling_interval = millis(3, expected.reduced_polling_interval);
        expected.recovery_timeout = value(4).map_or(expected.recovery_timeout, f64::from);
        expected.height_retry.initial_millis = millis(5, expected.height_retry.initial_millis);
        expected.height_retry.max_millis = millis(6, expected.height_retry.max_millis);
        expected.height_poll_timeout = millis(7, expected.height_poll_timeout);
        let actual = format!("{:?}", timing(Some(given)));
        if actual != format!("{expected:?}") {
            mismatches.push((set, actual));
        }
    }
    assert_eq!(
        (mismatches, format!("{:?}", timing(None))),
        (Vec::new(), format!("{:?}", Timing::default()))
    );
}

#[derive(Debug, Clone, Copy)]
enum StageOp {
    /// Registers a lent batch: one whose buffers JavaScript can hand back
    /// (no columns), or one whose buffers it never does.
    Begin {
        handle: u32,
        returns_buffers: bool,
    },
    Commit(u32),
    Abort(u32),
    Take(u32),
}

fn stage_op() -> impl Strategy<Value = StageOp> {
    let handle = 0u32..3;
    prop_oneof![
        (handle.clone(), any::<bool>()).prop_map(|(handle, returns_buffers)| StageOp::Begin {
            handle,
            returns_buffers
        }),
        handle.clone().prop_map(StageOp::Commit),
        handle.clone().prop_map(StageOp::Abort),
        handle.prop_map(StageOp::Take),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum StageModel {
    Lent { returns_buffers: bool },
    Sealed,
}

fn lent_arena(returns_buffers: bool) -> Arena {
    let kinds: &[ColumnKind] = if returns_buffers {
        &[]
    } else {
        &[ColumnKind::F64]
    };
    Arena::new(1, kinds).unwrap()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// J1: a staged batch moves lent, then sealed by a commit that took every
    /// buffer back, then out by `take_sealed`; a batch whose buffers aren't
    /// all handed back leaves the registry (abandoned, never freed) on the
    /// commit or abort that finds it so; an abort removes any batch it names;
    /// an unsealed batch is never handed over to be written; a second commit
    /// of a sealed batch is refused and leaves it sealed
    /// (`storage/columnar/js.rs` Stages). Against a model of the registry,
    /// begins named by handles that never repeat a lent one (see J2).
    #[test]
    fn j1_a_staged_batch_is_written_only_once_sealed(
        ops in prop::collection::vec(stage_op(), 0..30),
    ) {
        let stages = Stages::default();
        let mut model: BTreeMap<u32, StageModel> = BTreeMap::new();
        let mut problems = Vec::new();
        for op in ops {
            let (actual, expected) = match op {
                StageOp::Begin { handle, returns_buffers } => {
                    if model.contains_key(&handle) {
                        continue;
                    }
                    stages.insert(
                        handle,
                        Staged {
                            names: Vec::new(),
                            arena: lent_arena(returns_buffers),
                            layout: StagedLayout::RawEvents,
                        },
                    );
                    model.insert(handle, StageModel::Lent { returns_buffers });
                    (true, true)
                }
                StageOp::Commit(handle) => {
                    let actual = stages.commit(handle, Vec::new()).is_ok();
                    let expected = match model.get(&handle) {
                        None | Some(StageModel::Sealed) => false,
                        Some(StageModel::Lent { returns_buffers: true }) => {
                            model.insert(handle, StageModel::Sealed);
                            true
                        }
                        Some(StageModel::Lent { returns_buffers: false }) => {
                            model.remove(&handle);
                            false
                        }
                    };
                    (actual, expected)
                }
                StageOp::Abort(handle) => {
                    let failed = stages.abort(handle, Vec::new()).is_some();
                    let expected = matches!(
                        model.remove(&handle),
                        Some(StageModel::Lent { returns_buffers: false })
                    );
                    (failed, expected)
                }
                StageOp::Take(handle) => {
                    let actual = stages.take_sealed(handle).is_ok();
                    let expected = model.get(&handle) == Some(&StageModel::Sealed);
                    if expected {
                        model.remove(&handle);
                    }
                    (actual, expected)
                }
            };
            if actual != expected || stages.count() != model.len() {
                problems.push(format!("{op:?}: {actual} vs {expected}, {} vs {}", stages.count(), model.len()));
            }
        }
        prop_assert_eq!(problems, Vec::<String>::new());
    }
}

/// J2: a begin on a handle whose batch is still lent would drop that arena,
/// freeing memory a JavaScript view still points into. `Stages::begin`
/// inserts without checking (`storage/columnar/js.rs` begin,
/// `batches.lock().insert`); here the test-only `insert`, which does the
/// same. Unreachable: handles come from `next_handle.fetch_add(1)` per
/// storage (`indexer/storage.rs` StorageHandle::begin), so a handle repeats
/// only after 2^32 stages, with the first still lent.
#[test]
#[ignore = "counterexample: a second begin on a lent handle drops the lent arena instead of refusing"]
fn j2_counterexample_a_repeated_handle_replaces_a_lent_batch() {
    let stages = Stages::default();
    let staged = || Staged {
        names: Vec::new(),
        arena: lent_arena(false),
        layout: StagedLayout::RawEvents,
    };
    stages.insert(1, staged());
    stages.insert(1, staged());
    assert_eq!(stages.count(), 2, "the lent batch was dropped");
}
