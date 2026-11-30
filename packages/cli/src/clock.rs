//! Where the source layer reads time from and sleeps.
//!
//! A test runs on a [`VirtualClock`]: time only moves when the test advances
//! it, so no timer can land between two steps of a test however busy the runner
//! is, and the jitter comes from a seeded generator so a run replays from its
//! seed. Rust code that sleeps takes a [`Clock`] rather than calling tokio
//! directly, so the same tests drive it.
//!
//! The virtual clock holds one queue for timers armed from both sides of the
//! addon. ReScript arms a timer by id and keeps the callback, which the test's
//! advance loop runs when [`VirtualClock::fire_next`] hands the id back; Rust
//! code awaits [`Clock::sleep`], whose future is woken when its timer fires.
//! Both share the timeline and the ordering, which is what keeps virtual time
//! meaningful while the source layer moves from one side to the other.

use std::{
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    task::{Context, Poll, Waker},
    time::Instant,
};

use napi_derive::napi;

pub type Sleep = Pin<Box<dyn Future<Output = ()> + Send>>;

pub trait Clock: Send + Sync {
    fn now_ms(&self) -> f64;
    /// `label` names the timer in a virtual clock's timeline.
    fn sleep(&self, label: &str, millis: u64) -> Sleep;
    /// Uniform in `[0, 1)`.
    fn random(&self) -> f64;
}

/// mulberry32: small, and the same sequence on every platform, so a seed means
/// the same run wherever it is replayed.
fn mulberry32(state: &mut u32) -> f64 {
    *state = state.wrapping_add(0x6d2b_79f5);
    let mut t = *state;
    t = (t ^ (t >> 15)).wrapping_mul(t | 1);
    t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
    f64::from(t ^ (t >> 14)) / 4_294_967_296.
}

enum Owner {
    /// Armed from ReScript, which runs the callback once `fire_next` names it.
    Js,
    /// A Rust `sleep`, woken in place when it fires. Whether it counts with
    /// the waits parked on the clock once polled.
    Rust(Option<Waker>, bool),
}

struct Timer {
    id: u32,
    label: String,
    armed_at: f64,
    due: f64,
    owner: Owner,
}

struct State {
    now: f64,
    timers: Vec<Timer>,
    next_id: u32,
    seed: u32,
    random_state: u32,
    timeline: Vec<String>,
    /// Rust sleeps a test awaits directly, waiting on a timer of this clock:
    /// until the test advances time, nothing wakes them.
    parked: u32,
}

fn format_ms(ms: f64) -> String {
    format!("{}ms", ms as i64)
}

impl State {
    fn record(&mut self, event: String) {
        let line = format!("t={} {event}", format_ms(self.now));
        self.timeline.push(line);
    }

    fn arm(&mut self, label: &str, millis: f64, owner: Owner) -> u32 {
        self.next_id += 1;
        let id = self.next_id;
        let due = self.now + millis.max(0.);
        self.timers.push(Timer {
            id,
            label: label.to_string(),
            armed_at: self.now,
            due,
            owner,
        });
        self.record(format!("armed {label} for t={}", format_ms(due)));
        id
    }

    fn clear(&mut self, id: u32) {
        if let Some(position) = self.timers.iter().position(|timer| timer.id == id) {
            let timer = self.timers.remove(position);
            if let Owner::Rust(Some(_), true) = timer.owner {
                self.parked -= 1;
            }
            self.record(format!("cleared {}", timer.label));
        }
    }

    /// The earliest timer due by `until`, ties in the order they were armed.
    fn next_due(&self, until: f64) -> Option<usize> {
        self.timers
            .iter()
            .enumerate()
            .filter(|(_, timer)| timer.due <= until)
            .min_by(|(_, a), (_, b)| a.due.total_cmp(&b.due).then(a.id.cmp(&b.id)))
            .map(|(position, _)| position)
    }
}

const TIMELINE_TAIL: usize = 40;

