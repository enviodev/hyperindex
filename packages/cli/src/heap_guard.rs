//! Keeps a JavaScript thread that takes all memory from ending the process.
//!
//! V8 aborts the whole process once a heap is full, whichever thread it is of.
//! Before that it asks for a higher limit, through a callback Node doesn't
//! offer: it is found by name among what the node binary exports. The answer
//! here is more while the process has memory left. After that a worker ends,
//! wherever its JavaScript is, as `worker.terminate()` ends one, with enough on
//! top to unwind. The main thread can't be ended that way, so it runs no
//! handlers.
//!
//! What a thread keeps outside its heap, such as a `Buffer`, has no such limit,
//! and a container ends the process that goes past its own. So a thread of its
//! own watches what the process uses (`watch`), and ends the fullest worker
//! before that.
//!
//! Without the V8 functions, as on Windows, a full heap ends the process.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use napi::Env;
use parking_lot::Mutex;

use crate::process_resources::{HEAP_GROWTH_BYTES, has_memory_for_heap_growth, used_memory_part};

/// What an ending thread may still take until its JavaScript has unwound. One
/// allocation can be this large.
const UNWIND_BYTES: usize = 512 * 1024 * 1024;

/// A V8 isolate, which is all V8 calls a thread's JavaScript.
type Isolate = *mut c_void;
/// A handle to a V8 context, which is a pointer.
type LocalContext = *mut c_void;
/// What Node keeps of a thread.
type Environment = *mut c_void;
/// Takes the callback's data, the limit now and the one it started with, and
/// returns the limit from now on.
type NearHeapLimitCallback = unsafe extern "C" fn(*mut c_void, usize, usize) -> usize;
type InterruptCallback = unsafe extern "C" fn(Isolate, *mut c_void);

/// `v8::HeapStatistics`: numbers in the order the class declares them, which has
/// only ever grown at its end, with room for more than there are.
#[repr(C)]
struct HeapStatistics([usize; 64]);

impl HeapStatistics {
    const TOTAL_HEAP_SIZE: usize = 0;
    const MALLOCED_MEMORY: usize = 6;
    const EXTERNAL_MEMORY: usize = 7;

    fn used_bytes(&self) -> usize {
        self.0[Self::TOTAL_HEAP_SIZE]
            + self.0[Self::MALLOCED_MEMORY]
            + self.0[Self::EXTERNAL_MEMORY]
    }
}

struct V8 {
    current_isolate: unsafe extern "C" fn() -> Isolate,
    add_near_heap_limit_callback: unsafe extern "C" fn(Isolate, NearHeapLimitCallback, *mut c_void),
    current_context: unsafe extern "C" fn(Isolate) -> LocalContext,
    current_environment: unsafe extern "C" fn(LocalContext) -> Environment,
    /// Takes flags, 0 for none.
    stop: unsafe extern "C" fn(Environment, u32) -> i32,
    /// Has the isolate's thread call back as soon as its JavaScript gets to a
    /// loop or a call. Called from any thread.
    request_interrupt: unsafe extern "C" fn(Isolate, InterruptCallback, *mut c_void),
    make_heap_statistics: unsafe extern "C" fn(*mut HeapStatistics),
    get_heap_statistics: unsafe extern "C" fn(Isolate, *mut HeapStatistics),
}

