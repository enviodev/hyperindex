//! Executable proofs (and counterexamples) of the invariants the address store
//! and `registration_start_block` rely on without a type to enforce them. Ids
//! name the invariants in the audit report.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet};

use proptest::prelude::*;

use super::columns::{Entries, Id, KeyIndex};
use super::*;
use crate::registration_start_block::has_started;

const CONTRACTS: [&str; 3] = ["A", "B", "C"];
const STARTS: [Option<i64>; 3] = [None, Some(4), Some(2)];
const DEPENDS: [bool; 3] = [true, true, false];
const ADDRESS_DOMAIN: u8 = 6;

fn evm_address(a: u8) -> String {
    format!("0x{}{a:02x}", "0".repeat(38))
}

fn evm_key(a: u8) -> Vec<u8> {
    let mut key = vec![0u8; 20];
    key[19] = a;
    key
}

fn three_contract_store() -> AddressStore {
    AddressStore::with_ecosystem(
        Ecosystem::Evm,
        (0..3)
            .map(|c| AddressStoreContract {
                name: CONTRACTS[c].to_string(),
                start_block: STARTS[c],
                depends_on_addresses: DEPENDS[c],
            })
            .collect(),
    )
    .unwrap()
}

fn registration(a: u8, c: u32, block: i64) -> AddressRegistration {
    AddressRegistration {
        address: evm_address(a),
        contract_name: CONTRACTS[c as usize].to_string(),
        registration_block: block,
    }
}

fn effective(block: i64, c: u32) -> i64 {
    block.max(0).max(STARTS[c as usize].unwrap_or(0).max(0))
}

// ---------------------------------------------------------------------------
// Reference model of the store: one live registration per (address, contract),
// the earliest seen, with its persistence state.

#[derive(Clone, Copy, Debug)]
struct ModelReg {
    block: i64,
    written: bool,
}

#[derive(Clone, Default, Debug)]
struct Model {
    live: BTreeMap<(u8, u32), ModelReg>,
    /// Registration order, as `unwritten` keeps it.
    pending: Vec<(u8, u32)>,
}

impl Model {
    /// `None`: the registration would retire an entry already written, which
    /// the store assumes never happens (I8); the caller skips it.
    fn register(&mut self, a: u8, c: u32, block: i64) -> Option<RegistrationVerdict> {
        if let Some(existing) = self.live.get(&(a, c)) {
            if block >= existing.block {
                return Some(RegistrationVerdict::Duplicate);
            }
            if existing.written {
                return None;
            }
            self.pending.retain(|&pair| pair != (a, c));
        }
        self.live.insert(
            (a, c),
            ModelReg {
                block,
                written: false,
            },
        );
        self.pending.push((a, c));
        Some(RegistrationVerdict::Added {
            fetchable: DEPENDS[c as usize],
        })
    }

    fn drain(&mut self, to: i64) -> Vec<(Vec<u8>, u32, i64)> {
        let mut drained = Vec::new();
        let live = &mut self.live;
        self.pending.retain(|&pair| {
            let reg = live.get_mut(&pair).unwrap();
            if reg.block > to {
                return true;
            }
            reg.written = true;
            drained.push((evm_key(pair.0), pair.1, reg.block));
            false
        });
        drained
    }

    fn rollback(&mut self, target: i64) -> BTreeSet<(Vec<u8>, u32)> {
        let mut reported = BTreeSet::new();
        self.live.retain(|&(a, c), reg| {
            if reg.block <= target {
                return true;
            }
            if reg.written {
                reported.insert((evm_key(a), c));
            }
            false
        });
        let live = &self.live;
        self.pending.retain(|pair| live.contains_key(pair));
        reported
    }

    fn set_addresses(&self, c: u32) -> Vec<String> {
        let mut rows: Vec<(i64, u8)> = self
            .live
            .iter()
            .filter(|((_, contract), _)| *contract == c)
            .map(|(&(a, _), reg)| (effective(reg.block, c), a))
            .collect();
        rows.sort_unstable();
        rows.into_iter().map(|(_, a)| evm_address(a)).collect()
    }
}