/// Milliseconds since the process first read the time: the time base the
/// indexer's real clock reads on both sides of the addon, so a time one side
/// recorded compares with the other's.
#[napi]
pub fn monotonic_now_ms() -> f64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.
}

/// The clock of a run that isn't a test.
pub struct RealClock {
    random_state: Mutex<u32>,
}

impl RealClock {
    pub fn new() -> Self {
        RealClock {
            random_state: Mutex::new(monotonic_now_ms().to_bits() as u32 | 1),
        }
    }
}

impl Clock for RealClock {
    fn now_ms(&self) -> f64 {
        monotonic_now_ms()
    }

    /// On the addon's runtime, so the sleep can be awaited from outside it.
    fn sleep(&self, _label: &str, millis: u64) -> Sleep {
        let (woken, wake) = tokio::sync::oneshot::channel();
        napi::bindgen_prelude::spawn(async move {
            // This is the clock every other sleep goes through.
            #[allow(clippy::disallowed_methods)]
            tokio::time::sleep(std::time::Duration::from_millis(millis)).await;
            let _ = woken.send(());
        });
        Box::pin(async move {
            let _ = wake.await;
        })
    }

    fn random(&self) -> f64 {
        mulberry32(&mut self.random_state.lock().unwrap())
    }
}

/// A test's clock. Cloning shares it, so the Rust code under test and the
/// ReScript shim read and arm the same queue.
#[derive(Clone)]
pub struct VirtualClock {
    state: Arc<Mutex<State>>,
}

