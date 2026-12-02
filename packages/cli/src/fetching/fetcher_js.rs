//! The fetch loop's napi surface: a `ChainFetch` per chain, which ReScript
//! builds from the chain's pieces and keeps for what processing reads and
//! sets, and one `Fetcher`, which runs the loop and tells ReScript what it
//! sets off through one `dispatch` function.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::Function;
use napi::Env;
use napi_derive::napi;

use super::chain::{ChainFetch, ChainFetchConfig, ProcessingFacts};
use super::fetcher::{FetchEvent, Fetcher};
use super::js::FetchStateHandle;
use super::source_manager_js::SourceManagerHandle;
use crate::address_store::AddressStore;
use crate::chain_buffer::ChainBuffer;
use crate::clock::ClockHandle;
use crate::js_thread::{run_woken, JsThread};
use crate::logger::Logger;

#[napi(object)]
pub struct ChainFetchParams {
    pub chain_id: u32,
    /// The configured lag, which entering the reorg threshold leaves in place.
    pub block_lag: i64,
    pub should_rollback_on_reorg: bool,
    pub max_reorg_depth: i64,
    pub has_contract_register: bool,
    pub processing_block_number: i64,
    pub chain_density: Option<f64>,
    pub is_in_reorg_threshold: bool,
}

#[napi(object)]
pub struct ChainFetchCounters {
    pub block_range_fetch_seconds: f64,
    pub block_range_fetch_count: f64,
    pub block_range_fetched_events: f64,
    pub block_range_fetched_blocks: f64,
}

/// One chain's fetching, shared with the `Fetcher` that runs it.
#[napi(js_name = "ChainFetch")]
pub struct ChainFetchHandle {
    chain: Arc<ChainFetch>,
}

