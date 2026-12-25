//! The one type every production source is. It owns a client, times
//! its requests, and says what each client error means for the caller as a
//! `SourceFailure`; nothing a caller is expected to handle crosses as an
//! exception.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use futures_util::future::BoxFuture;
use napi_derive::napi;
use serde_json::json;

use super::data_source::{DataSource, SourceBug};
use super::evm_hypersync::{self, EvmHyperSyncClient, config::SerializationFormat};
use super::evm_rpc::{EvmRpcClient, EvmRpcClientConfig, NextPageParams};
use super::failure::{ClientError, SourceFailure, backoff, block_u32};
use super::fuel_hypersync::{self, FuelHyperSyncClient};
use super::heights::feed::{HeightDone, HeightOutcome, HeightSource, HeightStream, StreamHandle};
use super::heights::hypersync_sse::HyperSyncSse;
use super::heights::rpc_ws::RpcWs;
use super::heights::stream::{self, StreamSink, Transport};
use super::request_stats::RequestStat;
use super::svm_hypersync::{self, SvmHyperSyncClient};
use super::svm_page;
use super::svm_rpc::SvmRpcClient;
use crate::address_store::AddressSet;
use crate::chain_buffer::page::Page;
use crate::chain_buffer::{ChainBuffer, Ecosystem};
use crate::clock::{Busy, Clock};
use crate::logger::{BoundLogger, Level};

/// How often a HyperSync source with a height stream is asked for the height
/// while its stream isn't pushing one, as while it reconnects. The same second
/// an RPC source polls at by default.
const HYPERSYNC_POLLING_INTERVAL_MILLIS: u32 = 1_000;

/// How often HyperFuel, which has no height stream, is asked for the height on
/// every block: short enough that a chain at the head isn't held up behind it.
const HYPERFUEL_POLLING_INTERVAL_MILLIS: u32 = 400;

const MISSING_API_TOKEN: &str =
    "An Envio API token is required for using HyperSync as a data-source.
Set the ENVIO_API_TOKEN environment variable in your .env file.
Learn more or get a free Envio API token at: https://envio.dev/app/api-tokens";

#[napi(string_enum)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceFor {
    Sync,
    Fallback,
    Realtime,
}

/// `Config.hyperSync`.
#[derive(Clone)]
pub(crate) struct HyperSyncOptions {
    pub url: String,
    pub api_token: Option<String>,
    pub http_req_timeout_millis: u32,
    pub serialization_format: SerializationFormat,
    pub enable_query_caching: bool,
    /// RUST_LOG when set, else the configured level.
    pub log_filter: String,
}

/// `Config.sourceSyncOptions`: what config.yaml set, with environment
/// overrides applied. Defaults are filled in here.
#[derive(Clone)]
pub(crate) struct RpcSyncOptions {
    pub initial_block_interval: Option<u32>,
    pub backoff_multiplicative: Option<f64>,
    pub acceleration_additive: Option<u32>,
    pub interval_ceiling: Option<u32>,
    pub backoff_millis: Option<u32>,
    pub query_timeout_millis: Option<u32>,
    pub polling_interval: Option<u32>,
}

#[derive(Clone)]
pub(crate) struct RpcOptions {
    pub url: String,
    pub source_for: SourceFor,
    pub ws: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub sync_config: RpcSyncOptions,
}

#[derive(Clone)]
pub(crate) struct ChainSourcesConfig {
    pub chain_id: i64,
    pub ecosystem: String,
    pub hyper_sync: Option<HyperSyncOptions>,
    pub rpcs: Vec<RpcOptions>,
    /// How many addresses one `eth_getLogs` may carry when an address-free
    /// read is asked again by address.
    pub max_addresses_per_request: u32,
    pub user_agent: String,
}

/// Where a source's pushed heights come from.
#[derive(Clone)]
enum HeightSubscriptionTarget {
    HyperSyncSse {
        url: String,
        api_token: String,
        user_agent: String,
    },
    RpcWs {
        url: String,
    },
}

/// What the fetch loop asks a source for.
pub(crate) struct ItemsQuery {
    pub from_block: u32,
    /// Inclusive. Absent asks for everything the backend has from
    /// `from_block` on.
    pub to_block: Option<u32>,
    pub partition_id: String,
    pub on_event_registration_indexes: Vec<u32>,
    pub on_block_registration_indexes: Vec<u32>,
    pub on_transaction_registration_indexes: Vec<u32>,
    /// Contract names fetched address-free though their registrations depend
    /// on addresses.
    pub client_filtered_contracts: Option<Vec<String>>,
    pub retry: u32,
    pub reorgable_from: Option<u32>,
    pub known_height: u32,
    /// The planner's decision that the chain fetches at the head, where each
    /// request is the cost.
    pub is_head_fetching: bool,
}

