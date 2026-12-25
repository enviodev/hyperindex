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
    /// What a full heap that gets more takes on top (`heap_guard`): infinite
    /// when the memory in use can't be read, as then none gets more.
    pub(crate) heap_growth: f64,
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
            processors: available_processors(),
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
            let used_bytes = used_memory_bytes();
            last.used.memory = used_bytes.map_or(0., |used| used / self.memory_limit_bytes);
            last.used.heap_growth = match used_bytes {
                Some(_) => heap_growth(self.memory_limit_bytes),
                None => f64::INFINITY,
            };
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

/// What a heap at its limit gets more of at once.
pub(crate) const HEAP_GROWTH_BYTES: usize = 256 * 1024 * 1024;

fn heap_growth(memory_bytes: f64) -> f64 {
    #[expect(clippy::cast_precision_loss, reason = "a few hundred megabytes")]
    let growth_bytes = HEAP_GROWTH_BYTES as f64;
    growth_bytes / memory_bytes
}

/// Whether the process still uses less than is full once a heap got more. False
/// when what it uses can't be read.
pub(crate) fn has_memory_for_heap_growth(memory_bytes: f64) -> bool {
    used_memory_part(memory_bytes)
        .is_some_and(|used| used + heap_growth(memory_bytes) < FULL_MEMORY)
}

/// The part of the memory in use. None when it can't be read.
pub(crate) fn used_memory_part(memory_bytes: f64) -> Option<f64> {
    used_memory_bytes().map(|used| used / memory_bytes)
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

/// Unlike `available_parallelism`, which rounds a container's quota down to
/// whole ones and up to one, so that half of one would never read as full.
fn available_processors() -> f64 {
    let read = |file: &str| std::fs::read_to_string(format!("/sys/fs/cgroup/{file}")).ok();
    let quota = read("cpu.max")
        .or_else(|| {
            let quota = read("cpu/cpu.cfs_quota_us")?;
            Some(format!("{quota} {}", read("cpu/cpu.cfs_period_us")?))
        })
        .and_then(|text| quota_in_processors(&text));
    usable_processors().min(quota.unwrap_or(f64::INFINITY))
}

/// Those the process may run on, whatever its quota of their time.
#[cfg(target_os = "linux")]
fn usable_processors() -> f64 {
    // SAFETY: a set of processors is bits, for which all zeroes is valid, and
    // the call only fills the one it is given.
    let count = unsafe {
        let mut usable: libc::cpu_set_t = std::mem::zeroed();
        libc::sched_getaffinity(0, size_of::<libc::cpu_set_t>(), &raw mut usable);
        libc::CPU_COUNT(&usable)
    };
    f64::from(count.max(1))
}

#[cfg(not(target_os = "linux"))]
fn usable_processors() -> f64 {
    std::thread::available_parallelism()
        .map_or(1., |count| u32::try_from(count.get()).map_or(1., f64::from))
}

/// From the microseconds of processor time each period gives: `50000 100000`
/// is half a processor. None without a limit (`max`, or -1 in cgroup v1).
fn quota_in_processors(quota_and_period: &str) -> Option<f64> {
    let mut numbers = quota_and_period.split_whitespace();
    let quota: f64 = numbers.next()?.parse().ok()?;
    let period: f64 = numbers.next()?.parse().ok()?;
    (quota > 0. && period > 0.).then_some(quota / period)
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

#[cfg(test)]
mod tests {
    use super::quota_in_processors;

    #[test]
    fn reads_parts_of_a_processor() {
        assert_eq!(
            [
                "50000 100000\n",
                "150000\n 100000\n",
                "max 100000\n",
                "-1\n 100000\n",
            ]
            .map(quota_in_processors),
            [Some(0.5), Some(1.5), None, None]
        );
    }
}
