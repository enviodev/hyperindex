//! How a chain crosses napi into `ChainFetch.make`: one record of what the
//! chain is made from, the registrations as the plain records fetch state
//! reads, and the notices it raises in the shape of the ReScript
//! `FetchState.notice` variant.

use napi::bindgen_prelude::{Buffer, Function};
use napi_derive::napi;

use super::chain::{ChainFetchConfig, ProcessingFacts};
use super::fetch_state::{
    BlockRegistration, EventRegistration, FetchState, MakeParams, Notice, SeedRows,
    TransactionRegistration,
};
use crate::address_store::AddressStore;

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

/// What a chain's fetching is made from: what `ChainState` read of the config
/// and storage.
#[napi(object, object_to_js = false)]
pub struct ChainFetchParams {
    /// Any safe integer: config.yaml accepts chain ids past 32 bits.
    pub chain_id: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub on_event_registrations: Vec<FetchStateEventRegistration>,
    pub max_addr_in_partition: i64,
    pub known_height: i64,
    /// The last block processing committed; fetching resumes past it.
    pub progress_block_number: i64,
    pub on_block_registrations: Vec<FetchStateBlockRegistration>,
    pub on_transaction_registrations: Vec<FetchStateTransactionRegistration>,
    /// The configured lag, which entering the reorg threshold leaves in place.
    pub block_lag: i64,
    pub block_throttle: i64,
    pub first_event_block: Option<i64>,
    pub client_filter_address_threshold: Option<i64>,
    pub is_resumed: bool,
    pub should_rollback_on_reorg: bool,
    /// The resumed depth, not the config one.
    pub max_reorg_depth: i64,
    pub is_in_reorg_threshold: bool,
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
fn pre_threshold_block_lag(params: &ChainFetchParams) -> i64 {
    let reorg_window_lag = if !params.should_rollback_on_reorg
        || params.is_in_reorg_threshold
        || params.max_reorg_depth == 0
    {
        0
    } else {
        params.max_reorg_depth + 1
    };
    reorg_window_lag.max(params.block_lag)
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

pub(crate) type OnNotice<'a> = Function<'a, FetchStateNotice, ()>;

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

/// The chain's fetching settings, the processing facts it starts from, and its
/// fetch state, with the chain's stored addresses seeded into `address_store`.
pub(crate) fn make_chain_parts(
    params: ChainFetchParams,
    address_store: &AddressStore,
    addresses: &Buffer,
    on_notice: &OnNotice<'_>,
) -> napi::Result<(ChainFetchConfig, ProcessingFacts, FetchState)> {
    let chain_id = u64::try_from(params.chain_id).map_err(|_| {
        napi::Error::from_reason(format!(
            "Invalid chain id {}: it must be a non-negative integer.",
            params.chain_id
        ))
    })?;
    let pre_threshold_block_lag = pre_threshold_block_lag(&params);
    let ChainFetchParams {
        chain_id: _,
        start_block,
        end_block,
        on_event_registrations,
        max_addr_in_partition,
        known_height,
        progress_block_number,
        on_block_registrations,
        on_transaction_registrations,
        block_lag,
        block_throttle,
        first_event_block,
        client_filter_address_threshold,
        is_resumed,
        should_rollback_on_reorg,
        max_reorg_depth,
        is_in_reorg_threshold,
        has_contract_register,
        chain_density,
        reorg_threshold_ready_tolerance,
        address_lengths,
        address_contract_ids,
        address_registration_blocks,
    } = params;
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
    let fetch_state = with_notices(on_notice, |on_notice| {
        FetchState::make(params, address_store, address_rows, on_notice)
    })?;
    Ok((config, facts, fetch_state))
}