impl ItemsQuery {
    /// The end an addon source asks its backend for: a query that selects no
    /// logs or transactions selects blocks only, and is bounded at the head.
    fn source_to_block(&self) -> Option<u32> {
        if self.on_event_registration_indexes.is_empty()
            && self.on_transaction_registration_indexes.is_empty()
        {
            Some(self.to_block.map_or(self.known_height, |to_block| {
                to_block.min(self.known_height)
            }))
        } else {
            self.to_block
        }
    }
}

#[expect(
    clippy::large_enum_variant,
    reason = "an answer lives for one call and is handed straight to the fetch loop, so the \
              page is kept by value rather than boxed"
)]
pub(crate) enum ItemsAnswer {
    Fetched {
        page: Page,
        latest_fetched_block_number: u32,
        known_height: Option<u32>,
        request_stats: Vec<RequestStat>,
    },
    Failed {
        failure: SourceFailure,
        request_stats: Vec<RequestStat>,
    },
}

#[expect(
    clippy::large_enum_variant,
    reason = "as `ItemsAnswer`: handed straight to the fetch loop, so the page is kept by value"
)]
pub(crate) enum BlockHashesAnswer {
    Hashes {
        page: Page,
        request_stats: Vec<RequestStat>,
    },
    Failed {
        failure: SourceFailure,
        request_stats: Vec<RequestStat>,
    },
}

enum SourceClient {
    EvmHyperSync(EvmHyperSyncClient),
    EvmRpc(Box<EvmRpcClient>),
    FuelHyperSync(FuelHyperSyncClient),
    SvmHyperSync(SvmHyperSyncClient),
    SvmRpc(SvmRpcClient),
}

#[derive(Clone)]
pub(crate) struct Source {
    /// Shared with the source's height feed, which asks it for the height
    /// from tasks of its own.
    client: Arc<SourceClient>,
    name: String,
    source_for: SourceFor,
    polling_interval: u32,
    height_subscription: Option<HeightSubscriptionTarget>,
    logger: BoundLogger,
    /// A rejected token is said once per source, not on every retry for the
    /// life of the process.
    warned_unauthorized: Arc<AtomicBool>,
    /// The chain's buffer, which a client reads to know the blocks and
    /// transactions it already holds.
    buffer: ChainBuffer,
    /// Shows each request while it is out on the network.
    clock: Arc<dyn Clock>,
}

fn indexes(indexes: &[u32]) -> Vec<i64> {
    indexes.iter().copied().map(i64::from).collect()
}

/// The host of an http(s) url, which names an RPC source without leaking a
/// key that rides in its path or query.
fn url_host(url: &str) -> Option<&str> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '?']).next().unwrap_or_default();
    (!host.is_empty()).then_some(host)
}

fn timed(method: &str, started: Instant) -> RequestStat {
    RequestStat::new(method, started.elapsed().as_secs_f64())
}