/// Everything the store answers, compared with the model after every step.
fn assert_agrees(store: &AddressStore, model: &Model) {
    {
        let inner = store.inner.read();
        for a in 0..ADDRESS_DOMAIN {
            for c in 0..3u32 {
                let key = evm_key(a);
                let observed = inner
                    .live_id_for(&key, c)
                    .map(|id| inner.entries.registration_block(id));
                let expected = model.live.get(&(a, c)).map(|reg| reg.block);
                assert_eq!(observed, expected, "I2/I3/I4: live entry of ({a}, {c})");
                let gate: Vec<bool> = (-1..=12).map(|b| inner.is_indexed_at(&key, c, b)).collect();
                let expected_gate: Vec<bool> = (-1..=12)
                    .map(|b| expected.is_some_and(|block| effective(block, c) <= b))
                    .collect();
                assert_eq!(gate, expected_gate, "I9: gate of ({a}, {c})");
            }
        }
        // I6: every pending id is live, once, in id order.
        let unwritten = inner.unwritten.clone();
        assert!(unwritten.iter().all(|&id| !inner.entries.is_dead(id)));
        assert!(unwritten.windows(2).all(|pair| pair[0] < pair[1]));
    }
    for c in 0..3u32 {
        let name = CONTRACTS[c as usize].to_string();
        let set = store.make_set(name.clone(), None);
        let expected_count = model.live.keys().filter(|(_, cc)| *cc == c).count();
        assert_eq!(
            (
                store.contract_count(name.clone()),
                set.addresses(),
                store.contract_addresses(name.clone(), false),
                set.holds_every_address_of(&name),
            ),
            (
                expected_count as i64,
                model.set_addresses(c),
                model.set_addresses(c),
                true
            ),
            "I5/I10: contract {c}"
        );
    }
    assert_eq!(store.size(), model.live.len() as i64, "I5: size");
    assert_eq!(
        store.pending_count(),
        model.pending.len() as i64,
        "I6: pending"
    );
    let dynamic: Vec<String> = (0..3u32)
        .filter(|&c| {
            model
                .live
                .iter()
                .any(|(&(_, cc), reg)| cc == c && reg.block != -1)
        })
        .map(|c| CONTRACTS[c as usize].to_string())
        .collect();
    assert_eq!(store.dynamic_contract_names(), dynamic, "dynamic names");
}

#[derive(Clone, Debug)]
enum StoreOp {
    Register(Vec<(u8, u32, i64)>),
    Drain(i64),
    Rollback(i64),
}

fn store_op() -> impl Strategy<Value = StoreOp> {
    prop_oneof![
        5 => proptest::collection::vec((0..ADDRESS_DOMAIN, 0..3u32, 0..10i64), 0..5)
            .prop_map(StoreOp::Register),
        2 => (0..10i64).prop_map(StoreOp::Drain),
        2 => (-1..10i64).prop_map(StoreOp::Rollback),
    ]
}

/// Seeded rows: unique (address, contract), as the table's primary key keeps them.
fn seed_rows() -> impl Strategy<Value = Vec<(u8, u32, i64)>> {
    proptest::collection::btree_map((0..ADDRESS_DOMAIN, 0..3u32), -1..10i64, 0..6)
        .prop_map(|rows| rows.into_iter().map(|((a, c), b)| (a, c, b)).collect())
}

fn seed(store: &AddressStore, model: &mut Model, rows: &[(u8, u32, i64)]) {
    let bytes: Vec<u8> = rows.iter().flat_map(|&(a, _, _)| evm_key(a)).collect();
    let lengths = vec![20u32; rows.len()];
    let contract_ids: Vec<u32> = rows.iter().map(|&(_, c, _)| c).collect();
    let blocks: Vec<i64> = rows.iter().map(|&(_, _, b)| b).collect();
    let rejected = store
        .seed_columns(&bytes, &lengths, &contract_ids, &blocks)
        .unwrap();
    assert!(rejected.is_empty());
    for &(a, c, b) in rows {
        model.live.insert(
            (a, c),
            ModelReg {
                block: b,
                written: true,
            },
        );
    }
}

