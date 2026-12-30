//! How many calls each effect's rate limit has left. Kept here rather than on
//! a handler thread, because the limit is the user's promise to a service that
//! doesn't care which thread calls it.

use std::collections::HashMap;

use napi_derive::napi;
use parking_lot::Mutex;

use super::Indexer;
use crate::clock::ClockHandle;

struct Window {
    started_at_ms: f64,
    calls_left: u32,
}

/// The open window of each rate limit, by the effect cache table it limits:
/// one per effect, or one per effect and chain.
#[derive(Default)]
pub(super) struct RateLimits {
    windows: Mutex<HashMap<String, Window>>,
}

#[napi(object)]
#[derive(Debug, PartialEq)]
pub struct RateLimitSlots {
    pub granted: u32,
    /// How long until the window calls left without a slot wait for.
    pub window_ends_in_ms: f64,
}

impl RateLimits {
    fn take(
        &self,
        now_ms: f64,
        limit: String,
        calls_per_duration: u32,
        duration_ms: u32,
        wanted: u32,
    ) -> RateLimitSlots {
        let duration_ms = f64::from(duration_ms);
        let mut windows = self.windows.lock();
        let window = windows
            .entry(limit)
            .and_modify(|window| {
                if now_ms >= window.started_at_ms + duration_ms {
                    window.started_at_ms = now_ms;
                    window.calls_left = calls_per_duration;
                }
            })
            .or_insert(Window {
                started_at_ms: now_ms,
                calls_left: calls_per_duration,
            });
        let granted = window.calls_left.min(wanted);
        window.calls_left -= granted;
        RateLimitSlots {
            granted,
            window_ends_in_ms: window.started_at_ms + duration_ms - now_ms,
        }
    }
}

#[napi]
impl Indexer {
    /// Takes up to `wanted` calls from the current window of the rate limit
    /// named `limit`, opening a new window once the last one ended.
    #[napi]
    pub fn take_rate_limit_slots(
        &self,
        clock: &ClockHandle,
        limit: String,
        calls_per_duration: u32,
        duration_ms: u32,
        wanted: u32,
    ) -> RateLimitSlots {
        self.rate_limits.take(
            clock.clock().now_ms(),
            limit,
            calls_per_duration,
            duration_ms,
            wanted,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn a_window_grants_its_calls_once_whoever_asks() {
        let limits = RateLimits::default();
        let take = |now_ms, limit: &str, wanted| {
            let slots = limits.take(now_ms, limit.to_string(), 5, 1000, wanted);
            (slots.granted, slots.window_ends_in_ms)
        };
        assert_eq!(
            [
                take(100., "a", 3),
                take(300., "a", 3),
                take(300., "b", 3),
                take(1099., "a", 1),
                take(1100., "a", 9),
            ],
            [(3, 1000.), (2, 800.), (3, 1000.), (0, 1.), (5, 1000.)]
        );
    }
}
