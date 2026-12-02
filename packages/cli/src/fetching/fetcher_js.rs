//! The fetch loop's napi surface: a `ChainFetch` per chain, which ReScript
//! builds from the chain's pieces and keeps for what processing reads and
//! sets, and one `Fetcher`, which runs the loop and tells ReScript what it
//! sets off through one `dispatch` function.

use std::sync::Arc;

use napi::bindgen_prelude::{Buffer, Function};
use napi::Env;
use napi_derive::napi;

use super::chain::{ChainFetch, ChainFetchConfig, ProcessingFacts};
use super::fetch_state::MAX_CHAIN_CONCURRENCY;
use super::fetch_state_js::{make_fetch_state, FetchStateNotice, FetchStateParams, OnNotice};
use super::fetcher::{FetchEvent, Fetcher};
use super::source_manager_js::SourceManagerHandle;
use crate::address_store::{AddressRegistration, AddressStore, RolledBackAddress};
use crate::chain_buffer::ChainBuffer;
use crate::clock::{Clock, ClockHandle};
use crate::js_number::{count_to_js, u64_to_js};
use crate::js_thread::{run_woken, JsCallback, JsThread};
use crate::logger::Logger;

#[napi(object)]
pub struct ChainFetchParams {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub chain_id: i64,
    /// The configured lag, which entering the reorg threshold leaves in place.
    pub block_lag: i64,
    pub should_rollback_on_reorg: bool,
    pub max_reorg_depth: i64,
    pub has_contract_register: bool,
    pub processing_block_number: i64,
    pub chain_density: Option<f64>,
    pub is_in_reorg_threshold: bool,
    pub reorg_threshold_ready_tolerance: i64,
}

#[napi(object)]
pub struct ChainFetchCounters {
    pub block_range_fetch_seconds: f64,
    pub block_range_fetch_count: f64,
    pub block_range_fetched_events: f64,
    pub block_range_fetched_blocks: f64,
}

/// One chain's fetching and its fetch state, shared with the `Fetcher` that
/// runs it. The one handle ReScript holds for a chain's fetching: processing,
/// rollback and contractRegister read and change the fetch state through it.
#[napi(js_name = "ChainFetch")]
pub struct ChainFetchHandle {
    chain: Arc<ChainFetch>,
}

#[napi]
impl ChainFetchHandle {
    /// Makes the chain's fetch state from `fetch_state`, seeding the chain's
    /// stored `addresses` into `address_store`; what it notices on the way
    /// goes to `on_notice`.
    #[napi(factory)]
    pub fn make(
        params: ChainFetchParams,
        fetch_state: FetchStateParams,
        addresses: Buffer,
        on_notice: OnNotice<'_>,
        chain_buffer: &ChainBuffer,
        address_store: &AddressStore,
        source_manager: &SourceManagerHandle,
        logger: &Logger,
        bound_fields_json: Vec<String>,
    ) -> napi::Result<ChainFetchHandle> {
        let fetch_state = make_fetch_state(fetch_state, address_store, &addresses, &on_notice)?;
        Ok(ChainFetchHandle {
            chain: Arc::new(ChainFetch::new(
                ChainFetchConfig {
                    chain_id: u64::try_from(params.chain_id).map_err(|_| {
                        napi::Error::from_reason(format!(
                            "Invalid chain id {}: it must be a non-negative integer.",
                            params.chain_id
                        ))
                    })?,
                    block_lag: params.block_lag,
                    should_rollback_on_reorg: params.should_rollback_on_reorg,
                    max_reorg_depth: params.max_reorg_depth,
                    has_contract_register: params.has_contract_register,
                    reorg_threshold_ready_tolerance: params.reorg_threshold_ready_tolerance,
                },
                logger.bind(bound_fields_json),
                fetch_state,
                chain_buffer.clone(),
                address_store.clone(),
                source_manager.manager.clone(),
                ProcessingFacts {
                    processing_block_number: params.processing_block_number,
                    chain_density: params.chain_density,
                    is_in_reorg_threshold: params.is_in_reorg_threshold,
                },
            )),
        })
    }

    /// Most parallel in-flight queries a single chain may have at once,
    /// across all its partitions.
    #[napi]
    pub fn max_chain_concurrency() -> i64 {
        MAX_CHAIN_CONCURRENCY
    }

    #[napi]
    pub fn known_height(&self) -> i64 {
        self.chain.fetch_state().known_height
    }

    #[napi]
    pub fn block_lag(&self) -> i64 {
        self.chain.fetch_state().block_lag
    }

    #[napi]
    pub fn start_block(&self) -> i64 {
        self.chain.fetch_state().start_block
    }

    #[napi]
    pub fn end_block(&self) -> Option<i64> {
        self.chain.fetch_state().end_block
    }

    #[napi]
    pub fn first_event_block(&self) -> Option<i64> {
        self.chain.fetch_state().first_event_block
    }

    #[napi]
    pub fn set_first_event_block(&self, first_event_block: Option<i64>) {
        self.chain.fetch_state().first_event_block = first_event_block;
    }

    /// How many blocks hold an event a contractRegister runs on that hasn't
    /// run yet.
    #[napi]
    pub fn contract_register_backlog_size(&self) -> u32 {
        u32::try_from(self.chain.fetch_state().contract_register_backlog.len()).unwrap_or(u32::MAX)
    }

    /// The latest block whose items are all in the buffer.
    #[napi]
    pub fn buffer_block_number(&self) -> i64 {
        self.chain.fetch_state().buffer_block_number()
    }

