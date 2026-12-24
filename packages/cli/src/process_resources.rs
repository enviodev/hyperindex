//! What the process uses of the memory and processors it may use.

use parking_lot::Mutex;

/// Between two readings: each asks the operating system.
const MEMORY_INTERVAL_MS: f64 = 100.;
/// Processor use is an average over at least this long.
const PROCESSORS_INTERVAL_MS: f64 = 500.;

/// From this part of the memory on, the process gives some back.
pub(crate) const FULL_MEMORY: f64 = 0.85;

/// Each as a part of what the process may use. 0 for one nothing is known of.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct ResourceUse {
    pub(crate) memory: f64,
    pub(crate) processors: f64,
}

pub(crate) struct ProcessResources {
    /// 0 when nothing limits it, as in a test.
    memory_limit_bytes: f64,
    processors: f64,
    last_read: Mutex<LastRead>,
}

struct LastRead {
    used: ResourceUse,
    memory_at_ms: f64,
    processors_at_ms: f64,
    processor_seconds: f64,
}

impl ProcessResources {
    pub(crate) fn new(memory_limit_bytes: f64) -> ProcessResources {
        ProcessResources {
            memory_limit_bytes,
            // Knows a container's quota.
            processors: std::thread::available_parallelism()
                .map_or(1., |count| u32::try_from(count.get()).map_or(1., f64::from)),
            last_read: Mutex::new(LastRead {
                used: ResourceUse::default(),
                memory_at_ms: f64::NEG_INFINITY,
                processors_at_ms: f64::NEG_INFINITY,
                processor_seconds: 0.,
            }),
        }
    }

    pub(crate) fn has_memory_limit(&self) -> bool {
        self.memory_limit_bytes > 0.
    }

    pub(crate) fn read(&self, now_ms: f64) -> ResourceUse {
        if !self.has_memory_limit() {
            return ResourceUse::default();
        }
        let mut last = self.last_read.lock();
        if now_ms - last.memory_at_ms >= MEMORY_INTERVAL_MS {
            last.memory_at_ms = now_ms;
            last.used.memory =
                used_memory_bytes().map_or(0., |used| used / self.memory_limit_bytes);
        }
        let elapsed_ms = now_ms - last.processors_at_ms;
        if elapsed_ms >= PROCESSORS_INTERVAL_MS {
            let seconds = used_processor_seconds();
            // Infinitely long before the first reading: 0.
            last.used.processors =
                (seconds - last.processor_seconds) * 1000. / elapsed_ms / self.processors;
            last.processors_at_ms = now_ms;
            last.processor_seconds = seconds;
        }
        last.used
    }
}

/// Whether the process still uses less than is full with this much more, of
/// the memory it may use. False when what it uses can't be read.
pub(crate) fn has_memory_for(more_bytes: usize, memory_bytes: f64) -> bool {
    #[expect(clippy::cast_precision_loss, reason = "a few hundred megabytes")]
    let more_bytes = more_bytes as f64;
    used_memory_bytes().is_some_and(|used| used + more_bytes < FULL_MEMORY * memory_bytes)
}

/// The memory only this process holds: what counts against a container's
/// limit and can't be reclaimed, unlike the pages of the files it maps.
#[cfg(target_os = "linux")]
fn used_memory_bytes() -> Option<f64> {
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
fn used_memory_bytes() -> Option<f64> {
    None
}

#[cfg(unix)]
fn used_processor_seconds() -> f64 {
    // SAFETY: getrusage only fills the struct it is given, for which all
    // zeroes is a valid value.
    let usage = unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &raw mut usage);
        usage
    };
    #[expect(clippy::cast_precision_loss, reason = "seconds of processor time")]
    let seconds = |time: libc::timeval| time.tv_sec as f64 + time.tv_usec as f64 / 1e6;
    seconds(usage.ru_utime) + seconds(usage.ru_stime)
}

#[cfg(not(unix))]
fn used_processor_seconds() -> f64 {
    0.
}
