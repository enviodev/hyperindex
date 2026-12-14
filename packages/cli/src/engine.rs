//! The engine's executor: the fetch and processing loops' tasks, polled one
//! at a time in the order they woke, and what the loop does next on its own
//! (a fetch event handled by processing) between two polls. Nothing here
//! touches JavaScript. A driver runs the queues:
//!
//! - On a test's virtual clock, the JavaScript thread, in lockstep with the
//!   test (see `js_thread`): a call that wakes the engine runs what it woke
//!   before it returns, and nothing runs while JavaScript does.
//! - On the real clock, a thread of its own ([`EngineThread`]), so the loops
//!   go on while JavaScript runs handlers. What a step hands to JavaScript
//!   leaves together once the step is done.
//!
//! Work queued on the thread running the queues, by the task being polled,
//! runs in the same run. Work woken anywhere else waits for the next run, and
//! so does a task that wakes itself while polled: it yields, rather than keep
//! the driver from doing anything else.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::task::{Context, Wake, Waker};
use std::thread::{self, ThreadId};

use parking_lot::{Condvar, Mutex, MutexGuard};

use crate::clock::{Busy, Clock, Task};

/// What the loop does next on its own, with no JavaScript in it: a fetch
/// event handled by processing.
pub(crate) type FollowUp = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Queues {
    tasks: VecDeque<Arc<EngineTask>>,
    follow_ups: VecDeque<(FollowUp, Busy)>,
}

/// How the engine asks its driver for a run.
pub(crate) trait Driver: Send + Sync {
    fn ask_run(&self);
}

pub(crate) struct Engine {
    /// The thread that runs the queues, once a run has started there.
    home: OnceLock<ThreadId>,
    /// Runs in the run under way.
    now: Mutex<Queues>,
    /// Runs from the next run on.
    next: Mutex<Queues>,
    driver: Box<dyn Driver>,
}

struct EngineTask {
    future: Mutex<Option<Task>>,
    /// Queued for a poll, holding the clock busy from the wake until that
    /// poll has run, so a test settling on virtual time waits for it. One
    /// lock, so a wake during a poll keeps a guard of its own for the next.
    queued: Mutex<Option<Busy>>,
    /// Being polled: a wake now is the task yielding.
    polling: AtomicBool,
    clock: Arc<dyn Clock>,
    engine: Weak<Engine>,
}

impl Engine {
    /// Its home is the thread that runs it first.
    pub(crate) fn new(driver: Box<dyn Driver>) -> Arc<Engine> {
        Arc::new(Engine {
            home: OnceLock::new(),
            now: Mutex::default(),
            next: Mutex::default(),
            driver,
        })
    }

    /// Run on the calling thread, so what is queued here before the first
    /// run already runs in it.
    pub(crate) fn on_this_thread(driver: Box<dyn Driver>) -> Arc<Engine> {
        let engine = Self::new(driver);
        let _ = engine.home.set(thread::current().id());
        engine
    }

    /// Runs `future` here, counted busy on `clock` whenever it is runnable.
    pub(crate) fn spawn(self: &Arc<Self>, clock: Arc<dyn Clock>, future: Task) {
        let task = Arc::new(EngineTask {
            future: Mutex::new(Some(future)),
            queued: Mutex::new(None),
            polling: AtomicBool::new(false),
            clock,
            engine: Arc::downgrade(self),
        });
        task.wake_by_ref();
    }

    /// Runs `follow_up` once the step now running is done, before the next
    /// poll. `busy` is held until it ran.
    pub(crate) fn after_poll(&self, busy: Busy, follow_up: FollowUp) {
        self.queues().follow_ups.push_back((follow_up, busy));
        self.driver.ask_run();
    }

    fn is_home(&self) -> bool {
        self.home.get() == Some(&thread::current().id())
    }

    fn queues(&self) -> MutexGuard<'_, Queues> {
        if self.is_home() {
            self.now.lock()
        } else {
            self.next.lock()
        }
    }

    fn push(&self, task: Arc<EngineTask>, yielded: bool) {
        if yielded {
            self.next.lock().tasks.push_back(task);
        } else {
            self.queues().tasks.push_back(task);
        }
        self.driver.ask_run();
    }

    /// Runs what is queued, and what that queues, until nothing is left: a
    /// step's follow-ups first, then whatever `between` has to do, before the
    /// next poll. `between` answers whether it did something, which starts
    /// the round again; its error ends the run, and what is left waits for
    /// the next one. A run asked for by the driver (`take_next`) also takes
    /// up what was queued since the last one.
    ///
    /// Only one thread may run the engine, and it never runs it from inside
    /// a run.
    pub(crate) fn run<E>(
        &self,
        take_next: bool,
        mut between: impl FnMut() -> Result<bool, E>,
    ) -> Result<(), E> {
        let _ = self.home.set(thread::current().id());
        debug_assert!(self.is_home(), "only one thread runs an engine");
        if take_next {
            let next = std::mem::take(&mut *self.next.lock());
            let mut now = self.now.lock();
            now.tasks.extend(next.tasks);
            now.follow_ups.extend(next.follow_ups);
        }
        loop {
            let follow_up = self.now.lock().follow_ups.pop_front();
            if let Some((follow_up, busy)) = follow_up {
                follow_up();
                drop(busy);
                continue;
            }
            if between()? {
                continue;
            }
            let task = self.now.lock().tasks.pop_front();
            match task {
                Some(task) => task.poll(),
                None => return Ok(()),
            }
        }
    }

    /// Whether anything waits for a run.
    #[cfg(test)]
    fn is_idle(&self) -> bool {
        let empty = |queues: &Queues| queues.tasks.is_empty() && queues.follow_ups.is_empty();
        empty(&self.now.lock()) && empty(&self.next.lock())
    }
}

