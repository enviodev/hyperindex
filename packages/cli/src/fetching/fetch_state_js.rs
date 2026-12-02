//! How a chain's fetch state crosses napi into `ChainFetch.make`: the
//! registrations as the plain records fetch state reads, and the notices it
//! raises in the shape of the ReScript `FetchState.notice` variant.

use napi::bindgen_prelude::{Buffer, Function};
use napi_derive::napi;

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

pub(crate) type OnNotice<'a> = Function<'a, FetchStateNotice, ()>;

/// Runs `f`, handing each notice it raises to `on_notice` as it is raised.
pub(crate) fn with_notices<T>(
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

/// The chain's fetch state, made from what `ChainState` read of the config and
/// storage, with the chain's stored addresses seeded into `address_store`.
pub(crate) fn make_fetch_state(
    params: FetchStateParams,
    address_store: &AddressStore,
    addresses: &Buffer,
    on_notice: &OnNotice<'_>,
) -> napi::Result<FetchState> {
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
        addresses,
        lengths: &address_lengths,
        contract_ids: &address_contract_ids,
        registration_blocks: &address_registration_blocks,
    };
    with_notices(on_notice, |on_notice| {
        FetchState::make(params, address_store, address_rows, on_notice)
    })
}
