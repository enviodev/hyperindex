//! Implicit invariants of the fetch planning (`fetch_state`,
//! `optimized_partitions`), each checked from the crate-level API against a
//! reference model: exhaustively over a small domain where that's feasible,
//! otherwise by proptest over random operation sequences (ticks, responses,
//! contract registrations, invalidations, rollbacks, new heads).
//!
//! A counterexample stays as an ignored test naming what it breaks.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    reason = "test models draw small bounded integers, so the casts are exact"
)]

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use indexmap::IndexSet;
use proptest::prelude::*;

use super::fetch_state::{
    EventRegistration, FetchState, MakeParams, NextQuery, Partition, PartitionId, PartitionRole,
    PendingQuery, Query, SeedRows, is_fetching, make_selection,
};
use super::optimized_partitions::{OptimizedPartitions, TOO_FAR_BLOCK_RANGE};
use crate::address_store::{AddressRegistration, AddressSet, AddressStore, AddressStoreContract};
use crate::chain_buffer::Ecosystem;

// ── Fixture ────────────────────────────────────────────────────────────────

/// Contracts of the fixture chain. `A` has config addresses, `B` and `C` only
/// ever get dynamic ones, `W` carries the wildcard event.
const CONTRACTS: [&str; 4] = ["A", "B", "C", "W"];
const ADDRESS_POOL: u64 = 6;

fn address_of(n: u64) -> String {
    format!("0x{n:040x}")
}

fn event_registrations(with_wildcard: bool, c_start_block: Option<i64>) -> Vec<EventRegistration> {
    let mut regs: Vec<EventRegistration> = ["A", "B", "C"]
        .iter()
        .zip(0u32..)
        .map(|(name, index)| EventRegistration {
            index,
            contract_name: name.to_string(),
            depends_on_addresses: true,
            start_block: if *name == "C" { c_start_block } else { None },
        })
        .collect();
    if with_wildcard {
        regs.push(EventRegistration {
            index: 3,
            contract_name: "W".to_string(),
            depends_on_addresses: false,
            start_block: None,
        });
    }
    regs
}

fn new_store() -> AddressStore {
    AddressStore::with_ecosystem(
        Ecosystem::Evm,
        CONTRACTS
            .iter()
            .map(|name| AddressStoreContract {
                name: name.to_string(),
                start_block: None,
                depends_on_addresses: *name != "W",
            })
            .collect(),
    )
    .unwrap()
}

#[derive(Clone, Debug)]
struct Config {
    config_addresses: u64,
    /// Config addresses of `B`, which a registration then makes dynamic.
    config_b_addresses: u64,
    /// The start block of `C`'s event.
    c_start_block: Option<i64>,
    max_addr_in_partition: i64,
    client_filter_threshold: Option<i64>,
    block_lag: i64,
    end_block: Option<i64>,
    known_height: i64,
    with_wildcard: bool,
}

fn make_fetch_state(cfg: &Config, store: &AddressStore) -> FetchState {
    let mut bytes = Vec::new();
    let mut lengths = Vec::new();
    let mut contract_ids = Vec::new();
    let mut registration_blocks = Vec::new();
    for n in 0..cfg.config_addresses {
        bytes.extend_from_slice(&[0u8; 12]);
        bytes.extend_from_slice(&n.to_be_bytes());
        lengths.push(20);
        contract_ids.push(0);
        registration_blocks.push(-1);
    }
    for n in 0..cfg.config_b_addresses {
        bytes.extend_from_slice(&[0u8; 12]);
        bytes.extend_from_slice(&(100 + n).to_be_bytes());
        lengths.push(20);
        contract_ids.push(1);
        registration_blocks.push(-1);
    }
    FetchState::make(
        MakeParams {
            start_block: 0,
            end_block: cfg.end_block,
            on_event_registrations: event_registrations(cfg.with_wildcard, cfg.c_start_block),
            max_addr_in_partition: cfg.max_addr_in_partition,
            chain_id: 1,
            known_height: cfg.known_height,
            progress_block_number: -1,
            on_block_registrations: Vec::new(),
            on_transaction_registrations: Vec::new(),
            block_lag: cfg.block_lag,
            block_throttle: 0,
            first_event_block: None,
            client_filter_address_threshold: cfg.client_filter_threshold,
        },
        store,
        SeedRows {
            addresses: &bytes,
            lengths: &lengths,
            contract_ids: &contract_ids,
            registration_blocks: &registration_blocks,
        },
        &mut |_| {},
    )
    .unwrap()
}

/// Every (contract, address) pair a set holds.
fn pairs_of(set: &AddressSet) -> Vec<(String, String)> {
    set.contract_names()
        .into_iter()
        .flat_map(|contract_name| {
            set.filter_by_contracts(vec![contract_name.clone()])
                .addresses()
                .into_iter()
                .map(move |address| (contract_name.clone(), address))
        })
        .collect()
}

