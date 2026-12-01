//! Random operations against one chain's plan, with an oracle of which blocks
//! each address was asked for: no block below the ready frontier is ever left
//! unasked, and answering everything in full reaches the head.

use std::collections::HashMap;

use proptest::prelude::*;

use super::chain::{ChainConfig, ChainPlan, EventRegistration};
use super::pipeline::{Planned, Tick};
use crate::address_store::test_support::evm_store;
use crate::address_store::AddressRegistration;
use crate::chain_buffer::page::Page;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, RegistrationsInput};

const STATIC_PAIR: &str = "0x1000000000000000000000000000000000000001";

#[derive(Clone, Debug)]
enum Op {
    Tick {
        ahead: i64,
        small_budget: bool,
    },
    Complete {
        pick: usize,
        reach_per_mille: u32,
        source: usize,
    },
    Register {
        count: u8,
        above_ready: i64,
        pool: bool,
    },
    Rollback {
        below_ready: i64,
    },
    Height {
        by: i64,
    },
    Abandon {
        pick: usize,
    },
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        5 => (0i64..3000, any::<bool>()).prop_map(|(ahead, small_budget)| Op::Tick { ahead, small_budget }),
        6 => (any::<usize>(), 0u32..=1000, 0usize..2).prop_map(|(pick, reach_per_mille, source)| Op::Complete { pick, reach_per_mille, source }),
        3 => (1u8..5, 0i64..400, any::<bool>()).prop_map(|(count, above_ready, pool)| Op::Register { count, above_ready, pool }),
        1 => (-60i64..40).prop_map(|below_ready| Op::Rollback { below_ready }),
        2 => prop_oneof![1i64..400, 1000i64..6000].prop_map(|by| Op::Height { by }),
        1 => any::<usize>().prop_map(|pick| Op::Abandon { pick }),
    ]
}

struct InFlight {
    slot: u32,
    generation: u32,
    from: i64,
    to: Option<i64>,
    addresses: Vec<String>,
    address_free: Vec<String>,
}

struct Registered {
    address: String,
    contract: &'static str,
    start: i64,
}

struct Model {
    plan: ChainPlan,
    addresses: Vec<Registered>,
    /// The block past which Pool's addresses are not fetched.
    pool_end: Option<i64>,
    asked: HashMap<String, Vec<(i64, i64)>>,
    in_flight: Vec<InFlight>,
    next_address: u64,
}

struct Setup {
    threshold: Option<u32>,
    max_group_size: usize,
    progress: i64,
    block_lag: i64,
    pool_end: Option<i64>,
}

fn plan(setup: &Setup) -> ChainPlan {
    let store = if let Some(end) = setup.pool_end {
        crate::address_store::test_support::evm_store_ending(
            &[("Factory", &[]), ("Pair", &[STATIC_PAIR]), ("Pool", &[])],
            &[("Pool", end)],
        )
    } else {
        evm_store(&[("Factory", &[]), ("Pair", &[STATIC_PAIR]), ("Pool", &[])])
    };
    let config = ChainConfig {
        chain_id: 1,
        start_block: 1,
        initial_end_block: None,
        initial_block_lag: setup.block_lag,
        block_throttle: 0,
        initial_known_height: 1000,
        progress_block_number: setup.progress,
        max_reorg_depth: 200,
        should_rollback_on_reorg: true,
        max_group_size: setup.max_group_size,
        address_free_threshold: setup.threshold,
        has_generated_block_handlers: false,
        blocks_apart: false,
        events: vec![
            EventRegistration {
                index: 0,
                contract: 0,
                depends_on_addresses: false,
                start_block: None,
            },
            EventRegistration {
                index: 1,
                contract: 1,
                depends_on_addresses: true,
                start_block: None,
            },
            EventRegistration {
                index: 2,
                contract: 2,
                depends_on_addresses: true,
                start_block: None,
            },
        ],
        blocks: vec![],
        transactions: vec![],
        contract_end_blocks: vec![None, None, setup.pool_end],
        is_resumed: false,
    };
    let buffer = ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm {
                registrations: vec![],
            },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers: vec![],
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
        },
        &store,
    )
    .unwrap();
    ChainPlan::new(config, store.handle(), buffer)
        .map(|(plan, _)| plan)
        .unwrap()
}

impl Model {
    fn tick(&mut self, target_block: i64, target_items: f64) {
        let processing_block = self.plan.ready_through_block();
        let planned = self.plan.plan_requests(&Tick {
            target_block,
            target_items,
            chain_density: None,
            processing_block,
            capacity: 100,
        });
        let Planned::Start(started) = planned else {
            return;
        };
        for (slot, generation) in started {
            let handle = super::request_handle(&self.plan, slot, generation);
            let address_free = self
                .addresses
                .iter()
                .filter(|registered| {
                    handle
                        .address_free_contracts
                        .iter()
                        .any(|contract| contract == registered.contract)
                })
                .map(|registered| registered.address.clone())
                .collect();
            self.in_flight.push(InFlight {
                slot,
                generation,
                from: handle.from_block,
                to: handle.to_block,
                addresses: handle.address_set.addresses(),
                address_free,
            });
        }
    }

