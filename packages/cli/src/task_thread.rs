//! A thread of its own for the engine's tasks: they run one at a time, in the
//! order they woke, so a step's effects land before the next step starts, and
//! no handler JavaScript runs can hold a step up. The I/O a task awaits runs on
//! the tokio runtime, whose context the thread is in.

use std::collections::VecDeque;
use std::sync::{Arc, Weak};
use std::task::{Context, Wake, Waker};

use parking_lot::{Condvar, Mutex};

use crate::clock::{Busy, Clock, Task};

/// Stops the thread once dropped, after what is queued.
pub(crate) struct TaskThread(Arc<Queue>);

#[derive(Default)]
struct Queue {
    woken: Mutex<Woken>,
    changed: Condvar,
    /// Held through a poll.
    abandoned: Mutex<bool>,
}

#[derive(Default)]
struct Woken {
    tasks: VecDeque<Arc<QueuedTask>>,
    closed: bool,
}

struct QueuedTask {
    future: Mutex<Option<Task>>,
    /// Queued for a poll, holding the clock busy from the wake until that
    /// poll has run, so a test settling on virtual time waits for it. A wake
    /// during a poll keeps a guard of its own for the next.
    queued: Mutex<Option<Busy>>,
    clock: Arc<dyn Clock>,
    queue: Weak<Queue>,
}

impl TaskThread {
    pub(crate) fn start(name: &str) -> std::io::Result<TaskThread> {
        let queue = Arc::new(Queue::default());
        let polled = queue.clone();
        let runtime = crate::addon_runtime::handle();
        std::thread::Builder::new()
            .name(name.to_string())
            .spawn(move || {
                let _entered = runtime.enter();
                while let Some(task) = polled.next() {
                    task.clock.wait_until_released();
                    let abandoned = polled.abandoned.lock();
                    if *abandoned {
                        return;
                    }
                    task.poll();
                }
            })?;
        Ok(TaskThread(queue))
    }

    /// Polls nothing from here on, and returns once a poll under way has ended:
    /// the process is exiting, and the tokio runtime goes away with it.
    pub(crate) fn abandon(&self) {
        *self.0.abandoned.lock() = true;
    }

    /// Runs `future`, counted busy on `clock` whenever it is runnable.
    pub(crate) fn spawn(&self, clock: Arc<dyn Clock>, future: Task) {
        Arc::new(QueuedTask {
            future: Mutex::new(Some(future)),
            queued: Mutex::new(None),
            clock,
            queue: Arc::downgrade(&self.0),
        })
        .wake();
    }
}

impl Drop for TaskThread {
    fn drop(&mut self) {
        self.0.woken.lock().closed = true;
        self.0.changed.notify_one();
    }
}

impl Queue {
    /// The next task to poll: None once closed with nothing left.
    fn next(&self) -> Option<Arc<QueuedTask>> {
        let mut woken = self.woken.lock();
        loop {
            if let Some(task) = woken.tasks.pop_front() {
                return Some(task);
            }
            if woken.closed {
                return None;
            }
            self.changed.wait(&mut woken);
        }
    }
}

impl QueuedTask {
    fn poll(self: Arc<Self>) {
        let busy = self.queued.lock().take();
        let mut slot = self.future.lock();
        if let Some(future) = slot.as_mut() {
            let waker = Waker::from(self.clone());
            let mut context = Context::from_waker(&waker);
            if future.as_mut().poll(&mut context).is_ready() {
                *slot = None;
            }
        }
        drop(slot);
        drop(busy);
    }
}

impl Wake for QueuedTask {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let Some(queue) = self.queue.upgrade() else {
            return;
        };
        // Taken outside the lock: the clock may wake tasks under its own.
        let busy = self.clock.busy();
        let is_newly_queued = {
            let mut queued = self.queued.lock();
            let is_newly_queued = queued.is_none();
            queued.get_or_insert(busy);
            is_newly_queued
        };
        if is_newly_queued {
            queue.woken.lock().tasks.push_back(self.clone());
            queue.changed.notify_one();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::SystemClock;
    use std::sync::mpsc;
    use std::time::Duration;

    // A thread that loads the addon takes napi's lock on its runtime to write,
    // and a poll that asks for the runtime again would wait behind it.
    #[test]
    fn a_thread_loads_the_addon_while_a_task_is_polled() {
        let thread = TaskThread::start("test-tasks").unwrap();
        let (sender, was_loaded) = mpsc::channel();
        thread.spawn(
            Arc::new(SystemClock::new()),
            Box::pin(async move {
                let (loaded, loads) = mpsc::channel();
                std::thread::spawn(move || {
                    napi::bindgen_prelude::start_async_runtime();
                    loaded.send(()).unwrap();
                });
                sender
                    .send(loads.recv_timeout(Duration::from_secs(1)).is_ok())
                    .unwrap();
            }),
        );
        assert!(was_loaded.recv().unwrap());
    }

    #[test]
    fn polls_nothing_once_abandoned() {
        let thread = TaskThread::start("test-tasks").unwrap();
        let (polled, polls) = mpsc::channel();
        let run = |name: &'static str| {
            let polled = polled.clone();
            thread.spawn(
                Arc::new(SystemClock::new()),
                Box::pin(async move { polled.send(name).unwrap() }),
            );
            polls.recv_timeout(Duration::from_millis(200)).ok()
        };
        let before = run("before");
        thread.abandon();
        assert_eq!((before, run("after")), (Some("before"), None));
    }
}
