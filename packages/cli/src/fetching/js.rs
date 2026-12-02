//! The napi surface `FetchState.res` binds while the fetch loop still runs in
//! ReScript. Registrations cross as the plain records fetch state reads, and
//! queries come back naming them by index for the binding to resolve.

use std::sync::{Arc, Mutex, MutexGuard};

use napi::bindgen_prelude::{Buffer, Function};
use napi_derive::napi;

use super::fetch_state::{
    BlockRegistration, EventRegistration, FetchState, MakeParams, NextQuery, Notice, Query,
    SeedRows, TransactionRegistration, HEAD_CLIENT_FILTERING_DISTANCE, MAX_CHAIN_CONCURRENCY,
};
use crate::address_store::{AddressRegistration, AddressSet, AddressStore, RolledBackAddress};
use crate::chain_buffer::ChainBuffer;

#[napi(object, object_to_js = false)]
pub struct FetchStateEventRegistration {
    pub index: u32,
    pub contract_name: String,
    pub depends_on_addresses: bool,
    pub start_block: Option<i64>,
}

#[napi(object, object_to_js = false)]
pub struct FetchStateBlockRegistration {
    pub index: u32,
    pub start_block: Option<i64>,
    pub is_fetched: bool,
}

#[napi(object, object_to_js = false)]
pub struct FetchStateTransactionRegistration {
    pub index: u32,
}

#[napi(object, object_to_js = false)]
pub struct FetchStateParams {
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub on_event_registrations: Vec<FetchStateEventRegistration>,
    pub max_addr_in_partition: i64,
    pub chain_id: f64,
    pub known_height: i64,
    pub progress_block_number: i64,
    pub on_block_registrations: Vec<FetchStateBlockRegistration>,
    pub on_transaction_registrations: Vec<FetchStateTransactionRegistration>,
    pub block_lag: i64,
    pub block_throttle: i64,
    pub first_event_block: Option<i64>,
    pub client_filter_address_threshold: Option<i64>,
    pub is_resumed: bool,
    pub address_lengths: Vec<u32>,
    pub address_contract_ids: Vec<u32>,
    pub address_registration_blocks: Vec<i64>,
}

/// A notice in the shape of the ReScript `FetchState.notice` variant.
#[napi(object, object_from_js = false)]
pub struct FetchStateNotice {
    #[napi(js_name = "TAG")]
    pub tag: String,
    pub contract_name: String,
    pub address_count: Option<i64>,
    pub threshold: Option<i64>,
    pub contract_address: Option<String>,
    pub registered_from_block: Option<i64>,
    pub requested_from_block: Option<i64>,
}

impl From<Notice> for FetchStateNotice {
    fn from(notice: Notice) -> Self {
        let empty = |tag: &str, contract_name: String| FetchStateNotice {
            tag: tag.to_string(),
            contract_name,
            address_count: None,
            threshold: None,
            contract_address: None,
            registered_from_block: None,
            requested_from_block: None,
        };
        match notice {
            Notice::SwitchedToClientSideFiltering {
                contract_name,
                address_count,
                threshold,
            } => FetchStateNotice {
                address_count: Some(address_count),
                threshold: Some(threshold),
                ..empty("SwitchedToClientSideFiltering", contract_name)
            },
            Notice::SkippedInvalidAddress {
                contract_name,
                contract_address,
            } => FetchStateNotice {
                contract_address: Some(contract_address),
                ..empty("SkippedInvalidAddress", contract_name)
            },
            Notice::SkippedStoredDuplicate {
                contract_name,
                contract_address,
                registered_from_block,
                requested_from_block,
            } => FetchStateNotice {
                contract_address: Some(contract_address),
                registered_from_block: Some(registered_from_block),
                requested_from_block: Some(requested_from_block),
                ..empty("SkippedStoredDuplicate", contract_name)
            },
        }
    }
}

type OnNotice<'a> = Function<'a, FetchStateNotice, ()>;