/// A page of items for `query`. An error is one no caller can handle: a bug,
/// which stops the indexer.
async fn fetch_items(
    client: Arc<SourceClient>,
    buffer: ChainBuffer,
    query: ItemsQuery,
    address_set: AddressSet,
) -> Result<ItemsAnswer, String> {
    let query = ItemsQuery {
        to_block: query.source_to_block(),
        ..query
    };
    let (address_set, buffer) = (&address_set, &buffer);
    {
        let started = Instant::now();
        let from_block = i64::from(query.from_block);
        // A page that ends where it began came from a replica that hasn't
        // reached the range.
        let behind_head_unless_advanced = |next_block: i64, page: Page, known_height, stats| {
            if next_block <= from_block {
                ItemsAnswer::Failed {
                    failure: SourceFailure::BehindHead {
                        block_number: query.from_block,
                    },
                    request_stats: stats,
                }
            } else {
                ItemsAnswer::Fetched {
                    page,
                    latest_fetched_block_number: block_u32(next_block - 1),
                    known_height,
                    request_stats: stats,
                }
            }
        };
        let hypersync_failure = |product: &'static str| {
            move |message: String| SourceFailure::Backoff {
                message: format!(
                    "Unexpected issue while fetching events from {product} client. Attempt a retry."
                ),
                backoff_millis: None,
                cause: Some(message),
            }
        };
        Ok(match &*client {
            SourceClient::EvmHyperSync(client) => {
                let params = evm_hypersync::ItemsQuery {
                    from_block,
                    to_block: query.to_block.map(i64::from),
                    on_event_registration_indexes: indexes(&query.on_event_registration_indexes),
                    on_block_registration_indexes: indexes(&query.on_block_registration_indexes),
                    on_transaction_registration_indexes: indexes(
                        &query.on_transaction_registration_indexes,
                    ),
                    client_filtered_contracts: query.client_filtered_contracts,
                    reorgable_from: query.reorgable_from.map(i64::from),
                };
                match client.get_items(params, address_set, buffer).await {
                    Ok((response, page)) => {
                        let stat = RequestStat {
                            response_blocks: Some(response.response_blocks),
                            ..timed("getLogs", started)
                        };
                        behind_head_unless_advanced(
                            response.next_block,
                            page,
                            response.archive_height.map(block_u32),
                            vec![stat],
                        )
                    }
                    Err(error) => ItemsAnswer::Failed {
                        failure: describe(error, hypersync_failure("HyperSync")),
                        request_stats: vec![timed("getLogs", started)],
                    },
                }
            }
            SourceClient::FuelHyperSync(client) => {
                let params = fuel_hypersync::EventItemsQuery {
                    from_block,
                    to_block: query.to_block.map(i64::from),
                    registration_indexes: indexes(&query.on_event_registration_indexes),
                    client_filtered_contracts: query.client_filtered_contracts,
                };
                match client.get_event_items(params, address_set).await {
                    Ok((response, page)) => behind_head_unless_advanced(
                        response.next_block,
                        page,
                        response.archive_height.map(block_u32),
                        vec![timed("getLogs", started)],
                    ),
                    Err(error) => ItemsAnswer::Failed {
                        failure: describe(error, hypersync_failure("HyperFuel")),
                        request_stats: vec![timed("getLogs", started)],
                    },
                }
            }
            SourceClient::SvmHyperSync(client) => {
                match client.get_items(svm_items_query(&query)).await {
                    Ok((response, page)) => ItemsAnswer::Fetched {
                        page,
                        latest_fetched_block_number: block_u32(response.next_slot - 1),
                        known_height: None,
                        request_stats: vec![timed("getInstructions", started)],
                    },
                    Err(error) => ItemsAnswer::Failed {
                        failure: describe(error, |message| SourceFailure::Backoff {
                            message: "Unexpected issue while fetching instructions from SVM \
                                      HyperSync. Attempt a retry."
                                .to_string(),
                            backoff_millis: None,
                            cause: Some(message),
                        }),
                        request_stats: vec![timed("getInstructions", started)],
                    },
                }
            }
            SourceClient::SvmRpc(client) => {
                let (result, request_stats) = client
                    .get_items(svm_items_query(&query), u64::from(query.known_height))
                    .await
                    .map_err(|error| format!("{error:#}"))?;
                match result {
                    Ok((response, page)) => ItemsAnswer::Fetched {
                        page,
                        latest_fetched_block_number: block_u32(response.next_slot - 1),
                        known_height: None,
                        request_stats,
                    },
                    Err(failure) => ItemsAnswer::Failed {
                        failure,
                        request_stats,
                    },
                }
            }
            SourceClient::EvmRpc(client) => {
                let known_height = u64::from(query.known_height);
                let params = NextPageParams {
                    from_block: u64::from(query.from_block),
                    // An RPC page always has an end, and none past the head.
                    to_block_ceiling: query.to_block.map_or(known_height, |to_block| {
                        u64::from(to_block).min(known_height)
                    }),
                    partition_id: query.partition_id,
                    on_event_registration_indexes: indexes(&query.on_event_registration_indexes),
                    on_block_registration_indexes: indexes(&query.on_block_registration_indexes),
                    on_transaction_registration_indexes: indexes(
                        &query.on_transaction_registration_indexes,
                    ),
                    client_filtered_contracts: query.client_filtered_contracts,
                    retry: i64::from(query.retry),
                    reorgable_from: query.reorgable_from.map(u64::from),
                    known_height,
                    is_head_fetching: query.is_head_fetching,
                };
                let (result, page) = client
                    .get_next_page(params, address_set, buffer)
                    .await
                    .map_err(|error| format!("{error:#}"))?;
                match result.result {
                    Ok(()) => ItemsAnswer::Fetched {
                        page,
                        latest_fetched_block_number: block_u32(result.to_block),
                        known_height: None,
                        request_stats: result.request_stats,
                    },
                    Err(failure) => ItemsAnswer::Failed {
                        failure,
                        request_stats: result.request_stats,
                    },
                }
            }
        })
    }
}

