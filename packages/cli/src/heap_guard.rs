//! Keeps a JavaScript thread that fills its heap from ending the process.
//!
//! V8 aborts the whole process once a heap is full, whichever thread it is of.
//! Before that it asks for a higher limit, through a callback Node doesn't
//! offer: it is found by name among what the node binary exports. The answer
//! here is more while the process has memory left. After that a worker ends,
//! wherever its JavaScript is, as `worker.terminate()` ends one, with enough on
//! top to unwind. The main thread can't be ended, and Node doesn't survive its
//! JavaScript being cut off, so its handlers are asked to stop as soon as its
//! heap has to grow, while there is room for others to go on beside it.
//!
//! Without the callback, as on Windows, a full heap ends the process.

use std::cell::Cell;
use std::convert::Infallible;
use std::ffi::c_void;

use crate::process_resources::has_memory_for;

/// How much a heap grows at a time while the process has memory left.
const GROW_BYTES: usize = 256 * 1024 * 1024;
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

struct V8 {
    current_isolate: unsafe extern "C" fn() -> Isolate,
    add_near_heap_limit_callback: unsafe extern "C" fn(Isolate, NearHeapLimitCallback, *mut c_void),
    current_context: unsafe extern "C" fn(Isolate) -> LocalContext,
    current_environment: unsafe extern "C" fn(LocalContext) -> Environment,
    /// Takes flags, 0 for none.
    stop: unsafe extern "C" fn(Environment, u32) -> i32,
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
        })
    }
}

#[cfg(not(unix))]
fn find_v8() -> Option<V8> {
    None
}

/// What a full heap leads to. Each is called on the thread itself, in the middle
/// of an allocation: it may not call into JavaScript or take a lock held while
/// JavaScript runs.
pub(crate) enum WhenFull {
    /// The thread ends after the call, made once the process has no memory for
    /// a larger heap.
    EndThread(Box<dyn Fn()>),
    MainThread {
        /// The heap has to grow for the first time.
        abandon_handlers: Box<dyn Fn()>,
        /// The process has no memory for a larger one.
        end_process: Box<dyn Fn() -> Infallible>,
    },
}

struct HeapGuard {
    v8: V8,
    environment: Environment,
    /// What the process may use.
    memory_bytes: f64,
    /// Whether its first step was taken.
    was_full: Cell<bool>,
    when_full: WhenFull,
}

/// Guards the heap of the JavaScript thread this is called on, for as long as
/// it lives, in a process that may use `memory_bytes`.
pub(crate) fn guard_heap(memory_bytes: f64, when_full: WhenFull) {
    let Some(v8) = find_v8() else {
        return;
    };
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
        return;
    }
    let add_callback = v8.add_near_heap_limit_callback;
    // Never freed: V8 may call it until the thread is gone.
    let guard: &'static HeapGuard = Box::leak(Box::new(HeapGuard {
        v8,
        environment,
        memory_bytes,
        was_full: Cell::new(false),
        when_full,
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
}

unsafe extern "C" fn near_heap_limit(
    guard: *mut c_void,
    limit_bytes: usize,
    _limit_at_start: usize,
) -> usize {
    // SAFETY: what `guard_heap` passed, read on the thread it was made on.
    let guard = unsafe { &*guard.cast::<HeapGuard>() };
    let can_grow = has_memory_for(GROW_BYTES, guard.memory_bytes);
    match &guard.when_full {
        WhenFull::EndThread(before_end) => {
            if can_grow && !guard.was_full.get() {
                return limit_bytes + GROW_BYTES;
            }
            if !guard.was_full.replace(true) {
                before_end();
                // SAFETY: Node calls it from this callback itself, to end a
                // worker that ran out of memory.
                unsafe { (guard.v8.stop)(guard.environment, 0) };
            }
            limit_bytes + UNWIND_BYTES
        }
        WhenFull::MainThread {
            abandon_handlers,
            end_process,
        } => {
            if !guard.was_full.replace(true) {
                // Whatever the memory, as they are about to free some.
                abandon_handlers();
            } else if !can_grow {
                end_process();
            }
            limit_bytes + GROW_BYTES
        }
    }
}