// ── Structural invariants ──────────────────────────────────────────────────

/// S1: `ids_in_asc_order` names every partition once, by frontier ascending
/// (`get_latest_fully_fetched_block` reads its first entry as the minimum).
/// S2: ids are unique and below `next_partition_index`.
/// S3: a pending queue is sorted by from_block, starts past the frontier,
/// holds disjoint ranges, and an unbounded query can only be its last.
/// S4: no retired partition lingers at its merge block with nothing owed.
fn check_structure(ops: &OptimizedPartitions) -> Result<(), String> {
    let entities: Vec<&Partition> = ops.entities().collect();
    let ids: BTreeSet<PartitionId> = entities.iter().map(|p| p.id).collect();
    let listed: BTreeSet<PartitionId> = ops.ids_in_asc_order.iter().copied().collect();
    if ids != listed || ops.ids_in_asc_order.len() != entities.len() {
        return Err(format!(
            "S1: ids_in_asc_order {:?} doesn't name the partitions {:?}",
            ops.ids_in_asc_order, ids
        ));
    }
    let frontiers: Vec<i64> = ops
        .ids_in_asc_order
        .iter()
        .map(|id| ops.get_unsafe(*id).latest_fetched_block)
        .collect();
    if frontiers.windows(2).any(|w| w[0] > w[1]) {
        return Err(format!("S1: ids_in_asc_order not ascending: {frontiers:?}"));
    }
    for p in &entities {
        if i64::from(p.id.0) >= ops.next_partition_index {
            return Err(format!(
                "S2: partition {} at or past next_partition_index {}",
                p.id, ops.next_partition_index
            ));
        }
        let mut previous_end: Option<i64> = Some(p.latest_fetched_block);
        for (idx, pq) in p.mut_pending_queries.iter().enumerate() {
            match previous_end {
                Some(end) if pq.from_block > end => {}
                _ => {
                    return Err(format!(
                        "S3: partition {} lfb {} queue overlaps at {idx}: {:?}",
                        p.id,
                        p.latest_fetched_block,
                        queue_of(p)
                    ));
                }
            }
            if idx == 0 && pq.fetched_block.is_some() && pq.from_block <= p.latest_fetched_block + 1
            {
                return Err(format!(
                    "S3: settled query at the frontier left unconsumed: {} {:?}",
                    p.latest_fetched_block,
                    queue_of(p)
                ));
            }
            if let (Some(to), Some(f)) = (pq.to_block, pq.fetched_block)
                && f > to
            {
                return Err(format!("S3: fetched past to_block: {:?}", queue_of(p)));
            }
            // A settled query claims only what it fetched: the rest of its
            // range is queried again by a gap-fill.
            previous_end = pq.fetched_block.or(pq.to_block);
        }
        if let Some(merge_block) = p.merge_block
            && p.latest_fetched_block >= merge_block
            && !is_fetching(p)
        {
            return Err(format!(
                "S4: partition {} lingers at merge block {merge_block} (lfb {})",
                p.id, p.latest_fetched_block
            ));
        }
    }
    Ok(())
}

fn queue_of(p: &Partition) -> Vec<(i64, Option<i64>, Option<i64>)> {
    p.mut_pending_queries
        .iter()
        .map(|pq| (pq.from_block, pq.to_block, pq.fetched_block))
        .collect()
}

/// S5: a query is non-empty, starts past its partition's frontier and stays
/// under the end block, the partition's merge block and, with a lag, the
/// lagged head.
fn check_query(fs: &FetchState, q: &Query) -> Result<(), String> {
    let p = fs.optimized_partitions.get_unsafe(q.partition_id);
    let head = fs.known_height - fs.block_lag;
    let bad = q.from_block <= p.latest_fetched_block
        || q.to_block.is_some_and(|to| to < q.from_block)
        || fs
            .end_block
            .is_some_and(|end| q.to_block.is_none_or(|to| to > end))
        || p.merge_block
            .is_some_and(|merge| q.to_block.is_none_or(|to| to > merge))
        || (fs.block_lag > 0 && q.to_block.is_none_or(|to| to > head))
        || q.items_est < 1;
    if bad {
        return Err(format!(
            "S5: bad query p{} [{}, {:?}] items {} (lfb {}, merge {:?}, end {:?}, head {head})",
            q.partition_id,
            q.from_block,
            q.to_block,
            q.items_est,
            p.latest_fetched_block,
            p.merge_block,
            fs.end_block
        ));
    }
    Ok(())
}

// ── Reference model ────────────────────────────────────────────────────────

