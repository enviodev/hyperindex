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
use super::fetch_state_js::{make_fetch_state, with_notices, FetchStateParams, OnNotice};
use super::fetcher::{FetchEvent, Fetcher};
use super::source_manager_js::SourceManagerHandle;
use crate::address_store::{AddressRegistration, AddressStore, RolledBackAddress};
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
    #[allow(clippy::too_many_arguments, reason = "napi factory arguments")]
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
                    chain_id: u64::from(params.chain_id),
                    block_lag: params.block_lag,
                    should_rollback_on_reorg: params.should_rollback_on_reorg,
                    max_reorg_depth: params.max_reorg_depth,
                    has_contract_register: params.has_contract_register,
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

    /// Blocks holding an event a contractRegister runs on that hasn't run
    /// yet, ascending and unique.
    #[napi]
    pub fn contract_register_backlog(&self) -> Vec<i64> {
        self.chain.fetch_state().contract_register_backlog.clone()
    }

    /// The latest block whose items are all in the buffer.
    #[napi]
    pub fn buffer_block_number(&self) -> i64 {
        self.chain.fetch_state().buffer_block_number()
    }

    /// The furthest any partition has fetched.
    #[napi]
    pub fn highest_fetched_block(&self) -> i64 {
        self.chain.fetch_state().highest_fetched_block()
    }

    #[napi]
    pub fn partitions_count(&self) -> u32 {
        self.chain.fetch_state().partitions_count() as u32
    }

    #[napi]
    pub fn has_ready_item(&self, processing_block_number: i64) -> bool {
        self.chain
            .fetch_state()
            .has_ready_item(&self.chain.chain_buffer, processing_block_number)
    }

    #[napi]
    pub fn is_actively_indexing(&self, processing_block_number: i64) -> bool {
        self.chain
            .fetch_state()
            .is_actively_indexing(&self.chain.chain_buffer, processing_block_number)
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
    pub fn is_ready_to_enter_reorg_threshold(
        &self,
        tolerance: i64,
        processing_block_number: i64,
    ) -> bool {
        self.chain.fetch_state().is_ready_to_enter_reorg_threshold(
            tolerance,
            &self.chain.chain_buffer,
            processing_block_number,
        )
    }

    /// Lower progress = further behind = higher priority for a batch.
    #[napi]
    pub fn progress_percentage(&self, processing_block_number: i64) -> f64 {
        self.chain
            .fetch_state()
            .get_progress_percentage(&self.chain.chain_buffer, processing_block_number)
    }

    /// Registers what a contractRegister run added, the address store keeping
    /// each address's earliest registration. An in-flight open-ended query
    /// may claim up to `claim_ceiling`.
    #[napi]
    pub fn register_dynamic_contracts(
        &self,
        claim_ceiling: Option<i64>,
        registrations: Vec<AddressRegistration>,
        on_notice: OnNotice<'_>,
    ) -> napi::Result<()> {
        let mut fetch_state = self.chain.fetch_state();
        with_notices(&on_notice, |on_notice| {
            fetch_state.register_dynamic_contracts(
                &self.chain.address_store,
                on_notice,
                claim_ceiling,
                registrations,
            )
        })
    }

    /// The blocks a contractRegister run covered leave the backlog.
    #[napi]
    pub fn pop_contract_register_backlog(&self, blocks: Vec<i64>) {
        self.chain
            .fetch_state()
            .pop_contract_register_backlog(&blocks);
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
        let clock = clock.clock();
        let busy_clock = clock.clone();
        let js_thread = JsThread::of(&env)?;
        let delivering = js_thread.clone();
        // ReScript sees what a step set off before the next step runs, as
        // when the loop was its own.
        let dispatch = Arc::new(dispatch.create_ref()?);
        Ok(FetcherHandle {
            fetcher: Fetcher::new(
                chains.iter().map(|chain| chain.chain.clone()).collect(),
                target_buffer_size,
                exit_after_first_event_block,
                is_realtime,
                Box::new(move |task| js_thread.spawn(clock.clone(), task)),
                Box::new(move |event| {
                    let dispatch = dispatch.clone();
                    delivering.deliver(
                        busy_clock.busy(),
                        Box::new(move |env| {
                            if let Ok(dispatch) = dispatch.borrow_back(env) {
                                // A throw stays pending on the JavaScript call
                                // this runs in.
                                let _ = dispatch.call(FetchEventJs::from(event));
                            }
                        }),
                    );
                }),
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
