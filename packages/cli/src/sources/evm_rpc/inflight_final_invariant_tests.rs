//! `Inflight`'s coalescing against a reference model, driven by hand so every
//! interleaving of joins, cancellations, completions and clears is reachable.
//! Indexed from `crate::final_c_invariant_tests`.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use futures_util::FutureExt;
use futures_util::future::BoxFuture;
use parking_lot::Mutex;
use proptest::prelude::*;
use tokio::sync::oneshot;

use super::Inflight;

#[derive(Debug, Clone)]
enum Op {
    /// A request for `key`, naming `wider` as a key whose answer also answers
    /// it, polled once so it claims its entry.
    Get {
        key: u8,
        wider: Option<u8>,
    },
    /// The caller at this position among the live ones gives up.
    Cancel(prop::sample::Index),
    /// The fetch at this position among those not yet answered answers.
    Answer(prop::sample::Index),
    Clear,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => (0u8..3, prop::option::of(0u8..3)).prop_map(|(key, wider)| Op::Get { key, wider }),
        1 => any::<prop::sample::Index>().prop_map(Op::Cancel),
        2 => any::<prop::sample::Index>().prop_map(Op::Answer),
        1 => Just(Op::Clear),
    ]
}

/// One `get` in flight: the fetch the model says it joined.
struct Caller<'a> {
    future: Pin<Box<dyn Future<Output = usize> + 'a>>,
    fetch: usize,
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// I1: a request joins the fetch in flight for its key, or for its wider
    /// key when that one is in flight, and starts its own otherwise; a fetch
    /// stays joinable exactly while some caller is still waiting on it
    /// (answered and not yet collected counts as waiting) and until a
    /// `clear`; every caller gets the answer of the fetch it joined
    /// (`inflight.rs` get, Retire, clear).
    #[test]
    fn i1_requests_join_exactly_the_fetches_someone_still_waits_on(
        ops in prop::collection::vec(op(), 0..40),
    ) {
        let inflight: Inflight<u8, usize> = Inflight::default();
        let answers: Arc<Mutex<Vec<Option<oneshot::Sender<usize>>>>> = Arc::default();
        // The model: per key, the fetch joinable for it and its waiters.
        let mut joinable: BTreeMap<u8, (usize, usize)> = BTreeMap::new();
        let mut answered: Vec<bool> = Vec::new();
        let mut callers: Vec<Caller<'_>> = Vec::new();
        let mut context = Context::from_waker(futures_util::task::noop_waker_ref());
        let mut problems = Vec::new();
        let leave = |joinable: &mut BTreeMap<u8, (usize, usize)>, fetch: usize| {
            let key = joinable.iter().find(|(_, (joined, _))| *joined == fetch).map(|(key, _)| *key);
            if let Some(key) = key {
                let entry = joinable.get_mut(&key).unwrap();
                entry.1 -= 1;
                if entry.1 == 0 {
                    joinable.remove(&key);
                }
            }
        };
        for op in ops {
            match op {
                Op::Get { key, wider } => {
                    let joined_key = match wider {
                        Some(wider) if joinable.contains_key(&wider) => wider,
                        _ => key,
                    };
                    let fetch = match joinable.get_mut(&joined_key) {
                        Some((fetch, waiters)) => {
                            *waiters += 1;
                            *fetch
                        }
                        None => {
                            let fetch = answered.len();
                            answered.push(false);
                            joinable.insert(joined_key, (fetch, 1));
                            fetch
                        }
                    };
                    let senders = answers.clone();
                    let mut future = inflight
                        .get(key, wider, move || {
                            let (sender, receiver) = oneshot::channel();
                            let mut senders = senders.lock();
                            let made = senders.len();
                            senders.push(Some(sender));
                            async move { receiver.await.unwrap_or(usize::MAX - made) }.boxed()
                                as BoxFuture<'static, usize>
                        })
                        .boxed_local();
                    match future.as_mut().poll(&mut context) {
                        Poll::Pending => callers.push(Caller { future, fetch }),
                        Poll::Ready(value) => {
                            if value != fetch {
                                problems.push(format!("a join got {value}, expected {fetch}"));
                            }
                            leave(&mut joinable, fetch);
                        }
                    }
                }
                Op::Cancel(index) => {
                    if !callers.is_empty() {
                        let caller = callers.remove(index.index(callers.len()));
                        drop(caller.future);
                        leave(&mut joinable, caller.fetch);
                    }
                }
                Op::Answer(index) => {
                    let open: Vec<usize> = (0..answered.len()).filter(|&fetch| !answered[fetch]).collect();
                    if !open.is_empty() {
                        let fetch = open[index.index(open.len())];
                        answered[fetch] = true;
                        let sender = answers.lock().get_mut(fetch).and_then(Option::take);
                        if let Some(sender) = sender {
                            let _ = sender.send(fetch);
                        }
                    }
                }
                Op::Clear => {
                    inflight.clear();
                    joinable.clear();
                }
            }
            // Collect every caller whose fetch has answered.
            let mut still = Vec::new();
            for mut caller in std::mem::take(&mut callers) {
                match caller.future.as_mut().poll(&mut context) {
                    Poll::Pending => still.push(caller),
                    Poll::Ready(value) => {
                        if value != caller.fetch {
                            problems.push(format!("a caller got {value}, expected {}", caller.fetch));
                        }
                        leave(&mut joinable, caller.fetch);
                    }
                }
            }
            callers = still;
            let made = answers.lock().len();
            if made != answered.len() {
                problems.push(format!("{made} fetches made, the model made {}", answered.len()));
                break;
            }
        }
        prop_assert_eq!(problems, Vec::<String>::new());
    }
}