/// What a fetched row is about: an event registration, and for an
/// address-dependent one the (contract, address) it matched.
type Key = (u32, Option<(String, String)>);

const MAX_BLOCK: usize = 4096;

struct Model {
    /// Live registrations, as the store keeps them: the earliest block.
    registrations: BTreeMap<(String, String), i64>,
    /// Blocks each key's rows have been fetched for and still sit in the buffer.
    fetched: HashMap<Key, Vec<bool>>,
    /// Queries in flight, with the keys each was dispatched to cover.
    in_flight: Vec<(Query, Vec<Key>)>,
    /// Each partition's frontier, last seen (reset by a rollback).
    frontiers: HashMap<PartitionId, i64>,
    buffer_block: i64,
}

impl Model {
    fn keys_of(&self, q: &Query) -> Vec<Key> {
        let pairs = pairs_of(&q.addresses);
        let mut keys = Vec::new();
        for reg in &q.selection.on_event_registrations {
            if !reg.depends_on_addresses {
                keys.push((reg.index, None));
                continue;
            }
            for (contract, address) in &pairs {
                if *contract == reg.contract_name {
                    keys.push((reg.index, Some((contract.clone(), address.clone()))));
                }
            }
            let client_filtered = q
                .selection
                .client_filtered_contracts
                .as_ref()
                .is_some_and(|names| names.contains(&reg.contract_name));
            if client_filtered {
                for (contract, address) in self.registrations.keys() {
                    if *contract == reg.contract_name {
                        keys.push((reg.index, Some((contract.clone(), address.clone()))));
                    }
                }
            }
        }
        keys
    }

    fn mark(&mut self, keys: &[Key], from: i64, to: i64) {
        for key in keys {
            let blocks = self
                .fetched
                .entry(key.clone())
                .or_insert_with(|| vec![false; MAX_BLOCK]);
            for b in from.max(0)..=to.min(MAX_BLOCK as i64 - 1) {
                blocks[b as usize] = true;
            }
        }
    }

    /// S6 (coverage): every row the buffer releases is in it. For each live
    /// key, every block from its start up to the buffer frontier was fetched
    /// by a query that asked for it.
    fn check_coverage(&self, fs: &FetchState, regs: &[EventRegistration]) -> Result<(), String> {
        let ready = fs.buffer_block_number();
        let mut required: Vec<(Key, i64)> = Vec::new();
        for reg in regs {
            if !reg.depends_on_addresses {
                required.push(((reg.index, None), 0));
                continue;
            }
            for ((contract, address), &block) in &self.registrations {
                if *contract == reg.contract_name {
                    required.push((
                        (reg.index, Some((contract.clone(), address.clone()))),
                        block.max(0).max(reg.start_block.unwrap_or(0)),
                    ));
                }
            }
        }
        for (key, start) in required {
            let blocks = self.fetched.get(&key);
            for b in start..=ready.min(MAX_BLOCK as i64 - 1) {
                if !blocks.is_some_and(|blocks| blocks[b as usize]) {
                    return Err(format!(
                        "S6: {key:?} (from {start}) missing block {b}, buffer frontier {ready}"
                    ));
                }
            }
        }
        Ok(())
    }

    /// S7: a partition's frontier and the buffer frontier never move back
    /// outside a rollback.
    fn check_monotonic(&mut self, fs: &FetchState) -> Result<(), String> {
        for p in fs.optimized_partitions.entities() {
            if let Some(&before) = self.frontiers.get(&p.id)
                && p.latest_fetched_block < before
            {
                return Err(format!(
                    "S7: partition {} frontier {before} -> {}",
                    p.id, p.latest_fetched_block
                ));
            }
            self.frontiers.insert(p.id, p.latest_fetched_block);
        }
        let ready = fs.buffer_block_number();
        if ready < self.buffer_block {
            return Err(format!(
                "S7: buffer frontier {} -> {ready}",
                self.buffer_block
            ));
        }
        self.buffer_block = ready;
        Ok(())
    }