impl VirtualClock {
    pub fn new(seed: u32) -> Self {
        VirtualClock {
            state: Arc::new(Mutex::new(State {
                now: 0.,
                timers: Vec::new(),
                next_id: 0,
                seed,
                random_state: seed,
                timeline: Vec::new(),
                parked: 0,
            })),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        // A panic while holding the lock can only come from a bug in this
        // module, and the state it left is still the best account of the run.
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn arm_js(&self, label: &str, millis: f64) -> u32 {
        self.state().arm(label, millis, Owner::Js)
    }

    pub fn clear(&self, id: u32) {
        self.state().clear(id);
    }

    pub fn begin_advance(&self, millis: f64) -> f64 {
        let mut state = self.state();
        state.record(format!("advance {}", format_ms(millis)));
        state.now + millis
    }

    /// Takes the next timer due by `until` off the queue and moves time to it.
    /// A Rust sleep is woken here; a ReScript timer comes back for its caller to
    /// run, since only that side holds the callback.
    pub fn fire_next(&self, until: f64) -> Option<FiredTimer> {
        let timer = {
            let mut state = self.state();
            let position = state.next_due(until)?;
            let timer = state.timers.remove(position);
            if let Owner::Rust(Some(_), true) = timer.owner {
                state.parked -= 1;
            }
            state.now = timer.due;
            state.record(format!("fired {}", timer.label));
            timer
        };
        // Woken with the lock released: an executor that polls on wake would
        // otherwise re-enter it from the sleep's own poll.
        if let Owner::Rust(Some(waker), _) = timer.owner {
            waker.wake();
        }
        Some(FiredTimer {
            id: timer.id,
            label: timer.label,
        })
    }

    pub fn end_advance(&self, until: f64) {
        let mut state = self.state();
        state.now = state.now.max(until);
    }

    pub fn note(&self, event: String) {
        self.state().record(event);
    }

    pub fn parked(&self) -> u32 {
        self.state().parked
    }

    /// `parks`: the sleep counts with the waits parked on the clock, for Rust
    /// work a test awaits directly.
    fn sleep_counting(&self, label: &str, millis: u64, parks: bool) -> Sleep {
        // No time passes, so there is nothing for a test to advance. The
        // ReScript side runs its zero-delay timers on the next turn the same way.
        if millis == 0 {
            self.note(format!("ran {label} with no delay"));
            return Box::pin(std::future::ready(()));
        }
        let id = self
            .state()
            .arm(label, millis as f64, Owner::Rust(None, parks));
        Box::pin(VirtualSleep {
            clock: self.clone(),
            id,
        })
    }

    pub fn describe(&self) -> String {
        let state = self.state();
        let mut pending: Vec<&Timer> = state.timers.iter().collect();
        pending.sort_by(|a, b| a.due.total_cmp(&b.due).then(a.id.cmp(&b.id)));
        let pending = if pending.is_empty() {
            " none".to_string()
        } else {
            pending
                .iter()
                .map(|timer| {
                    format!(
                        "\n    {} due t={} (in {}), armed t={}",
                        timer.label,
                        format_ms(timer.due),
                        format_ms(timer.due - state.now),
                        format_ms(timer.armed_at)
                    )
                })
                .collect()
        };
        let skipped = state.timeline.len().saturating_sub(TIMELINE_TAIL);
        let timeline: String = state.timeline[skipped..]
            .iter()
            .map(|line| format!("\n    {line}"))
            .collect();
        let hint = match state.next_due(f64::INFINITY) {
            Some(position) => {
                let timer = &state.timers[position];
                format!(
                    "\n  Nothing the indexer schedules runs until the test advances time: `await indexer.advanceTime({})` fires the next timer ({}).",
                    (timer.due - state.now).ceil() as i64,
                    timer.label
                )
            }
            None => String::new(),
        };
        format!(
            "Virtual time at the failure: t={}, seed {seed} (ENVIO_TEST_SEED={seed} replays it)\n  pending timers:{pending}\n  timeline{}:{timeline}{hint}",
            format_ms(state.now),
            if skipped > 0 {
                format!(" (last {TIMELINE_TAIL})")
            } else {
                String::new()
            },
            seed = state.seed,
        )
    }
}

impl Clock for VirtualClock {
    fn now_ms(&self) -> f64 {
        self.state().now
    }

    fn sleep(&self, label: &str, millis: u64) -> Sleep {
        self.sleep_counting(label, millis, false)
    }

    fn random(&self) -> f64 {
        mulberry32(&mut self.state().random_state)
    }
}

struct VirtualSleep {
    clock: VirtualClock,
    id: u32,
}

impl Future for VirtualSleep {
    type Output = ();

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        let mut state = self.clock.state();
        match state.timers.iter_mut().find(|timer| timer.id == self.id) {
            // Off the queue means fired: a sleep is only cleared by dropping it.
            None => Poll::Ready(()),
            Some(timer) => {
                let (newly_parked, parks) = match timer.owner {
                    Owner::Rust(None, parks) => (true, parks),
                    Owner::Rust(Some(_), parks) => (false, parks),
                    Owner::Js => (false, false),
                };
                timer.owner = Owner::Rust(Some(cx.waker().clone()), parks);
                if newly_parked && parks {
                    state.parked += 1;
                }
                Poll::Pending
            }
        }
    }
}

impl Drop for VirtualSleep {
    fn drop(&mut self) {
        self.clock.clear(self.id);
    }
}

#[napi(object)]
pub struct FiredTimer {
    /// Names a callback only when ReScript armed the timer; a Rust sleep is
    /// woken in place.
    pub id: u32,
    pub label: String,
}

/// The test-facing handle on a [`VirtualClock`].
#[napi(js_name = "VirtualClock")]
pub struct VirtualClockHandle {
    clock: VirtualClock,
}

impl VirtualClockHandle {
    pub(crate) fn clock(&self) -> VirtualClock {
        self.clock.clone()
    }
}

#[napi]
impl VirtualClockHandle {
    #[napi(factory)]
    pub fn new(seed: u32) -> Self {
        VirtualClockHandle {
            clock: VirtualClock::new(seed),
        }
    }

    #[napi]
    pub fn now(&self) -> f64 {
        self.clock.now_ms()
    }

    #[napi]
    pub fn random(&self) -> f64 {
        self.clock.random()
    }

    #[napi]
    pub fn arm(&self, label: String, millis: f64) -> u32 {
        self.clock.arm_js(&label, millis)
    }