fn apply(store: &AddressStore, model: &mut Model, op: &StoreOp) {
    match op {
        StoreOp::Register(regs) => {
            let mut batch = Vec::new();
            let mut expected = Vec::new();
            let mut added_here: BTreeSet<(u8, u32)> = BTreeSet::new();
            for &(a, c, b) in regs {
                if let Some(verdict) = model.register(a, c, b) {
                    if matches!(verdict, RegistrationVerdict::Added { .. }) {
                        added_here.insert((a, c));
                    }
                    batch.push(registration(a, c, b));
                    expected.push(verdict);
                }
            }
            let cursor = store.next_id();
            assert_eq!(store.register_batch(batch).unwrap(), expected, "verdicts");
            // I7: a cursor taken before the batch selects exactly its live additions.
            for c in 0..3u32 {
                let set = store.make_set(
                    CONTRACTS[c as usize].to_string(),
                    Some(MakeSetOptions {
                        min_id: Some(cursor),
                        ..MakeSetOptions::default()
                    }),
                );
                let mut rows: Vec<(i64, u8)> = model
                    .live
                    .iter()
                    .filter(|((a, cc), _)| *cc == c && added_here.contains(&(*a, *cc)))
                    .map(|(&(a, _), reg)| (effective(reg.block, c), a))
                    .collect();
                rows.sort_unstable();
                let expected: Vec<String> = rows.into_iter().map(|(_, a)| evm_address(a)).collect();
                assert_eq!(set.addresses(), expected, "I7: cursor set of {c}");
            }
        }
        StoreOp::Drain(to) => {
            let observed: Vec<(Vec<u8>, u32, i64)> = store
                .drain_for_write(*to)
                .into_iter()
                .map(|d| (d.address, d.contract_id, d.registration_block))
                .collect();
            assert_eq!(observed, model.drain(*to), "I6: drain");
        }
        StoreOp::Rollback(target) => {
            let observed: Vec<(Vec<u8>, u32)> = store
                .rollback(*target)
                .into_iter()
                .map(|r| (r.address, r.contract_id))
                .collect();
            let observed_set: BTreeSet<_> = observed.iter().cloned().collect();
            assert_eq!(
                observed.len(),
                observed_set.len(),
                "I11: rollback reports once"
            );
            assert_eq!(
                observed_set,
                model.rollback(*target),
                "I11: rollback report"
            );
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// I2-I11: random seeds, batches, drains and rollbacks agree with the model
    /// after every step.
    #[test]
    fn store_agrees_with_reference_model(
        rows in seed_rows(),
        ops in proptest::collection::vec(store_op(), 0..25),
    ) {
        let store = three_contract_store();
        let mut model = Model::default();
        seed(&store, &mut model, &rows);
        assert_agrees(&store, &model);
        for op in &ops {
            apply(&store, &mut model, op);
            assert_agrees(&store, &model);
        }
    }

    /// I12: registering only above B and rolling back to B restores every live
    /// registration, and reports exactly the additions a drain wrote.
    #[test]
    fn registering_above_b_then_rolling_back_to_b_is_identity(
        rows in seed_rows(),
        history in proptest::collection::vec(store_op(), 0..10),
        b in 0..10i64,
        above in proptest::collection::vec((0..ADDRESS_DOMAIN, 0..3u32, 1..6i64), 0..6),
        drain_between in any::<bool>(),
    ) {
        let store = three_contract_store();
        let mut model = Model::default();
        seed(&store, &mut model, &rows);
        for op in &history {
            apply(&store, &mut model, op);
        }
        apply(&store, &mut model, &StoreOp::Rollback(b));
        let snapshot: BTreeMap<(u8, u32), i64> =
            model.live.iter().map(|(&k, reg)| (k, reg.block)).collect();
        let regs: Vec<AddressRegistration> =
            above.iter().map(|&(a, c, d)| registration(a, c, b + d)).collect();
        store.register_batch(regs).unwrap();
        let written: BTreeSet<(Vec<u8>, u32)> = if drain_between {
            store.drain_for_write(i64::from(i32::MAX))
                .into_iter()
                .filter(|d| d.registration_block > b)
                .map(|d| (d.address, d.contract_id))
                .collect()
        } else {
            BTreeSet::new()
        };
        let reported: BTreeSet<(Vec<u8>, u32)> = store
            .rollback(b)
            .into_iter()
            .map(|r| (r.address, r.contract_id))
            .collect();
        let inner = store.inner.read();
        let mut live = BTreeMap::new();
        for a in 0..ADDRESS_DOMAIN {
            for c in 0..3u32 {
                if let Some(id) = inner.live_id_for(&evm_key(a), c) {
                    live.insert((a, c), inner.entries.registration_block(id));
                }
            }
        }
        prop_assert_eq!((live, reported), (snapshot, written));
    }
}

// ---------------------------------------------------------------------------
// I1/I2: the columns and the key index against a model, below the store.

#[derive(Clone, Debug)]
enum IndexOp {
    Insert(usize),
    /// Removes the n-th live id (mod the live count).
    Remove(usize),
}

fn varying_key(k: usize) -> Vec<u8> {
    let mut key = vec![b'k'; k % 7 + 1];
    key.extend_from_slice(k.to_string().as_bytes());
    key
}

fn fixed_key(k: usize) -> Vec<u8> {
    let mut key = vec![0u8; 20];
    key[0] = (k % 251) as u8;
    key[19] = (k / 251) as u8;
    key
}

fn check_index(fixed: bool, domain: usize, ops: &[IndexOp]) {
    let key_of = |k: usize| if fixed { fixed_key(k) } else { varying_key(k) };
    let mut entries = Entries::new(fixed.then_some(20));
    let mut index = KeyIndex::default();
    // Per id: its key and whether it is live.
    let mut model: Vec<(usize, bool)> = Vec::new();
    for op in ops {
        match *op {
            IndexOp::Insert(k) => {
                let k = k % domain;
                let id = entries.push(&key_of(k), 0, 0);
                assert_eq!(id as usize, model.len());
                index.insert(id, &entries);
                model.push((k, true));
            }
            IndexOp::Remove(n) => {
                let live: Vec<usize> = (0..model.len()).filter(|&i| model[i].1).collect();
                if live.is_empty() {
                    continue;
                }
                let id = live[n % live.len()] as Id;
                index.remove(id, &entries);
                entries.kill(id);
                model[id as usize].1 = false;
            }
        }
        // I1: columns read back what was pushed, ids are dense.
        assert_eq!(entries.len(), model.len());
        assert_eq!(
            entries.ids().collect::<Vec<_>>(),
            (0..model.len() as Id).collect::<Vec<_>>()
        );
        for (id, &(k, alive)) in model.iter().enumerate() {
            assert_eq!(
                (entries.key(id as Id), entries.is_dead(id as Id)),
                (key_of(k).as_slice(), !alive)
            );
        }
        // I2: the chain from the head is exactly the key's live ids, newest first.
        for k in 0..domain {
            let mut chain = Vec::new();
            let mut cursor = index.head(&key_of(k), &entries);
            while let Some(id) = cursor {
                chain.push(id);
                assert!(chain.len() <= model.len(), "cycle in the next chain");
                cursor = index.next(id);
            }
            let expected: Vec<Id> = (0..model.len())
                .rev()
                .filter(|&i| model[i] == (k, true))
                .map(|i| i as Id)
                .collect();
            assert_eq!(chain, expected, "key {k}");
        }
    }
}

fn index_ops() -> impl Strategy<Value = Vec<IndexOp>> {
    proptest::collection::vec(
        prop_oneof![
            3 => any::<usize>().prop_map(IndexOp::Insert),
            2 => any::<usize>().prop_map(IndexOp::Remove),
        ],
        0..160,
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_500))]

    #[test]
    fn key_index_agrees_with_model_fixed_width(domain in 1..80usize, ops in index_ops()) {
        check_index(true, domain, &ops);
    }

    #[test]
    fn key_index_agrees_with_model_varying_width(domain in 1..80usize, ops in index_ops()) {
        check_index(false, domain, &ops);
    }
}