    /// S8: every query in flight still has its partition and its pending
    /// entry, so its response lands somewhere.
    fn check_in_flight(&self, fs: &FetchState) -> Result<(), String> {
        for (q, _) in &self.in_flight {
            let found = fs
                .optimized_partitions
                .entities()
                .find(|p| p.id == q.partition_id)
                .is_some_and(|p| {
                    p.mut_pending_queries
                        .iter()
                        .any(|pq| pq.from_block == q.from_block && pq.fetched_block.is_none())
                });
            if !found {
                return Err(format!(
                    "S8: in-flight query p{} from {} has no pending entry",
                    q.partition_id, q.from_block
                ));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
enum Op {
    Tick {
        target: u16,
        items: u16,
        density: bool,
    },
    Respond {
        pick: u16,
        frac: u16,
        items: u16,
        register_at: Option<u16>,
    },
    Register {
        contract: u8,
        address: u8,
        backlog_pick: u16,
    },
    PopBacklog {
        backlog_pick: u16,
    },
    Invalidate,
    Rollback {
        below: u16,
    },
    NewHeight {
        delta: u16,
    },
}

fn op_strategy() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (any::<u16>(), 1u16..6000, any::<bool>())
            .prop_map(|(target, items, density)| Op::Tick { target, items, density }),
        5 => (any::<u16>(), any::<u16>(), 0u16..400, proptest::option::weighted(0.4, any::<u16>()))
            .prop_map(|(pick, frac, items, register_at)| Op::Respond { pick, frac, items, register_at }),
        2 => (0u8..3, 0u8..(ADDRESS_POOL as u8), any::<u16>())
            .prop_map(|(contract, address, backlog_pick)| Op::Register { contract, address, backlog_pick }),
        1 => any::<u16>().prop_map(|backlog_pick| Op::PopBacklog { backlog_pick }),
        1 => Just(Op::Invalidate),
        1 => (0u16..300).prop_map(|below| Op::Rollback { below }),
        1 => (0u16..400).prop_map(|delta| Op::NewHeight { delta }),
    ]
}

fn config_strategy() -> impl Strategy<Value = Config> {
    (
        0u64..4,
        1i64..4,
        proptest::option::of(1i64..5),
        prop_oneof![3 => Just(0i64), 1 => 1i64..5],
        proptest::option::weighted(0.2, 200i64..3000),
        prop_oneof![1 => Just(0i64), 6 => 50i64..2500],
        any::<bool>(),
        0u64..3,
        proptest::option::of(0i64..600),
    )
        .prop_map(
            |(
                config_addresses,
                max_addr_in_partition,
                client_filter_threshold,
                block_lag,
                end_block,
                known_height,
                with_wildcard,
                config_b_addresses,
                c_start_block,
            )| Config {
                config_b_addresses,
                c_start_block,
                // Something to fetch: a config address or the wildcard event.
                config_addresses: if with_wildcard {
                    config_addresses
                } else {
                    config_addresses.max(1)
                },
                max_addr_in_partition,
                client_filter_threshold,
                block_lag,
                end_block,
                known_height,
                with_wildcard,
            },
        )
}

fn pick<T>(items: &[T], n: u16) -> Option<&T> {
    (!items.is_empty()).then(|| &items[usize::from(n) % items.len()])
}

/// The chain's own reaction to a newer head (`ChainFetch::update_known_height`).
fn learn_height(fs: &mut FetchState, store: &AddressStore, known_height: i64) {
    let before = fs.known_height;
    fs.update_known_height(known_height);
    if fs.known_height > before && !fs.is_head_fetching && fs.is_within_head_fetching_distance() {
        fs.enter_head_fetching(store);
    }
}

struct Sim {
    store: AddressStore,
    fs: FetchState,
    model: Model,
    regs: Vec<EventRegistration>,
}

impl Sim {
    fn new(cfg: Config) -> Sim {
        let store = new_store();
        let fs = make_fetch_state(&cfg, &store);
        let mut registrations = BTreeMap::new();
        for n in 0..cfg.config_addresses {
            registrations.insert(("A".to_string(), address_of(n)), -1);
        }
        for n in 0..cfg.config_b_addresses {
            registrations.insert(("B".to_string(), address_of(100 + n)), -1);
        }
        let regs = event_registrations(cfg.with_wildcard, cfg.c_start_block);
        let mut sim = Sim {
            store,
            fs,
            model: Model {
                registrations,
                fetched: HashMap::new(),
                in_flight: Vec::new(),
                frontiers: HashMap::new(),
                buffer_block: i64::MIN,
            },
            regs,
        };
        sim.model.buffer_block = sim.fs.buffer_block_number();
        sim
    }

    fn head(&self) -> i64 {
        self.fs.known_height - self.fs.block_lag
    }

    fn tick(&mut self, target: i64, items: f64, density: Option<f64>) -> Result<(), String> {
        let ready = self.fs.buffer_block_number();
        if let NextQuery::Ready(queries) = self.fs.get_next_query(ready, target, items, density) {
            for q in &queries {
                check_query(&self.fs, q)?;
            }
            self.fs.start_fetching_queries(&queries)?;
            for q in queries {
                let keys = self.model.keys_of(&q);
                self.model.in_flight.push((q, keys));
            }
        }
        Ok(())
    }

    fn respond(
        &mut self,
        idx: usize,
        frac: u16,
        items: i64,
        register_at: Option<u16>,
    ) -> Result<(), String> {
        let (q, keys) = self.model.in_flight.remove(idx);
        let hi = match q.to_block {
            Some(to) => to,
            // A source may know a newer head than the chain does.
            None => q.from_block.max(self.fs.known_height + 40),
        };
        let f = q.from_block + (i64::from(frac) % (hi - q.from_block + 1));
        let registering: Vec<i64> = register_at
            .map(|n| q.from_block + i64::from(n) % (f - q.from_block + 1))
            .into_iter()
            .collect();
        self.model.mark(&keys, q.from_block, f);
        self.fs.handle_query_result(&q, f, items, &registering)?;
        let store = self.store.clone();
        let known_height = f.max(self.fs.known_height);
        learn_height(&mut self.fs, &store, known_height);
        Ok(())
    }

    fn register(&mut self, contract: &str, n: u64, block: i64) -> Result<(), String> {
        let claim_ceiling = self.fs.known_height.max(self.fs.highest_fetched_block());
        let address = address_of(n);
        self.fs.register_dynamic_contracts(
            &self.store,
            &mut |_| {},
            claim_ceiling,
            vec![AddressRegistration {
                address: address.clone(),
                contract_name: contract.to_string(),
                registration_block: block,
            }],
        )?;
        let entry = self
            .model
            .registrations
            .entry((contract.to_string(), address))
            .or_insert(block);
        *entry = (*entry).min(block);
        self.fs.pop_contract_register_backlog(&[block]);
        Ok(())
    }

    fn invalidate(&mut self) {
        self.fs.reset_pending_queries();
        self.model.in_flight.clear();
    }

    fn rollback(&mut self, target: i64) -> Result<(), String> {
        self.invalidate();
        self.fs.rollback(&self.store, target)?;
        self.model.registrations.retain(|_, block| *block <= target);
        #[expect(
            clippy::iter_over_hash_type,
            reason = "each value is cleared alike, in any order"
        )]
        for blocks in self.model.fetched.values_mut() {
            for b in (target + 1).max(0)..MAX_BLOCK as i64 {
                blocks[b as usize] = false;
            }
        }
        self.model.frontiers.clear();
        self.model.buffer_block = self.fs.buffer_block_number();
        Ok(())
    }

