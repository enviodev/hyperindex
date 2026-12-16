//! Implicit invariants of the EVM RPC source (`sources/evm_rpc`), the
//! source-failure plumbing (`failure.rs`, `request_stats.rs`) and the SVM
//! matcher's reliance on merged account columns, each checked against a
//! reference model: exhaustively over a small domain where that's feasible,
//! otherwise by proptest.
//!
//! Registered from `sources/evm_rpc/mod.rs` (through `#[path]`) rather than
//! `sources/mod.rs`, so it reaches the RPC source's private modules
//! (`interval`, `classify`, `head_checks`, `enrich`).
//!
//! Related, already recorded elsewhere: the log-hash dedup that
//! `enrich::fill_block_page` relies on is `chain_buffer/tables/invariant_tests.rs`
//! P3, and the partition-id reuse that leaves `interval::IntervalState` a stale
//! entry is `fetching/invariant_tests.rs` C3.
//!
//! A counterexample stays as an ignored test naming what it breaks.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use alloy_primitives::{Bloom, BloomInput, hex};
use proptest::prelude::*;
use serde_json::{Value, json};

use super::NextPageResult;
use super::classify::{
    is_rate_limited, is_response_too_large_message, is_result_cap_message,
    suggested_block_interval_from_message,
};
use super::client::RpcError;
use super::enrich::{EnrichError, collect_worst};
use super::head_checks::{CheckedHeader, RecheckReason, blocks_to_check, blocks_to_recheck};
use super::interval::{IntervalState, SyncConfig, shrink};
use crate::address_store::test_support::{evm_store, set_of, svm_store};
use crate::chain_buffer::page::{Page, PageData};
use crate::chain_buffer::selection::evm::{AddressFreeOrigin, BuiltLogSelection, Emitters};
use crate::chain_buffer::selection::svm::{
    SvmAccountFilterInput, SvmInstructionInput, SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::tables::svm::{InstructionRow, push_instruction};
use crate::chain_buffer::walk::Item;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, Ecosystem, RegistrationsInput};
use crate::ecosystems::evm::registration::{OnEventRegistrationInput, ParamMeta};
use crate::ecosystems::evm::topic_filter::TopicFilterInput;
use crate::sources::failure::{SourceFailure, block_u32};
use crate::sources::request_stats::{RequestStat, RequestTotal};
use crate::sources::source::ItemsQuery;
use crate::sources::testing::chain_sources::{
    default_sync_options, events_query, evm_buffer, fetch, rpc_source,
};
use crate::sources::testing::mock_rpc_server::{MockRpcServer, Reply, expect};

// ── R1: the multiplicative decrease ────────────────────────────────────────

/// The largest `backoffMultiplicative` the client accepts, just below 1.0.
const LARGEST_MULTIPLIER: f64 = 1.0 - f64::EPSILON / 2.0;

/// R1: `shrink(e, m)` for `m` in (0, 1) is at least 1 and, for `e > 1`,
/// strictly below `e`, so the density-cap retry in `retry_result` (guarded by
/// `executed_interval > 1`) always asks a strictly narrower range. The float
/// product `e * m` is correctly rounded: for `e < 2^53` that isn't a power of
/// two the distance `e - e*m` exceeds half an ulp of `e`, and for a power of
/// two the ulp below `e` is half as wide, so the product never rounds back up
/// to `e`. Exhaustive over `e` in 1..=4096 at the extreme multipliers.
#[test]
fn r1_shrink_is_at_least_one_and_strictly_narrows_exhaustive() {
    let multipliers = [
        f64::MIN_POSITIVE,
        1e-9,
        0.5,
        0.8,
        0.999_999,
        LARGEST_MULTIPLIER,
    ];
    let wrong: Vec<(u64, f64, u64)> = (1..=4096u64)
        .flat_map(|executed| multipliers.map(|m| (executed, m, shrink(executed, m))))
        .filter(|&(executed, _, shrunk)| {
            shrunk < 1 || (executed > 1 && shrunk >= executed) || (executed == 1 && shrunk != 1)
        })
        .collect();
    assert_eq!(wrong, Vec::<(u64, f64, u64)>::new());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// R1 over the whole interval range a u32 config allows.
    #[test]
    fn r1_shrink_strictly_narrows_over_u32_intervals(
        executed in 2u64..=u64::from(u32::MAX),
        multiplier in prop_oneof![
            Just(LARGEST_MULTIPLIER),
            Just(f64::MIN_POSITIVE),
            (1u64..1_000_000).prop_map(|n| n as f64 / 1_000_000.0),
        ],
    ) {
        let shrunk = shrink(executed, multiplier);
        prop_assert!((1..executed).contains(&shrunk), "shrink({executed}, {multiplier}) = {shrunk}");
    }
}