// ---------------------------------------------------------------------------
// I13: every set stays in strict set order; merge is a union that collapses
// equal sort keys onto the live id.

#[derive(Clone, Debug)]
enum SetOp {
    Register(Vec<(u8, u32, i64)>),
    Rollback(i64),
    MakeSet(
        u32,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        bool,
    ),
    Merge(usize, usize),
    Slice(usize, i64, Option<i64>),
    FilterContracts(usize, u32),
    FilterBlock(usize, i64),
}

fn set_op() -> impl Strategy<Value = SetOp> {
    let opt = |r: std::ops::Range<i64>| proptest::option::of(r);
    prop_oneof![
        3 => proptest::collection::vec((0..ADDRESS_DOMAIN, 0..3u32, 0..10i64), 0..5)
            .prop_map(SetOp::Register),
        1 => (-1..10i64).prop_map(SetOp::Rollback),
        3 => (0..3u32, opt(-1..12), opt(-1..12), opt(-1..4), opt(-1..4), any::<bool>())
            .prop_map(|(c, f, t, o, l, cursor)| SetOp::MakeSet(c, f, t, o, l, cursor)),
        4 => (any::<usize>(), any::<usize>()).prop_map(|(i, j)| SetOp::Merge(i, j)),
        1 => (any::<usize>(), -1..4i64, opt(-1..4)).prop_map(|(i, o, l)| SetOp::Slice(i, o, l)),
        1 => (any::<usize>(), 0..3u32).prop_map(|(i, c)| SetOp::FilterContracts(i, c)),
        1 => (any::<usize>(), -1..10i64).prop_map(|(i, b)| SetOp::FilterBlock(i, b)),
    ]
}

