//! Decides when a source's next request goes out: how many are in flight at
//! once, which waiting one is next, and how long a provider that refused one is
//! left alone.
//!
//! No provider says how much it serves, and a public endpoint takes a hundredth
//! of what a paid one does. So an adaptive pacer finds out: it widens while
//! requests are answered as fast as they were with few in flight, holds once
//! they queue at the provider, and narrows on a refusal.

use std::collections::BTreeMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::oneshot;

use crate::clock::Clock;

const INITIAL_WINDOW: f64 = 10.;
const NARROWING_FACTOR: f64 = 0.7;
/// Slower than this many times the fastest pace seen, answers are queueing:
/// more requests at once would only have each wait longer.
const QUEUEING_LATENCY_RATIO: f64 = 2.;
/// Slower than this, the window outgrew the provider or the network.
const OVERLOADED_LATENCY_RATIO: f64 = 3.;
/// This close to where it was refused, a window grows this much slower, so a
/// provider with a steady limit refuses one request in many.
const CLOSE_TO_REFUSED: f64 = 0.8;
const CAUTIOUS_GROWTH: f64 = 0.1;
const LATENCY_SMOOTHING: f64 = 0.1;

const FIRST_PAUSE_MILLIS: f64 = 100.;
const LONGEST_PAUSE_MILLIS: f64 = 2_000.;
/// How long a source goes on being refused before its caller hears of it and
/// can turn to another.
const PATIENCE_MILLIS: f64 = 10_000.;

/// Whose turn comes first: the lowest goes out next, and equal ones go out in
/// the order they asked.
pub(crate) type Order = u64;

struct State {
    /// How many requests may be in flight. Fractional, so growing by one per
    /// window of answers needs no other counter.
    window: f64,
    in_flight: usize,
    waiting: BTreeMap<(Order, u64), oneshot::Sender<Turn>>,
    asked: u64,
    adaptation: Option<Adaptation>,
}

struct Adaptation {
    clock: Arc<dyn Clock>,
    max_window: f64,
    /// Until something pushes back the window doubles with every round.
    is_probing: bool,
    /// The window the provider last pushed back at.
    refused_window: f64,
    paused_until: f64,
    narrowed_at: f64,
    refusals_in_a_row: i32,
    /// When the refusals no answer has come between started.
    refused_since: Option<f64>,
    latency: Option<f64>,
    fastest_latency: f64,
}

#[derive(Clone)]
pub(crate) struct RequestPacer {
    state: Arc<Mutex<State>>,
}

/// Leave to have one request in flight, until dropped.
pub(crate) struct Turn {
    pacer: RequestPacer,
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.pacer.state.lock().in_flight -= 1;
        self.pacer.grant();
    }
}

impl RequestPacer {
    fn new(window: f64, adaptation: Option<Adaptation>) -> Self {
        RequestPacer {
            state: Arc::new(Mutex::new(State {
                window,
                in_flight: 0,
                waiting: BTreeMap::new(),
                asked: 0,
                adaptation,
            })),
        }
    }

    /// Up to `window` requests at once, whatever the provider makes of it.
    pub(crate) fn fixed(window: usize) -> Self {
        RequestPacer::new(window as f64, None)
    }

    pub(crate) fn adaptive(max_window: usize, clock: Arc<dyn Clock>) -> Self {
        let max_window = max_window as f64;
        RequestPacer::new(
            INITIAL_WINDOW.min(max_window),
            Some(Adaptation {
                clock,
                max_window,
                is_probing: true,
                refused_window: f64::INFINITY,
                paused_until: 0.,
                narrowed_at: 0.,
                refusals_in_a_row: 0,
                refused_since: None,
                latency: None,
                fastest_latency: f64::INFINITY,
            }),
        )
    }