    fn apply(&mut self, op: &Op) -> Result<(), String> {
        match *op {
            Op::Tick {
                target,
                items,
                density,
            } => {
                let ready = self.fs.buffer_block_number();
                let ceiling = match self.fs.end_block {
                    Some(end) => end.min(self.head()),
                    None => self.head(),
                };
                let target = (ready + 1 + i64::from(target % 800)).min(ceiling.max(0));
                self.tick(target, f64::from(items), density.then_some(0.5))?;
            }
            Op::Respond {
                pick: n,
                frac,
                items,
                register_at,
            } => {
                if !self.model.in_flight.is_empty() {
                    let idx = usize::from(n) % self.model.in_flight.len();
                    self.respond(idx, frac, i64::from(items), register_at)?;
                }
            }
            Op::Register {
                contract,
                address,
                backlog_pick,
            } => {
                let backlog = self.fs.contract_register_backlog.clone();
                if let Some(&block) = pick(&backlog, backlog_pick) {
                    self.register(CONTRACTS[usize::from(contract)], u64::from(address), block)?;
                }
            }
            Op::PopBacklog { backlog_pick } => {
                let backlog = self.fs.contract_register_backlog.clone();
                if let Some(&block) = pick(&backlog, backlog_pick) {
                    self.fs.pop_contract_register_backlog(&[block]);
                }
            }
            Op::Invalidate => self.invalidate(),
            Op::Rollback { below } => {
                let target = (self.fs.buffer_block_number() - i64::from(below)).max(-1);
                self.rollback(target)?;
            }
            Op::NewHeight { delta } => {
                let store = self.store.clone();
                let known_height = (self.fs.known_height + i64::from(delta)).min(3000);
                learn_height(&mut self.fs, &store, known_height);
            }
        }
        Ok(())
    }

    fn check(&mut self) -> Result<(), String> {
        check_structure(&self.fs.optimized_partitions)?;
        self.model.check_in_flight(&self.fs)?;
        self.model.check_monotonic(&self.fs)?;
        self.model.check_coverage(&self.fs, &self.regs)
    }

