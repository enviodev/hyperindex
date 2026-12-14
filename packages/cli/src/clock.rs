//! Where the source layer reads time from and sleeps.
//!
//! A test runs on a [`VirtualClock`]: time only moves when the test advances
//! it, so no timer can land between two steps of a test however busy the runner
//! is, and the jitter comes from a seeded generator so a run replays from its
//! seed. Rust code that sleeps or spawns takes a [`Clock`] rather than calling
//! tokio directly, so the same tests drive it. On virtual time a spawned task
//! runs on the test's JavaScript thread with the loop's own tasks, one at a
//! time in the order they woke, so its steps never interleave with JavaScript
//! or with the loop in an order the OS picks.
//!
//! The virtual clock holds one queue for timers armed from both sides of the
//! addon. ReScript arms a timer by id and keeps the callback, which the test's
//! advance loop runs when [`VirtualClock::fire_next`] hands the id back; Rust
//! code awaits [`Clock::sleep`], whose future is woken when its timer fires.
//! Both share the timeline and the ordering, which is what keeps virtual time
//! meaningful while the source layer moves from one side to the other.

use std::{
    fmt::Write as _,
    future::Future,
    hash::{BuildHasher, Hasher},
    pin::Pin,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex, MutexGuard, OnceLock, Weak,
    },
    task::{Context, Poll, Waker},
    time::{Duration, Instant},
};

use napi::Env;
use napi_derive::napi;

use crate::js_thread::{run_woken, JsThread};

pub(crate) type Sleep = Pin<Box<dyn Future<Output = ()> + Send>>;
pub(crate) type Task = Pin<Box<dyn Future<Output = ()> + Send>>;

pub(crate) trait Clock: Send + Sync {
    fn now_ms(&self) -> f64;
    /// `label` names the timer in a virtual clock's timeline.
    fn sleep(&self, label: &str, millis: u64) -> Sleep;
    /// Uniform in `[0, 1)`.
    fn random(&self) -> f64;
    /// Runs `task`: on the runtime, or on a virtual clock with the loop's own
    /// tasks. A virtual clock counts it as busy whenever it is runnable, so a
    /// test settling between timers waits for it.
    fn spawn(&self, task: Task);
    /// Held while work this clock's caller started runs where no task of its
    /// own can show it: a call queued to JavaScript, until JavaScript ran it.
    fn busy(&self) -> Busy;
}

/// See [`Clock::busy`]. Inert on the system clock.
pub(crate) struct Busy(Option<Arc<AtomicUsize>>);

impl Busy {
    fn on(counter: &Arc<AtomicUsize>) -> Busy {
        counter.fetch_add(1, Ordering::SeqCst);
        Busy(Some(counter.clone()))
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if let Some(counter) = &self.0 {
            counter.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// On the runtime the caller is already in, else on the addon's, which is
/// where a call from JavaScript lands.
#[expect(
    clippy::disallowed_methods,
    reason = "the one place a clock hands a task to the runtime"
)]
fn spawn_on_runtime(task: Task) {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => drop(handle.spawn(task)),
        Err(_) => drop(napi::bindgen_prelude::spawn(task)),
    }
}

/// Runs CPU-heavy `work` on the runtime's blocking pool, off the thread that
/// polls the task awaiting its result. Unlike a [`Clock::spawn`] task, it only
/// hands a value back, so where it runs changes no order a test can see.
#[expect(
    clippy::disallowed_methods,
    reason = "the one place CPU work leaves the polling thread"
)]
pub(crate) fn run_off_polling_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> tokio::task::JoinHandle<T> {
    tokio::task::spawn_blocking(work)
}

/// Real time, for production. Monotonic, like the ReScript `Clock.real`: every
/// reading is only compared with another from the same side.
pub(crate) struct SystemClock {
    random_state: Mutex<u32>,
}

