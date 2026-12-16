//! Invariants of resolving `start_block: latest` once, as `envio local
//! db-migrate` does, against a reference model of the documented order.
//! Indexed from `crate::final_c_invariant_tests`.

use std::collections::HashMap;
use std::sync::Arc;

use futures_util::future::BoxFuture;
use parking_lot::Mutex;
use proptest::prelude::*;

use super::{HeadRetry, NO_HISTORICAL_SOURCE, SourceHeads};
use crate::address_store::AddressSet;
use crate::chain_buffer::Ecosystem;
use crate::clock::{Clock, SystemClock};
use crate::fetching::source_manager::Timing;
use crate::indexer::config::{Chain, StartBlock};
use crate::indexer::startup::Heads;
use crate::logger::Logger;
use crate::sources::data_source::{DataSource, SourceBug};
use crate::sources::heights::feed::{HeightDone, HeightOutcome, HeightSource, HeightStream};
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};

#[derive(Debug, Clone, Copy)]
enum Answer {
    Height(u64),
    /// A JavaScript source that threw.
    Threw,
    /// The callback dropped unanswered.
    Dropped,
}

struct Scripted {
    name: String,
    source_for: SourceFor,
    answer: Answer,
    asked: Arc<Mutex<Vec<String>>>,
}

impl HeightSource for Scripted {
    fn name(&self) -> &str {
        &self.name
    }
    fn polling_interval_millis(&self) -> u32 {
        1_000
    }
    fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
        self.asked.lock().push(self.name.clone());
        match self.answer {
            Answer::Height(height) => done(Ok(HeightOutcome {
                result: Ok(height),
                request_stats: Vec::new(),
            })),
            Answer::Threw => done(Err("threw".to_string())),
            Answer::Dropped => drop(done),
        }
    }
    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        None
    }
}

impl DataSource for Scripted {
    fn name(&self) -> &str {
        &self.name
    }
    fn source_for(&self) -> SourceFor {
        self.source_for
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
        unreachable!("resolving a head reads no items")
    }
    fn get_block_hashes(
        &self,
        _block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        unreachable!("resolving a head reads no hashes")
    }
    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(Scripted {
            name: self.name.clone(),
            source_for: self.source_for,
            answer: self.answer,
            asked: self.asked.clone(),
        })
    }
}

fn source_for() -> impl Strategy<Value = SourceFor> {
    prop_oneof![
        Just(SourceFor::Sync),
        Just(SourceFor::Fallback),
        Just(SourceFor::Realtime)
    ]
}

fn answer() -> impl Strategy<Value = Answer> {
    prop_oneof![
        prop_oneof![
            0u64..1_000,
            Just(i64::MAX.unsigned_abs()),
            Just(i64::MAX.unsigned_abs() + 1)
        ]
        .prop_map(Answer::Height),
        Just(Answer::Threw),
        Just(Answer::Dropped),
    ]
}

/// The documented resolution: sync sources then fallbacks, each in config
/// order and asked once, a realtime source never; the first height wins; a
/// height past i64 or past the end block is an error.
fn reference(
    sources: &[(SourceFor, Answer)],
    end_block: Option<i64>,
) -> (Vec<String>, Result<i64, &'static str>) {
    let order: Vec<usize> = [SourceFor::Sync, SourceFor::Fallback]
        .into_iter()
        .flat_map(|kind| (0..sources.len()).filter(move |&index| sources[index].0 == kind))
        .collect();
    if order.is_empty() {
        return (Vec::new(), Err("no historical source"));
    }
    let mut asked = Vec::new();
    for index in order {
        asked.push(format!("s{index}"));
        if let Answer::Height(height) = sources[index].1 {
            let outcome = match i64::try_from(height) {
                Err(_) => Err("not a block number"),
                Ok(head) if end_block.is_some_and(|end_block| head > end_block) => {
                    Err("past the end block")
                }
                Ok(head) => Ok(head),
            };
            return (asked, outcome);
        }
    }
    (asked, Err("no source answered"))
}

fn classify(result: Result<i64, String>) -> Result<i64, &'static str> {
    result.map_err(|message| {
        if message == NO_HISTORICAL_SOURCE {
            "no historical source"
        } else if message.contains("is not a block number") {
            "not a block number"
        } else if message.contains("past the configured end_block") {
            "past the end block"
        } else if message.contains("no source answered") {
            "no source answered"
        } else {
            "unexpected"
        }
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// L1: `envio local db-migrate`'s one-shot resolution of `latest` asks
    /// sync sources before fallbacks, each once and in config order, never a
    /// realtime-only one, stops at the first height, and refuses one that is
    /// no i64 block number or lies past `end_block`
    /// (`latest_start_block.rs` read_head_once and `Heads::head`).
    #[test]
    fn l1_latest_resolves_from_the_first_historical_source_that_answers(
        sources in prop::collection::vec((source_for(), answer()), 0..5),
        end_block in prop::option::of(0i64..1_000),
    ) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let scripted: Vec<Arc<dyn DataSource>> = sources
            .iter()
            .enumerate()
            .map(|(index, &(source_for, answer))| {
                Arc::new(Scripted {
                    name: format!("s{index}"),
                    source_for,
                    answer,
                    asked: asked.clone(),
                }) as Arc<dyn DataSource>
            })
            .collect();
        let clock: Arc<dyn Clock> = Arc::new(SystemClock::new());
        let heads = SourceHeads {
            sources_configs_by_chain: HashMap::new(),
            scripted_sources_by_chain: HashMap::from([(7, scripted)]),
            ecosystem: Ecosystem::Evm,
            should_checksum: false,
            retry: HeadRetry::Once,
            logger: Logger::make_in_memory().bind(Vec::new()),
            timing: Timing::default(),
            clock,
        };
        let chain = Chain {
            id: 7,
            start_block: StartBlock::Latest,
            end_block,
            max_reorg_depth: 200,
            block_lag: 0,
            block_throttle: 0,
            contracts: Vec::new(),
            powered_by_hyper_sync: false,
        };
        let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let result = runtime.block_on(heads.head(&chain));
        let actual = (asked.lock().clone(), classify(result));
        prop_assert_eq!(actual, reference(&sources, end_block));
    }
}
