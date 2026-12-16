//! Invariants the indexer's start, readings and clock rely on, checked
//! exhaustively or against reference models with proptest. A counterexample
//! stays as an ignored test that names it.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

use proptest::prelude::*;
use serde_json::{Value, json};
use strum::VariantArray;

use super::config::{Chain, Contract, StartBlock, StartupConfig};
use super::config_diff::diff_paths;
use super::metrics::{
    ChainMetrics, EffectMetrics, HandlerMetrics, HostCounters, RunReading, Snapshot,
    escape_label_value, format_value, merge,
};
use super::readings::Readings;
use super::resume_plan::{
    CONFIG_REGISTRATION_BLOCK, Plan, Stored, StoredChain, changed_config_address_paths,
    new_chain_ids_when_only_change, plan,
};
use super::runtime::ChainProgress;
use crate::address_store::shown_address_string;
use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::tables::fuel::FuelBlockField;
use crate::chain_buffer::tables::svm::{SvmBlockField, SvmTxField};
use crate::clock::{Busy, Clock, Sleep, SystemClock, Task, VirtualClock, jitter};
use crate::ecosystems::evm::fields::{EvmBlockField, EvmTxField};
use crate::storage::types::Addresses;

// ---------------------------------------------------------------------------
// Resume plan
// ---------------------------------------------------------------------------

const CHAIN_IDS: [i64; 4] = [1, 5, 10, 137];
/// What a `latest` start block resolved to when storage first wrote the row.
const RESOLVED_HEAD: i64 = 7;

/// A chain's stored settings; `start: None` is `latest`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Spec {
    start: Option<i64>,
    end: Option<i64>,
    reorg: i64,
}

fn spec() -> impl Strategy<Value = Spec> {
    (
        prop::option::weighted(0.8, 0i64..3),
        prop::option::of(0i64..2),
        0i64..2,
    )
        .prop_map(|(start, end, reorg)| Spec { start, end, reorg })
}

fn chain_of(id: i64, spec: Spec) -> Chain {
    Chain {
        id,
        start_block: spec.start.map_or(StartBlock::Latest, StartBlock::Block),
        end_block: spec.end,
        max_reorg_depth: spec.reorg,
        block_lag: 0,
        block_throttle: 0,
        contracts: vec![],
        powered_by_hyper_sync: false,
    }
}

/// The row `startup::chain_row` writes for the chain, read back.
fn stored_chain_of(id: i64, spec: Spec) -> StoredChain {
    StoredChain {
        id,
        start_block: spec.start.unwrap_or(RESOLVED_HEAD),
        end_block: spec.end,
        max_reorg_depth: spec.reorg,
    }
}

fn info(name: &str) -> Value {
    json!({ "version": "1", "name": name, "evm": { "contracts": [] } })
}

fn contracts(changed: bool) -> Vec<String> {
    if changed {
        vec!["Token".to_string(), "Vault".to_string()]
    } else {
        vec!["Token".to_string()]
    }
}

fn stored_of(deployed: &BTreeMap<i64, Spec>) -> Stored {
    Stored {
        envio_info: Some(info("a")),
        chains: deployed
            .iter()
            .map(|(&id, &spec)| stored_chain_of(id, spec))
            .collect(),
        contract_names: contracts(false),
    }
}

fn startup(
    chains: Vec<Chain>,
    isolated: bool,
    renamed: bool,
    contracts_changed: bool,
) -> StartupConfig {
    StartupConfig {
        ecosystem: Ecosystem::Evm,
        chains,
        isolated,
        contract_names: contracts(contracts_changed),
        envio_info: info(if renamed { "b" } else { "a" }),
        lowercase_addresses: false,
        has_clickhouse: false,
        project_flags: String::new(),
    }
}

fn plan_of<'a>(stored: &Stored, config: &'a StartupConfig) -> Plan<'a> {
    plan(
        stored,
        &config.envio_info,
        &config.chains,
        &config.contract_names,
        config.isolated,
    )
}

/// What `Migration_test.res` states a restart does, as a model: the expected
/// plan as an added chain id, resume, or the paths refused.
#[derive(Debug, PartialEq, Eq)]
enum Expected {
    Resume,
    AddChain(i64),
    Incompatible(Vec<String>),
}