/// Runs `f`, handing each notice it raises to `on_notice` as it is raised.
fn with_notices<T>(
    on_notice: &OnNotice<'_>,
    f: impl FnOnce(&mut dyn FnMut(Notice)) -> Result<T, String>,
) -> napi::Result<T> {
    let mut call_error = None;
    let result = f(&mut |notice| {
        if call_error.is_none() {
            if let Err(error) = on_notice.call(notice.into()) {
                call_error = Some(error);
            }
        }
    });
    if let Some(error) = call_error {
        return Err(error);
    }
    result.map_err(napi::Error::from_reason)
}

/// A query's selection, naming its registrations by index.
#[napi(object, object_from_js = false)]
pub struct FetchStateSelection {
    pub on_event_registration_indexes: Vec<u32>,
    pub on_block_registration_indexes: Vec<u32>,
    pub on_transaction_registration_indexes: Vec<u32>,
    pub depends_on_addresses: bool,
    pub client_filtered_contracts: Option<Vec<String>>,
    pub start_block: Option<i64>,
}

/// A query `getNextQuery` planned, handed back as is to mark it in flight and
/// to apply its response.
#[napi]
pub struct FetchStateQuery {
    query: Query,
}

#[napi]
impl FetchStateQuery {
    #[napi(getter)]
    pub fn partition_id(&self) -> String {
        self.query.partition_id.clone()
    }

    #[napi(getter, js_name = "fromBlock")]
    pub fn first_block(&self) -> i64 {
        self.query.from_block
    }

    #[napi(getter)]
    pub fn to_block(&self) -> Option<i64> {
        self.query.to_block
    }

    #[napi(getter)]
    pub fn is_chunk(&self) -> bool {
        self.query.is_chunk
    }

    #[napi(getter)]
    pub fn items_est(&self) -> i64 {
        self.query.items_est
    }

    #[napi(getter)]
    pub fn addresses(&self) -> AddressSet {
        self.query.addresses.clone()
    }

    #[napi(getter)]
    pub fn selection(&self) -> FetchStateSelection {
        let selection = &self.query.selection;
        FetchStateSelection {
            on_event_registration_indexes: selection
                .on_event_registrations
                .iter()
                .map(|reg| reg.index)
                .collect(),
            on_block_registration_indexes: selection
                .on_block_registrations
                .iter()
                .map(|reg| reg.index)
                .collect(),
            on_transaction_registration_indexes: selection
                .on_transaction_registrations
                .iter()
                .map(|reg| reg.index)
                .collect(),
            depends_on_addresses: selection.depends_on_addresses,
            client_filtered_contracts: selection.client_filtered_contracts.clone(),
            start_block: selection.start_block,
        }
    }
}

/// `nextQuery` as a kind and, for `Ready`, its queries.
#[napi(object, object_from_js = false)]
pub struct FetchStateNextQuery {
    pub kind: String,
    pub queries: Vec<FetchStateQuery>,
}

#[napi(object, object_from_js = false)]
pub struct FetchStateClientFilterPolicy {
    pub address_threshold: Option<i64>,
    pub all_dynamic_contracts: bool,
}

/// Shared with the chain's fetch loop in Rust, which plans and records queries
/// on the same state ReScript registers contracts and rolls back on.
#[napi(js_name = "FetchState")]
pub struct FetchStateHandle {
    pub(crate) state: Arc<Mutex<FetchState>>,
}

impl FetchStateHandle {
    fn state(&self) -> MutexGuard<'_, FetchState> {
        self.state.lock().unwrap()
    }
}