fn svm_items_query(query: &ItemsQuery) -> svm_page::ItemsQuery {
    svm_page::ItemsQuery {
        from_slot: i64::from(query.from_block),
        to_slot: query.to_block.map(i64::from),
        on_event_registration_indexes: indexes(&query.on_event_registration_indexes),
        on_block_registration_indexes: indexes(&query.on_block_registration_indexes),
        reorgable_from: query.reorgable_from.map(i64::from),
    }
}

async fn fetch_block_hashes(
    client: Arc<SourceClient>,
    block_numbers: Vec<u32>,
) -> BlockHashesAnswer {
    {
        let (result, request_stats) = match &*client {
            SourceClient::EvmHyperSync(client) => {
                with_source_failure(client.get_block_hashes(&block_numbers).await)
            }
            SourceClient::SvmHyperSync(client) => {
                with_source_failure(client.get_block_hashes(&block_numbers).await)
            }
            SourceClient::EvmRpc(client) => {
                with_source_failure(client.get_block_hashes(&block_numbers).await)
            }
            SourceClient::SvmRpc(client) => client.get_block_hashes(&block_numbers).await,
            SourceClient::FuelHyperSync(_) => (
                Err(backoff(
                    "HyperFuel does not support getting block hashes".to_string(),
                )),
                Vec::new(),
            ),
        };
        match result {
            Ok(page) => BlockHashesAnswer::Hashes {
                page,
                request_stats,
            },
            Err(failure) => BlockHashesAnswer::Failed {
                failure,
                request_stats,
            },
        }
    }
}

/// The answer of a client that leaves its errors for the source to classify.
fn with_source_failure(
    (result, request_stats): (Result<Page, ClientError>, Vec<RequestStat>),
) -> (Result<Page, SourceFailure>, Vec<RequestStat>) {
    (
        result.map_err(|error| describe(error, backoff)),
        request_stats,
    )
}

impl DataSource for Source {
    fn name(&self) -> &str {
        &self.name
    }

    fn source_for(&self) -> SourceFor {
        self.source_for
    }

    fn powered_by_hyper_sync(&self) -> bool {
        !matches!(
            *self.client,
            SourceClient::EvmRpc(_) | SourceClient::SvmRpc(_)
        )
    }

    /// HyperFuel can't read block hashes, and Fuel never rolls back.
    fn can_read_block_hashes(&self) -> bool {
        !matches!(*self.client, SourceClient::FuelHyperSync(_))
    }

    fn on_reorg(&self) {
        match &*self.client {
            SourceClient::EvmRpc(client) => client.on_reorg(),
            SourceClient::SvmRpc(client) => client.on_reorg(),
            SourceClient::EvmHyperSync(_)
            | SourceClient::FuelHyperSync(_)
            | SourceClient::SvmHyperSync(_) => {}
        }
    }

    fn get_items(
        &self,
        query: ItemsQuery,
        address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        let fetching = fetch_items(self.client.clone(), self.buffer.clone(), query, address_set);
        on_runtime(self.clock.network_call(), fetching)
    }

    fn get_block_hashes(
        &self,
        block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        let client = self.client.clone();
        on_runtime(self.clock.network_call(), async move {
            Ok(fetch_block_hashes(client, block_numbers).await)
        })
    }

    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(self.clone())
    }
}

/// Runs a request on the tokio runtime, whoever polls the answer: the fetch
/// loop polls on the JavaScript thread, which mustn't decode pages. `call`
/// is held until the request has its answer.
fn on_runtime<T: Send + 'static>(
    call: Busy,
    request: impl std::future::Future<Output = Result<T, SourceBug>> + Send + 'static,
) -> BoxFuture<'static, Result<T, SourceBug>> {
    let request = async move {
        let answer = request.await;
        drop(call);
        answer
    };
    let running = napi::bindgen_prelude::within_runtime_if_available(|| tokio::spawn(request));
    Box::pin(async move {
        running
            .await
            .unwrap_or_else(|error| Err(format!("The source request panicked: {error}")))
    })
}

