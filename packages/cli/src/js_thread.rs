//! Runs the fetch loop's tasks on the JavaScript thread, one at a time, in the
//! order they woke.
//!
//! The loop shares its chains' fetch state, buffer and address store with
//! ReScript, which reads and changes them between its own steps. Polled here,
//! a response is handled whole between two JavaScript turns, never inside one,
//! and responses are handled in the order their sources answered: the same
//! guarantees the loop had when it ran in ReScript. The I/O a task awaits
//! still runs on the tokio runtime, whose context each poll enters.
//!
//! A call from JavaScript that wakes the loop (a source's answer, a fetch
//! tick) holds no lock when it is done, so it drains the queue right there
//! ([`run_woken`]): what it set off runs before control returns to
//! JavaScript, as it did in ReScript, where the loop ran until its first
//! await.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::task::{Context, Wake, Waker};

use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Env, Status};

use crate::clock::{Busy, Clock, Task};

/// Asks JavaScript for a turn that polls the queue. Weak, so a loop with
/// nothing queued doesn't keep the process alive.
type Turn = ThreadsafeFunction<(), (), (), Status, false, true>;

thread_local! {
    /// Every loop made on this thread, for a call from JavaScript to drain.
    static LOOPS: RefCell<Vec<Weak<JsThread>>> = const { RefCell::new(Vec::new()) };
}

/// Runs what a call from JavaScript woke. Called on the JavaScript thread, at
/// the end of that call, holding no lock.
pub(crate) fn run_woken(env: &Env) {
    let loops: Vec<Arc<JsThread>> = LOOPS.with(|loops| {
        let mut loops = loops.borrow_mut();
        loops.retain(|executor| executor.strong_count() > 0);
        loops.iter().filter_map(Weak::upgrade).collect()
    });
    for executor in loops {
        executor.drain(env);
    }
}

pub(crate) struct JsThread {
    queue: Mutex<VecDeque<Arc<JsTask>>>,
    /// Draining now: a drain asked for meanwhile is this one's to finish.
    draining: AtomicBool,
    /// A turn is asked for and hasn't started draining the queue.
    turn_asked: AtomicBool,
    turn: Turn,
    clock: Arc<dyn Clock>,
    /// Hands JavaScript what the polls set off, right after each one.
    deliver: Deliver,
}

/// Called on the JavaScript thread between polls, holding no lock.
pub(crate) type Deliver = Box<dyn Fn(&Env) + Send + Sync>;

struct JsTask {
    future: Mutex<Option<Task>>,
    queued: AtomicBool,
    /// Held from the wake until the poll it asked for has run, so a test
    /// settling on virtual time waits for it.
    busy: Mutex<Option<Busy>>,
    executor: Weak<JsThread>,
}

impl JsThread {
    pub(crate) fn new(
        env: &Env,
        clock: Arc<dyn Clock>,
        deliver: Deliver,
    ) -> napi::Result<Arc<JsThread>> {
        let me: Arc<OnceLock<Weak<JsThread>>> = Arc::new(OnceLock::new());
        let turn_me = me.clone();
        let turn = env
            .create_function_from_closure::<(), (), _>("fetchLoopTurn", move |context| {
                if let Some(executor) = turn_me.get().and_then(Weak::upgrade) {
                    executor.drain(context.env);
                }
                Ok(())
            })?
            .build_threadsafe_function::<()>()
            .callee_handled::<false>()
            .weak::<true>()
            .build()?;
        let executor = Arc::new(JsThread {
            queue: Mutex::new(VecDeque::new()),
            draining: AtomicBool::new(false),
            turn_asked: AtomicBool::new(false),
            turn,
            clock,
            deliver,
        });
        let _ = me.set(Arc::downgrade(&executor));
        LOOPS.with(|loops| loops.borrow_mut().push(Arc::downgrade(&executor)));
        Ok(executor)
    }

    pub(crate) fn spawn(self: &Arc<Self>, future: Task) {
        let task = Arc::new(JsTask {
            future: Mutex::new(Some(future)),
            queued: AtomicBool::new(false),
            busy: Mutex::new(None),
            executor: Arc::downgrade(self),
        });
        task.wake_by_ref();
    }

    fn push(&self, task: Arc<JsTask>) {
        self.queue.lock().unwrap().push_back(task);
        if !self.turn_asked.swap(true, Ordering::SeqCst) {
            self.turn.call((), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }

    /// Polls every queued task, and those they wake, until none is left,
    /// delivering what each set off before the next. JavaScript the delivery
    /// runs may wake more; this drain polls them too.
    fn drain(&self, env: &Env) {
        if self.draining.swap(true, Ordering::SeqCst) {
            return;
        }
        self.turn_asked.store(false, Ordering::SeqCst);
        (self.deliver)(env);
        loop {
            let next = self.queue.lock().unwrap().pop_front();
            let Some(task) = next else {
                break;
            };
            task.poll();
            (self.deliver)(env);
        }
        self.draining.store(false, Ordering::SeqCst);
    }
}

impl JsTask {
    fn poll(self: &Arc<Self>) {
        self.queued.store(false, Ordering::SeqCst);
        let busy = self.busy.lock().unwrap().take();
        let mut slot = self.future.lock().unwrap();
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
        drop(slot);
        drop(busy);
    }
}

impl Wake for JsTask {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let Some(executor) = self.executor.upgrade() else {
            return;
        };
        if !self.queued.swap(true, Ordering::SeqCst) {
            *self.busy.lock().unwrap() = Some(executor.clock.busy());
            executor.push(self.clone());
        }
    }
}