#[napi]
impl FetchStateHandle {
    #[napi(factory)]
    pub fn make(
        params: FetchStateParams,
        address_store: &AddressStore,
        addresses: Buffer,
        on_notice: OnNotice<'_>,
    ) -> napi::Result<Self> {
        let FetchStateParams {
            start_block,
            end_block,
            on_event_registrations,
            max_addr_in_partition,
            chain_id,
            known_height,
            progress_block_number,
            on_block_registrations,
            on_transaction_registrations,
            block_lag,
            block_throttle,
            first_event_block,
            client_filter_address_threshold,
            is_resumed,
            address_lengths,
            address_contract_ids,
            address_registration_blocks,
        } = params;
        let params = MakeParams {
            start_block,
            end_block,
            on_event_registrations: on_event_registrations
                .into_iter()
                .map(|reg| EventRegistration {
                    index: reg.index,
                    contract_name: reg.contract_name,
                    depends_on_addresses: reg.depends_on_addresses,
                    start_block: reg.start_block,
                })
                .collect(),
            max_addr_in_partition,
            chain_id,
            known_height,
            progress_block_number,
            on_block_registrations: on_block_registrations
                .into_iter()
                .map(|reg| BlockRegistration {
                    index: reg.index,
                    start_block: reg.start_block,
                    is_fetched: reg.is_fetched,
                })
                .collect(),
            on_transaction_registrations: on_transaction_registrations
                .into_iter()
                .map(|reg| TransactionRegistration { index: reg.index })
                .collect(),
            block_lag,
            block_throttle,
            first_event_block,
            client_filter_address_threshold,
            is_resumed,
        };
        let address_rows = SeedRows {
            addresses: &addresses,
            lengths: &address_lengths,
            contract_ids: &address_contract_ids,
            registration_blocks: &address_registration_blocks,
        };
        let state = with_notices(&on_notice, |on_notice| {
            FetchState::make(params, address_store, address_rows, on_notice)
        })?;
        Ok(Self {
            state: Arc::new(Mutex::new(state)),
        })
    }

    /// A copy that later changes to this one don't reach.
    #[napi]
    pub fn snapshot(&self) -> Self {
        Self {
            state: Arc::new(Mutex::new(self.state().clone())),
        }
    }

    #[napi(getter)]
    pub fn known_height(&self) -> i64 {
        self.state().known_height
    }

    #[napi(getter)]
    pub fn block_lag(&self) -> i64 {
        self.state().block_lag
    }

    #[napi(getter)]
    pub fn start_block(&self) -> i64 {
        self.state().start_block
    }

    #[napi(getter)]
    pub fn end_block(&self) -> Option<i64> {
        self.state().end_block
    }

    #[napi(getter)]
    pub fn first_event_block(&self) -> Option<i64> {
        self.state().first_event_block
    }

    #[napi(getter)]
    pub fn contract_register_backlog(&self) -> Vec<i64> {
        self.state().contract_register_backlog.clone()
    }

    #[napi(getter)]
    pub fn client_filter_policy(&self) -> FetchStateClientFilterPolicy {
        let state = self.state();
        FetchStateClientFilterPolicy {
            address_threshold: state.client_filter_policy.address_threshold,
            all_dynamic_contracts: state.client_filter_policy.all_dynamic_contracts,
        }
    }

    #[napi(getter)]
    pub fn dynamic_contracts(&self) -> Vec<String> {
        self.state()
            .optimized_partitions
            .dynamic_contracts
            .iter()
            .cloned()
            .collect()
    }

    #[napi]
    pub fn set_end_block(&self, end_block: Option<i64>) {
        self.state().end_block = end_block;
    }

    #[napi]
    pub fn set_first_event_block(&self, first_event_block: Option<i64>) {
        self.state().first_event_block = first_event_block;
    }

    #[napi]
    pub fn set_block_lag(&self, block_lag: i64) {
        self.state().block_lag = block_lag;
    }

    #[napi]
    pub fn buffer_block_number(&self) -> i64 {
        self.state().buffer_block_number()
    }

    #[napi]
    pub fn highest_fetched_block(&self) -> i64 {
        self.state().highest_fetched_block()
    }

    #[napi]
    pub fn buffer_ready_count(&self, buffer: &ChainBuffer, processing_block_number: i64) -> i64 {
        self.state()
            .buffer_ready_count(buffer, processing_block_number)
    }

    #[napi]
    pub fn has_ready_item(&self, buffer: &ChainBuffer, processing_block_number: i64) -> bool {
        self.state().has_ready_item(buffer, processing_block_number)
    }

    #[napi]
    pub fn register_dynamic_contracts(
        &self,
        address_store: &AddressStore,
        claim_ceiling: Option<i64>,
        registrations: Vec<AddressRegistration>,
        on_notice: OnNotice<'_>,
    ) -> napi::Result<()> {
        let mut state = self.state();
        with_notices(&on_notice, |on_notice| {
            state.register_dynamic_contracts(address_store, on_notice, claim_ceiling, registrations)
        })
    }