    fn complete(&mut self, index: usize, reach_per_mille: u32, source: usize) {
        let request = self.in_flight.swap_remove(index);
        let ceiling = request
            .to
            .unwrap_or(self.plan.known_height)
            .min(self.plan.known_height)
            .max(request.from);
        let latest = request.from + (ceiling - request.from) * i64::from(reach_per_mille) / 1000;
        let page = Page::empty("evm".to_string()).unwrap();
        let known_height = self.plan.known_height;
        let completion = self.plan.complete(
            request.slot,
            request.generation,
            &page,
            latest,
            source,
            known_height,
        );
        // Falling far behind the head drops every request out, as a rollback
        // does; an answer to one of them moves nothing.
        if completion.is_none() {
            return;
        }
        for address in request.addresses.iter().chain(&request.address_free) {
            self.asked
                .entry(address.to_lowercase())
                .or_default()
                .push((request.from, latest));
        }
    }

    fn missing(&self) -> Option<String> {
        let ready = self.plan.ready_through_block();
        for registered in &self.addresses {
            let Registered { address, start, .. } = registered;
            let until = match (registered.contract, self.pool_end) {
                ("Pool", Some(end)) => ready.min(end),
                _ => ready,
            };
            let mut ranges = self
                .asked
                .get(&address.to_lowercase())
                .cloned()
                .unwrap_or_default();
            ranges.sort_unstable();
            let mut next = *start;
            for (from, to) in ranges {
                if from > next {
                    break;
                }
                next = next.max(to + 1);
            }
            if next <= until {
                return Some(format!(
                    "{address} registered from {start} was never asked for block {next}, yet the chain is ready through {ready}"
                ));
            }
        }
        None
    }

    fn apply(&mut self, op: &Op) {
        match *op {
            Op::Tick {
                ahead,
                small_budget,
            } => {
                let target = (self.plan.ready_through_block() + ahead).min(self.plan.known_height);
                self.tick(target, if small_budget { 40. } else { 1_000_000. });
            }
            Op::Complete {
                pick,
                reach_per_mille,
                source,
            } => {
                if !self.in_flight.is_empty() {
                    self.complete(pick % self.in_flight.len(), reach_per_mille, source);
                }
            }
            Op::Register {
                count,
                above_ready,
                pool,
            } => {
                let contract = if pool { "Pool" } else { "Pair" };
                let block = (self.plan.ready_through_block() + 1 + above_ready)
                    .min(self.plan.known_height)
                    .max(1);
                if block <= self.plan.ready_through_block() {
                    return;
                }
                let mut registrations = Vec::new();
                for _ in 0..count {
                    self.next_address += 1;
                    let address = format!("0x2{:039x}", self.next_address);
                    registrations.push(AddressRegistration {
                        address: address.clone(),
                        contract_name: contract.to_string(),
                        registration_block: block,
                    });
                    self.addresses.push(Registered {
                        address,
                        contract,
                        start: block,
                    });
                }
                self.plan.register(registrations).unwrap();
            }
            Op::Rollback { below_ready } => {
                let target = (self.plan.ready_through_block() - below_ready).clamp(
                    (self.plan.known_height - 200).max(1),
                    self.plan.known_height,
                );
                self.plan.rollback(target);
                self.in_flight.clear();
                self.addresses.retain(|registered| {
                    registered.start <= target || registered.address == STATIC_PAIR
                });
                for ranges in self.asked.values_mut() {
                    ranges.retain_mut(|(from, to)| {
                        *to = (*to).min(target);
                        *from <= *to
                    });
                }
            }
            Op::Height { by } => {
                let height = self.plan.known_height + by;
                self.plan.set_known_height(height);
            }
            Op::Abandon { pick } => {
                if !self.in_flight.is_empty() {
                    let request = self.in_flight.swap_remove(pick % self.in_flight.len());
                    self.plan.abandon(request.slot, request.generation);
                }
            }
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 1500, max_shrink_iters: 20000, ..ProptestConfig::default() })]

    #[test]
    fn no_block_of_a_registered_address_is_skipped(
        ops in prop::collection::vec(op(), 1..250),
        threshold in prop_oneof![Just(None), Just(Some(6u32))],
        max_group_size in prop_oneof![Just(3usize), Just(5000usize)],
        progress in prop_oneof![Just(0i64), Just(700i64), Just(950i64)],
        block_lag in prop_oneof![Just(0i64), Just(5i64)],
        pool_end in prop_oneof![Just(None), Just(Some(1100i64))],
    ) {
        let setup = Setup { threshold, max_group_size, progress, block_lag, pool_end };
        let mut model = Model {
            plan: plan(&setup),
            addresses: vec![Registered {
                address: STATIC_PAIR.to_string(),
                contract: "Pair",
                start: progress + 1,
            }],
            pool_end,
            asked: HashMap::new(),
            in_flight: Vec::new(),
            next_address: 0,
        };
        for (step, op) in ops.iter().enumerate() {
            model.apply(op);
            if let Err(broken) = model.plan.check_invariants() {
                prop_assert!(false, "after step {step} ({op:?}): {broken}");
            }
            if let Some(missing) = model.missing() {
                prop_assert!(false, "after step {step} ({op:?}): {missing}");
            }
        }
        // Liveness: with every request answered in full, the chain reaches the
        // head it may fetch.
        let head = model.plan.known_height - block_lag;
        for _ in 0..3000 {
            model.tick(head, 1_000_000.);
            if model.in_flight.is_empty() {
                break;
            }
            while !model.in_flight.is_empty() {
                model.complete(0, 1000, 0);
            }
        }
        prop_assert!(model.in_flight.is_empty(), "requests still going after 3000 rounds");
        prop_assert_eq!(model.plan.ready_through_block(), head, "the chain stopped short of the head");
        if let Some(missing) = model.missing() {
            prop_assert!(false, "at the head: {missing}");
        }
    }
}