impl SystemClock {
    pub(crate) fn new() -> Self {
        // A fresh hasher key is the standard library's own entropy.
        #[expect(
            clippy::cast_possible_truncation,
            reason = "any 32 bits of a random key make a seed"
        )]
        let seed = std::collections::hash_map::RandomState::new()
            .build_hasher()
            .finish() as u32;
        SystemClock {
            random_state: Mutex::new(seed),
        }
    }
}

fn process_start() -> Instant {
    static START: OnceLock<Instant> = OnceLock::new();
    *START.get_or_init(Instant::now)
}

impl Clock for SystemClock {
    fn now_ms(&self) -> f64 {
        process_start().elapsed().as_secs_f64() * 1000.
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "the one place real time is slept on: everything else sleeps on a Clock"
    )]
    fn sleep(&self, _label: &str, millis: u64) -> Sleep {
        // Due from now, but built where it is polled: a timer armed from the
        // JavaScript thread has no tokio runtime to build it on.
        let deadline = Instant::now() + Duration::from_millis(millis);
        Box::pin(
            async move { tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await },
        )
    }

    fn random(&self) -> f64 {
        let mut state = self
            .random_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        mulberry32(&mut state)
    }

    fn spawn(&self, task: Task) {
        spawn_on_runtime(task);
    }

    fn busy(&self) -> Busy {
        Busy(None)
    }
}

/// The clock a JavaScript caller hands to Rust: real time, or a test's
/// virtual clock, whose one timeline both sides read.
#[napi(js_name = "Clock")]
pub struct ClockHandle {
    clock: Arc<dyn Clock>,
}

#[napi]
impl ClockHandle {
    /// The process's one real clock.
    #[napi(factory)]
    pub fn real() -> ClockHandle {
        static REAL: OnceLock<Arc<SystemClock>> = OnceLock::new();
        ClockHandle {
            clock: REAL.get_or_init(|| Arc::new(SystemClock::new())).clone(),
        }
    }
}

impl ClockHandle {
    pub(crate) fn clock(&self) -> Arc<dyn Clock> {
        self.clock.clone()
    }
}

/// Half the delay fixed, half spread across it, as `Clock.jitter` does. Every
/// indexer pointed at one provider loses its stream in the same instant, and
/// putting them all back on one schedule is how a blip becomes a stampede.
pub(crate) fn jitter(clock: &dyn Clock, delay: u64) -> u64 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "random() is in [0, 1), so the product lies in [0, delay / 2)"
    )]
    let spread = (clock.random() * (delay / 2) as f64) as u64;
    delay / 2 + spread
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
    /// A Rust `sleep`, woken in place when it fires.
    Rust(Option<Waker>),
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
    /// Every record ever made; its length tells a run still doing things from
    /// one gone quiet.
    timeline: Vec<String>,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a time in a message, shown in whole milliseconds"
)]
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

/// A test's clock. Cloning shares it, so the Rust code under test and the
/// ReScript shim read and arm the same queue.
#[derive(Clone)]
pub(crate) struct VirtualClock {
    state: Arc<Mutex<State>>,
    /// Spawned tasks that are runnable, plus [`Busy`] guards held.
    busy: Arc<AtomicUsize>,
    executor: Executor,
}

/// Where [`Clock::spawn`] runs a task on virtual time.
#[derive(Clone)]
enum Executor {
    /// The test's JavaScript thread, which polls the loop's own tasks: a
    /// spawned task runs one at a time with them, in the order they woke,
    /// never on another thread beside JavaScript. Weak, as the thread holds
    /// the tasks that hold this clock.
    JsThread(Weak<JsThread>),
    /// A Rust unit test, which has no JavaScript thread.
    #[cfg(test)]
    Runtime,
}

impl VirtualClock {
    fn with_executor(seed: u32, executor: Executor) -> Self {
        VirtualClock {
            state: Arc::new(Mutex::new(State {
                now: 0.,
                timers: Vec::new(),
                next_id: 0,
                seed,
                random_state: seed,
                timeline: Vec::new(),
            })),
            busy: Arc::new(AtomicUsize::new(0)),
            executor,
        }
    }