// ── R2: the AIMD state ─────────────────────────────────────────────────────

#[derive(Clone, Debug)]
enum IntervalOp {
    Grow { partition: u8, executed: u64 },
    Set { partition: u8, interval: u64 },
    Tighten { interval: u64 },
}

fn interval_op() -> impl Strategy<Value = IntervalOp> {
    prop_oneof![
        (0u8..3, 1u64..20_000).prop_map(|(partition, executed)| IntervalOp::Grow {
            partition,
            executed
        }),
        (0u8..3, 1u64..20_000).prop_map(|(partition, interval)| IntervalOp::Set {
            partition,
            interval
        }),
        (1u64..20_000).prop_map(|interval| IntervalOp::Tighten { interval }),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// R2: with every value fed in at least 1 (the client validates the
    /// config; `retry_result` feeds suggestions and shrinks, both at least 1
    /// but for C1), a partition's suggested interval is always in
    /// `[1, source_max]`, `source_max` never rises, and the ceiling returned
    /// alongside is `min(configured ceiling, every tightening)`.
    #[test]
    fn r2_suggested_interval_stays_in_one_to_source_max(
        initial in 1u64..20_000,
        ceiling in 1u64..20_000,
        acceleration in 0u64..5_000,
        ops in prop::collection::vec(interval_op(), 0..40),
    ) {
        let cfg = SyncConfig {
            initial_block_interval: initial,
            backoff_multiplicative: 0.8,
            acceleration_additive: acceleration,
            interval_ceiling: ceiling,
            backoff_millis: 1,
        };
        let state = IntervalState::new();
        let mut model_max = ceiling;
        for op in ops {
            match op {
                IntervalOp::Grow { partition, executed } => {
                    let (_, source_max) = state.suggested_interval(&partition.to_string(), &cfg);
                    state.grow(&partition.to_string(), executed, &cfg, source_max);
                }
                IntervalOp::Set { partition, interval } => {
                    state.set_partition(&partition.to_string(), interval);
                }
                IntervalOp::Tighten { interval } => {
                    let previous = model_max;
                    model_max = model_max.min(interval);
                    prop_assert_eq!(state.tighten_source_max(ceiling, interval), model_max);
                    prop_assert!(model_max <= previous);
                }
            }
            for partition in 0..4u8 {
                let (suggested, source_max) = state.suggested_interval(&partition.to_string(), &cfg);
                prop_assert_eq!(source_max, model_max);
                prop_assert!((1..=source_max).contains(&suggested));
            }
        }
    }
}

// ── R3: provider-message classification ────────────────────────────────────

/// Fragments of provider messages, each with a number slot `{}`.
const MESSAGE_FRAGMENTS: [&str; 24] = [
    "retry with the range {}-{}",
    "limited to a {} blocks range",
    "up to a {} block range",
    "Max range: {}",
    "Maximum allowed number of requested blocks is {}",
    "limited to {} block",
    "block range too large",
    "maximum allowed is {} blocks",
    "exceeds the range allowed for your plan ({} > {})",
    "Block range limit exceeded.",
    "please limit the query to at most {} blocks",
    "maximum block range: {}",
    "query exceeds max block range {}",
    "More than {} logs returned",
    "query returned more than {} results",
    "query exceeds max results",
    "response size should not",
    "backend response too large",
    "logs matched by query exceeds limit",
    "rate limit",
    "Too Many Requests",
    "compute units",
    "limit exceeded",
    "header not found",
];

fn provider_message() -> impl Strategy<Value = String> {
    prop::collection::vec(
        (
            0..MESSAGE_FRAGMENTS.len(),
            prop_oneof![Just(0u64), 1u64..5_000, Just(u64::MAX - 1)],
            prop_oneof![Just(0u64), 1u64..5_000, Just(u64::MAX - 1)],
        ),
        0..4,
    )
    .prop_map(|fragments| {
        fragments
            .into_iter()
            .map(|(fragment, first, second)| {
                MESSAGE_FRAGMENTS[fragment]
                    .replacen("{}", &first.to_string(), 1)
                    .replacen("{}", &second.to_string(), 1)
            })
            .collect::<Vec<_>>()
            .join(", ")
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// R3: the classification is total and consistent: a message naming a
    /// block range or a result cap is never throttling, whatever the status
    /// or code; a result cap and throttling exclude each other; and a
    /// suggested interval is at least 1. (The range numbers stay below
    /// `u64::MAX`, so `to - from + 1` can't overflow; C1 is that case.)
    #[test]
    fn r3_classification_is_consistent(
        message in provider_message(),
        status in prop_oneof![Just(200u16), Just(429u16), Just(502u16)],
        code in prop::option::of(prop_oneof![Just(429i64), Just(-32005i64), Just(-32000i64)]),
    ) {
        let limited_request = suggested_block_interval_from_message(&message).is_some()
            || is_response_too_large_message(&message)
            || is_result_cap_message(&message);
        let rate_limited = is_rate_limited(status, code, &message);
        prop_assert!(!(limited_request && rate_limited), "{message}");
        prop_assert!(!(is_result_cap_message(&message) && rate_limited), "{message}");
        if let Some((interval, _)) = suggested_block_interval_from_message(&message) {
            prop_assert!(interval >= 1, "{message}");
        }
    }
}

/// C1: a "retry with the range X-Y" suggestion spanning the whole u64 range
/// computes `to - from + 1` unchecked (`classify.rs:149`): it panics on
/// overflow in a debug build and wraps to a 0-block interval in release,
/// which `retry_result` then turns into `NarrowRange { to_block: from - 1 }`
/// and a partition interval of 0.
#[test]
#[ignore = "counterexample: \"retry with the range 0-18446744073709551615\" overflows to a 0-block interval"]
fn c1_counterexample_suggested_range_spanning_u64_overflows() {
    let message = "retry with the range 0-18446744073709551615";
    assert!(
        suggested_block_interval_from_message(message).is_none_or(|(interval, _)| interval >= 1)
    );
}

// ── R4: backoff values ─────────────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// R4: a transient miss waits `retry * 500ms`, at least 100ms, saturating
    /// rather than overflowing, and `NextPageResult::backoff` hands the caller
    /// that value clamped into u32, never a wrapped one. Monotone in `retry`.
    #[test]
    fn r4_transient_backoff_saturates_into_u32(retry in any::<i64>()) {
        let millis = super::transient_backoff_millis(retry);
        let model = i128::from(retry).saturating_mul(500).clamp(i128::from(i64::MIN), i128::from(i64::MAX)).max(100);
        prop_assert_eq!(i128::from(millis), model);
        prop_assert!(super::transient_backoff_millis(retry.saturating_add(1)) >= millis);
        let result = NextPageResult::backoff(String::new(), millis, None, 0, Vec::new());
        let expected = u32::try_from(model).unwrap_or(u32::MAX);
        prop_assert_eq!(
            result.result,
            Err(SourceFailure::Backoff { message: String::new(), backoff_millis: Some(expected), cause: None })
        );
    }

    /// R5: `block_u32` is the identity on u32 and saturates everything else,
    /// negatives included, at `u32::MAX`. Its callers in `source.rs` only pass
    /// a negative behind `next_block > from_block >= 0` (EVM and Fuel) or after
    /// the SVM client's own `next_slot <= from_slot` guard
    /// (`svm_hypersync/mod.rs:284`), so the saturation of a negative is never
    /// reached from a page.
    #[test]
    fn r5_block_u32_saturates(block in any::<i64>()) {
        let expected = if (0..=i64::from(u32::MAX)).contains(&block) { block as u32 } else { u32::MAX };
        prop_assert_eq!(block_u32(block), expected);
    }

    /// R6: summing request stats counts every request, counts an empty
    /// response exactly when it reported 0 blocks, and leaves
    /// `response_blocks` absent exactly when no request reported any;
    /// `add` of two partial totals equals recording them all.
    #[test]
    fn r6_request_totals_sum_their_stats(
        stats in prop::collection::vec(prop::option::of(0i64..5), 0..12),
        split in 0usize..12,
    ) {
        let stats: Vec<RequestStat> = stats
            .into_iter()
            .map(|blocks| RequestStat { response_blocks: blocks, ..RequestStat::new("eth_getLogs", 1.0) })
            .collect();
        let split = split.min(stats.len());
        let total = |stats: &[RequestStat]| {
            let mut total = RequestTotal::default();
            stats.iter().for_each(|stat| total.record(stat));
            total
        };
        let mut halves = total(&stats[..split]);
        halves.add(&total(&stats[split..]));
        let reported: Vec<i64> = stats.iter().filter_map(|stat| stat.response_blocks).collect();
        let model = RequestTotal {
            count: stats.len() as u32,
            seconds: stats.len() as f64,
            response_blocks: (!reported.is_empty()).then(|| reported.iter().sum()),
            empty_response_count: reported.iter().filter(|&&blocks| blocks == 0).count() as u32,
        };
        prop_assert_eq!(&total(&stats), &model);
        prop_assert_eq!(halves, model);
    }
}

// ── R7: the worst of several failures ──────────────────────────────────────

/// R7: `collect_worst` returns every value when nothing failed, and otherwise
/// the most severe failure (FieldSelection > Rpc > BehindHead > Transient),
/// whatever order the fan-out settled in, so whether a page disables its
/// source doesn't depend on `HashMap` order. Exhaustive over all sequences of
/// up to 4 outcomes.
#[test]
fn r7_collect_worst_picks_the_most_severe_failure_exhaustive() {
    fn outcome(kind: u8) -> Result<u8, EnrichError> {
        match kind {
            0 => Ok(0),
            1 => Err(EnrichError::Transient(String::new())),
            2 => Err(EnrichError::BehindHead { block_number: 0 }),
            3 => Err(EnrichError::Rpc(Arc::new(RpcError::Other(
                anyhow::anyhow!(""),
            )))),
            _ => Err(EnrichError::FieldSelection {
                block_number: 0,
                error: anyhow::anyhow!(""),
            }),
        }
    }
    fn severity(error: &EnrichError) -> u8 {
        match error {
            EnrichError::Transient(_) => 1,
            EnrichError::BehindHead { .. } => 2,
            EnrichError::Rpc(_) => 3,
            EnrichError::FieldSelection { .. } => 4,
        }
    }
    let mut wrong = Vec::new();
    for length in 0..=4u32 {
        for code in 0..5u32.pow(length) {
            let kinds: Vec<u8> = (0..length)
                .map(|i| (code / 5u32.pow(i) % 5) as u8)
                .collect();
            let worst = kinds.iter().copied().max().unwrap_or(0);
            let observed = match collect_worst(kinds.iter().map(|&kind| outcome(kind))) {
                Ok(values) => (0, values.len()),
                Err(error) => (severity(&error), 0),
            };
            let expected = if worst == 0 {
                (0, kinds.len())
            } else {
                (worst, 0)
            };
            if observed != expected {
                wrong.push(kinds);
            }
        }
    }
    assert_eq!(wrong, Vec::<Vec<u8>>::new());
}

// ── R8, R9: the head checks ────────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// R8: the checked blocks are an ascending, gap-free run inside
    /// `[from, to]` (which `enrich::plan_blocks` binary-searches), holding
    /// every reorgable block of the range and, for a log page, every block
    /// within 200 of the head; and nothing for a final page reading no logs.
    #[test]
    fn r8_checked_blocks_are_the_reorgable_and_near_head_suffix(
        from in 0u64..600,
        len in 0u64..400,
        reorgable_from in prop::option::of(0u64..1_200),
        known_height in prop::option::of(0u64..1_200),
    ) {
        let to = from + len;
        let checked = blocks_to_check(from, to, reorgable_from, known_height);
        let must = |block: u64| {
            reorgable_from.is_some_and(|r| block >= r)
                || known_height.is_some_and(|k| block >= k.saturating_sub(200))
        };
        let expected: Vec<u64> = (from..=to).filter(|&block| must(block)).collect();
        prop_assert_eq!(checked, expected);
    }
}

fn bloom_hex(bytes: &[u8]) -> String {
    hex::encode_prefixed(bytes)
}

fn address_of(n: u8) -> [u8; 20] {
    [n + 1; 20]
}

fn topic_of(n: u8) -> [u8; 32] {
    [n + 0x10; 32]
}

type BloomCase = ((u8, Vec<u8>), Option<Vec<u8>>, Vec<Vec<u8>>, bool);

fn bloom_case() -> impl Strategy<Value = BloomCase> {
    (
        (0u8..4, prop::collection::vec(0u8..4, 0..5)),
        prop::option::of(prop::collection::vec(0u8..4, 0..3)),
        prop::collection::vec(prop::collection::vec(0u8..4, 0..3), 0..5),
        any::<bool>(),
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4000))]

    /// R9: a head block whose answer held none of the selection's logs is
    /// ruled out by its header's `logsBloom` only when no log matching the
    /// selection can be in it: a block holding a matching log is always asked
    /// again, whatever `zero_bloom_means_no_logs` says. An answered block or
    /// one outside the checked set never is.
    #[test]
    fn r9_a_bloom_never_rules_out_a_matching_log(
        ((address, topics), listed, selected_topics, zero_bloom_means_no_logs) in bloom_case(),
    ) {
        let log_address = address_of(address);
        let log_topics: Vec<[u8; 32]> = topics.iter().take(4).map(|&t| topic_of(t)).collect();
        let mut bloom = Bloom::ZERO;
        bloom.accrue(BloomInput::Raw(&log_address));
        for topic in &log_topics {
            bloom.accrue(BloomInput::Raw(topic));
        }
        let selection = BuiltLogSelection {
            emitters: match &listed {
                Some(addresses) => Emitters::Listed(
                    addresses.iter().map(|&a| bloom_hex(&address_of(a))).collect(),
                ),
                None => Emitters::Any(AddressFreeOrigin::default()),
            },
            topics: selected_topics
                .iter()
                .map(|values| values.iter().map(|&t| bloom_hex(&topic_of(t))).collect())
                .collect(),
        };
        let matches = listed
            .as_ref()
            .is_none_or(|addresses| addresses.is_empty() || addresses.contains(&address))
            && selected_topics.iter().enumerate().all(|(position, values)| {
                values.is_empty()
                    || log_topics
                        .get(position)
                        .is_some_and(|topic| values.iter().any(|&t| topic_of(t) == *topic))
            });
        let headers: HashMap<u64, CheckedHeader> = [7u64, 8]
            .into_iter()
            .map(|block| {
                (
                    block,
                    CheckedHeader::read(&json!({"hash": "0x01", "logsBloom": bloom_hex(bloom.as_slice())})),
                )
            })
            .collect();
        let answered: HashSet<u64> = HashSet::from([8]);
        let rechecked = blocks_to_recheck(&[7, 8], &answered, &headers, &selection, zero_bloom_means_no_logs);
        prop_assert!(rechecked.iter().all(|&(block, _)| block == 7));
        if matches {
            prop_assert_eq!(rechecked, vec![(7, RecheckReason::BloomMatches)]);
        }
    }
}