fn expected_plan(
    deployed: &BTreeMap<i64, Spec>,
    chains: &[(i64, Spec)],
    isolated: bool,
    renamed: bool,
    contracts_changed: bool,
) -> Expected {
    let added = match chains {
        [(id, _)] if isolated && !deployed.contains_key(id) => Some(*id),
        _ => None,
    };
    let mut paths = Vec::new();
    if renamed {
        paths.push("name".to_string());
    } else {
        let current: BTreeMap<String, Spec> = chains
            .iter()
            .filter(|(id, _)| Some(*id) != added)
            .map(|&(id, spec)| (id.to_string(), spec))
            .collect();
        let stored: BTreeMap<String, Spec> = deployed
            .iter()
            .filter(|(id, _)| !isolated || chains.iter().any(|(chain, _)| chain == *id))
            .map(|(&id, &spec)| (id.to_string(), spec))
            .collect();
        let keys: BTreeSet<&String> = current.keys().chain(stored.keys()).collect();
        for key in keys {
            match (stored.get(key), current.get(key)) {
                (Some(stored), Some(current)) => {
                    let stored_start = stored.start.unwrap_or(RESOLVED_HEAD);
                    if stored.end != current.end {
                        paths.push(format!("chains.{key}.endBlock"));
                    }
                    if stored.reorg != current.reorg {
                        paths.push(format!("chains.{key}.maxReorgDepth"));
                    }
                    if current.start.is_some_and(|start| start != stored_start) {
                        paths.push(format!("chains.{key}.startBlock"));
                    }
                }
                _ => paths.push(format!("chains.{key}")),
            }
        }
    }
    if contracts_changed {
        paths.push("contracts".to_string());
    }
    match (paths.is_empty(), added) {
        (true, None) => Expected::Resume,
        (true, Some(id)) => Expected::AddChain(id),
        (false, _) => Expected::Incompatible(paths),
    }
}

fn observed(plan: Plan<'_>) -> Expected {
    match plan {
        Plan::Resume => Expected::Resume,
        Plan::AddChain(chain) => Expected::AddChain(chain.id),
        Plan::Incompatible(paths) => Expected::Incompatible(paths),
    }
}

/// How an edit treats one chain id of the pool.
#[derive(Clone, Debug)]
enum ChainEdit {
    Absent,
    Kept,
    Set(Spec),
}

fn chain_edit() -> impl Strategy<Value = ChainEdit> {
    prop_oneof![
        1 => Just(ChainEdit::Absent),
        3 => Just(ChainEdit::Kept),
        2 => spec().prop_map(ChainEdit::Set),
    ]
}

#[derive(Clone, Debug)]
struct PlanCase {
    deployed: BTreeMap<i64, Spec>,
    edits: Vec<ChainEdit>,
    /// Which edited chains an isolated process names, by position.
    isolated_picks: Option<Vec<bool>>,
    renamed: bool,
    contracts_changed: bool,
}

fn plan_case() -> impl Strategy<Value = PlanCase> {
    (
        prop::collection::vec(prop::option::of(spec()), 4),
        prop::collection::vec(chain_edit(), 4),
        prop::option::of(prop::collection::vec(any::<bool>(), 4)),
        prop::bool::weighted(0.15),
        prop::bool::weighted(0.15),
    )
        .prop_map(
            |(deployed, edits, isolated_picks, renamed, contracts_changed)| PlanCase {
                deployed: CHAIN_IDS
                    .iter()
                    .zip(deployed)
                    .filter_map(|(&id, spec)| spec.map(|spec| (id, spec)))
                    .collect(),
                edits,
                isolated_picks,
                renamed,
                contracts_changed,
            },
        )
}

impl PlanCase {
    /// The edited config's chains, in config order.
    fn edited(&self) -> Vec<(i64, Spec)> {
        CHAIN_IDS
            .iter()
            .zip(&self.edits)
            .filter_map(|(&id, edit)| match edit {
                ChainEdit::Absent => None,
                ChainEdit::Kept => self
                    .deployed
                    .get(&id)
                    .copied()
                    .or(Some(Spec {
                        start: Some(0),
                        end: None,
                        reorg: 0,
                    }))
                    .map(|spec| (id, spec)),
                ChainEdit::Set(spec) => Some((id, *spec)),
            })
            .collect()
    }