    #[napi]
    pub fn clear(&self, id: u32) {
        self.clock.clear(id);
    }

    #[napi]
    pub fn begin_advance(&self, millis: f64) -> f64 {
        self.clock.begin_advance(millis)
    }

    #[napi]
    pub fn fire_next(&self, until: f64) -> Option<FiredTimer> {
        self.clock.fire_next(until)
    }

    #[napi]
    pub fn end_advance(&self, until: f64) {
        self.clock.end_advance(until);
    }

    #[napi]
    pub fn note(&self, event: String) {
        self.clock.note(event);
    }

    #[napi]
    pub fn describe(&self) -> String {
        self.clock.describe()
    }

    /// Rust sleeps a test awaits directly, parked on this clock's timers.
    #[napi(getter)]
    pub fn parked(&self) -> u32 {
        self.clock.parked()
    }

    /// Sleeps in Rust on this clock, then answers the time: what a test checks
    /// Rust code waiting on virtual time against.
    #[napi]
    pub async fn sleep_in_rust(&self, label: String, millis: u32) -> f64 {
        let clock = self.clock.clone();
        clock.sleep_counting(&label, u64::from(millis), true).await;
        clock.now_ms()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fire_all(clock: &VirtualClock, millis: f64) -> Vec<String> {
        let until = clock.begin_advance(millis);
        let mut fired = Vec::new();
        while let Some(timer) = clock.fire_next(until) {
            fired.push(timer.label);
        }
        clock.end_advance(until);
        fired
    }

    #[test]
    fn fires_due_timers_in_order_and_nothing_past_the_window() {
        let clock = VirtualClock::new(1);
        clock.arm_js("late", 300.);
        clock.arm_js("second", 100.);
        clock.arm_js("first", 50.);
        clock.arm_js("tie", 100.);
        assert_eq!(
            (fire_all(&clock, 100.), clock.now_ms()),
            (
                vec!["first".to_string(), "second".to_string(), "tie".to_string()],
                100.
            )
        );
    }

    #[test]
    fn replays_the_same_randomness_from_the_same_seed() {
        let sample = |seed| {
            let clock = VirtualClock::new(seed);
            (0..5).map(|_| clock.random()).collect::<Vec<_>>()
        };
        let first = sample(7);
        assert_eq!(
            (
                first.clone() == sample(7),
                first != sample(8),
                first.iter().all(|value| (0.0..1.0).contains(value))
            ),
            (true, true, true)
        );
    }

    #[tokio::test]
    async fn wakes_a_rust_sleep_only_when_time_reaches_it() {
        let clock = VirtualClock::new(1);
        let woke = Arc::new(Mutex::new(Vec::new()));
        let task = tokio::spawn({
            let clock = clock.clone();
            let woke = woke.clone();
            async move {
                clock.sleep("rust retry", 200).await;
                woke.lock().unwrap().push(clock.now_ms());
            }
        });
        tokio::task::yield_now().await;
        let fired_early = fire_all(&clock, 199.);
        tokio::task::yield_now().await;
        let early = woke.lock().unwrap().clone();
        let fired = fire_all(&clock, 1.);
        task.await.unwrap();
        assert_eq!(
            (fired_early, early, fired, woke.lock().unwrap().clone()),
            (
                Vec::<String>::new(),
                Vec::<f64>::new(),
                vec!["rust retry".to_string()],
                vec![200.]
            )
        );
    }

    #[tokio::test]
    async fn runs_a_zero_delay_sleep_without_advancing() {
        let clock = VirtualClock::new(1);
        clock.sleep("retry", 0).await;
        assert_eq!(
            (clock.now_ms(), fire_all(&clock, 0.)),
            (0., Vec::<String>::new())
        );
    }

    #[test]
    fn a_dropped_sleep_leaves_the_queue() {
        let clock = VirtualClock::new(1);
        drop(clock.sleep("abandoned", 10));
        assert_eq!(fire_all(&clock, 10.), Vec::<String>::new());
    }
}
