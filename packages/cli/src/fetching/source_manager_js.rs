//! The fetch loop as JavaScript sees it.

use std::sync::Arc;

use napi_derive::napi;

use super::source_manager::{SourceManager, Timing};
use crate::chain_buffer::page::Page;
use crate::clock::ClockHandle;
use crate::logger::Logger;
use crate::sources::data_source::DataSource;
use crate::sources::heights::feed::RetrySchedule;
use crate::sources::js_source::JsSource;
use crate::sources::source::Source;

/// One of a chain's sources, whichever side implements it.
#[napi]
pub struct ChainSource {
    pub(crate) source: Arc<dyn DataSource>,
}

#[napi]
impl ChainSource {
    #[napi(factory)]
    pub fn of_addon(source: &Source) -> ChainSource {
        ChainSource {
            source: Arc::new(source.clone()),
        }
    }

    #[napi(factory)]
    pub fn of_js(source: &JsSource) -> ChainSource {
        ChainSource {
            source: source.data_source(),
        }
    }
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
    #[napi(factory)]
    pub fn make(
        sources: Vec<&ChainSource>,
        logger: &Logger,
        bound_fields_json: Vec<String>,
        is_realtime: bool,
        clock: &ClockHandle,
        timing: Option<SourceTiming>,
    ) -> napi::Result<SourceManagerHandle> {
        SourceManager::new(
            sources.iter().map(|source| source.source.clone()).collect(),
            logger.bind(bound_fields_json),
            is_realtime,
            self::timing(timing),
            clock.clock(),
        )
        .map(|manager| SourceManagerHandle { manager })
        .map_err(napi::Error::from_reason)
    }

    #[napi]
    pub fn powered_by_hyper_sync(&self) -> bool {
        self.manager.active_source().powered_by_hyper_sync()
    }

    #[napi]
    pub fn on_reorg(&self) {
        self.manager.on_reorg();
    }

    /// Opens every source's height stream with nobody waiting.
    #[napi]
    pub fn enable_streams(&self) {
        self.manager.enable_streams();
    }

    /// Closes every source's height stream and asks nothing more of them.
    #[napi]
    pub fn stop(&self) {
        self.manager.stop();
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

    /// Rejects only on a failure nothing can retry, which it has logged.
    #[napi]
    pub async fn get_block_hashes(
        &self,
        block_numbers: Vec<u32>,
        is_realtime: bool,
    ) -> napi::Result<Page> {
        let manager = self.manager.clone();
        manager
            .get_block_hashes(&block_numbers, is_realtime)
            .await
            .map_err(|fatal| napi::Error::from_reason(fatal.message))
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
                    .map(|(reason, count)| StreamDisconnects { reason, count })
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