impl EngineTask {
    fn poll(self: &Arc<Self>) {
        self.polling.store(true, Ordering::SeqCst);
        let busy = self.queued.lock().take();
        let mut slot = self.future.lock();
        if let Some(future) = slot.as_mut() {
            let waker = Waker::from(self.clone());
            let mut context = Context::from_waker(&waker);
            let ready = napi::bindgen_prelude::within_runtime_if_available(|| {
                future.as_mut().poll(&mut context).is_ready()
            });
            if ready {
                *slot = None;
            }
        }
        self.polling.store(false, Ordering::SeqCst);
        drop(slot);
        drop(busy);
    }
}

impl Wake for EngineTask {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let Some(engine) = self.engine.upgrade() else {
            return;
        };
        // Taken outside the lock: the clock may wake tasks under its own.
        let busy = self.clock.busy();
        let newly_queued = {
            let mut queued = self.queued.lock();
            if queued.is_none() {
                *queued = Some(busy);
                true
            } else {
                false
            }
        };
        if newly_queued {
            engine.push(self.clone(), self.polling.load(Ordering::SeqCst));
        }
    }
}

/// Asked for a run, or told the engine is gone.
#[derive(Default)]
struct Signal {
    state: Mutex<SignalState>,
    changed: Condvar,
}

#[derive(Default)]
struct SignalState {
    asked: bool,
    closed: bool,
}

struct ThreadDriver(Arc<Signal>);

impl Driver for ThreadDriver {
    fn ask_run(&self) {
        self.0.state.lock().asked = true;
        self.0.changed.notify_one();
    }
}

impl Drop for ThreadDriver {
    fn drop(&mut self) {
        self.0.state.lock().closed = true;
        self.0.changed.notify_one();
    }
}

/// An engine with a thread of its own. The thread ends once the engine is
/// dropped.
pub(crate) struct EngineThread;

impl EngineThread {
    /// `on_start` runs first on the new thread. `flush` runs before every
    /// poll and once a run is done, to hand on what the step before made for
    /// elsewhere.
    pub(crate) fn start(
        on_start: impl FnOnce() + Send + 'static,
        flush: impl FnMut() + Send + 'static,
    ) -> std::io::Result<Arc<Engine>> {
        let signal = Arc::new(Signal::default());
        let engine = Engine::new(Box::new(ThreadDriver(signal.clone())));
        let weak = Arc::downgrade(&engine);
        thread::Builder::new()
            .name("envio-engine".to_string())
            .spawn(move || {
                on_start();
                Self::drive(&weak, &signal, flush);
            })?;
        Ok(engine)
    }