impl Source {
    async fn read_height(&self) -> HeightOutcome {
        let started = Instant::now();
        let (result, request_stats) = match &*self.client {
            SourceClient::EvmRpc(client) => client.get_height().await,
            SourceClient::SvmRpc(client) => client.get_height().await,
            SourceClient::EvmHyperSync(client) => {
                (client.get_height().await, vec![timed("getHeight", started)])
            }
            SourceClient::FuelHyperSync(client) => {
                (client.get_height().await, vec![timed("getHeight", started)])
            }
            SourceClient::SvmHyperSync(client) => {
                (client.get_height().await, vec![timed("getHeight", started)])
            }
        };
        HeightOutcome {
            result: result.map_err(|error| {
                self.warn_once_if_unauthorized(&error);
                describe(error, backoff)
            }),
            request_stats,
        }
    }

    fn warn_once_if_unauthorized(&self, error: &ClientError) {
        let product = match &*self.client {
            SourceClient::FuelHyperSync(_) => "HyperFuel",
            SourceClient::EvmHyperSync(_) | SourceClient::SvmHyperSync(_) => "HyperSync",
            // An RPC source never sends the ENVIO_API_TOKEN, so its 401 is about
            // the url's own credentials, which its error already reports.
            SourceClient::EvmRpc(_) | SourceClient::SvmRpc(_) => return,
        };
        let ClientError::Other(error) = error else {
            return;
        };
        if !format!("{error:#}").contains("401 Unauthorized")
            || self.warned_unauthorized.swap(true, Ordering::Relaxed)
        {
            return;
        }
        self.logger.log(
            Level::ERROR,
            &format!(
                "Your ENVIO_API_TOKEN was rejected by {product} (401 Unauthorized). The indexer \
                 will not be able to fetch events. Update the token and try again using 'envio \
                 start' or 'envio dev'. For more info: https://docs.envio.dev/docs/HyperSync/api-tokens"
            ),
            &json!({}),
        );
    }
}

/// The source's height feed reads from the source itself, sharing its client.
impl HeightSource for Source {
    fn name(&self) -> &str {
        &self.name
    }

    fn polling_interval_millis(&self) -> u32 {
        self.polling_interval
    }

    fn request_height(&self, clock: &Arc<dyn Clock>, done: HeightDone) {
        let source = self.clone();
        let call = clock.network_call();
        clock.spawn(Box::pin(async move {
            let outcome = source.read_height().await;
            drop(call);
            done(Ok(outcome));
        }));
    }

    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        self.height_subscription
            .clone()
            .map(|target| Arc::new(target) as Arc<dyn HeightStream>)
    }
}

impl HeightStream for HeightSubscriptionTarget {
    fn open(&self, clock: Arc<dyn Clock>, sink: Arc<dyn StreamSink>) -> StreamHandle {
        let transport: Arc<dyn Transport> = match self.clone() {
            HeightSubscriptionTarget::HyperSyncSse {
                url,
                api_token,
                user_agent,
            } => Arc::new(HyperSyncSse::new(url, api_token, user_agent)),
            HeightSubscriptionTarget::RpcWs { url } => Arc::new(RpcWs::new(url)),
        };
        Box::new(stream::subscribe(clock, transport, sink))
    }
}

/// What a client error means for the caller. `other` describes an error the
/// client couldn't classify, from its message.
fn describe(error: ClientError, other: impl FnOnce(String) -> SourceFailure) -> SourceFailure {
    match error {
        ClientError::RateLimited { reset_ms } => SourceFailure::RateLimited {
            reset_ms: block_u32(reset_ms),
        },
        ClientError::BehindHead { block_number } => SourceFailure::BehindHead {
            block_number: block_u32(block_number),
        },
        ClientError::MissingFields(fields) => SourceFailure::WrongSourceForQuery {
            message: format!(
                "Source returned invalid data with missing required fields: {}",
                fields.join(", ")
            ),
        },
        ClientError::Other(error) => other(format!("{error:#}")),
    }
}