fn assert_set_order(store: &AddressStore, set: &AddressSet) {
    let inner = store.inner.read();
    let keys: Vec<_> = set.ids.iter().map(|&id| inner.sort_key(id)).collect();
    assert!(
        keys.windows(2).all(|pair| pair[0] < pair[1]),
        "I13: strict set order"
    );
    drop(inner);
    let groups: Vec<(i64, i64)> = set
        .start_block_groups()
        .into_iter()
        .map(|g| (g.start_block, g.count))
        .collect();
    assert!(
        groups.windows(2).all(|pair| pair[0].0 < pair[1].0),
        "I13: groups ascend"
    );
    assert_eq!(groups.iter().map(|g| g.1).sum::<i64>(), set.size());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    #[test]
    fn sets_stay_sorted_and_merge_is_a_live_preferring_union(
        ops in proptest::collection::vec(set_op(), 0..30),
    ) {
        let store = three_contract_store();
        let mut sets: Vec<AddressSet> = vec![store.empty_set()];
        let mut cursor = 0;
        for op in ops {
            let pick = |i: usize| sets[i % sets.len()].clone();
            let made = match op {
                SetOp::Register(regs) => {
                    cursor = store.next_id();
                    store
                        .register_batch(regs.iter().map(|&(a, c, b)| registration(a, c, b)).collect())
                        .unwrap();
                    None
                }
                SetOp::Rollback(b) => {
                    store.rollback(b);
                    None
                }
                SetOp::MakeSet(c, from, to, offset, limit, use_cursor) => Some(store.make_set(
                    CONTRACTS[c as usize].to_string(),
                    Some(MakeSetOptions {
                        min_id: use_cursor.then_some(cursor),
                        from_start_block: from,
                        to_start_block: to,
                        offset,
                        limit,
                    }),
                )),
                SetOp::Merge(i, j) => {
                    let (left, right) = (pick(i), pick(j));
                    let merged = left.merge(&right);
                    let inner = store.inner.read();
                    let mut expected: BTreeMap<_, Vec<Id>> = BTreeMap::new();
                    for &id in left.ids.iter().chain(right.ids.iter()) {
                        let ids = expected.entry(inner.sort_key(id)).or_default();
                        if !ids.contains(&id) {
                            ids.push(id);
                        }
                    }
                    let observed: Vec<_> = merged.ids.iter().map(|&id| inner.sort_key(id)).collect();
                    prop_assert_eq!(&observed, &expected.keys().cloned().collect::<Vec<_>>());
                    for &id in merged.ids.iter() {
                        let candidates = &expected[&inner.sort_key(id)];
                        let any_live = candidates.iter().any(|&c| !inner.entries.is_dead(c));
                        prop_assert!(!any_live || !inner.entries.is_dead(id), "merge kept a dead id over a live one");
                    }
                    drop(inner);
                    Some(merged)
                }
                SetOp::Slice(i, offset, limit) => Some(pick(i).slice(offset, limit)),
                SetOp::FilterContracts(i, c) => {
                    Some(pick(i).filter_by_contracts(vec![CONTRACTS[c as usize].to_string()]))
                }
                SetOp::FilterBlock(i, b) => Some(pick(i).filter_by_registration_block(b)),
            };
            if let Some(set) = made {
                sets.push(set);
            }
            for set in &sets {
                assert_set_order(&store, set);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Exhaustive checks over small domains.

/// I14: `apply_window` is the clamped slice `[offset, offset + limit)`.
#[test]
fn apply_window_is_the_clamped_slice_exhaustive() {
    for len in 0..7u32 {
        let ids: Vec<Id> = (0..len).collect();
        for offset in -2..9i64 {
            for limit in std::iter::once(None).chain((-2..9i64).map(Some)) {
                let start = offset.max(0) as usize;
                let end = limit.map_or(usize::MAX, |l| start + l.max(0) as usize);
                let expected: Vec<Id> = ids
                    .iter()
                    .copied()
                    .enumerate()
                    .filter(|&(i, _)| i >= start && i < end)
                    .map(|(_, id)| id)
                    .collect();
                assert_eq!(apply_window(&ids, Some(offset), limit), expected);
            }
        }
    }
}

/// I15: a block `check_registration_block` admits survives the i32 column
/// unchanged; every other block is refused before anything is applied.
#[test]
fn registration_blocks_round_trip_through_the_i32_column_exhaustive() {
    let blocks = [
        i64::MIN,
        -2,
        -1,
        0,
        1,
        i64::from(i32::MAX) - 1,
        i64::from(i32::MAX),
        i64::from(i32::MAX) + 1,
        i64::from(u32::MAX),
        i64::MAX,
    ];
    let observed: Vec<Option<i64>> = blocks
        .iter()
        .map(|&block| {
            let store = three_contract_store();
            store
                .register_batch(vec![registration(1, 0, 0), registration(2, 0, block)])
                .ok()
                .map(|_| {
                    store
                        .drain_for_write(i64::MAX)
                        .into_iter()
                        .find(|d| d.address == evm_key(2))
                        .unwrap()
                        .registration_block
                })
                .or_else(|| {
                    assert_eq!(store.size(), 0, "a refused batch applied nothing");
                    None
                })
        })
        .collect();
    let expected: Vec<Option<i64>> = blocks
        .iter()
        .map(|&b| (-1..=i64::from(i32::MAX)).contains(&b).then_some(b))
        .collect();
    assert_eq!(observed, expected);
}

/// I16: an effective start block is the largest of 0, the registration block
/// and the contract start block, so a config address (-1) starts at the
/// contract's start and nothing starts below 0.
#[test]
fn effective_start_block_is_the_max_exhaustive() {
    for registration_block in -1..=20i64 {
        for contract_start in 0..=20i64 {
            let e = derive_effective_start_block(registration_block, contract_start);
            assert!(e >= 0 && e >= registration_block && e >= contract_start);
            assert!(e == contract_start || e == registration_block.max(0));
        }
    }
}

/// I17: `has_started` is inclusive and monotone in the block, and the store's
/// contract-wide gate (contract start = min of its registrations' starts, `None`
/// if any is unrestricted, as `indexer/runtime.rs` derives it) never rejects
/// what a registration's own start block accepts for a config address.
#[test]
fn has_started_and_the_store_gate_agree_exhaustive() {
    let starts = [None, Some(-3), Some(0), Some(3), Some(7)];
    for a in starts {
        for b in starts {
            let contract_start = if a.is_none() || b.is_none() {
                None
            } else {
                a.min(b)
            };
            let store = AddressStore::with_ecosystem(
                Ecosystem::Evm,
                vec![AddressStoreContract {
                    name: "A".to_string(),
                    start_block: contract_start,
                    depends_on_addresses: true,
                }],
            )
            .unwrap();
            store.register_batch(vec![registration(1, 0, -1)]).unwrap();
            let inner = store.inner.read();
            let mut previous = (false, false);
            for block in 0..=10i64 {
                let gate = inner.is_indexed_at(&evm_key(1), 0, block);
                let own = (has_started(a, block), has_started(b, block));
                assert_eq!(has_started(a, block), a.is_none_or(|s| block >= s));
                assert!(own.0 >= previous.0 && own.1 >= previous.1, "monotone");
                assert!(
                    !(own.0 || own.1) || gate,
                    "gate rejects what a registration accepts"
                );
                assert_eq!(gate, own.0 || own.1, "gate is exactly the union");
                previous = own;
            }
        }
    }
}

/// I1: the dead bitset grows a word every 64 rows and marks exactly the killed ids.
#[test]
fn dead_bitset_marks_exactly_the_killed_ids_exhaustive() {
    for n in 0..=200u32 {
        let mut entries = Entries::new(Some(20));
        for id in 0..n {
            assert_eq!(entries.push(&fixed_key(id as usize), 0, 0), id);
        }
        for id in (0..n).filter(|id| id % 3 == 0 || id % 64 == 63) {
            entries.kill(id);
        }
        let dead: Vec<bool> = (0..n).map(|id| entries.is_dead(id)).collect();
        let expected: Vec<bool> = (0..n).map(|id| id % 3 == 0 || id % 64 == 63).collect();
        assert_eq!(dead, expected);
    }
}

/// I18: contract ids fit the store's u16 column up to the bound it checks.
#[test]
fn contract_idx_round_trips_through_the_u16_column_at_the_bound() {
    let contracts = |n: usize| -> Vec<AddressStoreContract> {
        (0..n)
            .map(|i| AddressStoreContract {
                name: format!("C{i}"),
                start_block: None,
                depends_on_addresses: true,
            })
            .collect()
    };
    assert!(AddressStore::with_ecosystem(Ecosystem::Evm, contracts(65_536)).is_err());
    let store = AddressStore::with_ecosystem(Ecosystem::Evm, contracts(65_535)).unwrap();
    store
        .register_batch(vec![AddressRegistration {
            address: evm_address(1),
            contract_name: "C65534".to_string(),
            registration_block: 3,
        }])
        .unwrap();
    let drained: Vec<u32> = store
        .drain_for_write(10)
        .into_iter()
        .map(|d| d.contract_id)
        .collect();
    assert_eq!(drained, vec![65_534]);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// I19: `address_key` inverts `address_string` and `shown_address_string`,
    /// so rendering a key and reading it back can't fork the identity.
    #[test]
    fn address_keys_round_trip(key in proptest::array::uniform20(any::<u8>()), fuel in proptest::array::uniform32(any::<u8>())) {
        prop_assert_eq!(
            (
                address_key(Ecosystem::Evm, &address_string(Ecosystem::Evm, &key)).map(|k| k.to_vec()),
                address_key(Ecosystem::Evm, &shown_address_string(Ecosystem::Evm, true, &key)).map(|k| k.to_vec()),
                address_key(Ecosystem::Fuel, &address_string(Ecosystem::Fuel, &fuel)).map(|k| k.to_vec()),
            ),
            (Some(key.to_vec()), Some(key.to_vec()), Some(fuel.to_vec())),
        );
    }
}

// ---------------------------------------------------------------------------
// Counterexamples: each assertion states the invariant and fails today.

/// I8: "the retired entry can't have been written yet" (mod.rs register_one).
#[test]
#[ignore = "counterexample: a written registration retired by an earlier one is never reported by rollback"]
fn written_registration_retired_by_an_earlier_one_is_reported_by_rollback() {
    let store = three_contract_store();
    store.register_batch(vec![registration(1, 0, 30)]).unwrap();
    // The batch covering block 30 writes the row.
    assert_eq!(store.drain_for_write(30).len(), 1);
    // A partition behind it then finds the same address registered at 10.
    store.register_batch(vec![registration(1, 0, 10)]).unwrap();
    // Rolling back below both: the database still holds the row at 30.
    let reported: Vec<(Vec<u8>, u32)> = store
        .rollback(5)
        .into_iter()
        .map(|r| (r.address, r.contract_id))
        .collect();
    assert_eq!(reported, vec![(evm_key(1), 0)]);
}

/// I18': the store admits contract ids up to 65534, but `envio_addresses`
/// stores them as SMALLINT (storage/postgres/internal.rs:526).
#[test]
#[ignore = "counterexample: a contract id above i16::MAX drains for a SMALLINT column"]
fn drained_contract_ids_fit_the_smallint_column() {
    let store = AddressStore::with_ecosystem(
        Ecosystem::Evm,
        (0..32_769)
            .map(|i| AddressStoreContract {
                name: format!("C{i:05}"),
                start_block: None,
                depends_on_addresses: true,
            })
            .collect(),
    )
    .unwrap();
    store
        .register_batch(vec![AddressRegistration {
            address: evm_address(1),
            contract_name: "C32768".to_string(),
            registration_block: 3,
        }])
        .unwrap();
    let drained = store.drain_for_write(10);
    assert!(drained.iter().all(|d| i16::try_from(d.contract_id).is_ok()));
}

/// I4': "an address is kept from its earliest registration, whatever order
/// registrations arrive in" does not hold for seeded rows: seeding keeps the
/// first row seen.
#[test]
#[ignore = "counterexample: seeding the same pair at 30 then 10 keeps 30, not the earliest"]
fn seeding_keeps_the_earliest_registration() {
    let store = three_contract_store();
    let key = evm_key(1);
    let bytes: Vec<u8> = [key.clone(), key.clone()].concat();
    store
        .seed_columns(&bytes, &[20, 20], &[0, 0], &[30, 10])
        .unwrap();
    let inner = store.inner.read();
    let block = inner
        .live_id_for(&key, 0)
        .map(|id| inner.entries.registration_block(id));
    assert_eq!(block, Some(10));
}

/// I20: every stored key is one `address_key` could produce. SVM seeding
/// admits an empty key that registration refuses as invalid.
#[test]
#[ignore = "counterexample: SVM seed_columns stores an empty key that address_key rejects"]
fn seeded_keys_are_valid_address_keys() {
    let store = AddressStore::with_ecosystem(
        Ecosystem::Svm,
        vec![AddressStoreContract {
            name: "A".to_string(),
            start_block: None,
            depends_on_addresses: true,
        }],
    )
    .unwrap();
    let seeded = store.seed_columns(&[], &[0], &[0], &[-1]);
    assert!(seeded.is_err(), "an empty SVM key was seeded");
}
