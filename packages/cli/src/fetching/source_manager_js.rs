//! The fetch loop as JavaScript sees it.

use std::sync::Arc;

use napi::bindgen_prelude::PromiseRaw;
use napi::Env;
use napi_derive::napi;

use super::latest_start_block::{self, HeadRetry};
use super::source_manager::{SourceManager, Timing};
use crate::chain_buffer::{ChainBuffer, Ecosystem};
use crate::clock::ClockHandle;
use crate::logger::Logger;
use crate::sources::data_source::DataSource;
use crate::sources::heights::feed::RetrySchedule;
use crate::sources::js_source::JsSource;
use crate::sources::source::{make_chain_sources, ChainSourcesConfig};

/// A chain's sources: the ones its config names, built here, then the ones
/// written in JavaScript.
fn chain_sources(
    config: Option<ChainSourcesConfig>,
    buffer: &ChainBuffer,
    js_sources: Vec<&JsSource>,
    logger: &Logger,
    bound_fields_json: &[String],
) -> napi::Result<Vec<Arc<dyn DataSource>>> {
    let production = match config {
        Some(config) => make_chain_sources(config, buffer, logger, bound_fields_json.to_vec())
            .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?,
        None => Vec::new(),
    };
    Ok(production
        .into_iter()
        .map(|source| Arc::new(source) as Arc<dyn DataSource>)
        .chain(
            js_sources
                .into_iter()
                .map(|source| Arc::new(source.clone()) as Arc<dyn DataSource>),
        )
        .collect())
}

/// What a chain's `start_block: latest` resolves against.
#[napi(object)]
pub struct LatestStartBlockChain {
    /// As the chain's error texts name it.
    pub chain_id: String,
    pub end_block: Option<i64>,
    pub retry: HeadRetry,
}

/// `SourceManager.timing`: every field defaults to the production value.
#[napi(object)]
pub struct SourceTiming {
    pub new_block_stall_timeout: Option<u32>,
    pub new_block_stall_timeout_realtime: Option<u32>,
    pub stalled_polling_interval: Option<u32>,
    pub reduced_polling_interval: Option<u32>,
    pub recovery_timeout: Option<f64>,
    pub height_retry_initial_millis: Option<u32>,
    pub height_retry_backoff_multiplicative: Option<u32>,
    pub height_retry_max_millis: Option<u32>,
    pub height_poll_timeout: Option<u32>,
}

pub(crate) fn timing(timing: Option<SourceTiming>) -> Timing {
    let default = Timing::default();
    let Some(timing) = timing else {
        return default;
    };
    let millis = |value: Option<u32>, default: u64| value.map_or(default, u64::from);
    Timing {
        new_block_stall_timeout: millis(
            timing.new_block_stall_timeout,
            default.new_block_stall_timeout,
        ),
        new_block_stall_timeout_realtime: millis(
            timing.new_block_stall_timeout_realtime,
            default.new_block_stall_timeout_realtime,
        ),
        stalled_polling_interval: millis(
            timing.stalled_polling_interval,
            default.stalled_polling_interval,
        ),
        reduced_polling_interval: millis(
            timing.reduced_polling_interval,
            default.reduced_polling_interval,
        ),
        recovery_timeout: timing.recovery_timeout.unwrap_or(default.recovery_timeout),
        height_retry: RetrySchedule {
            initial_millis: millis(
                timing.height_retry_initial_millis,
                default.height_retry.initial_millis,
            ),
            backoff_multiplicative: millis(
                timing.height_retry_backoff_multiplicative,
                default.height_retry.backoff_multiplicative,
            ),
            max_millis: millis(
                timing.height_retry_max_millis,
                default.height_retry.max_millis,
            ),
        },
        height_poll_timeout: millis(timing.height_poll_timeout, default.height_poll_timeout),
    }
}

/// One method's requests on one source, summed.
#[napi(object)]
pub struct RequestStatSample {
    pub source_name: String,
    pub method: String,
    pub count: u32,
    pub seconds: f64,
    pub response_blocks: Option<i64>,
    pub empty_response_count: u32,
}

#[napi(object)]
pub struct SourceHeightSample {
    pub source_name: String,
    pub height: f64,
}

#[napi(object)]
pub struct StreamDisconnects {
    pub reason: String,
    pub count: u32,
}

#[napi(object)]
pub struct HeightStreamSample {
    pub source_name: String,
    pub connect_count: u32,
    pub disconnects: Vec<StreamDisconnects>,
}

/// A chain's sources, for what runs outside the fetch loop: resolving a
/// `latest` start block, a rollback's block hashes, and the metrics.
#[napi(js_name = "SourceManager")]
pub struct SourceManagerHandle {
    pub(crate) manager: Arc<SourceManager>,
}