    pub(crate) fn on_js_thread(seed: u32, js_thread: &Arc<JsThread>) -> Self {
        VirtualClock::with_executor(seed, Executor::JsThread(Arc::downgrade(js_thread)))
    }

    #[cfg(test)]
    pub(crate) fn new(seed: u32) -> Self {
        VirtualClock::with_executor(seed, Executor::Runtime)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        // A panic while holding the lock can only come from a bug in this
        // module, and the state it left is still the best account of the run.
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn arm_js(&self, label: &str, millis: f64) -> u32 {
        self.state().arm(label, millis, Owner::Js)
    }

    pub(crate) fn clear(&self, id: u32) {
        self.state().clear(id);
    }

    pub(crate) fn begin_advance(&self, millis: f64) -> f64 {
        let mut state = self.state();
        state.record(format!("advance {}", format_ms(millis)));
        state.now + millis
    }

    /// Takes the next timer due by `until` off the queue and moves time to it.
    /// A Rust sleep is woken here; a ReScript timer comes back for its caller to
    /// run, since only that side holds the callback.
    pub(crate) fn fire_next(&self, until: f64) -> Option<FiredTimer> {
        // Held until the wake below has counted the sleeping task: between the
        // timer leaving the queue and that wake, a poll already on its way sees
        // the sleep ready, and the clock must not read idle meanwhile.
        let _busy = Busy::on(&self.busy);
        let timer = {
            let mut state = self.state();
            let position = state.next_due(until)?;
            let timer = state.timers.remove(position);
            state.now = timer.due;
            state.record(format!("fired {}", timer.label));
            timer
        };
        // Woken with the lock released: an executor that polls on wake would
        // otherwise re-enter it from the sleep's own poll.
        if let Owner::Rust(Some(waker)) = timer.owner {
            waker.wake();
        }
        Some(FiredTimer {
            id: timer.id,
            label: timer.label,
        })
    }

    pub(crate) fn end_advance(&self, until: f64) {
        let mut state = self.state();
        state.now = state.now.max(until);
    }

    pub(crate) fn note(&self, event: String) {
        self.state().record(event);
    }

    pub(crate) fn activity(&self) -> u32 {
        u32::try_from(self.state().timeline.len()).unwrap_or(u32::MAX)
    }

    pub(crate) fn busy_count(&self) -> u32 {
        u32::try_from(self.busy.load(Ordering::SeqCst)).unwrap_or(u32::MAX)
    }

    pub(crate) fn describe(&self) -> String {
        let state = self.state();
        let mut pending: Vec<&Timer> = state.timers.iter().collect();
        pending.sort_by(|a, b| a.due.total_cmp(&b.due).then(a.id.cmp(&b.id)));
        let pending = if pending.is_empty() {
            " none".to_string()
        } else {
            pending.iter().fold(String::new(), |mut out, timer| {
                let _ = write!(
                    out,
                    "\n    {} due t={} (in {}), armed t={}",
                    timer.label,
                    format_ms(timer.due),
                    format_ms(timer.due - state.now),
                    format_ms(timer.armed_at)
                );
                out
            })
        };
        let skipped = state.timeline.len().saturating_sub(TIMELINE_TAIL);
        let timeline = state.timeline[skipped..]
            .iter()
            .fold(String::new(), |mut out, line| {
                out.push_str("\n    ");
                out.push_str(line);
                out
            });
        let hint = match state.next_due(f64::INFINITY) {
            Some(position) => {
                let timer = &state.timers[position];
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "a time in a message, shown in whole milliseconds"
                )]
                let wait = (timer.due - state.now).ceil() as i64;
                format!(
                    "\n  Nothing the indexer schedules runs until the test advances time: `await indexer.advanceTime({wait})` fires the next timer ({}).",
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
        // No time passes, so there is nothing for a test to advance. The
        // ReScript side runs its zero-delay timers on the next turn the same way.
        if millis == 0 {
            self.note(format!("ran {label} with no delay"));
            return Box::pin(std::future::ready(()));
        }
        let id = self.state().arm(label, millis as f64, Owner::Rust(None));
        Box::pin(VirtualSleep {
            clock: self.clone(),
            id,
        })
    }

    fn random(&self) -> f64 {
        mulberry32(&mut self.state().random_state)
    }

    fn spawn(&self, task: Task) {
        match &self.executor {
            // Gone only with the thread, which takes the run with it.
            Executor::JsThread(js_thread) => {
                if let Some(js_thread) = js_thread.upgrade() {
                    js_thread.spawn(Arc::new(self.clone()), task);
                }
            }
            #[cfg(test)]
            Executor::Runtime => tracked::spawn(&self.busy, task),
        }
    }

    fn busy(&self) -> Busy {
        Busy::on(&self.busy)
    }
}

/// A Rust unit test's spawned tasks, on the tokio runtime: it has no
/// JavaScript thread, whose [`JsThread`] counts its own tasks the same way.
#[cfg(test)]
mod tracked {
    use std::sync::PoisonError;
    use std::task::Wake;

    use super::*;

    /// Runs `task` on the runtime, counted on `busy` whenever it is runnable.
    pub(super) fn spawn(busy: &Arc<AtomicUsize>, task: Task) {
        let state = Arc::new(TrackedState {
            run: Mutex::new(TrackedRun {
                scheduled: true,
                done: false,
            }),
            busy: busy.clone(),
        });
        busy.fetch_add(1, Ordering::SeqCst);
        spawn_on_runtime(Box::pin(Tracked { task, state }));
    }

    /// A task a virtual clock counts as busy from the moment it is woken until the
    /// poll that wake asked for has run.
    struct Tracked {
        task: Task,
        state: Arc<TrackedState>,
    }

    // One lock for both flags: a wake that lands as the task finishes (a timer
    // fired from another thread) must either count before the end or not at all.
    struct TrackedState {
        run: Mutex<TrackedRun>,
        busy: Arc<AtomicUsize>,
    }

    struct TrackedRun {
        scheduled: bool,
        done: bool,
    }

    impl TrackedState {
        fn run(&self) -> MutexGuard<'_, TrackedRun> {
            self.run.lock().unwrap_or_else(PoisonError::into_inner)
        }

        fn release(&self) {
            self.busy.fetch_sub(1, Ordering::SeqCst);
        }
    }

    struct TrackingWaker {
        state: Arc<TrackedState>,
        inner: Waker,
    }

    impl Wake for TrackingWaker {
        fn wake(self: Arc<Self>) {
            self.wake_by_ref();
        }

        fn wake_by_ref(self: &Arc<Self>) {
            {
                // Counted before the executor hears of it, so no poll can run
                // while the clock reads idle.
                let mut run = self.state.run();
                if !run.done && !run.scheduled {
                    run.scheduled = true;
                    self.state.busy.fetch_add(1, Ordering::SeqCst);
                }
            }
            self.inner.wake_by_ref();
        }
    }

    /// Releases the count of the wake a poll answers, even if the task panics.
    struct PollCount<'a>(&'a TrackedState);

