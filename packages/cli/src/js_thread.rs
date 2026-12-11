//! The JavaScript thread, as Rust code that works with JavaScript reaches it:
//! the fetch loop's tasks run here, then what the loop does next on its own
//! (a fetch event handled by processing), then everything Rust hands to
//! JavaScript (a call to a JavaScript source), all in one order.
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
//! ([`run_woken`]). Work woken on another thread (a height poll, a production
//! source's response) waits for a turn of its own, as a promise settled there
//! did: it never lands inside a JavaScript step.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::task::{Context, Wake, Waker};
use std::thread::{self, ThreadId};

use napi::bindgen_prelude::{Function, FunctionRef, JsObjectValue, JsValuesTupleIntoVec, Unknown};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Env, Status};
use tokio::sync::oneshot;

use crate::clock::{Busy, Clock, Task};

/// Asks JavaScript for a turn that runs what is queued. Weak, so nothing
/// queued keeps the process alive.
type Turn = ThreadsafeFunction<(), (), (), Status, false, true>;

/// Something Rust hands to JavaScript, run on its thread. An error is the
/// JavaScript it called throwing, thrown again by the call it runs in.
pub(crate) type Delivery = Box<dyn FnOnce(Env) -> napi::Result<()> + Send>;

thread_local! {
    static THIS_THREAD: RefCell<Option<Arc<JsThread>>> = const { RefCell::new(None) };
}

/// Runs what a call from JavaScript woke. Called at the end of that call,
/// holding no lock. An error is a delivery throwing, for that call to throw.
pub(crate) fn run_woken(env: Env) -> napi::Result<()> {
    let this_thread = THIS_THREAD.with(|this_thread| this_thread.borrow().clone());
    match this_thread {
        Some(js_thread) => js_thread.run(env, false),
        None => Ok(()),
    }
}

/// What the loop does next on its own, with no JavaScript in it: a fetch
/// event handled by processing.
pub(crate) type FollowUp = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Queues {
    tasks: VecDeque<Arc<JsTask>>,
    follow_ups: VecDeque<(FollowUp, Busy)>,
    deliveries: VecDeque<(Delivery, Busy)>,
}

pub(crate) struct JsThread {
    thread: ThreadId,
    /// Queued on the JavaScript thread itself.
    here: Mutex<Queues>,
    /// Queued on another thread, for the next turn.
    elsewhere: Mutex<Queues>,
    /// Running the queues now: a run asked for meanwhile is this one's to
    /// finish.
    running: AtomicBool,
    /// A turn is asked for and hasn't started running the queues.
    turn_asked: AtomicBool,
    turn: Turn,
    after_event_loop_turn: Mutex<AfterEventLoopTurn>,
}

/// Tasks parked until the event loop's next `setImmediate`, and whether one
/// is asked: a second, asked before the first fires, would run in the same
/// check phase and release a task parked meanwhile with no turn between.
#[derive(Default)]
struct AfterEventLoopTurn {
    parked: Vec<(oneshot::Sender<()>, Busy)>,
    asked: bool,
}

struct JsTask {
    future: Mutex<Option<Task>>,
    /// Queued for a poll, holding the clock busy from the wake until that
    /// poll has run, so a test settling on virtual time waits for it. One
    /// lock, so a wake during a poll keeps a guard of its own for the next.
    queued: Mutex<Option<Busy>>,
    /// Being polled: a wake now is the task yielding, and waits for the next
    /// turn, so no task keeps JavaScript from running.
    polling: AtomicBool,
    clock: Arc<dyn Clock>,
    js_thread: Weak<JsThread>,
}

impl JsThread {
    /// The JavaScript thread `env` belongs to. Called on it.
    pub(crate) fn of(env: Env) -> napi::Result<Arc<JsThread>> {
        if let Some(js_thread) = THIS_THREAD.with(|this_thread| this_thread.borrow().clone()) {
            return Ok(js_thread);
        }
        let me: Arc<OnceLock<Weak<JsThread>>> = Arc::new(OnceLock::new());
        let turn_me = me.clone();
        let turn =
            env.create_function_from_closure::<(), (), _>("jsThreadTurn", move |context| {
                match turn_me.get().and_then(Weak::upgrade) {
                    Some(js_thread) => js_thread.run(*context.env, true),
                    None => Ok(()),
                }
            })?
            .build_threadsafe_function::<()>()
            .callee_handled::<false>()
            .weak::<true>()
            .build()?;
        let js_thread = Arc::new(JsThread {
            thread: thread::current().id(),
            here: Mutex::default(),
            elsewhere: Mutex::default(),
            running: AtomicBool::new(false),
            turn_asked: AtomicBool::new(false),
            turn,
            after_event_loop_turn: Mutex::default(),
        });
        let _ = me.set(Arc::downgrade(&js_thread));
        THIS_THREAD.with(|this_thread| *this_thread.borrow_mut() = Some(js_thread.clone()));
        Ok(js_thread)
    }

