//! Decides when a source's next request goes out: how many are in flight at
//! once, and how long a provider that refused one is left alone.
//!
//! No provider says how much it serves, and a public endpoint takes a hundredth
//! of what a paid one does. So an adaptive pacer finds out: it widens while
//! requests are answered, and narrows once one is refused or gets no answer in
//! time.

use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::{Semaphore, SemaphorePermit};

use crate::clock::Clock;

const INITIAL_WINDOW: usize = 10;
const NARROWING_FACTOR: f64 = 0.7;

const FIRST_PAUSE_MILLIS: f64 = 100.;
const LONGEST_PAUSE_MILLIS: f64 = 2_000.;
/// How long a source goes on being refused before its caller hears of it and
/// can turn to another.
const PATIENCE_MILLIS: f64 = 10_000.;

struct State {
    /// How many requests may be in flight. Fractional, so growing by one per
    /// window of answers needs no other counter.
    window: f64,
    /// How many permits there are, taken ones included.
    permits: usize,
    /// How often the window narrowed.
    narrowings: u64,
    adaptation: Option<Adaptation>,
}

struct Adaptation {
    clock: Arc<dyn Clock>,
    max_window: f64,
    /// Until the window first narrows it doubles with every round.
    is_probing: bool,
    paused_until: f64,
    /// When the first refusal since the last answer came.
    refused_since: Option<f64>,
}

pub(crate) struct RequestPacer {
    permits: Semaphore,
    state: Mutex<State>,
}

/// Leave to have one request in flight, until dropped.
pub(crate) struct Turn<'a> {
    pacer: &'a RequestPacer,
    permit: Option<SemaphorePermit<'a>>,
    /// How often the window had narrowed when the request went out: one refused
    /// in the same burst as another says nothing new.
    pub(crate) narrowings: u64,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let mut state = self.pacer.state.lock();
        if state.permits > state.whole_window()
            && let Some(permit) = self.permit.take()
        {
            permit.forget();
            state.permits -= 1;
        }
    }
}

impl RequestPacer {
    fn new(window: usize, adaptation: Option<Adaptation>) -> Self {
        RequestPacer {
            permits: Semaphore::new(window),
            state: Mutex::new(State {
                window: window as f64,
                permits: window,
                narrowings: 0,
                adaptation,
            }),
        }
    }

    /// Up to `window` requests at once, whatever the provider makes of it.
    pub(crate) fn fixed(window: usize) -> Self {
        RequestPacer::new(window, None)
    }

    pub(crate) fn adaptive(max_window: usize, clock: Arc<dyn Clock>) -> Self {
        RequestPacer::new(
            INITIAL_WINDOW.min(max_window),
            Some(Adaptation {
                clock,
                max_window: max_window as f64,
                is_probing: true,
                paused_until: 0.,
                refused_since: None,
            }),
        )
    }

    /// How many requests may be in flight now.
    pub(crate) fn window(&self) -> usize {
        self.state.lock().whole_window()
    }