#[cfg(unix)]
fn find_v8() -> Option<V8> {
    let find = |name: &std::ffi::CStr| {
        // SAFETY: only looks the name up among what is loaded.
        let symbol = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
        (!symbol.is_null()).then_some(symbol)
    };
    let current_isolate = find(c"_ZN2v87Isolate10GetCurrentEv")?;
    let add_callback = find(c"_ZN2v87Isolate24AddNearHeapLimitCallbackEPFmPvmmES1_")?;
    let current_context = find(c"_ZN2v87Isolate17GetCurrentContextEv")?;
    let current_environment = find(c"_ZN4node21GetCurrentEnvironmentEN2v85LocalINS0_7ContextEEE")?;
    let stop = find(c"_ZN4node4StopEPNS_11EnvironmentENS_9StopFlags5FlagsE")?;
    let request_interrupt = find(c"_ZN2v87Isolate16RequestInterruptEPFvPS0_PvES2_")?;
    let make_heap_statistics = find(c"_ZN2v814HeapStatisticsC1Ev")?;
    let get_heap_statistics = find(c"_ZN2v87Isolate17GetHeapStatisticsEPNS_14HeapStatisticsE")?;
    // SAFETY: each name spells the C++ signature out, and a member function
    // takes its object as a first argument on every Unix Node runs on.
    unsafe {
        Some(V8 {
            current_isolate: std::mem::transmute::<*mut c_void, unsafe extern "C" fn() -> Isolate>(
                current_isolate,
            ),
            add_near_heap_limit_callback: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(Isolate, NearHeapLimitCallback, *mut c_void),
            >(add_callback),
            current_context: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(Isolate) -> LocalContext,
            >(current_context),
            current_environment: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(LocalContext) -> Environment,
            >(current_environment),
            stop: std::mem::transmute::<*mut c_void, unsafe extern "C" fn(Environment, u32) -> i32>(
                stop,
            ),
            request_interrupt: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(Isolate, InterruptCallback, *mut c_void),
            >(request_interrupt),
            make_heap_statistics: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(*mut HeapStatistics),
            >(make_heap_statistics),
            get_heap_statistics: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(Isolate, *mut HeapStatistics),
            >(get_heap_statistics),
        })
    }
}

#[cfg(not(unix))]
fn find_v8() -> Option<V8> {
    None
}

struct HeapGuard {
    v8: V8,
    isolate: Isolate,
    environment: Environment,
    /// What the process may use.
    memory_bytes: f64,
    /// What the heap doesn't grow past, as the user asks.
    max_heap_bytes: usize,
    /// Called on the thread before it ends, where its JavaScript is: it may not
    /// call into JavaScript or take a lock held while JavaScript runs.
    before_end: Box<dyn Fn()>,
    /// Told to end. It takes until its JavaScript has unwound.
    is_ending: AtomicBool,
    /// What the thread held in and outside its heap when it was last asked.
    used_bytes: AtomicUsize,
    /// Asked for `used_bytes`, and not there yet: a thread that runs no
    /// JavaScript doesn't answer.
    is_asked: AtomicBool,
    /// Has `end_if_still_full` ahead of it.
    is_told_to_end: AtomicBool,
}

// SAFETY: the thread that watches reads what never changes and the atomics, and
// calls only the V8 function made to be called from other threads. `before_end`
// is called on the guarded thread alone.
unsafe impl Sync for HeapGuard {}

/// Guards the heap of the JavaScript thread this is called on, for as long as
/// it lives. None when V8 has no such function.
fn guard_heap(
    memory_bytes: f64,
    max_heap_bytes: Option<f64>,
    before_end: Box<dyn Fn()>,
) -> Option<&'static HeapGuard> {
    let v8 = find_v8()?;
    // SAFETY: called from JavaScript, so on its thread and with a context
    // entered, both of which outlive everything that runs on the thread.
    let (isolate, environment) = unsafe {
        let isolate = (v8.current_isolate)();
        (
            isolate,
            (v8.current_environment)((v8.current_context)(isolate)),
        )
    };
    if environment.is_null() {
        return None;
    }
    let add_callback = v8.add_near_heap_limit_callback;
    // Never freed: V8 may call it until the thread is gone.
    let guard: &'static HeapGuard = Box::leak(Box::new(HeapGuard {
        v8,
        isolate,
        environment,
        memory_bytes,
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a positive number of bytes"
        )]
        max_heap_bytes: max_heap_bytes.map_or(usize::MAX, |bytes| bytes as usize),
        before_end,
        is_ending: AtomicBool::new(false),
        used_bytes: AtomicUsize::new(0),
        is_asked: AtomicBool::new(false),
        is_told_to_end: AtomicBool::new(false),
    }));
    // SAFETY: the callback reads the guard, which is never freed, and V8 calls
    // it on this thread alone.
    unsafe {
        add_callback(
            isolate,
            near_heap_limit,
            std::ptr::from_ref(guard).cast_mut().cast(),
        );
    }
    Some(guard)
}