    /// S9 (liveness): with every response landing whole and every
    /// contractRegister run done, the chain reaches its head.
    fn drain(&mut self) -> Result<(), String> {
        // A known height of 0 reads as no height yet: nothing is fetched.
        if self.head() <= 0 {
            let store = self.store.clone();
            let known_height = self.fs.block_lag + 1;
            learn_height(&mut self.fs, &store, known_height);
        }
        for _ in 0..3000 {
            let ceiling = match self.fs.end_block {
                Some(end) => end.min(self.head()),
                None => self.head(),
            };
            if self.fs.buffer_block_number() >= ceiling
                && self.model.in_flight.is_empty()
                && self.fs.contract_register_backlog.is_empty()
            {
                return Ok(());
            }
            let backlog = self.fs.contract_register_backlog.clone();
            self.fs.pop_contract_register_backlog(&backlog);
            if self.model.in_flight.is_empty() {
                self.tick(ceiling.max(0), 1e9, Some(0.5))?;
            } else {
                // Whole: to its to_block, or to the known height.
                let (q, _) = &self.model.in_flight[0];
                let hi = q
                    .to_block
                    .unwrap_or_else(|| q.from_block.max(self.fs.known_height + 40));
                let whole = q
                    .to_block
                    .unwrap_or_else(|| q.from_block.max(self.fs.known_height));
                let frac = u16::try_from(whole - q.from_block).map_err(|e| e.to_string())?;
                debug_assert!(whole <= hi);
                self.respond(0, frac, 1, None)?;
            }
            self.check()?;
        }
        Err(format!(
            "S9: stuck at {} below head {} with {} partitions, queues {:?}",
            self.fs.buffer_block_number(),
            self.head(),
            self.fs.partitions_count(),
            self.fs
                .optimized_partitions
                .entities()
                .map(|p| (p.id, p.latest_fetched_block, p.merge_block, queue_of(p)))
                .collect::<Vec<_>>()
        ))
    }
}

fn run(cfg: Config, ops: &[Op]) -> Result<(), String> {
    let mut sim = Sim::new(cfg);
    sim.check()?;
    for (step, op) in ops.iter().enumerate() {
        sim.apply(op)
            .map_err(|e| format!("step {step} {op:?}: {e}"))?;
        sim.check()
            .map_err(|e| format!("after step {step} {op:?}: {e}"))?;
    }
    sim.drain()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 3000, ..ProptestConfig::default() })]

    /// S1-S9 over random operation sequences.
    #[test]
    fn fetch_state_invariants_hold_over_random_operations(
        cfg in config_strategy(),
        ops in proptest::collection::vec(op_strategy(), 0..150),
    ) {
        if let Err(message) = run(cfg, &ops) {
            prop_assert!(false, "{}", message);
        }
    }
}

// ── OptimizedPartitions::make, exhaustively ────────────────────────────────

/// A partition of dynamic contract `B` (or a catch-up) over the given
/// addresses of `set`, at `lfb`, with an optional in-flight chunk.
fn partition(
    id: u32,
    role: PartitionRole,
    set: &AddressSet,
    addresses: &[i64],
    lfb: i64,
    chunk_to: Option<i64>,
) -> Partition {
    let addresses = addresses.iter().fold(set.slice(0, Some(0)), |acc, &i| {
        acc.merge(&set.slice(i, Some(1)))
    });
    Partition {
        id: PartitionId(id),
        role,
        latest_fetched_block: lfb,
        selection: Arc::new(make_selection(
            event_registrations(false, None),
            Vec::new(),
            Vec::new(),
            None,
        )),
        addresses,
        merge_block: None,
        mut_pending_queries: chunk_to
            .map(|to| PendingQuery {
                from_block: lfb + 1,
                to_block: Some(to),
                is_chunk: true,
                items_est: 1,
                fetched_block: None,
            })
            .into_iter()
            .collect(),
        source_range_capacity: 0,
        prev_source_range_capacity: 0,
        event_density: None,
        latest_source_range_capacity_update_block: 0,
    }
}

/// The blocks above `from` each address will still be fetched for: by a
/// partition holding it, past its frontier up to its merge block, or by an
/// in-flight query dispatched with it. Truncated at `horizon`.
fn future_coverage(partitions: &[Partition], horizon: i64) -> BTreeMap<String, Vec<(i64, i64)>> {
    let mut coverage: BTreeMap<String, Vec<(i64, i64)>> = BTreeMap::new();
    for p in partitions {
        let end = p.merge_block.unwrap_or(horizon).min(horizon);
        if p.latest_fetched_block < end {
            for address in p.addresses.addresses() {
                coverage
                    .entry(address)
                    .or_default()
                    .push((p.latest_fetched_block + 1, end));
            }
        }
    }
    coverage
}

/// The first block of `wanted` none of `have` covers.
fn first_uncovered(wanted: &[(i64, i64)], have: &[(i64, i64)]) -> Option<i64> {
    for &(start, end) in wanted {
        let mut block = start;
        while block <= end {
            match have
                .iter()
                .filter(|&&(from, to)| from <= block && block <= to)
                .map(|&(_, to)| to)
                .max()
            {
                Some(to) => block = to + 1,
                None => return Some(block),
            }
        }
    }
    None
}

