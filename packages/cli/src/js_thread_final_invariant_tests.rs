//! Final-wave invariants of a task on the JavaScript thread that need no
//! JavaScript: polling it runs its future to completion once and never
//! again, releases the busy guard its wake took, and a wake after its
//! thread is gone queues nothing and holds nothing. The queues' order needs
//! a JavaScript `Env`, which a Rust test cannot make; it is argued in the
//! report.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Weak};
use std::task::{Poll, Wake};

use parking_lot::Mutex;

use super::JsTask;
use crate::clock::{Clock, VirtualClock};

/// A future that is pending for its first `pending` polls, counting every
/// poll.
fn counted(polls: Arc<AtomicUsize>, pending: usize) -> crate::clock::Task {
    Box::pin(std::future::poll_fn(move |context| {
        let poll = polls.fetch_add(1, Ordering::SeqCst);
        if poll < pending {
            context.waker().wake_by_ref();
            Poll::Pending
        } else {
            Poll::Ready(())
        }
    }))
}

/// J1, over futures pending for zero to three polls and up to two extra
/// polls past completion.
#[test]
fn a_task_completes_once_and_releases_what_its_wake_held() {
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for pending in 0..4 {
        for extra in 0..3 {
            let clock = Arc::new(VirtualClock::new(1));
            let polls = Arc::new(AtomicUsize::new(0));
            let task = Arc::new(JsTask {
                future: Mutex::new(Some(counted(polls.clone(), pending))),
                queued: Mutex::new(None),
                polling: std::sync::atomic::AtomicBool::new(false),
                clock: clock.clone() as Arc<dyn Clock>,
                js_thread: Weak::new(),
            });
            let mut busy_after_each_poll = Vec::new();
            for _ in 0..=pending + extra {
                *task.queued.lock() = Some(clock.busy());
                task.poll();
                busy_after_each_poll.push(clock.busy_count());
            }
            task.clone().wake();
            observed.push((
                polls.load(Ordering::SeqCst),
                task.future.lock().is_none(),
                task.queued.lock().is_none(),
                busy_after_each_poll.iter().all(|busy| *busy == 0),
                clock.busy_count(),
            ));
            expected.push((pending + 1, true, true, true, 0));
        }
    }
    assert_eq!(observed, expected);
}