unsafe extern "C" fn near_heap_limit(
    guard: *mut c_void,
    limit_bytes: usize,
    _limit_at_start: usize,
) -> usize {
    // SAFETY: what `guard_heap` passed, read on the thread it was made on.
    let guard = unsafe { &*guard.cast::<HeapGuard>() };
    let is_ending = guard.is_ending.load(Ordering::Relaxed);
    let grown_bytes = (limit_bytes + HEAP_GROWTH_BYTES).min(guard.max_heap_bytes);
    if !is_ending && grown_bytes > limit_bytes && has_memory_for_heap_growth(guard.memory_bytes) {
        return grown_bytes;
    }
    guard.end();
    limit_bytes + UNWIND_BYTES
}

impl HeapGuard {
    /// On the guarded thread.
    fn end(&self) {
        if !self.is_ending.swap(true, Ordering::Relaxed) {
            (self.before_end)();
            // SAFETY: Node calls it from its own heap limit callback, to end a
            // worker that ran out of memory.
            unsafe { (self.v8.stop)(self.environment, 0) };
        }
    }

    /// Has the guarded thread call `callback` with this.
    fn interrupt(&'static self, callback: InterruptCallback) {
        // SAFETY: made to be called from any thread. The isolate is there, as
        // its thread takes the guard off `WATCHED` before it goes, and the
        // caller holds the lock.
        unsafe {
            (self.v8.request_interrupt)(
                self.isolate,
                callback,
                std::ptr::from_ref(self).cast_mut().cast(),
            );
        }
    }
}

unsafe extern "C" fn read_used_bytes(isolate: Isolate, guard: *mut c_void) {
    // SAFETY: what `interrupt` passed.
    let guard = unsafe { &*guard.cast::<HeapGuard>() };
    let mut statistics = HeapStatistics([0; 64]);
    // SAFETY: on the isolate's own thread, into more room than the class takes.
    unsafe {
        (guard.v8.make_heap_statistics)(&raw mut statistics);
        (guard.v8.get_heap_statistics)(isolate, &raw mut statistics);
    }
    guard
        .used_bytes
        .store(statistics.used_bytes(), Ordering::Relaxed);
    guard.is_asked.store(false, Ordering::Relaxed);
}

unsafe extern "C" fn end_if_still_full(_isolate: Isolate, guard: *mut c_void) {
    // SAFETY: what `interrupt` passed.
    let guard = unsafe { &*guard.cast::<HeapGuard>() };
    guard.is_told_to_end.store(false, Ordering::Relaxed);
    // It may have run no JavaScript for a while.
    if used_memory_part(guard.memory_bytes).is_some_and(|used| used >= END_FROM_MEMORY) {
        guard.end();
    }
}

/// The workers `watch` looks after.
static WATCHED: Mutex<Watched> = Mutex::new(Watched {
    workers: Vec::new(),
    has_thread: false,
});

struct Watched {
    workers: Vec<&'static HeapGuard>,
    has_thread: bool,
}

/// From this part of the memory on, the fullest worker ends at once. Threads
/// that fill up between batches are given up before that.
const END_FROM_MEMORY: f64 = 0.93;
/// Filling a `Buffer` takes a gigabyte in a third of a second.
const WATCH_INTERVAL: Duration = Duration::from_millis(25);
const WATCH_CLOSELY_FROM_MEMORY: f64 = 0.7;
const WATCH_CLOSELY_INTERVAL: Duration = Duration::from_millis(3);
/// A worker that holds less than this part of its share isn't what fills the
/// memory.
const WORTH_ENDING_PART: f64 = 1. / 3.;