    /// The chains this process drives: every edited one, or the picked ones.
    fn driven(&self) -> Vec<(i64, Spec)> {
        let edited = self.edited();
        match &self.isolated_picks {
            None => edited,
            Some(picks) => edited
                .into_iter()
                .zip(picks)
                .filter_map(|(chain, &picked)| picked.then_some(chain))
                .collect(),
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// I1: a config planned against the storage it just built resumes.
    #[test]
    fn a_config_resumes_against_the_storage_it_built(
        deployed in prop::collection::btree_map(prop::sample::select(CHAIN_IDS.to_vec()), spec(), 1..4),
    ) {
        let config = startup(
            deployed.iter().map(|(&id, &spec)| chain_of(id, spec)).collect(),
            false,
            false,
            false,
        );
        prop_assert_eq!(observed(plan_of(&stored_of(&deployed), &config)), Expected::Resume);
    }

    /// I2: a restart resumes, adds the one chain an `envio start --chain`
    /// names, or refuses with the exact config paths that changed, as
    /// `Migration_test.res` states each kind of config change.
    #[test]
    fn a_restart_plans_what_migration_test_states(case in plan_case()) {
        let driven = case.driven();
        prop_assume!(!driven.is_empty());
        let isolated = case.isolated_picks.is_some();
        let config = startup(
            driven.iter().map(|&(id, spec)| chain_of(id, spec)).collect(),
            isolated,
            case.renamed,
            case.contracts_changed,
        );
        prop_assert_eq!(
            observed(plan_of(&stored_of(&case.deployed), &config)),
            expected_plan(&case.deployed, &driven, isolated, case.renamed, case.contracts_changed)
        );
    }

    /// I3: the `envio start --chain` commands a refusal offers are offered
    /// exactly when new chains are the whole change, each adds its chain on
    /// its own, and once all ran, the full config resumes.
    #[test]
    fn offered_add_chain_commands_lead_to_a_resume(
        deployed in prop::collection::btree_map(prop::sample::select(vec![1i64, 5]), spec(), 1..3),
        new in prop::collection::btree_map(prop::sample::select(vec![10i64, 137]), spec(), 0..3),
        other_change in 0u8..4,
    ) {
        let mut chains: Vec<(i64, Spec)> = deployed.iter().map(|(&id, &spec)| (id, spec)).collect();
        match other_change {
            1 => chains[0].1.end = Some(chains[0].1.end.map_or(5, |end| end + 1)),
            2 => {
                chains.remove(0);
            }
            _ => {}
        }
        chains.extend(new.iter().map(|(&id, &spec)| (id, spec)));
        prop_assume!(!chains.is_empty());
        let config = startup(
            chains.iter().map(|&(id, spec)| chain_of(id, spec)).collect(),
            false,
            other_change == 3,
            false,
        );
        let mut stored = stored_of(&deployed);
        let changed_paths = match plan_of(&stored, &config) {
            Plan::Incompatible(paths) => paths,
            Plan::Resume | Plan::AddChain(_) => vec![],
        };
        let offered = new_chain_ids_when_only_change(&changed_paths, &stored, &config);
        let only_new = other_change == 0 && !new.is_empty();
        prop_assert_eq!(
            &offered,
            &if only_new { new.keys().copied().collect() } else { vec![] }
        );
        for id in offered {
            let spec = new[&id];
            let isolated = startup(vec![chain_of(id, spec)], true, false, false);
            prop_assert_eq!(observed(plan_of(&stored, &isolated)), Expected::AddChain(id));
            stored.chains.push(stored_chain_of(id, spec));
        }
        if only_new {
            prop_assert_eq!(observed(plan_of(&stored, &config)), Expected::Resume);
        }
    }
}

/// I5 counterexample: `json_eq` compares numbers as `f64`, so two integers
/// past 2^53 that round to the same double read as unchanged.
#[test]
#[ignore = "counterexample: config_diff::json_eq equates 2^53 and 2^53 + 1, so a changed full_batch_size past 2^53 resumes"]
fn a_full_batch_size_changed_past_2_pow_53_is_refused() {
    let with_batch_size = |size: u64| {
        let mut envio_info = info("a");
        envio_info["fullBatchSize"] = size.into();
        envio_info
    };
    let deployed = BTreeMap::from([(
        1,
        Spec {
            start: Some(0),
            end: None,
            reorg: 0,
        },
    )]);
    let mut stored = stored_of(&deployed);
    stored.envio_info = Some(with_batch_size(9_007_199_254_740_992));
    let mut config = startup(vec![chain_of(1, deployed[&1])], false, false, false);
    config.envio_info = with_batch_size(9_007_199_254_740_993);
    assert_eq!(
        observed(plan_of(&stored, &config)),
        Expected::Incompatible(vec!["fullBatchSize".to_string()])
    );
}

// ---------------------------------------------------------------------------
// Config diff
// ---------------------------------------------------------------------------

fn small_json() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        (-2i64..3).prop_map(Value::from),
        (9_007_199_254_740_990i64..9_007_199_254_740_993).prop_map(Value::from),
        Just(Value::from("a")),
        Just(Value::from("b")),
        any::<bool>().prop_map(Value::from),
        Just(Value::Null),
    ];
    leaf.prop_recursive(3, 24, 3, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..3).prop_map(Value::Array),
            prop::collection::btree_map(
                prop::sample::select(vec!["name", "chains", "entities", "x", "version"]),
                inner,
                0..3,
            )
            .prop_map(|fields| {
                Value::Object(
                    fields
                        .into_iter()
                        .map(|(k, v)| (k.to_string(), v))
                        .collect(),
                )
            }),
        ]
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// I4: `diff_paths` names nothing exactly when the two records are
    /// equal, for integers a double holds exactly (|n| <= 2^53).
    #[test]
    fn diff_paths_is_empty_exactly_for_equal_records(
        (stored, current) in prop_oneof![
            small_json().prop_map(|value| (value.clone(), value)),
            (small_json(), small_json()),
        ],
    ) {
        let exact = |value: &Value| {
            fn all_exact(value: &Value) -> bool {
                match value {
                    Value::Number(n) => n.as_i64().is_some_and(|n| n.unsigned_abs() <= 1 << 53),
                    Value::Array(items) => items.iter().all(all_exact),
                    Value::Object(fields) => fields.values().all(all_exact),
                    Value::Null | Value::Bool(_) | Value::String(_) => true,
                }
            }
            all_exact(value)
        };
        prop_assume!(exact(&stored) && exact(&current));
        let paths = diff_paths(&stored, &current);
        prop_assert_eq!(paths.is_empty(), stored == current, "{:?}", paths);
    }
}

