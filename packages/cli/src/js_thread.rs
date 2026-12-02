//! The JavaScript thread, as Rust code that works with JavaScript reaches it:
//! the fetch loop's tasks run here, and everything Rust hands to JavaScript
//! (a call to a JavaScript source, a fetch event) is delivered here, all in
//! one order.
//!
//! The loop shares its chains' fetch state, buffer and address store with
//! ReScript, which reads and changes them between its own steps. Polled here,
//! one task at a time and in the order they woke, a response is handled whole
//! between two JavaScript steps, and what it hands to JavaScript arrives right
//! after it, before anything else runs: the guarantees the loop had when it
//! ran in ReScript. The I/O a task awaits still runs on the tokio runtime,
//! whose context each poll enters.
//!
//! A call from JavaScript that wakes Rust (a source's answer, a fetch tick)
//! holds no lock when it is done, so it runs what it woke right there
//! ([`run_woken`]). Work woken on another thread asks JavaScript for a turn.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::task::{Context, Wake, Waker};

use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Env, Status};

use crate::clock::{Busy, Clock, Task};

/// Asks JavaScript for a turn that runs what is queued. Weak, so nothing
/// queued keeps the process alive.
type Turn = ThreadsafeFunction<(), (), (), Status, false, true>;

/// Something Rust hands to JavaScript, run on its thread.
pub(crate) type Delivery = Box<dyn FnOnce(&Env) + Send>;

thread_local! {
    static THIS_THREAD: RefCell<Option<Arc<JsThread>>> = const { RefCell::new(None) };
}

/// Runs what a call from JavaScript woke. Called at the end of that call,
/// holding no lock.
pub(crate) fn run_woken(env: &Env) {
    let this_thread = THIS_THREAD.with(|this_thread| this_thread.borrow().clone());
    if let Some(js_thread) = this_thread {
        js_thread.run(env);
    }
}

pub(crate) struct JsThread {
    tasks: Mutex<VecDeque<Arc<JsTask>>>,
    deliveries: Mutex<VecDeque<(Delivery, Busy)>>,
    /// Running the queues now: a run asked for meanwhile is this one's to
    /// finish.
    running: AtomicBool,
    /// A turn is asked for and hasn't started running the queues.
    turn_asked: AtomicBool,
    turn: Turn,
}

struct JsTask {
    future: Mutex<Option<Task>>,
    queued: AtomicBool,
    clock: Arc<dyn Clock>,
    /// Held from the wake until the poll it asked for has run, so a test
    /// settling on virtual time waits for it.
    busy: Mutex<Option<Busy>>,
    js_thread: Weak<JsThread>,
}

impl JsThread {
    /// The JavaScript thread `env` belongs to. Called on it.
    pub(crate) fn of(env: &Env) -> napi::Result<Arc<JsThread>> {
        if let Some(js_thread) = THIS_THREAD.with(|this_thread| this_thread.borrow().clone()) {
            return Ok(js_thread);
        }
        let me: Arc<OnceLock<Weak<JsThread>>> = Arc::new(OnceLock::new());
        let turn_me = me.clone();
        let turn = env
            .create_function_from_closure::<(), (), _>("jsThreadTurn", move |context| {
                if let Some(js_thread) = turn_me.get().and_then(Weak::upgrade) {
                    js_thread.run(context.env);
                }
                Ok(())
            })?
            .build_threadsafe_function::<()>()
            .callee_handled::<false>()
            .weak::<true>()
            .build()?;
        let js_thread = Arc::new(JsThread {
            tasks: Mutex::new(VecDeque::new()),
            deliveries: Mutex::new(VecDeque::new()),
            running: AtomicBool::new(false),
            turn_asked: AtomicBool::new(false),
            turn,
        });
        let _ = me.set(Arc::downgrade(&js_thread));
        THIS_THREAD.with(|this_thread| *this_thread.borrow_mut() = Some(js_thread.clone()));
        Ok(js_thread)
    }

    /// Runs `future` here, counted busy on `clock` whenever it is runnable.
    pub(crate) fn spawn(self: &Arc<Self>, clock: Arc<dyn Clock>, future: Task) {
        let task = Arc::new(JsTask {
            future: Mutex::new(Some(future)),
            queued: AtomicBool::new(false),
            clock,
            busy: Mutex::new(None),
            js_thread: Arc::downgrade(self),
        });
        task.wake_by_ref();
    }

    /// Hands `delivery` to JavaScript, after what is already queued. `busy`
    /// is held until it ran.
    pub(crate) fn deliver(&self, busy: Busy, delivery: Delivery) {
        self.deliveries.lock().unwrap().push_back((delivery, busy));
        self.ask_turn();
    }

    fn push(&self, task: Arc<JsTask>) {
        self.tasks.lock().unwrap().push_back(task);
        self.ask_turn();
    }

    fn ask_turn(&self) {
        if !self.turn_asked.swap(true, Ordering::SeqCst) {
            self.turn.call((), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }

    /// Runs what is queued, and what that queues, until nothing is left:
    /// every delivery before the next poll, so what a step handed to
    /// JavaScript arrives before the next step runs.
    fn run(&self, env: &Env) {
        if self.running.swap(true, Ordering::SeqCst) {
            return;
        }
        self.turn_asked.store(false, Ordering::SeqCst);
        loop {
            let delivery = self.deliveries.lock().unwrap().pop_front();
            if let Some((delivery, busy)) = delivery {
                delivery(env);
                drop(busy);
                continue;
            }
            let task = self.tasks.lock().unwrap().pop_front();
            match task {
                Some(task) => task.poll(),
                None => break,
            }
        }
        self.running.store(false, Ordering::SeqCst);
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
        let Some(js_thread) = self.js_thread.upgrade() else {
            return;
        };
        if !self.queued.swap(true, Ordering::SeqCst) {
            *self.busy.lock().unwrap() = Some(self.clock.busy());
            js_thread.push(self.clone());
        }
    }
}