/// Whether this version of Node lacks what guarding a worker takes. On Windows
/// every version does, which nobody runs an indexer in production on.
pub(crate) fn is_node_unsupported() -> bool {
    cfg!(unix) && find_v8().is_none()
}

/// Guards the worker this is called on, which ends after `before_end` once it
/// takes all of the `memory_bytes` the process may use, in or outside its heap,
/// or its heap all of `max_heap_bytes`.
pub(crate) fn guard_worker(
    env: Env,
    memory_bytes: f64,
    max_heap_bytes: Option<f64>,
    before_end: Box<dyn Fn()>,
) -> napi::Result<()> {
    let Some(guard) = guard_heap(memory_bytes, max_heap_bytes, before_end) else {
        return Ok(());
    };
    // Runs on the thread while its isolate is still there.
    env.add_env_cleanup_hook(guard, |guard| {
        WATCHED
            .lock()
            .workers
            .retain(|other| !std::ptr::eq(*other, guard));
    })?;
    let mut watched = WATCHED.lock();
    watched.workers.push(guard);
    // Elsewhere what the process uses can't be read.
    if cfg!(target_os = "linux") && !watched.has_thread {
        watched.has_thread = std::thread::Builder::new()
            .name("envio-memory".to_string())
            .spawn(watch)
            .is_ok();
    }
    Ok(())
}

/// Reads what the process uses, and ends the fullest worker when little is
/// left, one at a time, for as long as there are workers.
fn watch() {
    let mut interval = WATCH_INTERVAL;
    let mut has_asked = false;
    loop {
        #[expect(
            clippy::disallowed_methods,
            reason = "what the process uses is the machine's, whatever a test's clock says"
        )]
        std::thread::sleep(interval);
        let mut watched = WATCHED.lock();
        let Some(first) = watched.workers.first() else {
            watched.has_thread = false;
            return;
        };
        let memory_bytes = first.memory_bytes;
        // The process may have no file left to open for it.
        let Some(used) = used_memory_part(memory_bytes) else {
            continue;
        };
        interval = if used < WATCH_CLOSELY_FROM_MEMORY {
            WATCH_INTERVAL
        } else {
            WATCH_CLOSELY_INTERVAL
        };
        let is_any_ending = watched
            .workers
            .iter()
            .any(|worker| worker.is_ending.load(Ordering::Relaxed));
        if used < END_FROM_MEMORY || is_any_ending {
            has_asked = false;
            continue;
        }
        if has_asked {
            end_fullest(&watched.workers, memory_bytes);
        } else {
            for worker in &watched.workers {
                if !worker.is_asked.swap(true, Ordering::Relaxed) {
                    worker.interrupt(read_used_bytes);
                }
            }
        }
        has_asked = !has_asked;
    }
}

fn end_fullest(workers: &[&'static HeapGuard], memory_bytes: f64) {
    #[expect(clippy::cast_precision_loss, reason = "a share of the memory")]
    let is_worth_ending = |worker: &&&'static HeapGuard| {
        worker.used_bytes.load(Ordering::Relaxed) as f64
            >= memory_bytes * WORTH_ENDING_PART / workers.len() as f64
    };
    let fullest = workers
        .iter()
        .filter(is_worth_ending)
        // One that didn't answer runs no JavaScript, so it isn't what fills the
        // memory now, and wouldn't end now either.
        .max_by_key(|worker| {
            (
                !worker.is_asked.load(Ordering::Relaxed),
                worker.used_bytes.load(Ordering::Relaxed),
            )
        });
    if let Some(fullest) = fullest
        && !fullest.is_told_to_end.swap(true, Ordering::Relaxed)
    {
        fullest.interrupt(end_if_still_full);
    }
}