// ── C2: logs outside the requested range ───────────────────────────────────

const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const CONTRACT: &str = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

fn transfer() -> OnEventRegistrationInput {
    let param = |name: &str, abi_type: &str, indexed| ParamMeta {
        name: name.to_string(),
        abi_type: abi_type.to_string(),
        indexed,
        components: None,
    };
    OnEventRegistrationInput {
        index: 0,
        sighash: Some(TRANSFER.to_string()),
        topic_count: 3,
        event_name: "Transfer".to_string(),
        contract_name: "ERC20".to_string(),
        is_wildcard: false,
        depends_on_addresses: true,
        start_block: None,
        params: vec![
            param("from", "address", true),
            param("to", "address", true),
            param("value", "uint256", false),
        ],
        topic_filters: vec![TopicFilterInput {
            topic0: Some(vec![TRANSFER.to_string()]),
            topic1: Some(vec![]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }],
        block_fields: vec![],
        transaction_fields: vec![],
    }
}

fn rpc_log(block_number: u64) -> Value {
    json!({
        "address": CONTRACT,
        "topics": [
            TRANSFER,
            "0x0000000000000000000000000000000000000000000000000000000000000001",
            "0x0000000000000000000000000000000000000000000000000000000000000002",
        ],
        "data": "0x00000000000000000000000000000000000000000000000000000000000003e8",
        "blockNumber": format!("0x{block_number:x}"),
        "transactionHash": format!("0x{block_number:064x}"),
        "transactionIndex": "0x1",
        "blockHash": format!("0x{:b>64}", format!("{block_number:x}")),
        "logIndex": "0x2",
    })
}

/// The page an RPC source returns for `[100, 100]`, far below the head,
/// when the provider answers `eth_getLogs` with `logs`: the block of every log
/// item it holds, or the failure.
async fn blocks_of_logs_in_page(logs: Value) -> Result<Vec<u64>, SourceFailure> {
    let server = MockRpcServer::new(vec![expect("eth_getLogs", Reply::Result(logs))]);
    let store = evm_store(&[("ERC20", &[CONTRACT])]);
    let source = rpc_source(
        server.url(),
        &evm_buffer(vec![transfer()], &store, false),
        default_sync_options(),
        5_000,
    );
    let fetched = fetch(
        &source,
        ItemsQuery {
            known_height: 10_000,
            ..events_query(100, Some(100), vec![0])
        },
        &set_of(&store, &["ERC20"]),
    )
    .await;
    let page = fetched.result?.page;
    let buffer = evm_buffer(vec![transfer()], &store, false);
    buffer.merge_page(&page, 0, true);
    Ok(buffer
        .build_items_for_test(0, u64::MAX)
        .into_iter()
        .filter_map(|item| match item {
            Item::EvmLog { block_number, .. } => Some(block_number),
            Item::Fuel { .. }
            | Item::Svm { .. }
            | Item::Block { .. }
            | Item::Transaction { .. }
            | Item::Decoded { .. } => None,
        })
        .collect())
}

/// R10: a log inside the asked range reaches the page as an item.
#[tokio::test(flavor = "multi_thread")]
async fn r10_a_log_inside_the_range_reaches_the_page() {
    assert_eq!(
        blocks_of_logs_in_page(json!([rpc_log(100)])).await,
        Ok(vec![100])
    );
}

/// C2: nothing checks an `eth_getLogs` answer's `blockNumber` against the
/// range asked (`evm_rpc/mod.rs` `read_page` pushes every matched log), so a
/// log the provider reports outside `[from, to]` enters the page: one below
/// the range lands among blocks already processed, one above it is delivered
/// ahead of the fetch frontier that says the range ends at `to`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "counterexample: a log answered for blocks 50 and 5000 of a [100, 100] query enters the page"]
async fn c2_counterexample_logs_outside_the_range_enter_the_page() {
    let answer = json!([rpc_log(50), rpc_log(100), rpc_log(5_000)]);
    let observed = blocks_of_logs_in_page(answer).await;
    assert!(
        observed == Ok(vec![100]) || observed.is_err(),
        "observed {observed:?}"
    );
}

/// C1, end to end: a provider's one-off suggestion "retry with the range
/// 0-(2^64-2)" passes classification as an interval of 2^64-1, and
/// `retry_result` adds it to `from_block` unchecked (`evm_rpc/mod.rs`, the
/// `Some((suggested, false))` arm): a debug build panics in the source task,
/// which the fetch loop gets as a SourceBug that stops the indexer; a release
/// build wraps to `NarrowRange { to_block: from - 2 }`, below the range.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "counterexample: a one-off range suggestion near u64::MAX overflows from_block + suggested - 1"]
async fn c1_counterexample_huge_one_off_suggestion_overflows_the_retry_range() {
    let server = MockRpcServer::new(vec![expect(
        "eth_getLogs",
        Reply::error(
            -32005,
            "query exceeds max results 20000, retry with the range 0-18446744073709551614",
        ),
    )]);
    let store = evm_store(&[("ERC20", &[CONTRACT])]);
    let source = rpc_source(
        server.url(),
        &evm_buffer(vec![transfer()], &store, false),
        default_sync_options(),
        5_000,
    );
    let failure = fetch(
        &source,
        ItemsQuery {
            known_height: 10_000,
            ..events_query(100, Some(200), vec![0])
        },
        &set_of(&store, &["ERC20"]),
    )
    .await
    .latest_fetched_block();
    assert!(
        matches!(failure, Err(SourceFailure::NarrowRange { to_block, .. }) if to_block >= 100),
        "observed {failure:?}"
    );
}

// ── S1: SVM account filters over rows another partition fetched ────────────

const PROGRAM: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const ACCOUNT: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/// One instruction with two registrations: 0 takes every call, 1 only calls
/// whose first account is `ACCOUNT`. A query for 0 alone doesn't read
/// `account_arguments`; one for 1 does.
fn svm_buffer_with_account_filter() -> ChainBuffer {
    let registration = |index: i64, account_filters| SvmOnEventRegistrationInput {
        index,
        is_wildcard: false,
        start_block: None,
        is_inner: None,
        account_filters,
        transaction_fields: vec![],
        block_fields: vec![],
        account_activity_fields: vec![],
        log_fields: vec![],
        instruction_fields: vec![],
    };
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Svm {
                programs: vec![SvmProgramInput {
                    name: "P".to_string(),
                    program_id: PROGRAM.to_string(),
                    defined_types_json: None,
                    instructions: vec![SvmInstructionInput {
                        name: "I".to_string(),
                        discriminator: Some("01".to_string()),
                        args_json: None,
                        registrations: vec![
                            registration(0, vec![]),
                            registration(
                                1,
                                vec![vec![SvmAccountFilterInput {
                                    position: 0,
                                    values: vec![ACCOUNT.to_string()],
                                }]],
                            ),
                        ],
                    }],
                }],
            },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Default::default(),
        },
        &svm_store(&[("P", &[PROGRAM])]),
    )
    .unwrap()
}

