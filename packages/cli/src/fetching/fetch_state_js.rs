//! How a chain's fetching crosses napi into `Runtime.make`: one record of what
//! the chain is made from, with the registrations as the plain records fetch
//! state reads.

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

use super::chain::{ChainFetchConfig, ProcessingFacts};
use super::fetch_state::{
    BlockRegistration, EventRegistration, FetchState, MakeParams, Notice, SeedRows,
    TransactionRegistration,
};
use crate::address_store::AddressStore;
use crate::js_number::chain_id_from_js;

/// What a chain's fetching is made from: what `ChainState` read of the config
/// and storage.
#[napi(object, object_to_js = false)]
pub struct ChainFetchParams {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub chain_id: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub on_event_registrations: Vec<EventRegistration>,
    pub max_addr_in_partition: i64,
    pub known_height: i64,
    /// The last block processing committed, as storage keeps it: -1 for a
    /// chain that has processed nothing.
    pub stored_progress_block_number: i64,
    pub on_block_registrations: Vec<BlockRegistration>,
    pub on_transaction_registrations: Vec<TransactionRegistration>,
    /// The configured lag, which entering the reorg threshold leaves in place.
    pub block_lag: i64,
    pub block_throttle: i64,
    pub first_event_block: Option<i64>,
    pub client_filter_address_threshold: Option<i64>,
    pub is_resumed: bool,
    pub should_rollback_on_reorg: bool,
    /// The resumed depth, not the config one.
    pub max_reorg_depth: i64,
    pub has_contract_register: bool,
    pub chain_density: Option<f64>,
    /// How close to the head the frontier counts as ready to enter the reorg
    /// threshold.
    pub reorg_threshold_ready_tolerance: i64,
    pub address_lengths: Vec<u32>,
    pub address_contract_ids: Vec<u32>,
    pub address_registration_blocks: Vec<i64>,
}

/// The lag fetching keeps before the reorg threshold: past the reorg window,
/// so the last pre-threshold page ends below it and the window's first block is
/// read by a page that knows it is reorgable. Against the resumed depth: a
/// reduced config depth would let fetching enter the stored rollback window
/// without history. Never below the configured lag.
fn pre_threshold_block_lag(params: &ChainFetchParams, is_in_reorg_threshold: bool) -> i64 {
    let reorg_window_lag =
        if !params.should_rollback_on_reorg || is_in_reorg_threshold || params.max_reorg_depth == 0
        {
            0
        } else {
            params.max_reorg_depth + 1
        };
    reorg_window_lag.max(params.block_lag)
}

/// The last block processing committed. A chain that has processed nothing
/// stands at the block before its start, so fetching starts at the start.
fn progress_block_number(stored_progress_block_number: i64, start_block: i64) -> i64 {
    if stored_progress_block_number >= 0 {
        stored_progress_block_number
    } else {
        start_block - 1
    }
}

/// The chain's fetching settings, the processing facts it starts from, and its
/// fetch state, with the chain's stored addresses seeded into `address_store`;
/// what that raises goes to `on_notice`. `is_in_reorg_threshold` is the
/// indexer's, which every chain starts with.
pub(crate) fn make_chain_parts(
    params: ChainFetchParams,
    is_in_reorg_threshold: bool,
    address_store: &AddressStore,
    addresses: &Buffer,
    on_notice: &mut dyn FnMut(Notice),
) -> napi::Result<(ChainFetchConfig, ProcessingFacts, FetchState)> {
    let chain_id = chain_id_from_js(params.chain_id)?;
    let pre_threshold_block_lag = pre_threshold_block_lag(&params, is_in_reorg_threshold);
    let ChainFetchParams {
        chain_id: _,
        start_block,
        end_block,
        on_event_registrations,
        max_addr_in_partition,
        known_height,
        stored_progress_block_number,
        on_block_registrations,
        on_transaction_registrations,
        block_lag,
        block_throttle,
        first_event_block,
        client_filter_address_threshold,
        is_resumed,
        should_rollback_on_reorg,
        max_reorg_depth,
        has_contract_register,
        chain_density,
        reorg_threshold_ready_tolerance,
        address_lengths,
        address_contract_ids,
        address_registration_blocks,
    } = params;
    let progress_block_number = progress_block_number(stored_progress_block_number, start_block);
    let config = ChainFetchConfig {
        chain_id,
        block_lag,
        should_rollback_on_reorg,
        max_reorg_depth,
        has_contract_register,
        reorg_threshold_ready_tolerance,
    };
    let facts = ProcessingFacts {
        processing_block_number: progress_block_number,
        chain_density,
        is_in_reorg_threshold,
    };
    let params = MakeParams {
        start_block,
        end_block,
        on_event_registrations,
        max_addr_in_partition,
        chain_id,
        known_height,
        progress_block_number,
        on_block_registrations,
        on_transaction_registrations,
        block_lag: pre_threshold_block_lag,
        block_throttle,
        first_event_block,
        client_filter_address_threshold,
        is_resumed,
    };
    let address_rows = SeedRows {
        addresses,
        lengths: &address_lengths,
        contract_ids: &address_contract_ids,
        registration_blocks: &address_registration_blocks,
    };
    let fetch_state = FetchState::make(params, address_store, address_rows, on_notice)
        .map_err(napi::Error::from_reason)?;
    Ok((config, facts, fetch_state))
}
