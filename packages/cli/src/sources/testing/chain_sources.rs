//! A chain's sources as the fetch loop holds them, for tests that ask one for a
//! page or for block hashes against a local server.

use std::sync::Arc;

use crate::address_store::{AddressSet, AddressStore};
use crate::chain_buffer::page::Page;
use crate::chain_buffer::schedule::BlockHandlerInput;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, RegistrationsInput};
use crate::clock::{Clock, SystemClock};
use crate::ecosystems::evm::registration::OnEventRegistrationInput;
use crate::logger::Logger;
use crate::sources::data_source::DataSource;
use crate::sources::evm_hypersync::config::SerializationFormat;
use crate::sources::failure::SourceFailure;
use crate::sources::request_stats::RequestStat;
use crate::sources::source::{
    BlockHashesAnswer, ChainSourcesConfig, HyperSyncOptions, ItemsAnswer, ItemsQuery, RpcOptions,
    RpcSyncOptions, Source, SourceFor, make_chain_sources,
};

/// The token the mock HyperSync server's clients send: the client rejects one
/// that isn't a UUID before it reaches the server.
pub(crate) const API_TOKEN: &str = "00000000-0000-0000-0000-000000000000";

/// A chain buffer over EVM event registrations, with no block, transaction or
/// contract-register handlers.
pub(crate) fn evm_buffer(
    registrations: Vec<OnEventRegistrationInput>,
    store: &AddressStore,
    should_checksum: bool,
) -> ChainBuffer {
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm { registrations },
            should_checksum,
            contract_register_indexes: vec![],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Default::default(),
        },
        store,
    )
    .unwrap()
}

/// The block handlers of the block-handler source tests, by registration
/// index: `headers` every 2 blocks from 10 reading the timestamp and miner,
/// `sparse` every 5,000 blocks from 10 and `early` on blocks 0 to 5, both
/// reading the miner.
pub(crate) const HEADERS: u32 = 0;
pub(crate) const SPARSE: u32 = 1;
pub(crate) const EARLY: u32 = 2;

pub(crate) fn block_handlers() -> Vec<BlockHandlerInput> {
    use crate::ecosystems::evm::fields::EvmBlockField;
    let mask = |fields: &[EvmBlockField]| {
        Some(
            fields
                .iter()
                .fold(1u64 << EvmBlockField::Number as u32, |mask, field| {
                    mask | 1 << *field as u32
                }) as f64,
        )
    };
    vec![
        BlockHandlerInput {
            index: i64::from(HEADERS),
            start_block: Some(10),
            end_block: None,
            interval: 2,
            block_field_mask: mask(&[EvmBlockField::Timestamp, EvmBlockField::Miner]),
        },
        BlockHandlerInput {
            index: i64::from(SPARSE),
            start_block: Some(10),
            end_block: None,
            interval: 5_000,
            block_field_mask: mask(&[EvmBlockField::Miner]),
        },
        BlockHandlerInput {
            index: i64::from(EARLY),
            start_block: Some(0),
            end_block: Some(5),
            interval: 1,
            block_field_mask: mask(&[EvmBlockField::Miner]),
        },
    ]
}

/// A query for the blocks `block_handler` runs on in `[from_block,
/// to_block]`, with every block final.
pub(crate) fn blocks_query(
    block_handler: u32,
    from_block: u32,
    to_block: Option<u32>,
    known_height: u32,
) -> ItemsQuery {
    ItemsQuery {
        on_event_registration_indexes: vec![],
        on_block_registration_indexes: vec![block_handler],
        known_height,
        ..events_query(from_block, to_block, vec![])
    }
}

/// A chain buffer over EVM block handlers alone.
pub(crate) fn evm_block_handler_buffer(block_handlers: Vec<BlockHandlerInput>) -> ChainBuffer {
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Evm {
                registrations: vec![],
            },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers,
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Default::default(),
        },
        &crate::address_store::test_support::evm_store(&[]),
    )
    .unwrap()
}

fn only_source(config: ChainSourcesConfig, buffer: &ChainBuffer) -> Source {
    let mut sources = make_chain_sources(
        config,
        buffer,
        &Logger::make_in_memory().bind(Vec::new()),
        &(Arc::new(SystemClock::new()) as Arc<dyn Clock>),
    )
    .unwrap();
    assert_eq!(sources.len(), 1, "the config names one source");
    sources.remove(0)
}

/// The HyperSync source of an `ecosystem` chain served at `url`.
pub(crate) fn hyper_sync_source(ecosystem: &str, url: String, buffer: &ChainBuffer) -> Source {
    hyper_sync_source_with_token(ecosystem, url, API_TOKEN, buffer)
}