// ---------------------------------------------------------------------------
// Config addresses where a chain resumes
// ---------------------------------------------------------------------------

const ADDRESS_BYTES: [u8; 6] = [0x0a, 0x2f, 0x54, 0x79, 0x9e, 0xc3];
const CONTRACT_NAMES: [&str; 2] = ["A", "B"];
const ADDRESS_CHAIN_IDS: [i64; 2] = [1, 5];

fn address_key_bytes(index: usize) -> Vec<u8> {
    vec![ADDRESS_BYTES[index]; 20]
}

/// The address as config.yaml may spell it: lowercase, checksummed or
/// uppercase hex digits.
fn spelled(index: usize, spelling: u8) -> String {
    let key = address_key_bytes(index);
    match spelling % 3 {
        0 => shown_address_string(Ecosystem::Evm, false, &key),
        1 => shown_address_string(Ecosystem::Evm, true, &key),
        _ => format!("0x{}", crate::hex::encode(&key).to_uppercase()),
    }
}

#[derive(Clone, Debug)]
struct AddressCase {
    /// By chain then contract: the stored and the configured address sets,
    /// as bit masks over `ADDRESS_BYTES`.
    sets: Vec<(u8, u8)>,
    spellings: Vec<u8>,
    /// Rows events registered: chain index, contract index, address, block.
    event_rows: Vec<(usize, u32, usize, i32)>,
    lowercase_addresses: bool,
}

fn address_case() -> impl Strategy<Value = AddressCase> {
    (
        prop::collection::vec((0u8..64, 0u8..64), 4),
        prop::collection::vec(any::<u8>(), 24),
        prop::collection::vec((0usize..2, 0u32..2, 0usize..6, 0i32..100), 0..4),
        any::<bool>(),
    )
        .prop_map(
            |(sets, spellings, event_rows, lowercase_addresses)| AddressCase {
                sets,
                spellings,
                event_rows,
                lowercase_addresses,
            },
        )
}

fn members(mask: u8) -> impl Iterator<Item = usize> {
    (0..ADDRESS_BYTES.len()).filter(move |bit| mask & (1 << bit) != 0)
}

impl AddressCase {
    fn config(&self) -> StartupConfig {
        let mut config = startup(
            ADDRESS_CHAIN_IDS
                .iter()
                .enumerate()
                .map(|(chain_index, &id)| {
                    let mut chain = chain_of(
                        id,
                        Spec {
                            start: Some(0),
                            end: None,
                            reorg: 0,
                        },
                    );
                    chain.contracts = CONTRACT_NAMES
                        .iter()
                        .enumerate()
                        .map(|(contract_index, name)| Contract {
                            name: (*name).to_string(),
                            addresses: members(self.sets[chain_index * 2 + contract_index].1)
                                .map(|address| {
                                    spelled(
                                        address,
                                        self.spellings
                                            [chain_index * 12 + contract_index * 6 + address],
                                    )
                                })
                                .collect(),
                            start_block: None,
                        })
                        .collect();
                    chain
                })
                .collect(),
            false,
            false,
            false,
        );
        config.contract_names = CONTRACT_NAMES
            .iter()
            .map(|name| (*name).to_string())
            .collect();
        config.lowercase_addresses = self.lowercase_addresses;
        config
    }