    /// Runs `future` here, counted busy on `clock` whenever it is runnable.
    pub(crate) fn spawn(self: &Arc<Self>, clock: Arc<dyn Clock>, future: Task) {
        let task = Arc::new(JsTask {
            future: Mutex::new(Some(future)),
            queued: Mutex::new(None),
            polling: AtomicBool::new(false),
            clock,
            js_thread: Arc::downgrade(self),
        });
        task.wake_by_ref();
    }

    /// Hands `delivery` to JavaScript, after what is already queued. `busy`
    /// is held until it ran.
    pub(crate) fn deliver(&self, busy: Busy, delivery: Delivery) {
        self.queues().deliveries.push_back((delivery, busy));
        self.ask_turn();
    }

    /// Runs `follow_up` once the step now running is done, before anything
    /// that step handed to JavaScript and before the next task. `busy` is
    /// held until it ran.
    pub(crate) fn after_poll(&self, busy: Busy, follow_up: FollowUp) {
        self.queues().follow_ups.push_back((follow_up, busy));
        self.ask_turn();
    }

    /// Hands `delivery` to JavaScript on its next turn, wherever it was made,
    /// as a promise settled there would be. `busy` is held until it ran.
    pub(crate) fn deliver_next_turn(&self, busy: Busy, delivery: Delivery) {
        self.elsewhere
            .lock()
            .unwrap()
            .deliveries
            .push_back((delivery, busy));
        self.ask_turn();
    }

    fn push(&self, task: Arc<JsTask>, next_turn: bool) {
        if next_turn {
            self.elsewhere.lock().unwrap().tasks.push_back(task);
        } else {
            self.queues().tasks.push_back(task);
        }
        self.ask_turn();
    }

    fn queues(&self) -> std::sync::MutexGuard<'_, Queues> {
        if thread::current().id() == self.thread {
            self.here.lock().unwrap()
        } else {
            self.elsewhere.lock().unwrap()
        }
    }

    fn ask_turn(&self) {
        if !self.turn_asked.swap(true, Ordering::SeqCst) {
            self.turn.call((), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }

    /// Runs what is queued, and what that queues, until nothing is left: a
    /// step's follow-ups first, then every delivery, before the next poll, so
    /// the loop finishes its own reaction to a step without waiting on
    /// JavaScript, and what a step handed to JavaScript arrives before the
    /// next step runs. A turn also takes up what other threads queued since
    /// the last one. A delivery that throws ends the run with its error, for
    /// the caller to throw, and what is left waits for the next turn: napi
    /// took the exception off the call, and JavaScript refuses every call
    /// while it is thrown again.
    fn run(&self, env: Env, is_turn: bool) -> napi::Result<()> {
        if self.running.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        // Reset however the run ends, a panic included, or no run would start
        // again.
        struct Running<'a>(&'a AtomicBool);
        impl Drop for Running<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _running = Running(&self.running);
        if is_turn {
            self.turn_asked.store(false, Ordering::SeqCst);
            let elsewhere = std::mem::take(&mut *self.elsewhere.lock().unwrap());
            let mut here = self.here.lock().unwrap();
            here.tasks.extend(elsewhere.tasks);
            here.follow_ups.extend(elsewhere.follow_ups);
            here.deliveries.extend(elsewhere.deliveries);
        }
        loop {
            let follow_up = self.here.lock().unwrap().follow_ups.pop_front();
            if let Some((follow_up, busy)) = follow_up {
                follow_up();
                drop(busy);
                continue;
            }
            let delivery = self.here.lock().unwrap().deliveries.pop_front();
            if let Some((delivery, busy)) = delivery {
                let delivered = delivery(env);
                drop(busy);
                if delivered.is_err() {
                    self.ask_turn();
                    return delivered;
                }
                continue;
            }
            let task = self.here.lock().unwrap().tasks.pop_front();
            match task {
                Some(task) => task.poll(),
                None => return self.ask_event_loop_turn(env),
            }
        }
    }

    /// Resolves on the event loop's next turn. A turn asked through the
    /// threadsafe function is no such turn when asked from inside one: Node
    /// runs every call queued meanwhile in the same callback, with no I/O
    /// callback between them.
    ///
    /// `busy` keeps the wait pending for a test's virtual clock.
    pub(crate) async fn event_loop_turn(&self, busy: Busy) {
        let (turned, on_turn) = oneshot::channel();
        self.after_event_loop_turn
            .lock()
            .unwrap()
            .parked
            .push((turned, busy));
        // Dropped unsent only with the thread, which ends the wait too.
        let _ = on_turn.await;
    }

    /// One `setImmediate` for every task parked since the last one.
    fn ask_event_loop_turn(&self, env: Env) -> napi::Result<()> {
        {
            let mut after_turn = self.after_event_loop_turn.lock().unwrap();
            if after_turn.parked.is_empty() || after_turn.asked {
                return Ok(());
            }
            after_turn.asked = true;
        }
        let on_turn = env.create_function_from_closure::<(), (), _>(
            "jsThreadEventLoopTurn",
            move |context| {
                let Some(js_thread) = THIS_THREAD.with(|this_thread| this_thread.borrow().clone())
                else {
                    return Ok(());
                };
                let parked = {
                    let mut after_turn = js_thread.after_event_loop_turn.lock().unwrap();
                    after_turn.asked = false;
                    std::mem::take(&mut after_turn.parked)
                };
                for (turned, busy) in parked {
                    let _ = turned.send(());
                    drop(busy);
                }
                js_thread.run(*context.env, false)
            },
        );
        let asked = on_turn.and_then(|on_turn| {
            let set_immediate: Function<Function<(), ()>, Unknown> =
                env.get_global()?.get_named_property("setImmediate")?;
            set_immediate.call(on_turn)
        });
        // Not asked after all: the next run asks again, rather than every
        // later wait parking behind a turn that never comes.
        if asked.is_err() {
            self.after_event_loop_turn.lock().unwrap().asked = false;
        }
        asked.map(drop)
    }
}

