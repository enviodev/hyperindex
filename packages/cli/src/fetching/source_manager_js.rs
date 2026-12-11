//! The fetch loop as JavaScript sees it.

use std::collections::HashMap;
use std::sync::Arc;

use napi_derive::napi;

use super::source_manager::Timing;
use crate::sources::data_source::DataSource;
use crate::sources::heights::feed::RetrySchedule;
use crate::sources::js_source::JsSource;
use crate::sources::source::Source;

/// One of a chain's sources, whichever side implements it.
#[napi]
pub struct ChainSource {
    pub(crate) source: Arc<dyn DataSource>,
}

/// JavaScript's sources by chain, from the sources and their chain ids side by
/// side.
pub(crate) fn sources_by_chain(
    sources: &[&ChainSource],
    chain_ids: Vec<i64>,
) -> HashMap<i64, Vec<Arc<dyn DataSource>>> {
    let mut by_chain: HashMap<i64, Vec<Arc<dyn DataSource>>> = HashMap::new();
    for (source, chain_id) in sources.iter().zip(chain_ids) {
        by_chain
            .entry(chain_id)
            .or_default()
            .push(source.source.clone());
    }
    by_chain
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

/// A chain's source timing: every field defaults to the production value.
#[napi(object)]
pub struct SourceTiming {
    pub new_block_stall_timeout: Option<u32>,
    pub new_block_stall_timeout_realtime: Option<u32>,
    pub stalled_polling_interval: Option<u32>,
    pub reduced_polling_interval: Option<u32>,
    pub recovery_timeout: Option<f64>,
    pub height_retry_initial_millis: Option<u32>,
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
            max_millis: millis(
                timing.height_retry_max_millis,
                default.height_retry.max_millis,
            ),
        },
        height_poll_timeout: millis(timing.height_poll_timeout, default.height_poll_timeout),
    }
}