    /// The rows storage holds: `startup::config_address_rows` for the stored
    /// sets, rows events registered, and a chain this config drops.
    fn stored(&self) -> Addresses {
        let mut rows = Addresses::default();
        let mut push = |chain_id: i64, contract_id: u32, address: usize, block: i32| {
            rows.chain_ids.push(chain_id);
            rows.addresses.push(address_key_bytes(address));
            rows.contract_ids.push(contract_id);
            rows.registration_blocks.push(block);
        };
        for (chain_index, &chain_id) in ADDRESS_CHAIN_IDS.iter().enumerate() {
            for contract_index in 0..2 {
                for address in members(self.sets[chain_index * 2 + contract_index].0) {
                    push(
                        chain_id,
                        contract_index as u32,
                        address,
                        CONFIG_REGISTRATION_BLOCK,
                    );
                }
            }
        }
        for &(chain_index, contract_id, address, block) in &self.event_rows {
            push(ADDRESS_CHAIN_IDS[chain_index], contract_id, address, block);
        }
        push(99, 0, 0, CONFIG_REGISTRATION_BLOCK);
        rows
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// I6: a chain's config addresses resume exactly when config.yaml lists
    /// the ones storage holds, in any casing, events' rows aside; and when no
    /// contract gains its first or loses its last, each address gained or
    /// lost is named, spelled as the run shows it.
    #[test]
    fn config_addresses_resume_exactly_when_unchanged(case in address_case()) {
        let paths = changed_config_address_paths(&case.config(), &case.stored());
        let unchanged = case.sets.iter().all(|(stored, current)| stored == current);
        prop_assert_eq!(paths.is_empty(), unchanged, "{:?}", paths);
        let each_side_lists_some = case
            .sets
            .iter()
            .all(|&(stored, current)| (stored == 0) == (current == 0));
        if each_side_lists_some {
            let mut expected: Vec<String> = Vec::new();
            for (chain_index, &chain_id) in ADDRESS_CHAIN_IDS.iter().enumerate() {
                for (contract_index, name) in CONTRACT_NAMES.iter().enumerate() {
                    let (stored, current) = case.sets[chain_index * 2 + contract_index];
                    for address in members(stored ^ current) {
                        let shown = shown_address_string(
                            Ecosystem::Evm,
                            !case.lowercase_addresses,
                            &address_key_bytes(address),
                        );
                        expected.push(format!("chains.{chain_id}.contracts.{name}.addresses.{shown}"));
                    }
                }
            }
            expected.sort();
            prop_assert_eq!(paths, expected);
        }
    }
}

/// I6 counterexample: the doc comment of `changed_config_address_paths`
/// promises the address's path, but a contract's first address added (or
/// last removed) is named only by the contract.
#[test]
#[ignore = "counterexample: a contract's first config address added is reported as chains.1.contracts.A, not the address path"]
fn a_contracts_first_config_address_is_named() {
    let case = AddressCase {
        sets: vec![(0, 1), (0, 0), (0, 0), (0, 0)],
        spellings: vec![0; 24],
        event_rows: vec![],
        lowercase_addresses: true,
    };
    assert_eq!(
        changed_config_address_paths(&case.config(), &case.stored()),
        vec![format!(
            "chains.1.contracts.A.addresses.0x{}",
            "0a".repeat(20)
        )]
    );
}

// ---------------------------------------------------------------------------
// Virtual clock
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum ClockOp {
    Arm(i32),
    Clear(usize),
    /// Advances by the duration; each fired timer's callback arms the next
    /// of `rearms`, as a ReScript callback arming a timer does.
    Advance(i32, Vec<i32>),
}

fn clock_op() -> impl Strategy<Value = ClockOp> {
    prop_oneof![
        3 => (-5i32..50).prop_map(ClockOp::Arm),
        1 => (0usize..8).prop_map(ClockOp::Clear),
        2 => (0i32..60, prop::collection::vec(-5i32..30, 0..4))
            .prop_map(|(millis, rearms)| ClockOp::Advance(millis, rearms)),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// I7: under `VirtualClock.advance`'s protocol (begin, fire every timer
    /// due, end), time never goes back, timers fire once each in (due, armed)
    /// order and never after a clear, and none due is left behind.
    #[test]
    fn virtual_time_is_monotonic_and_fires_each_timer_once_in_order(
        ops in prop::collection::vec(clock_op(), 0..30),
    ) {
        let clock = VirtualClock::new(1);
        // Live timers: id to due.
        let mut live: BTreeMap<u32, f64> = BTreeMap::new();
        let arm = |clock: &VirtualClock, live: &mut BTreeMap<u32, f64>, millis: i32| {
            let due = clock.now_ms() + f64::from(millis.max(0));
            live.insert(clock.arm_js("t", f64::from(millis)), due);
        };
        let mut now = clock.now_ms();
        for op in ops {
            match op {
                ClockOp::Arm(millis) => {
                    arm(&clock, &mut live, millis);
                }
                ClockOp::Clear(index) => {
                    let ids: Vec<u32> = live.keys().copied().collect();
                    if let Some(&id) = ids.get(index) {
                        clock.clear(id);
                        live.remove(&id);
                    }
                }
                ClockOp::Advance(millis, mut rearms) => {
                    let until = clock.begin_advance(f64::from(millis));
                    prop_assert_eq!(until, now + f64::from(millis));
                    while let Some(fired) = clock.fire_next(until) {
                        let due_ids = live
                            .iter()
                            .filter(|&(_, &due)| due <= until)
                            .min_by(|a, b| a.1.total_cmp(b.1).then(a.0.cmp(b.0)))
                            .map(|(&id, &due)| (id, due));
                        prop_assert_eq!(Some((fired.id, clock.now_ms())), due_ids);
                        live.remove(&fired.id);
                        prop_assert!(clock.now_ms() >= now);
                        now = clock.now_ms();
                        if let Some(millis) = rearms.pop() {
                            arm(&clock, &mut live, millis);
                        }
                    }
                    clock.end_advance(until);
                    prop_assert!(live.values().all(|&due| due > until));
                    prop_assert_eq!(clock.now_ms(), until);
                }
            }
            prop_assert!(clock.now_ms() >= now);
            now = clock.now_ms();
        }
    }
}

/// I7 counterexample: outside that protocol, a timer left due when the
/// advance ends fires later and moves time back.
#[test]
#[ignore = "counterexample: end_advance past an unfired timer, then fire_next, moves virtual time back from 20 to 10"]
fn virtual_time_never_goes_back_outside_the_advance_protocol() {
    let clock = VirtualClock::new(1);
    clock.arm_js("t", 10.);
    clock.end_advance(20.);
    let before = clock.now_ms();
    clock.fire_next(20.);
    assert_eq!((before, clock.now_ms()), (20., 20.));
}

/// A clock whose `random` answers one value: mulberry32's largest output is
/// `(2^32 - 1) / 2^32`.
struct FixedRandom(f64, SystemClock);

impl Clock for FixedRandom {
    fn now_ms(&self) -> f64 {
        self.1.now_ms()
    }
    fn sleep(&self, label: &str, millis: u64) -> Sleep {
        self.1.sleep(label, millis)
    }
    fn random(&self) -> f64 {
        self.0
    }
    fn spawn(&self, task: Task) {
        self.1.spawn(task);
    }
    fn busy(&self) -> Busy {
        self.1.busy()
    }
    fn network_call(&self) -> Busy {
        self.1.network_call()
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// I8: a seeded clock's `random` is in [0, 1), and `jitter` keeps half
    /// the delay and never exceeds it, whatever `random` answers in range.
    #[test]
    fn random_is_a_unit_fraction_and_jitter_stays_within_the_delay(
        seed in any::<u32>(),
        delay in prop_oneof![0u64..10, any::<u64>()],
        draw in 0u32..=u32::MAX,
    ) {
        let clock = VirtualClock::new(seed);
        for _ in 0..16 {
            let random = clock.random();
            prop_assert!((0.0..1.0).contains(&random), "{}", random);
        }
        let random = f64::from(draw) / 4_294_967_296.;
        let jittered = jitter(&FixedRandom(random, SystemClock::new()), delay);
        prop_assert!(delay / 2 <= jittered && jittered <= delay, "{} of {}", jittered, delay);
        if delay >= 2 {
            prop_assert!(jittered < delay);
        }
    }
}

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

fn effect(cache_count: Option<f64>, cache_count_at_start: f64) -> EffectMetrics {
    EffectMetrics {
        effect: "e".to_string(),
        scope: "s".to_string(),
        call_count: 1.,
        cache_count,
        cache_count_at_start,
        ..EffectMetrics::default()
    }
}

fn snapshot_with_effects(effects: Vec<EffectMetrics>) -> Snapshot {
    Snapshot {
        host: HostCounters {
            effects,
            ..HostCounters::default()
        },
        ..Snapshot::default()
    }
}

fn run_reading() -> RunReading {
    RunReading {
        start_time: 1.,
        metric_time: 2.,
        elapsed_seconds: 3.,
        target_buffer_size: 4.,
    }
}

fn merged_effect(workers: &[(Option<f64>, f64)]) -> EffectMetrics {
    let snapshots: Vec<Snapshot> = workers
        .iter()
        .map(|&(count, start)| snapshot_with_effects(vec![effect(count, start)]))
        .collect();
    let mut effects = merge(&snapshots, &run_reading()).host.effects;
    assert_eq!(effects.len(), 1);
    effects.remove(0)
}

fn worker_snapshot() -> impl Strategy<Value = Snapshot> {
    (
        prop::collection::btree_map(0i64..20, -1i64..50, 0..3),
        prop::collection::btree_set((0u8..3, 0u8..3), 0..3),
        (
            any::<bool>(),
            any::<bool>(),
            any::<bool>(),
            0u32..10,
            0u32..5,
        ),
    )
        .prop_map(
            |(chains, handlers, (reorg, head, rollback, batch, rollbacks))| Snapshot {
                is_in_reorg_threshold: reorg,
                has_arrived_at_head: head,
                rollback_enabled: rollback,
                max_batch_size: batch,
                rollback_count: rollbacks,
                rollback_seconds: f64::from(rollbacks),
                chains: chains
                    .into_iter()
                    .map(|(chain_id, progress)| ChainMetrics {
                        chain_id,
                        progress_block_number: progress,
                        ..ChainMetrics::default()
                    })
                    .collect(),
                host: HostCounters {
                    preload_seconds: 1.,
                    handlers: handlers
                        .into_iter()
                        .map(|(contract, event)| HandlerMetrics {
                            contract: contract.to_string(),
                            event: event.to_string(),
                            processing_count: 1.,
                            ..HandlerMetrics::default()
                        })
                        .collect(),
                    ..HostCounters::default()
                },
                ..Snapshot::default()
            },
        )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    /// I9a: a split run of one worker reads as that worker, the run's own
    /// clock and buffer target aside.
    #[test]
    fn merging_one_worker_is_that_worker(snapshot in worker_snapshot()) {
        let run = run_reading();
        prop_assert_eq!(
            merge(std::slice::from_ref(&snapshot), &run),
            Snapshot {
                start_time: run.start_time,
                metric_time: run.metric_time,
                elapsed_seconds: run.elapsed_seconds,
                target_buffer_size: run.target_buffer_size,
                ..snapshot
            }
        );
    }

    /// I9b: a cross-chain cache counts the rows its workers started from
    /// once and each worker's own writes on top, in whatever order the
    /// workers report, given a worker that doesn't persist the cache started
    /// from none (`EffectState.res`).
    #[test]
    fn a_shared_cache_count_merges_in_any_worker_order(
        workers in prop::collection::vec(
            prop::option::of((0u32..20, 0u32..20)),
            1..5,
        ),
    ) {
        let workers: Vec<(Option<f64>, f64)> = workers
            .into_iter()
            .map(|worker| match worker {
                Some((start, written)) => (Some(f64::from(start + written)), f64::from(start)),
                None => (None, 0.),
            })
            .collect();
        let persisting: Vec<(f64, f64)> = workers
            .iter()
            .filter_map(|&(count, start)| count.map(|count| (count, start)))
            .collect();
        let expected = (!persisting.is_empty()).then(|| {
            persisting.iter().map(|&(_, start)| start).fold(0., f64::max)
                + persisting.iter().map(|&(count, start)| count - start).sum::<f64>()
        });
        let mut reversed = workers.clone();
        reversed.reverse();
        let mut rotated = workers.clone();
        rotated.rotate_left(1);
        prop_assert_eq!(
            (
                merged_effect(&workers).cache_count,
                merged_effect(&reversed).cache_count,
                merged_effect(&rotated).cache_count,
                merged_effect(&workers).call_count,
            ),
            (expected, expected, expected, workers.len() as f64)
        );
    }
}

/// I9b counterexample: a worker without the cache but with rows at start
/// makes the merge depend on the order workers report in.
#[test]
#[ignore = "counterexample: (Some 10, start 0), (None, start 5), (Some 8, start 5) merges to 13, not 18; JavaScript never sends None with a start above 0"]
fn a_shared_cache_count_ignores_a_worker_without_it() {
    assert_eq!(
        merged_effect(&[(Some(10.), 0.), (None, 5.), (Some(8.), 5.)]).cache_count,
        Some(18.)
    );
}

fn unescape_label_value(escaped: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = escaped.chars();
    while let Some(char) = chars.next() {
        match char {
            '\\' => out.push(match chars.next()? {
                '\\' => '\\',
                '"' => '"',
                'n' => '\n',
                _ => return None,
            }),
            '"' | '\n' => return None,
            other => out.push(other),
        }
    }
    Some(out)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(3000))]

    /// I10: a label value escapes to text with no raw quote or newline that
    /// the exposition format reads back as the value.
    #[test]
    fn label_values_escape_and_read_back(value in "[a\\\\\"\nn]{0,12}") {
        prop_assert_eq!(unescape_label_value(&escape_label_value(&value)), Some(value));
    }

    /// I11: a sample renders as JavaScript's `Math.round(x * 1000) / 1000`,
    /// with at most 3 decimals and no exponent below 1e9.
    #[test]
    fn a_sample_renders_rounded_to_three_decimals(value in -1e9f64..1e9) {
        let rendered = format_value(value);
        let scaled = value * 1000.;
        let floor = scaled.floor();
        let expected = if scaled - floor >= 0.5 { floor + 1. } else { floor } / 1000.;
        prop_assert_eq!(rendered.parse::<f64>().ok(), Some(expected), "{}", rendered);
        prop_assert!(!rendered.contains('e'));
        prop_assert!(rendered.split_once('.').is_none_or(|(_, decimals)| decimals.len() <= 3));
    }

    /// I12: before its workers report, a split run draws every configured
    /// chain once, in config order, from where storage resumed it: a chain
    /// with nothing processed one block before its start, the buffer at its
    /// progress.
    #[test]
    fn a_supervisor_draws_each_chain_where_it_resumed(
        chains in prop::collection::btree_map(
            0i64..6,
            (
                prop::option::of(0i64..5),
                prop::option::of((0i64..5, prop::option::of(0i64..6))),
            ),
            1..4,
        ),
    ) {
        let config = startup(
            chains
                .iter()
                .map(|(&id, &(start, _))| chain_of(id, Spec { start, end: None, reorg: 0 }))
                .collect(),
            false,
            false,
            false,
        );
        let progress: Vec<ChainProgress> = chains
            .iter()
            .filter_map(|(&id, &(_, row))| {
                row.map(|(start_block, processed)| ChainProgress {
                    id,
                    start_block,
                    end_block: None,
                    max_reorg_depth: 0,
                    progress_block_number: processed.map_or(-1, |offset| start_block - 1 + offset),
                    progress_block_time: None,
                    num_events_processed: 0.,
                    first_event_block_number: None,
                    ready_at: None,
                    source_block_number: 0,
                    checkpoint_id: napi::bindgen_prelude::BigInt::from(0u64),
                })
            })
            .collect();
        let readings = Readings::new();
        readings.start_supervising(&config, &progress, Arc::new(VirtualClock::new(1)), 1.);
        let drawn: Vec<(i64, i64, i64, i64)> = readings
            .displayed_chains()
            .into_iter()
            .map(|chain| {
                (
                    chain.chain_id,
                    chain.start_block,
                    chain.progress_block_number,
                    chain.buffer_block_number,
                )
            })
            .collect();
        let expected: Vec<(i64, i64, i64, i64)> = chains
            .iter()
            .map(|(&id, &(start, row))| {
                let (start_block, processed) = match row {
                    Some((start_block, processed)) => (start_block, processed),
                    None => (start.unwrap_or(0), None),
                };
                let progress = start_block - 1 + processed.unwrap_or(0);
                (id, start_block, progress, progress)
            })
            .collect();
        prop_assert_eq!(drawn, expected);
    }
}

// ---------------------------------------------------------------------------
// Registration field masks
// ---------------------------------------------------------------------------

/// I13: `registration::mask` shifts `1 << position` into a `u64` and hands
/// it to JavaScript as an `f64`: every table it masks has at most 53
/// columns, each named once, so the shift can't overflow, the mask is exact,
/// and `position` finds the column a name means.
#[test]
fn every_masked_field_table_fits_a_javascript_number_and_names_each_column_once() {
    let tables: [(&str, Vec<&str>); 5] = [
        (
            "evm block",
            EvmBlockField::VARIANTS.iter().map(|f| f.name()).collect(),
        ),
        (
            "evm transaction",
            EvmTxField::VARIANTS.iter().map(|f| f.name()).collect(),
        ),
        (
            "svm block",
            SvmBlockField::VARIANTS.iter().map(|f| f.name()).collect(),
        ),
        (
            "svm transaction",
            SvmTxField::VARIANTS.iter().map(|f| f.name()).collect(),
        ),
        (
            "fuel block",
            FuelBlockField::VARIANTS.iter().map(|f| f.name()).collect(),
        ),
    ];
    let violations: Vec<String> = tables
        .iter()
        .filter(|(_, names)| {
            names.len() > 53 || names.iter().collect::<HashSet<_>>().len() != names.len()
        })
        .map(|(table, names)| format!("{table}: {} columns", names.len()))
        .collect();
    assert_eq!(violations, Vec::<String>::new());
}
