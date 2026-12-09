//! The fetch loop as JavaScript sees it.

use std::sync::Arc;

use napi_derive::napi;

use super::source_manager::{SourceManager, Timing};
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
            source: Arc::new(source.clone()),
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

/// A chain's sources, for what runs outside the fetch loop: resolving a
/// `latest` start block and a rollback's block hashes.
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
}