    #[napi]
    pub fn switch_dynamic_contracts_to_client_side_filtering(&self, address_store: &AddressStore) {
        self.state()
            .switch_dynamic_contracts_to_client_side_filtering(address_store);
    }

    #[napi]
    pub fn handle_query_result(
        &self,
        query: &FetchStateQuery,
        latest_fetched_block: i64,
        items_count: i64,
        registering_block_numbers: Vec<i64>,
    ) -> napi::Result<()> {
        self.state()
            .handle_query_result(
                &query.query,
                latest_fetched_block,
                items_count,
                &registering_block_numbers,
            )
            .map_err(napi::Error::from_reason)
    }

    #[napi]
    pub fn pop_contract_register_backlog(&self, blocks: Vec<i64>) {
        self.state().pop_contract_register_backlog(&blocks);
    }

    #[napi]
    pub fn start_fetching_queries(&self, queries: Vec<&FetchStateQuery>) -> napi::Result<()> {
        let queries: Vec<Query> = queries.into_iter().map(|q| q.query.clone()).collect();
        self.state()
            .start_fetching_queries(&queries)
            .map_err(napi::Error::from_reason)
    }

    #[napi]
    pub fn get_next_query(
        &self,
        processing_block_number: i64,
        chain_target_block: i64,
        chain_target_items: f64,
        chain_density: Option<f64>,
    ) -> FetchStateNextQuery {
        let (kind, queries) = match self.state().get_next_query(
            processing_block_number,
            chain_target_block,
            chain_target_items,
            chain_density,
        ) {
            NextQuery::WaitingForNewBlock => ("WaitingForNewBlock", Vec::new()),
            NextQuery::NothingToQuery => ("NothingToQuery", Vec::new()),
            NextQuery::Ready(queries) => ("Ready", queries),
        };
        FetchStateNextQuery {
            kind: kind.to_string(),
            queries: queries
                .into_iter()
                .map(|query| FetchStateQuery { query })
                .collect(),
        }
    }

    #[napi]
    pub fn partitions_count(&self) -> u32 {
        self.state().partitions_count() as u32
    }

    #[napi]
    pub fn rollback(
        &self,
        rolled_back_address_store: &AddressStore,
        target_block_number: i64,
    ) -> napi::Result<Vec<RolledBackAddress>> {
        self.state()
            .rollback(rolled_back_address_store, target_block_number)
            .map_err(napi::Error::from_reason)
    }

    #[napi]
    pub fn reset_pending_queries(&self) {
        self.state().reset_pending_queries();
    }

    #[napi]
    pub fn is_actively_indexing(&self, buffer: &ChainBuffer, processing_block_number: i64) -> bool {
        self.state()
            .is_actively_indexing(buffer, processing_block_number)
    }

    #[napi]
    pub fn is_fetching_at_head(&self) -> bool {
        self.state().is_fetching_at_head()
    }

    #[napi]
    pub fn is_within_head_client_filtering_distance(&self) -> bool {
        self.state().is_within_head_client_filtering_distance()
    }

    #[napi]
    pub fn is_ready_to_enter_reorg_threshold(
        &self,
        tolerance: i64,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> bool {
        self.state()
            .is_ready_to_enter_reorg_threshold(tolerance, buffer, processing_block_number)
    }

    #[napi]
    pub fn get_progress_percentage(
        &self,
        buffer: &ChainBuffer,
        processing_block_number: i64,
    ) -> f64 {
        self.state()
            .get_progress_percentage(buffer, processing_block_number)
    }

    #[napi]
    pub fn update_known_height(&self, known_height: i64) {
        self.state().update_known_height(known_height);
    }

    #[napi]
    pub fn max_chain_concurrency() -> i64 {
        MAX_CHAIN_CONCURRENCY
    }

    #[napi]
    pub fn head_client_filtering_distance() -> i64 {
        HEAD_CLIENT_FILTERING_DISTANCE
    }
}