pub(crate) fn hyper_sync_source_with_token(
    ecosystem: &str,
    url: String,
    api_token: &str,
    buffer: &ChainBuffer,
) -> Source {
    only_source(
        ChainSourcesConfig {
            chain_id: 1,
            ecosystem: ecosystem.to_string(),
            hyper_sync: Some(HyperSyncOptions {
                url,
                api_token: Some(api_token.to_string()),
                http_req_timeout_millis: 10_000,
                serialization_format: SerializationFormat::Json,
                enable_query_caching: false,
                log_filter: "error".to_string(),
            }),
            rpcs: vec![],
            max_addresses_per_request: 5_000,
            user_agent: "test".to_string(),
        },
        buffer,
    )
}

/// What config.yaml leaves an RPC source at: every option its default.
pub(crate) fn default_sync_options() -> RpcSyncOptions {
    RpcSyncOptions {
        initial_block_interval: None,
        backoff_multiplicative: None,
        acceleration_additive: None,
        interval_ceiling: None,
        backoff_millis: None,
        query_timeout_millis: None,
        polling_interval: None,
    }
}

/// The RPC source of an EVM chain served at `url`.
pub(crate) fn rpc_source(
    url: String,
    buffer: &ChainBuffer,
    sync_config: RpcSyncOptions,
    max_addresses_per_request: u32,
) -> Source {
    only_source(
        ChainSourcesConfig {
            chain_id: 1,
            ecosystem: "evm".to_string(),
            hyper_sync: None,
            rpcs: vec![RpcOptions {
                url,
                source_for: SourceFor::Sync,
                ws: None,
                headers: None,
                sync_config,
            }],
            max_addresses_per_request,
            user_agent: "test".to_string(),
        },
        buffer,
    )
}

/// A query for the events of `event_indexes` in blocks `[from_block,
/// to_block]`, far below a head at block 100 and with every block final.
pub(crate) fn events_query(
    from_block: u32,
    to_block: Option<u32>,
    event_indexes: Vec<u32>,
) -> ItemsQuery {
    ItemsQuery {
        from_block,
        to_block,
        partition_id: "0".to_string(),
        on_event_registration_indexes: event_indexes,
        on_block_registration_indexes: vec![],
        on_transaction_registration_indexes: vec![],
        client_filtered_contracts: None,
        retry: 0,
        reorgable_from: None,
        known_height: 100,
        is_head_fetching: false,
    }
}

/// A page a source fetched, or what stopped it.
pub(crate) struct Fetched {
    pub(crate) result: Result<FetchedPage, SourceFailure>,
    pub(crate) request_stats: Vec<RequestStat>,
}

pub(crate) struct FetchedPage {
    pub(crate) page: Page,
    pub(crate) latest_fetched_block_number: u32,
    pub(crate) known_height: Option<u32>,
}

impl Fetched {
    /// The last block the page covers, or what stopped it.
    pub(crate) fn latest_fetched_block(&self) -> Result<u32, SourceFailure> {
        self.result
            .as_ref()
            .map(|fetched| fetched.latest_fetched_block_number)
            .map_err(Clone::clone)
    }

    /// The methods of the requests the call made, in order.
    pub(crate) fn methods(&self) -> Vec<String> {
        self.request_stats
            .iter()
            .map(|stat| stat.method.clone())
            .collect()
    }

    pub(crate) fn page(self) -> FetchedPage {
        match self.result {
            Ok(fetched) => fetched,
            Err(failure) => panic!("the source failed: {failure:?}"),
        }
    }
}

/// Asks `source` for `query`'s page.
pub(crate) async fn fetch(source: &Source, query: ItemsQuery, address_set: &AddressSet) -> Fetched {
    match DataSource::get_items(source, query, address_set.clone())
        .await
        .unwrap()
    {
        ItemsAnswer::Fetched {
            page,
            latest_fetched_block_number,
            known_height,
            request_stats,
        } => Fetched {
            result: Ok(FetchedPage {
                page,
                latest_fetched_block_number,
                known_height,
            }),
            request_stats,
        },
        ItemsAnswer::Failed {
            failure,
            request_stats,
        } => Fetched {
            result: Err(failure),
            request_stats,
        },
    }
}

/// Asks `source` for the hashes of `block_numbers`: the page holding them, or
/// what stopped it, and the methods of the requests it made.
pub(crate) async fn fetch_block_hashes(
    source: &Source,
    block_numbers: Vec<u32>,
) -> (Result<Page, SourceFailure>, Vec<String>) {
    let (result, request_stats) = match DataSource::get_block_hashes(source, block_numbers)
        .await
        .unwrap()
    {
        BlockHashesAnswer::Hashes {
            page,
            request_stats,
        } => (Ok(page), request_stats),
        BlockHashesAnswer::Failed {
            failure,
            request_stats,
        } => (Err(failure), request_stats),
    };
    (
        result,
        request_stats.into_iter().map(|stat| stat.method).collect(),
    )
}

/// The rows a page carries, counted the way a merge keeps them.
pub(crate) fn row_count(page: &Page, ecosystem_buffer: &ChainBuffer) -> u32 {
    ecosystem_buffer.merge_page(page, 0, true).rows_kept
}