    fn drive(engine: &Weak<Engine>, signal: &Signal, mut flush: impl FnMut()) {
        loop {
            {
                let mut state = signal.state.lock();
                while !state.asked && !state.closed {
                    signal.changed.wait(&mut state);
                }
                if state.closed {
                    return;
                }
                state.asked = false;
            }
            let Some(engine) = engine.upgrade() else {
                return;
            };
            let _ = engine.run(true, || {
                flush();
                Ok::<bool, ()>(false)
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::SystemClock;
    use std::sync::atomic::AtomicUsize;

    /// Counts the runs asked for, and runs nothing: the test runs the
    /// engine itself, as the JavaScript thread does.
    #[derive(Clone, Default)]
    struct Asked(Arc<AtomicUsize>);

    impl Driver for Asked {
        fn ask_run(&self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn clock() -> Arc<dyn Clock> {
        Arc::new(SystemClock::new())
    }

    type Log = Arc<Mutex<Vec<String>>>;

    fn note(log: &Log, line: impl Into<String>) {
        log.lock().push(line.into());
    }

    /// A task that yields once, so its wake comes from its own poll.
    struct YieldOnce(bool);

    impl std::future::Future for YieldOnce {
        type Output = ();
        fn poll(
            mut self: std::pin::Pin<&mut Self>,
            context: &mut Context<'_>,
        ) -> std::task::Poll<()> {
            if self.0 {
                std::task::Poll::Ready(())
            } else {
                self.0 = true;
                context.waker().wake_by_ref();
                std::task::Poll::Pending
            }
        }
    }

    #[test]
    fn a_steps_follow_ups_run_before_the_next_poll_and_between_runs_after_them() {
        let engine = Engine::new(Box::new(Asked::default()));
        let log: Log = Arc::default();
        let busy_clock = clock();
        for name in ["first", "second"] {
            let (log, follow_up_engine, follow_up_clock) =
                (log.clone(), engine.clone(), busy_clock.clone());
            engine.spawn(
                busy_clock.clone(),
                Box::pin(async move {
                    note(&log, format!("poll {name}"));
                    let follow_up_log = log.clone();
                    follow_up_engine.after_poll(
                        follow_up_clock.busy(),
                        Box::new(move || note(&follow_up_log, format!("follow-up of {name}"))),
                    );
                }),
            );
        }
        let between_log = log.clone();
        engine
            .run(true, || {
                note(&between_log, "between");
                Ok::<bool, ()>(false)
            })
            .unwrap();
        assert_eq!(
            *log.lock(),
            [
                "between",
                "poll first",
                "follow-up of first",
                "between",
                "poll second",
                "follow-up of second",
                "between",
            ]
        );
    }

    #[test]
    fn a_task_that_wakes_itself_yields_to_the_next_run() {
        let engine = Engine::new(Box::new(Asked::default()));
        let polls = Arc::new(AtomicUsize::new(0));
        let counted = polls.clone();
        engine.spawn(
            clock(),
            Box::pin(async move {
                counted.fetch_add(1, Ordering::SeqCst);
                YieldOnce(false).await;
                counted.fetch_add(1, Ordering::SeqCst);
            }),
        );
        engine.run(true, || Ok::<bool, ()>(false)).unwrap();
        let after_first_run = polls.load(Ordering::SeqCst);
        engine.run(true, || Ok::<bool, ()>(false)).unwrap();
        assert_eq!(
            (
                after_first_run,
                polls.load(Ordering::SeqCst),
                engine.is_idle()
            ),
            (1, 2, true)
        );
    }

    #[test]
    fn work_woken_on_another_thread_waits_for_the_next_run() {
        let asked = Asked::default();
        let engine = Engine::new(Box::new(asked.clone()));
        // The run makes this thread the engine's home.
        engine.run(true, || Ok::<bool, ()>(false)).unwrap();
        let ran = Arc::new(AtomicBool::new(false));
        let (other_engine, flag, busy_clock) = (engine.clone(), ran.clone(), clock());
        thread::spawn(move || {
            other_engine.after_poll(
                busy_clock.busy(),
                Box::new(move || flag.store(true, Ordering::SeqCst)),
            );
        })
        .join()
        .unwrap();
        engine.run(false, || Ok::<bool, ()>(false)).unwrap();
        let ran_in_same_run = ran.load(Ordering::SeqCst);
        engine.run(true, || Ok::<bool, ()>(false)).unwrap();
        assert_eq!(
            (
                ran_in_same_run,
                ran.load(Ordering::SeqCst),
                asked.0.load(Ordering::SeqCst)
            ),
            (false, true, 1)
        );
    }

    #[test]
    fn between_stops_a_run_with_its_error_and_the_rest_waits() {
        let engine = Engine::new(Box::new(Asked::default()));
        let polled = Arc::new(AtomicBool::new(false));
        let flag = polled.clone();
        engine.spawn(
            clock(),
            Box::pin(async move { flag.store(true, Ordering::SeqCst) }),
        );
        let stopped = engine.run(true, || Err::<bool, &str>("thrown"));
        let polled_before_retry = polled.load(Ordering::SeqCst);
        engine.run(false, || Ok::<bool, &str>(false)).unwrap();
        assert_eq!(
            (stopped, polled_before_retry, polled.load(Ordering::SeqCst)),
            (Err("thrown"), false, true)
        );
    }

    #[test]
    fn an_engine_thread_runs_what_is_woken_and_flushes_after_each_run() {
        let flushes = Arc::new(AtomicUsize::new(0));
        let counted = flushes.clone();
        let engine = EngineThread::start(
            || (),
            move || {
                counted.fetch_add(1, Ordering::SeqCst);
            },
        )
        .unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        engine.spawn(
            clock(),
            Box::pin(async move {
                sender
                    .send(thread::current().name().map(str::to_string))
                    .unwrap();
            }),
        );
        let ran_on = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert_eq!(
            (ran_on, flushes.load(Ordering::SeqCst) >= 1),
            (Some("envio-engine".to_string()), true)
        );
    }
}
