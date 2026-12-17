//! The fetch loop as JavaScript sees it.

use napi_derive::napi;

use super::source_manager::Timing;
use crate::sources::heights::feed::RetrySchedule;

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