    #[napi]
    pub fn partitions_count(&self) -> u32 {
        count_to_js(self.chain.fetch_state().partitions_count())
    }

    #[napi]
    pub fn has_ready_item(&self) -> bool {
        let processing_block_number = self.chain.facts().processing_block_number;
        let fetch_state = self.chain.fetch_state();
        fetch_state.is_actively_indexing(&self.chain.chain_buffer, processing_block_number)
            && fetch_state.has_ready_item(&self.chain.chain_buffer, processing_block_number)
    }

    /// The fetch frontier has reached the (lagged) head or the end block.
    #[napi]
    pub fn is_fetching_at_head(&self) -> bool {
        self.chain.fetch_state().is_fetching_at_head()
    }

    /// Frontier at (or within `tolerance` of) the lagged head with no
    /// processable items left: the moment the chain can cross into the reorg
    /// threshold.
    #[napi]
    pub fn is_ready_to_enter_reorg_threshold(&self, processing_block_number: i64) -> bool {
        self.chain.fetch_state().is_ready_to_enter_reorg_threshold(
            self.chain.config.reorg_threshold_ready_tolerance,
            &self.chain.chain_buffer,
            processing_block_number,
        )
    }

    /// Lower progress = further behind = higher priority for a batch.
    #[napi]
    pub fn progress_percentage(&self) -> f64 {
        let processing_block_number = self.chain.facts().processing_block_number;
        self.chain
            .fetch_state()
            .get_progress_percentage(&self.chain.chain_buffer, processing_block_number)
    }

    /// Takes in what a contractRegister run over `built_block_numbers`
    /// added, the address store keeping each address's earliest
    /// registration, and takes the blocks it covered out of the backlog.
    /// Returns the notices that raised.
    #[napi]
    pub fn register_contracts(
        &self,
        registrations: Vec<AddressRegistration>,
        built_block_numbers: Vec<i64>,
    ) -> napi::Result<Vec<FetchStateNotice>> {
        let covered = self.chain.covered_by_run(&built_block_numbers);
        let mut fetch_state = self.chain.fetch_state();
        let mut notices = Vec::new();
        if !registrations.is_empty() {
            // A run comes out of no response, so a query can claim no further
            // than the chain has fetched or knows of.
            let claim_ceiling = fetch_state
                .known_height
                .max(fetch_state.highest_fetched_block());
            fetch_state
                .register_dynamic_contracts(
                    &self.chain.address_store,
                    &mut |notice| notices.push(FetchStateNotice::from(notice)),
                    Some(claim_ceiling),
                    registrations,
                )
                .map_err(napi::Error::from_reason)?;
        }
        fetch_state.pop_contract_register_backlog(&covered);
        Ok(notices)
    }

    /// Rolls the fetch state back to `target_block_number`, pruning the
    /// address store first; returns the registrations the prune dropped.
    #[napi]
    pub fn rollback(&self, target_block_number: i64) -> napi::Result<Vec<RolledBackAddress>> {
        self.chain
            .fetch_state()
            .rollback(&self.chain.address_store, target_block_number)
            .map_err(napi::Error::from_reason)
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
    pub fn buffer_ready_count(&self) -> i64 {
        self.chain.buffer_ready_count()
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
        chain_id: i64,
    },
    StageMetadata,
    ReorgDetected {
        chain_id: i64,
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
        match event {
            FetchEvent::ScheduleProcessing => FetchEventJs::ScheduleProcessing,
            FetchEvent::ScheduleContractRegister { chain_id: id } => {
                FetchEventJs::ScheduleContractRegister {
                    chain_id: u64_to_js(id),
                }
            }
            FetchEvent::StageMetadata => FetchEventJs::StageMetadata,
            FetchEvent::ReorgDetected {
                chain_id: id,
                block_number,
                rollback,
            } => FetchEventJs::ReorgDetected {
                chain_id: u64_to_js(id),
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
    dispatch: JsCallback<FetchEventJs>,
    js_thread: Arc<JsThread>,
    clock: Arc<dyn Clock>,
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
        let clock = clock.clock();
        let js_thread = JsThread::of(&env)?;
        // ReScript sees what a step set off before the next step runs, as
        // when the loop was its own.
        let dispatch = JsCallback::new(dispatch.create_ref()?);
        let (spawning, spawn_clock) = (js_thread.clone(), clock.clone());
        let (delivering, busy_clock, delivered) =
            (js_thread.clone(), clock.clone(), dispatch.clone());
        Ok(FetcherHandle {
            fetcher: Fetcher::new(
                chains.iter().map(|chain| chain.chain.clone()).collect(),
                target_buffer_size,
                exit_after_first_event_block,
                is_realtime,
                Box::new(move |task| spawning.spawn(spawn_clock.clone(), task)),
                Box::new(move |event| {
                    let dispatch = delivered.clone();
                    delivering.deliver(
                        busy_clock.busy(),
                        Box::new(move |env| dispatch.call(env, FetchEventJs::from(event))),
                    );
                }),
            ),
            dispatch,
            js_thread,
            clock,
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
    pub fn end_reorg(&self) {
        self.fetcher.end_reorg();
    }

    /// Stops fetching for good, and releases the event callback once what it
    /// already raised, a failure included, has been delivered.
    #[napi]
    pub fn stop(&self) {
        self.fetcher.stop();
        self.dispatch
            .release(&self.js_thread, self.clock.busy(), false);
    }

    #[napi]
    pub fn invalidate_inflight(&self) {
        self.fetcher.invalidate_inflight();
    }
}