    impl Drop for PollCount<'_> {
        fn drop(&mut self) {
            self.0.release();
        }
    }

    impl Future for Tracked {
        type Output = ();

        fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
            // Taken before polling, so a wake during the poll counts again.
            let was_scheduled = std::mem::replace(&mut self.state.run().scheduled, false);
            let state = self.state.clone();
            let _count = was_scheduled.then(|| PollCount(&state));
            let waker = Waker::from(Arc::new(TrackingWaker {
                state: state.clone(),
                inner: cx.waker().clone(),
            }));
            self.task.as_mut().poll(&mut Context::from_waker(&waker))
        }
    }

    impl Drop for Tracked {
        fn drop(&mut self) {
            let mut run = self.state.run();
            run.done = true;
            if std::mem::replace(&mut run.scheduled, false) {
                self.state.release();
            }
        }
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
                timer.owner = Owner::Rust(Some(cx.waker().clone()));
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

#[napi]
impl VirtualClockHandle {
    #[napi(factory)]
    pub fn new(env: Env, seed: u32) -> napi::Result<Self> {
        Ok(VirtualClockHandle {
            clock: VirtualClock::on_js_thread(seed, &JsThread::of(env)?),
        })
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

    /// A Rust sleep it fires has its task run before this returns.
    #[napi]
    pub fn fire_next(&self, env: Env, until: f64) -> napi::Result<Option<FiredTimer>> {
        let fired = self.clock.fire_next(until);
        run_woken(env)?;
        Ok(fired)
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

    /// Grows with every timer armed, cleared or fired and every note.
    #[napi]
    pub fn activity(&self) -> u32 {
        self.clock.activity()
    }

    /// Rust work the clock can see running or queued to JavaScript. A test
    /// settles only once this is zero.
    #[napi]
    pub fn busy(&self) -> u32 {
        self.clock.busy_count()
    }
}

#[napi]
impl VirtualClockHandle {
    /// This clock as the runtime takes one.
    #[napi]
    pub fn as_clock(&self) -> ClockHandle {
        ClockHandle {
            clock: Arc::new(self.clock.clone()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::task::Wake;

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

    /// The waker a sleep is woken through. When woken it polls the sleep, as
    /// a poll already on its way would, and records whether it saw it ready
    /// and what the clock's busy count read at that moment. That is the
    /// earliest point a test can observe: nothing runs between the timer
    /// leaving the queue and its wake but a poll racing in from another
    /// thread, so `fire_next` takes its guard before it touches the queue.
    struct PollOnWake {
        clock: VirtualClock,
        sleep: Mutex<Option<Sleep>>,
        seen: Mutex<Option<(bool, u32)>>,
    }

    impl Wake for PollOnWake {
        fn wake(self: Arc<Self>) {
            self.wake_by_ref();
        }

        fn wake_by_ref(self: &Arc<Self>) {
            if let Some(sleep) = self.sleep.lock().unwrap().as_mut() {
                let waker = futures_util::task::noop_waker();
                let ready = sleep
                    .as_mut()
                    .poll(&mut Context::from_waker(&waker))
                    .is_ready();
                *self.seen.lock().unwrap() = Some((ready, self.clock.busy_count()));
            }
        }
    }

    // https://github.com/enviodev/hyperindex/pull/1904
    #[test]
    fn a_fired_sleep_is_never_ready_while_the_clock_reads_idle() {
        let clock = VirtualClock::new(1);
        let mut sleep = clock.sleep("nap", 100);
        let observer = Arc::new(PollOnWake {
            clock: clock.clone(),
            sleep: Mutex::new(None),
            seen: Mutex::new(None),
        });
        let waker = Waker::from(observer.clone());
        assert!(sleep
            .as_mut()
            .poll(&mut Context::from_waker(&waker))
            .is_pending());
        *observer.sleep.lock().unwrap() = Some(sleep);
        fire_all(&clock, 100.);
        assert_eq!(*observer.seen.lock().unwrap(), Some((true, 1)));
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
    fn arms_a_real_sleep_outside_any_runtime_and_runs_it_on_one() {
        // The JavaScript thread has no tokio runtime, and it arms timers.
        let sleep = SystemClock::new().sleep("from javascript", 1);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        runtime.block_on(sleep);
    }

    #[test]
    fn a_dropped_sleep_leaves_the_queue() {
        let clock = VirtualClock::new(1);
        drop(clock.sleep("abandoned", 10));
        assert_eq!(fire_all(&clock, 10.), Vec::<String>::new());
    }
}
