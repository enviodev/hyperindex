//! What the process uses of the memory it may use.

use parking_lot::Mutex;

/// What of its memory the run uses, each as a part of its limit. 0 for one
/// nothing is known of.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct MemoryUse {
    /// Of the machine's or container's memory, by the whole process.
    pub(crate) process: f64,
    /// Of its heap limit, by the handler thread other than the main one that
    /// uses the most.
    pub(crate) fullest_heap: f64,
}

/// Between two readings: each asks the operating system.
const READ_INTERVAL_MS: f64 = 100.;

pub(crate) struct ProcessMemory {
    /// 0 when nothing limits it, as in a test.
    limit_bytes: f64,
    last_read: Mutex<LastRead>,
}

struct LastRead {
    at_ms: f64,
    process: f64,
    /// By handler thread: what its last full garbage collection left.
    heaps: Vec<f64>,
}

impl ProcessMemory {
    pub(crate) fn new(limit_bytes: f64, handler_threads: usize) -> ProcessMemory {
        ProcessMemory {
            limit_bytes,
            last_read: Mutex::new(LastRead {
                at_ms: f64::NEG_INFINITY,
                process: 0.,
                heaps: vec![0.; handler_threads],
            }),
        }
    }

    pub(crate) fn record_heap(&self, thread_index: usize, heap_use: f64) {
        self.last_read.lock().heaps[thread_index] = heap_use;
    }

    pub(crate) fn read(&self, now_ms: f64) -> MemoryUse {
        let mut last = self.last_read.lock();
        if self.limit_bytes > 0. && now_ms - last.at_ms >= READ_INTERVAL_MS {
            last.at_ms = now_ms;
            last.process = used_bytes().map_or(0., |used| used / self.limit_bytes);
        }
        MemoryUse {
            process: last.process,
            fullest_heap: last.heaps.iter().skip(1).copied().fold(0., f64::max),
        }
    }
}

/// The memory only this process holds: what counts against a container's
/// limit and can't be reclaimed, unlike the pages of the files it maps.
#[cfg(target_os = "linux")]
fn used_bytes() -> Option<f64> {
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let mut pages = statm
        .split_whitespace()
        .skip(1)
        .map(|count| count.parse::<f64>().ok());
    let (resident, shared) = (pages.next()??, pages.next()??);
    // SAFETY: sysconf only reads a constant of the system.
    let page_bytes = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    #[expect(clippy::cast_precision_loss, reason = "a few kilobytes")]
    let page_bytes = page_bytes as f64;
    Some((resident - shared) * page_bytes)
}

/// Containers run Linux. Elsewhere a full memory swaps before it ends
/// anything.
#[cfg(not(target_os = "linux"))]
fn used_bytes() -> Option<f64> {
    None
}