    pub(crate) async fn turn(&self) -> Turn<'_> {
        loop {
            self.wait_out_pause().await;
            let permit = self
                .permits
                .acquire()
                .await
                .expect("the semaphore is never closed");
            let turn = Turn {
                pacer: self,
                permit: Some(permit),
                narrowings: self.state.lock().narrowings,
            };
            // The provider may have refused another one meanwhile.
            if self.pause().is_none() {
                return turn;
            }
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

    pub(crate) fn answered(&self) {
        let mut state = self.state.lock();
        let window = state.window;
        let Some(adaptation) = &mut state.adaptation else {
            return;
        };
        adaptation.refused_since = None;
        // With more to spare than this one's permit, fewer were asked for than
        // could go out, which says nothing about a wider window.
        if self.permits.available_permits() > 1 {
            return;
        }
        let growth = if adaptation.is_probing {
            1.
        } else {
            1. / window
        };
        state.window = (window + growth).min(adaptation.max_window);
        self.fit_permits(&mut state);
    }

    /// A request was refused for how often the provider is asked. True when it
    /// is worth another turn, false when the caller should hear of it.
    pub(crate) fn refused(&self, narrowings: u64, retry_after_millis: Option<u64>) -> bool {
        let mut state = self.state.lock();
        let is_new = narrowings == state.narrowings;
        let Some(adaptation) = &mut state.adaptation else {
            return false;
        };
        let now = adaptation.clock.now_ms();
        let refused_for = now - *adaptation.refused_since.get_or_insert(now);
        // A pause as long as it has been refusing doubles the wait each time.
        let pause = retry_after_millis.map_or_else(
            || refused_for.clamp(FIRST_PAUSE_MILLIS, LONGEST_PAUSE_MILLIS),
            |millis| millis as f64,
        );
        let is_worth_another = refused_for.max(pause) <= PATIENCE_MILLIS;
        // Each `Retry-After` counts from the answer that named it.
        if is_worth_another && (is_new || retry_after_millis.is_some()) {
            adaptation.paused_until = adaptation.paused_until.max(now + pause);
        }
        if is_new {
            self.narrow(&mut state);
        }
        is_worth_another
    }

    /// A request got no answer in time, a sign that too many were in flight.
    pub(crate) fn timed_out(&self, narrowings: u64) {
        let mut state = self.state.lock();
        if narrowings == state.narrowings {
            self.narrow(&mut state);
        }
    }

    fn narrow(&self, state: &mut State) {
        if let Some(adaptation) = &mut state.adaptation {
            adaptation.is_probing = false;
            state.narrowings += 1;
            state.window = (state.window * NARROWING_FACTOR).max(1.);
            self.fit_permits(state);
        }
    }

    /// Permits above the window that are out go as their requests come back.
    fn fit_permits(&self, state: &mut State) {
        let window = state.whole_window();
        if state.permits < window {
            self.permits.add_permits(window - state.permits);
            state.permits = window;
        } else {
            state.permits -= self.permits.forget_permits(state.permits - window);
        }
    }
}

impl State {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a window is between one and what it was made with"
    )]
    fn whole_window(&self) -> usize {
        self.window as usize
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use futures_util::FutureExt;
    use tokio::task::unconstrained;

    use super::*;
    use crate::clock::VirtualClock;

    /// Answers `count` requests with as many in flight as may be.
    async fn answer(pacer: &RequestPacer, count: usize) {
        let mut turns = VecDeque::new();
        for _ in 0..count {
            while turns.len() < pacer.window() {
                turns.push_back(pacer.turn().await);
            }
            turns.pop_front();
            pacer.answered();
        }
    }

    /// The turns of every request that can go out right now.
    fn free_turns(pacer: &RequestPacer) -> Vec<Turn<'_>> {
        std::iter::from_fn(|| unconstrained(pacer.turn()).now_or_never()).collect()
    }

    fn advance(clock: &VirtualClock, millis: f64) {
        let until = clock.begin_advance(millis);
        clock.end_advance(until);
    }

    #[tokio::test]
    async fn as_many_requests_go_out_as_the_provider_takes() {
        let clock = VirtualClock::new(1);
        let pacer = RequestPacer::adaptive(100, Arc::new(clock.clone()));
        let mut free = vec![("at first", free_turns(&pacer).len())];
        answer(&pacer, 10).await;
        free.push(("a round answered", free_turns(&pacer).len()));
        answer(&pacer, 200).await;
        free.push(("many answered", free_turns(&pacer).len()));
        let sent = pacer.turn().await.narrowings;
        let mut out = free_turns(&pacer);
        out.truncate(90);
        pacer.refused(sent, None);
        free.push(("a request refused", free_turns(&pacer).len()));
        advance(&clock, 100.);
        free.push(("the pause over, 90 still out", free_turns(&pacer).len()));
        // The rest of the refused one's burst.
        pacer.refused(sent, None);
        pacer.timed_out(sent);
        drop(out);
        free.push(("those back", free_turns(&pacer).len()));
        let sent = pacer.turn().await.narrowings;
        pacer.timed_out(sent);
        free.push(("a request timed out", free_turns(&pacer).len()));
        answer(&pacer, 50).await;
        free.push(("a round answered again", free_turns(&pacer).len()));
        assert_eq!(
            free,
            vec![
                ("at first", 10),
                ("a round answered", 20),
                ("many answered", 100),
                ("a request refused", 0),
                ("the pause over, 90 still out", 0),
                ("those back", 70),
                ("a request timed out", 49),
                ("a round answered again", 50),
            ]
        );
    }

    /// Two requests of one burst are refused half a second apart, each naming
    /// how long to wait.
    #[tokio::test]
    async fn every_refusal_is_waited_out_but_a_burst_narrows_once() {
        let clock = VirtualClock::new(1);
        let pacer = RequestPacer::adaptive(100, Arc::new(clock.clone()));
        let sent = pacer.turn().await.narrowings;
        pacer.refused(sent, Some(1_000));
        advance(&clock, 500.);
        pacer.refused(sent, Some(2_000));
        let mut free = Vec::new();
        for millis in [500., 1_499., 1.] {
            advance(&clock, millis);
            free.push(free_turns(&pacer).len());
        }
        assert_eq!(free, vec![0, 0, 7]);
    }

    #[test]
    fn a_refused_request_gets_another_turn_until_patience_runs_out() {
        let clock = VirtualClock::new(1);
        let pacer = RequestPacer::adaptive(100, Arc::new(clock.clone()));
        let refused = |retry_after_millis| {
            let narrowings = pacer.state.lock().narrowings;
            let gets_another = pacer.refused(narrowings, retry_after_millis);
            (gets_another, pacer.window())
        };
        let mut outcomes = vec![
            ("asked for a minute", refused(Some(60_000))),
            ("first", refused(None)),
        ];
        advance(&clock, 9_000.);
        outcomes.push(("after 9 s", refused(None)));
        advance(&clock, 2_000.);
        outcomes.push(("after 11 s", refused(None)));
        pacer.answered();
        outcomes.push(("after an answer", refused(None)));
        assert_eq!(
            outcomes,
            vec![
                ("asked for a minute", (false, 7)),
                ("first", (true, 4)),
                ("after 9 s", (true, 3)),
                ("after 11 s", (false, 2)),
                ("after an answer", (true, 1)),
            ]
        );
    }
}