    /// How many requests may be in flight now.
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a window is between one and what it was made with"
    )]
    pub(crate) fn window(&self) -> usize {
        self.state.lock().window as usize
    }

    pub(crate) async fn turn(&self, order: Order) -> Turn {
        loop {
            self.wait_out_pause().await;
            let granted = {
                let mut state = self.state.lock();
                let place = (order, state.asked);
                state.asked += 1;
                let (sender, granted) = oneshot::channel();
                state.waiting.insert(place, sender);
                granted
            };
            self.grant();
            let turn = granted
                .await
                .expect("a waiting request is only taken out to be granted");
            // The provider may have refused another one meanwhile.
            if self.pause().is_none() {
                return turn;
            }
        }
    }

    /// Hands out the turns there is room for.
    fn grant(&self) {
        let mut granted = Vec::new();
        {
            let mut state = self.state.lock();
            while ((state.in_flight + 1) as f64) <= state.window
                && let Some((_, waiting)) = state.waiting.pop_first()
            {
                state.in_flight += 1;
                granted.push(waiting);
            }
        }
        for waiting in granted {
            // One nobody waits for any more comes back and is dropped here,
            // which grants the next. Outside the lock, which that takes again.
            drop(waiting.send(Turn {
                pacer: self.clone(),
            }));
        }
    }

    fn pause(&self) -> Option<(Arc<dyn Clock>, f64)> {
        let state = self.state.lock();
        let adaptation = state.adaptation.as_ref()?;
        let millis = adaptation.paused_until - adaptation.clock.now_ms();
        (millis > 0.).then(|| (adaptation.clock.clone(), millis))
    }

    async fn wait_out_pause(&self) {
        while let Some((clock, millis)) = self.pause() {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "positive, and at most the patience"
            )]
            clock
                .sleep("rate-limited requests", millis.ceil() as u64)
                .await;
        }
    }

    /// A request was answered. `latency_millis` when it says how loaded the
    /// provider is: only answers of about one size compare.
    pub(crate) fn answered(&self, latency_millis: Option<f64>) {
        {
            let mut state = self.state.lock();
            let window = state.window;
            let is_full = (state.in_flight + 1) as f64 >= window.floor();
            let Some(adaptation) = &mut state.adaptation else {
                return;
            };
            adaptation.refusals_in_a_row = 0;
            adaptation.refused_since = None;
            if let Some(latency) = latency_millis {
                let smoothed = adaptation.latency.map_or(latency, |smoothed| {
                    smoothed + (latency - smoothed) * LATENCY_SMOOTHING
                });
                adaptation.latency = Some(smoothed);
                adaptation.fastest_latency = adaptation.fastest_latency.min(smoothed);
            }
            let slowdown = adaptation
                .latency
                .map_or(1., |latency| latency / adaptation.fastest_latency.max(1.));
            let widened = if slowdown > OVERLOADED_LATENCY_RATIO {
                adaptation.is_probing = false;
                window - 1. / window
            } else if slowdown > QUEUEING_LATENCY_RATIO {
                adaptation.is_probing = false;
                window
            } else if !is_full {
                // Fewer were asked for than could go out, so the answer says
                // nothing about a wider window.
                window
            } else if adaptation.is_probing {
                window + 1.
            } else if window < adaptation.refused_window * CLOSE_TO_REFUSED {
                window + 1. / window
            } else {
                window + CAUTIOUS_GROWTH / window
            };
            state.window = widened.clamp(1., adaptation.max_window);
        }
        self.grant();
    }

    /// A request that went out at `started_at` came back refused for how often
    /// the provider is asked. True when it is worth another turn, false when
    /// the caller should hear of it.
    pub(crate) fn refused(&self, started_at: f64, retry_after_millis: Option<u64>) -> bool {
        let mut state = self.state.lock();
        let window = state.window;
        let Some(adaptation) = &mut state.adaptation else {
            return false;
        };
        let now = adaptation.clock.now_ms();
        let refused_since = *adaptation.refused_since.get_or_insert(now);
        let asked_pause = retry_after_millis.map(|millis| millis as f64);
        if now - refused_since > PATIENCE_MILLIS
            || asked_pause.is_some_and(|millis| millis > PATIENCE_MILLIS)
        {
            return false;
        }
        adaptation.is_probing = false;
        // The rest of a burst refused together says nothing new.
        let is_new = started_at >= adaptation.narrowed_at;
        if is_new {
            adaptation.narrowed_at = now;
            adaptation.refusals_in_a_row += 1;
            adaptation.refused_window = window;
            let pause = asked_pause.unwrap_or_else(|| {
                (FIRST_PAUSE_MILLIS * 2f64.powi(adaptation.refusals_in_a_row - 1))
                    .min(LONGEST_PAUSE_MILLIS)
            });
            adaptation.paused_until = adaptation.paused_until.max(now + pause);
            state.window = (window * NARROWING_FACTOR).max(1.);
        }
        true
    }

    /// A request that went out at `started_at` got no answer in time, more
    /// likely the later the more were in flight.
    pub(crate) fn timed_out(&self, started_at: f64) {
        let mut state = self.state.lock();
        let window = state.window;
        let Some(adaptation) = &mut state.adaptation else {
            return;
        };
        adaptation.is_probing = false;
        if started_at >= adaptation.narrowed_at {
            adaptation.narrowed_at = adaptation.clock.now_ms();
            state.window = (window * NARROWING_FACTOR).max(1.);
        }
    }

    /// What `refused` compares requests by.
    pub(crate) fn now(&self) -> f64 {
        self.state
            .lock()
            .adaptation
            .as_ref()
            .map_or(0., |adaptation| adaptation.clock.now_ms())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use crate::clock::VirtualClock;

    #[tokio::test]
    async fn the_lowest_order_goes_first_and_equal_ones_as_they_asked() {
        let pacer = RequestPacer::fixed(1);
        let first = pacer.turn(9).await;
        let served = Mutex::new(Vec::new());
        let ask = async |name: &'static str, order: Order| {
            let _turn = pacer.turn(order).await;
            served.lock().push(name);
        };
        futures_util::join!(
            ask("30", 30),
            ask("10", 10),
            ask("20", 20),
            ask("10 again", 10),
            async { drop(first) }
        );
        assert_eq!(served.into_inner(), vec!["10", "10 again", "20", "30"]);
    }

    /// Answers `count` requests with as many in flight as may be.
    async fn answer(pacer: &RequestPacer, count: usize, latency_millis: f64) -> usize {
        let mut turns = VecDeque::new();
        for _ in 0..count {
            while turns.len() < pacer.window() {
                turns.push_back(pacer.turn(0).await);
            }
            while turns.len() >= pacer.window() {
                turns.pop_front();
            }
            turns.push_back(pacer.turn(0).await);
            pacer.answered(Some(latency_millis));
        }
        pacer.window()
    }

    fn advance(clock: &VirtualClock, millis: f64) {
        let until = clock.begin_advance(millis);
        clock.end_advance(until);
    }

    #[tokio::test]
    async fn the_window_follows_what_the_provider_takes() {
        let clock = VirtualClock::new(1);
        let pacer = RequestPacer::adaptive(100, Arc::new(clock.clone()));
        let mut windows = vec![("at first", pacer.window())];
        windows.push(("a round answered", answer(&pacer, 10, 300.).await));
        windows.push(("many answered", answer(&pacer, 200, 300.).await));
        windows.push(("answers queue", answer(&pacer, 300, 750.).await));
        windows.push(("answers pile up", answer(&pacer, 300, 3_000.).await));
        advance(&clock, 100.);
        let sent_at = pacer.now();
        advance(&clock, 100.);
        pacer.refused(sent_at, None);
        windows.push(("a request refused", pacer.window()));
        pacer.refused(sent_at, None);
        windows.push(("the rest of its burst", pacer.window()));
        assert_eq!(
            windows,
            vec![
                ("at first", 10),
                ("a round answered", 20),
                ("many answered", 100),
                ("answers queue", 100),
                ("answers pile up", 96),
                ("a request refused", 67),
                ("the rest of its burst", 67),
            ]
        );
    }

    #[test]
    fn a_refused_request_gets_another_turn_until_patience_runs_out() {
        let clock = VirtualClock::new(1);
        let pacer = RequestPacer::adaptive(100, Arc::new(clock.clone()));
        let mut retried = vec![
            ("asked for a minute", pacer.refused(0., Some(60_000))),
            ("first", pacer.refused(0., None)),
        ];
        advance(&clock, 9_000.);
        retried.push(("after 9 s", pacer.refused(pacer.now(), None)));
        advance(&clock, 2_000.);
        retried.push(("after 11 s", pacer.refused(pacer.now(), None)));
        pacer.answered(None);
        retried.push(("after an answer", pacer.refused(pacer.now(), None)));
        assert_eq!(
            retried,
            vec![
                ("asked for a minute", false),
                ("first", true),
                ("after 9 s", true),
                ("after 11 s", false),
                ("after an answer", true),
            ]
        );
    }
}
