//! How a run stays within the memory it may use: it fetches and keeps less as
//! the process fills up, and gives up its further handler threads before the
//! operating system would end the process.

use serde_json::json;

use super::state::IndexerState;
use super::tasks::Lent;
use crate::logger::Level;
use crate::process_memory::MemoryUse;

const KEEP_LESS_FROM: f64 = 0.7;
/// Lower than where it starts, so a run near the limit doesn't flip between
/// the two.
const KEEP_AS_CONFIGURED_BELOW: f64 = 0.6;
const ONE_THREAD_FROM: f64 = 0.85;
/// A thread whose heap fills up ends the run. Its garbage isn't counted.
const ONE_THREAD_FROM_HEAP: f64 = 0.75;

/// What a run short on memory keeps of what it is configured to.
const KEPT_PART: usize = 4;

impl IndexerState {
    pub(super) fn watch_memory(&mut self, lent: &Lent) {
        let MemoryUse {
            process,
            fullest_heap,
        } = lent.memory_use;
        if process >= KEEP_LESS_FROM {
            self.keeps_less_in_memory = true;
        } else if process < KEEP_AS_CONFIGURED_BELOW {
            self.keeps_less_in_memory = false;
        }
        if self.is_short_on_memory
            || self.stopped
            || !lent.settings.can_move_chains
            || !self.has_further_handler_threads()
            || (process < ONE_THREAD_FROM && fullest_heap < ONE_THREAD_FROM_HEAP)
        {
            return;
        }
        self.is_short_on_memory = true;
        #[expect(clippy::cast_possible_truncation, reason = "a percentage")]
        let percent = |part: f64| (part * 100.).round() as i64;
        lent.logger.log(
            Level::WARN,
            "Memory is running out, so handlers go on with one thread, which is slower and uses less. Give the indexer more memory to keep it fast.",
            &json!({
                "memoryUsedPercent": percent(process),
                "fullestThreadHeapUsedPercent": percent(fullest_heap),
            }),
        );
    }

    /// Rows and items the commit queue may hold before processing waits for
    /// writes.
    pub(super) fn in_memory_objects_target(&self, lent: &Lent) -> usize {
        self.kept_part_of(lent.in_memory_objects_target)
    }

    pub(super) fn target_buffer_size(&self, lent: &Lent) -> f64 {
        if self.keeps_less_in_memory {
            #[expect(clippy::cast_precision_loss, reason = "a small constant")]
            let part = KEPT_PART as f64;
            lent.settings.target_buffer_size / part
        } else {
            lent.settings.target_buffer_size
        }
    }

    /// Changes each handler thread may keep before it drops those written.
    /// They share the process's memory, so each keeps its part.
    pub(crate) fn in_memory_objects_per_thread(&self, target: usize) -> usize {
        let running = self
            .handler_threads
            .iter()
            .filter(|thread| !thread.has_ended)
            .count();
        self.kept_part_of(target) / running.max(1)
    }

    fn kept_part_of(&self, target: usize) -> usize {
        if self.keeps_less_in_memory {
            (target / KEPT_PART).max(1)
        } else {
            target
        }
    }
}