/// M1: make preserves each address's future coverage (union of addresses and
/// the blocks still to fetch for them), never moves a frontier back, keeps
/// every in-flight query on a partition with the same id, addresses and
/// queue, and leaves no idle partition past max_addr_in_partition.
#[test]
fn make_preserves_coverage_exhaustively() {
    let store = new_store();
    store
        .register_batch(
            (0..4)
                .map(|n| AddressRegistration {
                    address: address_of(n),
                    contract_name: "B".to_string(),
                    registration_block: 1,
                })
                .collect(),
        )
        .unwrap();
    let set = store.make_set("B".to_string(), None);
    let lfbs = [10, 20, 10 + TOO_FAR_BLOCK_RANGE + 5];
    let address_choices: [&[i64]; 4] = [&[0], &[1], &[2, 3], &[0, 1]];
    let horizon = 3 * TOO_FAR_BLOCK_RANGE;
    let mut cases = 0;
    for roles in 0..4u32 {
        for max_addr in 1..=3 {
            for n in 2..=3usize {
                let combos = (lfbs.len() * address_choices.len() * 3).pow(n as u32);
                for mut c in 0..combos {
                    let mut input = Vec::new();
                    for i in 0..n {
                        let lfb = lfbs[c % lfbs.len()];
                        c /= lfbs.len();
                        let addresses = address_choices[c % address_choices.len()];
                        c /= address_choices.len();
                        let chunk_to = match c % 3 {
                            0 => None,
                            1 => Some(20),
                            _ => Some(lfb + 10),
                        }
                        .filter(|&to| to > lfb);
                        c /= 3;
                        let role = if roles >> i & 1 == 1 {
                            PartitionRole::RegistrationCatchUp
                        } else {
                            PartitionRole::ByAddress {
                                dynamic_contract: Some("B".to_string()),
                            }
                        };
                        input.push(partition(i as u32, role, &set, addresses, lfb, chunk_to));
                    }
                    // make's input never holds an oversized open partition.
                    if input.iter().any(|p| p.addresses.size() > max_addr) {
                        continue;
                    }
                    cases += 1;
                    let before = future_coverage(&input, horizon);
                    let input_by_id: HashMap<PartitionId, Partition> =
                        input.iter().map(|p| (p.id, p.clone())).collect();
                    let min_before = input.iter().map(|p| p.latest_fetched_block).min();
                    let made = OptimizedPartitions::make(
                        input,
                        max_addr,
                        n as i64,
                        IndexSet::from(["B".to_string()]),
                        IndexSet::new(),
                    );
                    check_structure(&made).unwrap();
                    let output: Vec<Partition> = made.values_to_array();
                    let after = future_coverage(&output, horizon);
                    for (address, wanted) in &before {
                        let have = after.get(address).cloned().unwrap_or_default();
                        let lost = wanted
                            .iter()
                            .find_map(|&range| first_uncovered(&[range], &have));
                        assert_eq!(
                            lost, None,
                            "M1 coverage lost for {address} (max {max_addr})"
                        );
                    }
                    let min_after = output.iter().map(|p| p.latest_fetched_block).min();
                    assert!(min_after >= min_before, "M1 frontier moved back");
                    for p in &output {
                        if let Some(old) = input_by_id.get(&p.id) {
                            assert!(p.latest_fetched_block >= old.latest_fetched_block);
                            if is_fetching(old) {
                                assert_eq!(
                                    (queue_of(p), pairs_of(&p.addresses)),
                                    (queue_of(old), pairs_of(&old.addresses)),
                                    "M1 in-flight partition {} changed",
                                    p.id
                                );
                            }
                        }
                        if p.merge_block.is_none() && !is_fetching(p) {
                            assert!(
                                p.addresses.size() <= max_addr,
                                "M1 oversized partition {} (max {max_addr}): in {:?} out {:?}",
                                p.id,
                                input_by_id
                                    .values()
                                    .map(|p| (
                                        p.id,
                                        p.latest_fetched_block,
                                        p.addresses.size(),
                                        queue_of(p)
                                    ))
                                    .collect::<Vec<_>>(),
                                output
                                    .iter()
                                    .map(|p| (
                                        p.id,
                                        p.latest_fetched_block,
                                        p.addresses.size(),
                                        p.merge_block
                                    ))
                                    .collect::<Vec<_>>()
                            );
                        }
                    }
                    for old in input_by_id.values().filter(|p| is_fetching(p)) {
                        assert!(
                            output.iter().any(|p| p.id == old.id),
                            "M1 in-flight partition {} dropped",
                            old.id
                        );
                    }
                }
            }
        }
    }
    assert!(cases > 10_000, "{cases}");
}

// ── Counterexamples ────────────────────────────────────────────────────────