/// A JavaScript function deliveries call. Its reference keeps the function,
/// and what it closes over, alive, so it is released once the work it served
/// stopped: by a delivery of its own, which deletes it on the JavaScript
/// thread after what was handed to JavaScript before. A call after that does
/// nothing.
pub(crate) struct JsCallback<Args: JsValuesTupleIntoVec>(Arc<Mutex<Option<FunctionRef<Args, ()>>>>);

impl<Args: JsValuesTupleIntoVec> Clone for JsCallback<Args> {
    fn clone(&self) -> Self {
        JsCallback(self.0.clone())
    }
}

impl<Args: JsValuesTupleIntoVec + Send + 'static> JsCallback<Args> {
    pub(crate) fn new(function: FunctionRef<Args, ()>) -> Self {
        JsCallback(Arc::new(Mutex::new(Some(function))))
    }

    /// An error is the function throwing.
    pub(crate) fn call(&self, env: Env, args: Args) -> napi::Result<()> {
        match self.0.lock().unwrap().as_ref() {
            Some(function) => function.borrow_back(&env)?.call(args),
            None => Ok(()),
        }
    }

    /// After what `js_thread` already queued, on the same turn (`next_turn`
    /// false) or the next one.
    pub(crate) fn release(&self, js_thread: &JsThread, busy: Busy, next_turn: bool) {
        let callback = self.0.clone();
        let delivery: Delivery = Box::new(move |_| {
            callback.lock().unwrap().take();
            Ok(())
        });
        if next_turn {
            js_thread.deliver_next_turn(busy, delivery);
        } else {
            js_thread.deliver(busy, delivery);
        }
    }
}

impl JsTask {
    fn poll(self: &Arc<Self>) {
        self.polling.store(true, Ordering::SeqCst);
        let busy = self.queued.lock().unwrap().take();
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
        self.polling.store(false, Ordering::SeqCst);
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
        // Taken outside the lock: the clock may wake tasks under its own.
        let busy = self.clock.busy();
        let newly_queued = {
            let mut queued = self.queued.lock().unwrap();
            if queued.is_none() {
                *queued = Some(busy);
                true
            } else {
                false
            }
        };
        if newly_queued {
            js_thread.push(self.clone(), self.polling.load(Ordering::SeqCst));
        }
    }
}