#[napi]
impl SourceManagerHandle {
    /// `config` names the chain's production sources, built here over
    /// `buffer`; `js_sources` follow them.
    #[napi(factory)]
    #[allow(clippy::too_many_arguments)]
    pub fn make(
        config: Option<ChainSourcesConfig>,
        buffer: &ChainBuffer,
        js_sources: Vec<&JsSource>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        is_realtime: bool,
        clock: &ClockHandle,
        timing: Option<SourceTiming>,
    ) -> napi::Result<SourceManagerHandle> {
        SourceManager::new(
            chain_sources(config, buffer, js_sources, logger, &bound_fields_json)?,
            logger.bind(bound_fields_json),
            is_realtime,
            self::timing(timing),
            clock.clock(),
        )
        .map(|manager| SourceManagerHandle { manager })
        .map_err(napi::Error::from_reason)
    }

    /// The chain's head, for its `start_block: latest`. The production
    /// sources `config` names are built here, only to read the height;
    /// `js_sources` follow them.
    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_latest_start_block<'env>(
        env: &'env Env,
        chain: LatestStartBlockChain,
        config: Option<ChainSourcesConfig>,
        js_sources: Vec<&JsSource>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        clock: &ClockHandle,
        timing: Option<SourceTiming>,
    ) -> napi::Result<PromiseRaw<'env, u32>> {
        let ecosystem = match &config {
            Some(config) => Ecosystem::parse(&config.ecosystem)
                .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?,
            // JavaScript sources never read the buffer.
            None => Ecosystem::Evm,
        };
        let buffer = ChainBuffer::without_registrations(ecosystem)?;
        let sources = chain_sources(config, &buffer, js_sources, logger, &bound_fields_json)?;
        let logger = logger.bind(bound_fields_json);
        let (timing, clock) = (self::timing(timing), clock.clock());
        env.spawn_future(async move {
            let head = latest_start_block::resolve(
                &chain.chain_id,
                chain
                    .end_block
                    .map(|end_block| u64::try_from(end_block).unwrap_or(0)),
                sources,
                chain.retry,
                logger,
                timing,
                clock,
            )
            .await
            .map_err(napi::Error::from_reason)?;
            Ok(u32::try_from(head).unwrap_or(u32::MAX))
        })
    }

    #[napi]
    pub fn powered_by_hyper_sync(&self) -> bool {
        self.manager.active_source().powered_by_hyper_sync()
    }

    /// Resolves at the first height above `known_height` any eligible source
    /// reports. Never gives up.
    #[napi]
    pub async fn wait_for_new_block(
        &self,
        known_height: u32,
        is_realtime: bool,
        reduced_polling: bool,
    ) -> u32 {
        let manager = self.manager.clone();
        let height = manager
            .wait_for_new_block(u64::from(known_height), is_realtime, reduced_polling)
            .await;
        u32::try_from(height).unwrap_or(u32::MAX)
    }

    #[napi]
    pub fn request_stat_samples(&self) -> Vec<RequestStatSample> {
        self.manager
            .request_stat_samples()
            .into_iter()
            .map(|sample| RequestStatSample {
                source_name: sample.source_name,
                method: sample.method,
                count: sample.agg.count,
                seconds: sample.agg.seconds,
                response_blocks: sample.agg.response_blocks,
                empty_response_count: sample.agg.empty_response_count,
            })
            .collect()
    }

    #[napi]
    pub fn source_height_samples(&self) -> Vec<SourceHeightSample> {
        self.manager
            .source_height_samples()
            .into_iter()
            .map(|(source_name, height)| SourceHeightSample {
                source_name,
                height: height as f64,
            })
            .collect()
    }

    #[napi]
    pub fn height_stream_samples(&self) -> Vec<HeightStreamSample> {
        self.manager
            .height_stream_samples()
            .into_iter()
            .map(|(source_name, sample)| HeightStreamSample {
                source_name,
                connect_count: sample.connect_count,
                disconnects: sample
                    .disconnects
                    .into_iter()
                    .map(|(reason, count)| StreamDisconnects {
                        reason: reason.label(),
                        count,
                    })
                    .collect(),
            })
            .collect()
    }

    #[napi]
    pub fn idle_seconds(&self) -> f64 {
        self.manager.idle_seconds()
    }

    #[napi]
    pub fn waiting_for_new_block_seconds(&self) -> f64 {
        self.manager.waiting_for_new_block_seconds()
    }

    #[napi]
    pub fn querying_seconds(&self) -> f64 {
        self.manager.querying_seconds()
    }

    #[napi]
    pub fn in_flight_count(&self) -> u32 {
        self.manager.in_flight_count()
    }

    #[napi]
    pub fn rate_limit_time_ms(&self) -> f64 {
        self.manager.rate_limit_time_ms()
    }

    #[napi]
    pub fn rate_limit_reset_in_ms(&self) -> Option<f64> {
        self.manager.rate_limit_reset_in_ms()
    }
}