/// A chain with one wildcard partition (id 0) and `A`'s config address.
fn small_fetch_state(store: &AddressStore, known_height: i64) -> FetchState {
    make_fetch_state(
        &Config {
            config_addresses: 1,
            config_b_addresses: 0,
            c_start_block: None,
            max_addr_in_partition: 5,
            client_filter_threshold: None,
            block_lag: 0,
            end_block: None,
            known_height,
            with_wildcard: true,
        },
        store,
    )
}

fn ready(next: NextQuery) -> Vec<Query> {
    match next {
        NextQuery::Ready(queries) => queries,
        NextQuery::WaitingForNewBlock | NextQuery::NothingToQuery => panic!("no query"),
    }
}

/// Nothing checks a response's latest_fetched_block against its query's
/// range (fetcher.rs on_query_response, source_manager.rs fetch loop), and
/// consume_fetched_queries takes it as the new frontier as is.
#[test]
#[ignore = "counterexample: a response reporting a block below its from_block moves the frontier back"]
fn response_below_from_block_moves_frontier_back() {
    let store = new_store();
    let mut fs = small_fetch_state(&store, 1000);
    let first = ready(fs.get_next_query(-1, 100, 10.0, Some(0.1)));
    fs.start_fetching_queries(&first).unwrap();
    for q in &first {
        fs.handle_query_result(q, 50, 0, &[]).unwrap();
    }
    let second = ready(fs.get_next_query(50, 100, 10.0, Some(0.1)));
    fs.start_fetching_queries(&second).unwrap();
    // The source answers [51, ..] with "fetched up to 20".
    fs.handle_query_result(&second[0], 20, 0, &[]).unwrap();
    let frontier = fs
        .optimized_partitions
        .get_unsafe(second[0].partition_id)
        .latest_fetched_block;
    assert_eq!(frontier, 50, "frontier moved from 50 to {frontier}");
}

/// `float_to_int` wraps into int32 the way ReScript's `Float.toInt` did, so
/// `density_items_estimate` prices a chunk whose estimate passes 2^31 at
/// one item (or at the wrapped remainder).
#[test]
#[ignore = "counterexample: a chunk estimated past 2^31 items is priced at 1 item"]
fn huge_chunk_estimate_wraps_to_one_item() {
    let store = new_store();
    let mut fs = small_fetch_state(&store, 10_000_000);
    let id = fs.optimized_partitions.ids_in_asc_order[0];
    let p = fs.optimized_partitions.get_or_throw_mut(id).unwrap();
    // As learned from responses: ranges of 1M blocks, 1500 items a block.
    p.source_range_capacity = 1_000_000;
    p.prev_source_range_capacity = 1_000_000;
    p.event_density = Some(1500.);
    let queries = ready(fs.get_next_query(-1, 9_000_000, 1e12, Some(1500.)));
    let chunk = queries.iter().find(|q| q.partition_id == id).unwrap();
    let blocks = chunk.to_block.unwrap() - chunk.from_block + 1;
    assert_eq!(
        (blocks, chunk.items_est),
        (1_800_000, i64::from(i32::MAX)),
        "a 1.8M-block chunk at 1500 items a block"
    );
}

/// fetch_state.rs documents partition ids as "the chain's partition counter
/// when it was made. Ids only grow", but rollback renumbers the partitions it
/// keeps from 0 and restarts the counter after them, so a later partition
/// takes the id a rolled-back one had. The RPC source keys its learned block
/// interval by partition id (sources/evm_rpc/interval.rs), so the new
/// partition inherits the old one's.
#[test]
#[ignore = "counterexample: after a rollback a new partition reuses a rolled-back partition's id"]
fn rollback_reuses_partition_ids() {
    let store = new_store();
    let mut fs = small_fetch_state(&store, 1000);
    let register = |fs: &mut FetchState, contract: &str, n: u64, block: i64| {
        fs.register_dynamic_contracts(
            &store,
            &mut |_| {},
            1000,
            vec![AddressRegistration {
                address: address_of(n),
                contract_name: contract.to_string(),
                registration_block: block,
            }],
        )
        .unwrap();
    };
    let ids = |fs: &FetchState| -> BTreeMap<PartitionId, Vec<(String, String)>> {
        fs.optimized_partitions
            .entities()
            .map(|p| (p.id, pairs_of(&p.addresses)))
            .collect()
    };
    register(&mut fs, "B", 7, 100);
    let before = ids(&fs);
    fs.rollback(&store, -1).unwrap();
    register(&mut fs, "C", 8, 60);
    let after = ids(&fs);
    let reused = after
        .iter()
        .any(|(id, pairs)| before.get(id).is_some_and(|old| old != pairs));
    assert!(!reused, "before {before:?}, after {after:?}");
}