#[napi]
impl ChainFetchHandle {
    #[napi(factory)]
    pub fn make(
        params: ChainFetchParams,
        fetch_state: &FetchStateHandle,
        chain_buffer: &ChainBuffer,
        address_store: &AddressStore,
        source_manager: &SourceManagerHandle,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> ChainFetchHandle {
        ChainFetchHandle {
            chain: Arc::new(ChainFetch::new(
                ChainFetchConfig {
                    chain_id: u64::from(params.chain_id),
                    block_lag: params.block_lag,
                    should_rollback_on_reorg: params.should_rollback_on_reorg,
                    max_reorg_depth: params.max_reorg_depth,
                    has_contract_register: params.has_contract_register,
                },
                logger.bind(bound_fields_json),
                fetch_state.state.clone(),
                chain_buffer.clone(),
                address_store.clone(),
                source_manager.manager.clone(),
                ProcessingFacts {
                    processing_block_number: params.processing_block_number,
                    chain_density: params.chain_density,
                    is_in_reorg_threshold: params.is_in_reorg_threshold,
                },
            )),
        }
    }

    #[napi]
    pub fn set_processing_block_number(&self, processing_block_number: i64) {
        self.chain
            .set_facts(|facts| facts.processing_block_number = processing_block_number);
    }

    #[napi]
    pub fn set_chain_density(&self, chain_density: Option<f64>) {
        self.chain
            .set_facts(|facts| facts.chain_density = chain_density);
    }

    /// Shrinks the fetch buffer's lag to the configured one on entering the
    /// reorg threshold.
    #[napi]
    pub fn enter_reorg_threshold(&self) {
        self.chain
            .set_facts(|facts| facts.is_in_reorg_threshold = true);
        self.chain.fetch_state().block_lag = self.chain.config.block_lag;
    }

    #[napi]
    pub fn pending_budget(&self) -> f64 {
        self.chain.pending_budget()
    }

    #[napi]
    pub fn buffer_ready_count(&self) -> i64 {
        self.chain.buffer_ready_count()
    }

    #[napi]
    pub fn effective_density(&self) -> Option<f64> {
        self.chain.effective_density()
    }

    #[napi]
    pub fn reset_pending_queries(&self) {
        self.chain.reset_pending_queries();
    }

    #[napi]
    pub fn is_registering_contracts(&self) -> bool {
        self.chain.is_registering_contracts()
    }

    /// Starts a contractRegister run, returning the backlog it reads.
    #[napi]
    pub fn begin_contract_register_run(&self) -> Vec<i64> {
        self.chain.begin_contract_register_run()
    }

    #[napi]
    pub fn end_contract_register_run(&self) {
        self.chain.end_contract_register_run();
    }

    /// The backlog blocks a run covered that no response re-added while it ran.
    #[napi]
    pub fn covered_by_run(&self, built_block_numbers: Vec<i64>) -> Vec<i64> {
        self.chain.covered_by_run(&built_block_numbers)
    }

    #[napi]
    pub fn counters(&self) -> ChainFetchCounters {
        let counters = self.chain.counters();
        ChainFetchCounters {
            block_range_fetch_seconds: counters.block_range_fetch_seconds,
            block_range_fetch_count: counters.block_range_fetch_count,
            block_range_fetched_events: counters.block_range_fetched_events,
            block_range_fetched_blocks: counters.block_range_fetched_blocks,
        }
    }
}

/// What fetching tells ReScript.
#[napi(discriminant = "kind", object_from_js = false)]
pub enum FetchEventJs {
    ScheduleProcessing,
    ScheduleContractRegister {
        chain_id: u32,
    },
    StageMetadata,
    ReorgDetected {
        chain_id: u32,
        block_number: i64,
        rollback: bool,
    },
    Failed {
        message: String,
        cause: Option<String>,
    },
}

impl From<FetchEvent> for FetchEventJs {
    fn from(event: FetchEvent) -> Self {
        let chain_id = |chain_id: u64| u32::try_from(chain_id).unwrap_or(u32::MAX);
        match event {
            FetchEvent::ScheduleProcessing => FetchEventJs::ScheduleProcessing,
            FetchEvent::ScheduleContractRegister { chain_id: id } => {
                FetchEventJs::ScheduleContractRegister {
                    chain_id: chain_id(id),
                }
            }
            FetchEvent::StageMetadata => FetchEventJs::StageMetadata,
            FetchEvent::ReorgDetected {
                chain_id: id,
                block_number,
                rollback,
            } => FetchEventJs::ReorgDetected {
                chain_id: chain_id(id),
                block_number,
                rollback,
            },
            FetchEvent::Failed { message, cause } => FetchEventJs::Failed { message, cause },
        }
    }
}

#[napi(js_name = "Fetcher")]
pub struct FetcherHandle {
    fetcher: Arc<Fetcher>,
}

#[napi]
impl FetcherHandle {
    #[napi(factory)]
    pub fn make(
        chains: Vec<&ChainFetchHandle>,
        target_buffer_size: f64,
        exit_after_first_event_block: bool,
        is_realtime: bool,
        clock: &ClockHandle,
        dispatch: Function<FetchEventJs, ()>,
        env: Env,
    ) -> napi::Result<FetcherHandle> {
        // Raised on the JavaScript thread, where the loop runs, and handed to
        // `dispatch` between two polls: ReScript sees what a response set off
        // before anything else runs, as when the loop was its own.
        let raised: Arc<Mutex<VecDeque<FetchEvent>>> = Arc::default();
        let undelivered = raised.clone();
        let dispatch = dispatch.create_ref()?;
        let js_thread = JsThread::new(
            &env,
            clock.clock(),
            Box::new(move |env| loop {
                let Some(event) = undelivered.lock().unwrap().pop_front() else {
                    break;
                };
                if let Ok(dispatch) = dispatch.borrow_back(env) {
                    // A throw stays pending on the JavaScript call this runs in.
                    let _ = dispatch.call(FetchEventJs::from(event));
                }
            }),
        )?;
        Ok(FetcherHandle {
            fetcher: Fetcher::new(
                chains.iter().map(|chain| chain.chain.clone()).collect(),
                target_buffer_size,
                exit_after_first_event_block,
                is_realtime,
                Box::new(move |task| js_thread.spawn(task)),
                Box::new(move |event| raised.lock().unwrap().push_back(event)),
            ),
        })
    }

    #[napi]
    pub fn schedule_fetch(&self, env: Env) {
        self.fetcher.schedule_fetch();
        run_woken(&env);
    }

    #[napi]
    pub fn set_realtime(&self, is_realtime: bool) {
        self.fetcher.set_realtime(is_realtime);
    }

    #[napi]
    pub fn set_resolving_reorg(&self, resolving_reorg: bool) {
        self.fetcher.set_resolving_reorg(resolving_reorg);
    }

    #[napi]
    pub fn stop(&self) {
        self.fetcher.stop();
    }

    #[napi]
    pub fn invalidate_inflight(&self) {
        self.fetcher.invalidate_inflight();
    }
}