/// The page one partition returns for the call at slot 10: with its account
/// arguments when its query read them.
fn svm_page(with_accounts: bool) -> Page {
    let accounts = vec![ACCOUNT.to_string()];
    let mut page = PageData::new(Ecosystem::Svm);
    let mut rows = page.events.builder();
    push_instruction(
        &mut rows,
        &InstructionRow {
            slot: 10,
            transaction_index: 0,
            path: &[0],
            program_id: PROGRAM,
            accounts: with_accounts.then_some(accounts.as_slice()),
            data: &[1, 2],
            is_inner: false,
            logs: None,
        },
    )
    .unwrap();
    page.add_events(rows.finish());
    Page::from_data(page)
}

/// S1 (the open question): a row fetched by a partition whose query skipped
/// `account_arguments` has an empty account column, so on its own it matches
/// registration 0 and not registration 1. Merging the other partition's copy
/// fills the column (a null cell is filled from the incoming row,
/// `tables/table.rs` `push_folded`), in either merge order, and the walk then
/// delivers both. So a wrong drop needs the walk to reach slot 10 between the
/// two merges, which `FetchState::buffer_block_number`
/// (`fetching/fetch_state.rs`, the lowest partition frontier) forbids: the
/// partition carrying registration 1 fetches every call it matches (SM2 in
/// `ecosystems/fuel_svm_invariant_tests.rs`), with its accounts, before its
/// frontier passes slot 10. Order (A alone, A then B, B then A).
#[test]
fn s1_merging_the_filtered_partitions_copy_fills_the_accounts_either_order() {
    let registrations = |pages: &[bool]| -> Vec<u32> {
        let buffer = svm_buffer_with_account_filter();
        for &with_accounts in pages {
            buffer.merge_page(&svm_page(with_accounts), 0, true);
        }
        buffer
            .build_items_for_test(0, u64::MAX)
            .into_iter()
            .filter_map(|item| match item {
                Item::Svm { registration, .. } => Some(registration),
                Item::EvmLog { .. }
                | Item::Fuel { .. }
                | Item::Block { .. }
                | Item::Transaction { .. }
                | Item::Decoded { .. } => None,
            })
            .collect::<BTreeSet<u32>>()
            .into_iter()
            .collect()
    };
    assert_eq!(
        (
            registrations(&[false]),
            registrations(&[false, true]),
            registrations(&[true, false])
        ),
        (vec![0], vec![0, 1], vec![0, 1])
    );
}