pub(crate) fn make_chain_sources(
    config: ChainSourcesConfig,
    buffer: &ChainBuffer,
    chain_logger: &BoundLogger,
    clock: &Arc<dyn Clock>,
) -> anyhow::Result<Vec<Source>> {
    let ecosystem = Ecosystem::parse(&config.ecosystem)?;
    let bind = |source: &str| chain_logger.with_fields(&json!({ "source": source }));
    let mut sources = Vec::new();
    if let Some(hyper_sync) = config.hyper_sync {
        let api_token = hyper_sync.api_token.ok_or_else(|| {
            if ecosystem == Ecosystem::Evm && !config.rpcs.is_empty() {
                anyhow::anyhow!(
                    "{MISSING_API_TOKEN}\n\nChain {} uses HyperSync for historical sync because \
                     none of its RPCs is set to `for: sync` (an RPC without `for` is a fallback \
                     on this chain). To use RPC only, set `for: sync` on an RPC for every chain \
                     that would otherwise use HyperSync, and remove `hypersync_config` from those \
                     chains.",
                    config.chain_id
                )
            } else {
                anyhow::anyhow!(MISSING_API_TOKEN)
            }
        })?;
        let http_req_timeout_millis = u64::from(hyper_sync.http_req_timeout_millis);
        let (name, client, streams) = match ecosystem {
            Ecosystem::Evm => (
                "HyperSync",
                SourceClient::EvmHyperSync(EvmHyperSyncClient::new(
                    evm_hypersync::ClientConfig {
                        url: hyper_sync.url.clone(),
                        api_token: api_token.clone(),
                        http_req_timeout_millis,
                        serialization_format: hyper_sync.serialization_format,
                        enable_query_caching: hyper_sync.enable_query_caching,
                        log_filter: hyper_sync.log_filter.clone(),
                    },
                    config.user_agent.clone(),
                    buffer,
                )?),
                true,
            ),
            Ecosystem::Fuel => (
                "HyperFuel",
                SourceClient::FuelHyperSync(FuelHyperSyncClient::new(
                    fuel_hypersync::ClientConfig {
                        url: hyper_sync.url.clone(),
                        api_token: api_token.clone(),
                        http_req_timeout_millis,
                    },
                    config.user_agent.clone(),
                    buffer,
                )?),
                false,
            ),
            Ecosystem::Svm => (
                "SvmHyperSync",
                SourceClient::SvmHyperSync(SvmHyperSyncClient::new(
                    svm_hypersync::SvmClientConfig {
                        url: hyper_sync.url.clone(),
                        api_token: api_token.clone(),
                        http_req_timeout_millis,
                    },
                    config.user_agent.clone(),
                    buffer,
                )?),
                true,
            ),
        };
        sources.push(Source {
            client: Arc::new(client),
            name: name.to_string(),
            source_for: SourceFor::Sync,
            polling_interval: if streams {
                HYPERSYNC_POLLING_INTERVAL_MILLIS
            } else {
                HYPERFUEL_POLLING_INTERVAL_MILLIS
            },
            height_subscription: streams.then_some(HeightSubscriptionTarget::HyperSyncSse {
                url: hyper_sync.url,
                api_token,
                user_agent: config.user_agent.clone(),
            }),
            logger: bind(name),
            warned_unauthorized: Arc::new(AtomicBool::new(false)),
            buffer: buffer.clone(),
            clock: clock.clone(),
        });
    }
    for rpc in config.rpcs {
        let host = url_host(&rpc.url).ok_or_else(|| {
            anyhow::anyhow!(
                "The RPC url for chain {} is in incorrect format. The RPC url needs to start \
                 with either http:// or https://",
                config.chain_id
            )
        })?;
        let name = format!("RPC ({host})");
        let sync = rpc.sync_config;
        let client = match ecosystem {
            Ecosystem::Evm => SourceClient::EvmRpc(Box::new(EvmRpcClient::new(
                EvmRpcClientConfig {
                    url: rpc.url,
                    headers: rpc.headers,
                    initial_block_interval: sync.initial_block_interval.unwrap_or(10_000),
                    backoff_multiplicative: sync.backoff_multiplicative.unwrap_or(0.8),
                    acceleration_additive: sync.acceleration_additive.unwrap_or(500),
                    interval_ceiling: sync.interval_ceiling.unwrap_or(10_000),
                    backoff_millis: sync.backoff_millis.unwrap_or(2_000),
                    query_timeout_millis: sync.query_timeout_millis.unwrap_or(20_000),
                    max_addresses_per_request: config.max_addresses_per_request,
                },
                buffer,
                chain_logger.clone(),
            )?)),
            Ecosystem::Svm => SourceClient::SvmRpc(SvmRpcClient::new(
                rpc.url,
                rpc.headers,
                buffer,
                clock.clone(),
            )?),
            // config.yaml gives a Fuel chain no RPC.
            Ecosystem::Fuel => continue,
        };
        sources.push(Source {
            client: Arc::new(client),
            source_for: rpc.source_for,
            polling_interval: sync.polling_interval.unwrap_or(1_000),
            height_subscription: rpc.ws.map(|url| HeightSubscriptionTarget::RpcWs { url }),
            logger: bind(&name),
            name,
            warned_unauthorized: Arc::new(AtomicBool::new(false)),
            buffer: buffer.clone(),
            clock: clock.clone(),
        });
    }
    Ok(sources)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain_buffer::{ChainBufferConfig, RegistrationsInput};
    use crate::logger::Logger;

    /// Each source a chain's config makes, by name, and whether it has a
    /// height stream to open.
    fn streams(ecosystem: &str, hyper_sync: bool, rpc_ws: &[Option<&str>]) -> Vec<(String, bool)> {
        let rpcs = rpc_ws
            .iter()
            .map(|ws| ("https://rpc.example.test".to_string(), *ws))
            .collect::<Vec<_>>();
        sources(ecosystem, hyper_sync, &rpcs, &Logger::make_in_memory())
            .iter()
            .map(|source| (source.name.clone(), source.height_stream().is_some()))
            .collect()
    }

    /// The sources a chain's config makes, with an RPC source for each url and
    /// its optional WebSocket url.
    fn sources(
        ecosystem: &str,
        hyper_sync: bool,
        rpcs: &[(String, Option<&str>)],
        logger: &Logger,
    ) -> Vec<Source> {
        let registrations = match ecosystem {
            "svm" => RegistrationsInput::Svm { programs: vec![] },
            "fuel" => RegistrationsInput::Fuel {
                registrations: vec![],
            },
            _ => RegistrationsInput::Evm {
                registrations: vec![],
            },
        };
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations,
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &crate::address_store::test_support::evm_store(&[]),
        )
        .unwrap();
        let config = ChainSourcesConfig {
            chain_id: 1,
            ecosystem: ecosystem.to_string(),
            hyper_sync: hyper_sync.then(|| HyperSyncOptions {
                url: "https://hypersync.example.test".to_string(),
                api_token: Some("token".to_string()),
                http_req_timeout_millis: 10_000,
                serialization_format: SerializationFormat::CapnProto,
                enable_query_caching: true,
                log_filter: "error".to_string(),
            }),
            rpcs: rpcs
                .iter()
                .map(|(url, ws)| RpcOptions {
                    url: url.clone(),
                    source_for: SourceFor::Sync,
                    ws: ws.map(str::to_string),
                    headers: None,
                    sync_config: RpcSyncOptions {
                        initial_block_interval: None,
                        backoff_multiplicative: None,
                        acceleration_additive: None,
                        interval_ceiling: None,
                        backoff_millis: None,
                        query_timeout_millis: None,
                        polling_interval: None,
                    },
                })
                .collect(),
            max_addresses_per_request: 1_000,
            user_agent: "test".to_string(),
        };
        let clock: Arc<dyn Clock> = Arc::new(crate::clock::SystemClock::new());
        make_chain_sources(config, &buffer, &logger.bind(Vec::new()), &clock).unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_rpc_refusing_its_own_credentials_does_not_blame_the_envio_api_token() {
        use crate::sources::testing::mock_rpc_server::{MockRpcServer, Reply, expect};
        let server = MockRpcServer::new(vec![expect(
            "eth_blockNumber",
            Reply::Raw {
                status: 401,
                headers: vec![],
                body: "unauthorized".to_string(),
            },
        )]);
        let logger = Logger::make_in_memory();
        let rpc = sources("evm", false, &[(server.url(), None)], &logger)
            .into_iter()
            .next()
            .unwrap();
        assert_eq!(
            (rpc.read_height().await.result, logger.in_memory_lines()),
            (
                Err(SourceFailure::Backoff {
                    message: "invalid JSON-RPC response for eth_blockNumber (HTTP 401 \
                              Unauthorized): expected value at line 1 column 1; body: \
                              unauthorized"
                        .to_string(),
                    backoff_millis: None,
                    cause: None,
                }),
                Vec::<serde_json::Value>::new()
            )
        );
    }

    #[test]
    fn a_source_streams_heights_where_its_server_pushes_them() {
        assert_eq!(
            [
                streams("evm", true, &[None, Some("wss://rpc.example.test/ws")]),
                streams("svm", true, &[]),
                streams("fuel", true, &[]),
            ],
            [
                vec![
                    ("HyperSync".to_string(), true),
                    ("RPC (rpc.example.test)".to_string(), false),
                    ("RPC (rpc.example.test)".to_string(), true),
                ],
                vec![("SvmHyperSync".to_string(), true)],
                vec![("HyperFuel".to_string(), false)],
            ]
        );
    }

    /// The error a chain with no API token for its HyperSync source fails with.
    fn missing_token_error(rpcs: Vec<RpcOptions>) -> String {
        let buffer = ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Evm {
                    registrations: vec![],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
            },
            &crate::address_store::test_support::evm_store(&[]),
        )
        .unwrap();
        let config = ChainSourcesConfig {
            chain_id: 1,
            ecosystem: "evm".to_string(),
            hyper_sync: Some(HyperSyncOptions {
                url: "https://hypersync.example.test".to_string(),
                api_token: None,
                http_req_timeout_millis: 10_000,
                serialization_format: SerializationFormat::CapnProto,
                enable_query_caching: true,
                log_filter: "error".to_string(),
            }),
            rpcs,
            max_addresses_per_request: 1_000,
            user_agent: "test".to_string(),
        };
        make_chain_sources(config, &buffer, &Logger::make_in_memory().bind(Vec::new()))
            .err()
            .unwrap()
            .to_string()
    }

    #[test]
    fn a_missing_token_explains_why_a_chain_with_rpcs_uses_hypersync() {
        let fallback = RpcOptions {
            url: "https://rpc.example.test".to_string(),
            source_for: SourceFor::Fallback,
            ws: None,
            headers: None,
            sync_config: RpcSyncOptions {
                initial_block_interval: None,
                backoff_multiplicative: None,
                acceleration_additive: None,
                interval_ceiling: None,
                backoff_millis: None,
                query_timeout_millis: None,
                polling_interval: None,
            },
        };
        assert_eq!(
            [
                missing_token_error(vec![fallback]),
                missing_token_error(vec![])
            ],
            [
                format!(
                    "{MISSING_API_TOKEN}\n\nChain 1 uses HyperSync for historical sync because \
                     none of its RPCs is set to `for: sync` (an RPC without `for` is a fallback \
                     on this chain). To use RPC only, set `for: sync` on an RPC for every chain \
                     that would otherwise use HyperSync, and remove `hypersync_config` from those \
                     chains."
                ),
                MISSING_API_TOKEN.to_string(),
            ]
        );
    }

    #[test]
    fn hyperfuel_polls_its_height_faster_than_a_hypersync_source_that_streams() {
        let polling_interval = |ecosystem| {
            sources(ecosystem, true, &[], &Logger::make_in_memory())
                .iter()
                .map(|source| (source.name.clone(), source.polling_interval))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            [
                polling_interval("evm"),
                polling_interval("svm"),
                polling_interval("fuel")
            ],
            [
                vec![("HyperSync".to_string(), 1_000)],
                vec![("SvmHyperSync".to_string(), 1_000)],
                vec![("HyperFuel".to_string(), 400)],
            ]
        );
    }

    #[test]
    fn an_rpc_source_is_named_by_its_host_alone() {
        assert_eq!(
            [
                url_host("https://eth.rpc.hypersync.xyz?api_key=123"),
                url_host("http://127.0.0.1:8545/v1/key"),
                url_host("ws://127.0.0.1:8545"),
                url_host("https://"),
            ],
            [
                Some("eth.rpc.hypersync.xyz"),
                Some("127.0.0.1:8545"),
                None,
                None
            ]
        );
    }

    #[test]
    fn a_client_error_is_described_by_its_kind() {
        let failures = [
            describe(ClientError::RateLimited { reset_ms: 2_000 }, backoff),
            describe(ClientError::BehindHead { block_number: 7 }, backoff),
            describe(
                ClientError::MissingFields(vec!["block.timestamp".to_string()]),
                backoff,
            ),
            describe(ClientError::Other(anyhow::anyhow!("boom")), backoff),
        ];
        assert_eq!(
            failures,
            [
                SourceFailure::RateLimited { reset_ms: 2_000 },
                SourceFailure::BehindHead { block_number: 7 },
                SourceFailure::WrongSourceForQuery {
                    message: "Source returned invalid data with missing required fields: \
                              block.timestamp"
                        .to_string(),
                },
                SourceFailure::Backoff {
                    message: "boom".to_string(),
                    backoff_millis: None,
                    cause: None,
                },
            ]
        );
    }
}
