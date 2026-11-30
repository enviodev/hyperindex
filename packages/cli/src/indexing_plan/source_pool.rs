//! Which of a chain's sources takes the next request: each source's role in
//! the current mode and whether it is working, recovering from a failure, held
//! until it catches up with its chain, or disabled for good.

use napi_derive::napi;

use crate::sources::source::SourceFor;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Health {
    Working,
    /// Failed a request at `failed_at`; given another try once the recovery
    /// timeout passes.
    Recovering {
        failed_at: f64,
    },
    /// Stopped following its chain; taken back only once its own height comes
    /// back near the head. `failed_at` is when it last failed a request it was
    /// asked as the last resort.
    Held {
        failed_at: Option<f64>,
    },
}

struct Entry {
    source_for: SourceFor,
    disabled: bool,
    health: Health,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Primary,
    Secondary,
}

/// In backfill a sync source is primary and a fallback secondary, and a
/// realtime source takes nothing. Once realtime, a realtime source is primary
/// and a sync one demoted to secondary, unless the chain has no realtime
/// source.
fn role(source_for: SourceFor, is_realtime: bool, has_realtime: bool) -> Option<Role> {
    match (is_realtime, source_for) {
        (false, SourceFor::Sync) => Some(Role::Primary),
        (false, SourceFor::Fallback) => Some(Role::Secondary),
        (false, SourceFor::Realtime) => None,
        (true, SourceFor::Realtime) => Some(Role::Primary),
        (true, SourceFor::Sync) if has_realtime => Some(Role::Secondary),
        (true, SourceFor::Sync) => Some(Role::Primary),
        (true, SourceFor::Fallback) => Some(Role::Secondary),
    }
}

#[napi]
pub struct SourcePool {
    entries: Vec<Entry>,
    recovery_timeout_ms: f64,
    has_realtime: bool,
}

#[napi]
impl SourcePool {
    #[napi(factory)]
    pub fn make(sources: Vec<SourceFor>, recovery_timeout_ms: f64) -> Self {
        let has_realtime = sources.contains(&SourceFor::Realtime);
        SourcePool {
            entries: sources
                .into_iter()
                .map(|source_for| Entry {
                    source_for,
                    disabled: false,
                    health: Health::Working,
                })
                .collect(),
            recovery_timeout_ms,
            has_realtime,
        }
    }

    /// A non-disabled realtime source is left.
    #[napi(getter)]
    pub fn has_realtime(&self) -> bool {
        self.has_realtime
    }

    #[napi]
    pub fn is_disabled(&self, source: u32) -> bool {
        self.entries[source as usize].disabled
    }

    #[napi]
    pub fn is_held(&self, source: u32) -> bool {
        matches!(self.entries[source as usize].health, Health::Held { .. })
    }

    /// Whether the source has a role in the mode.
    #[napi]
    pub fn takes_part(&self, source: u32, is_realtime: bool) -> bool {
        role(
            self.entries[source as usize].source_for,
            is_realtime,
            self.has_realtime,
        )
        .is_some()
    }

    #[napi]
    pub fn is_working(&self, source: u32, now: f64) -> bool {
        match self.entries[source as usize].health {
            Health::Working => true,
            Health::Recovering { failed_at } => now - failed_at >= self.recovery_timeout_ms,
            Health::Held { .. } => false,
        }
    }

    /// Working primaries, else working secondaries, else the last resort:
    /// every primary, or every secondary when there is none, the one that
    /// failed longest ago first.
    #[napi]
    pub fn next_sources(&self, is_realtime: bool, now: f64, excluded: Vec<u32>) -> Vec<u32> {
        let mut working_primaries = Vec::new();
        let mut primaries = Vec::new();
        let mut working_secondaries = Vec::new();
        let mut secondaries = Vec::new();
        for (index, entry) in self.entries.iter().enumerate() {
            let index = index as u32;
            if entry.disabled || excluded.contains(&index) {
                continue;
            }
            let working = self.is_working(index, now);
            match role(entry.source_for, is_realtime, self.has_realtime) {
                Some(Role::Primary) => {
                    primaries.push(index);
                    if working {
                        working_primaries.push(index);
                    }
                }
                Some(Role::Secondary) => {
                    secondaries.push(index);
                    if working {
                        working_secondaries.push(index);
                    }
                }
                None => {}
            }
        }
        if !working_primaries.is_empty() {
            return working_primaries;
        }
        if !working_secondaries.is_empty() {
            return working_secondaries;
        }
        let mut last_resort = if primaries.is_empty() {
            secondaries
        } else {
            primaries
        };
        last_resort.sort_by(|&a, &b| self.last_failed_at(a).total_cmp(&self.last_failed_at(b)));
        last_resort
    }

    /// The active source while it is working, else the first of
    /// `next_sources`. In the last resort nothing is working, and staying would
    /// retry the same source while another might answer.
    #[napi]
    pub fn next_source(
        &self,
        active: u32,
        is_realtime: bool,
        now: f64,
        excluded: Vec<u32>,
    ) -> Option<u32> {
        let sources = self.next_sources(is_realtime, now, excluded);
        if sources.contains(&active) && self.is_working(active, now) {
            return Some(active);
        }
        sources.first().copied()
    }

    /// Answering clears a recovery but not a hold: a held source can still
    /// answer a range below where it stopped, which says nothing about its
    /// head.
    #[napi]
    pub fn mark_answered(&mut self, source: u32) {
        let entry = &mut self.entries[source as usize];
        if let Health::Recovering { .. } = entry.health {
            entry.health = Health::Working;
        }
    }

    /// A held source stays held, but the failure still counts, so the last
    /// resort moves on to another source.
    #[napi]
    pub fn mark_failed(&mut self, source: u32, now: f64) {
        let entry = &mut self.entries[source as usize];
        entry.health = match entry.health {
            Health::Held { .. } => Health::Held {
                failed_at: Some(now),
            },
            Health::Working | Health::Recovering { .. } => Health::Recovering { failed_at: now },
        };
    }

    /// Holds a source that is neither held nor disabled. Whether it took the
    /// hold, so the caller starts watching its height only once.
    #[napi]
    pub fn hold(&mut self, source: u32) -> bool {
        let entry = &mut self.entries[source as usize];
        if entry.disabled || matches!(entry.health, Health::Held { .. }) {
            return false;
        }
        entry.health = Health::Held { failed_at: None };
        true
    }

    /// Its height came back near the head.
    #[napi]
    pub fn release(&mut self, source: u32) {
        let entry = &mut self.entries[source as usize];
        if let Health::Held { .. } = entry.health {
            entry.health = Health::Working;
        }
    }

    /// Whether this call disabled it.
    #[napi]
    pub fn disable(&mut self, source: u32) -> bool {
        let entry = &mut self.entries[source as usize];
        if entry.disabled {
            return false;
        }
        entry.disabled = true;
        if entry.source_for == SourceFor::Realtime {
            self.has_realtime = self
                .entries
                .iter()
                .any(|other| !other.disabled && other.source_for == SourceFor::Realtime);
        }
        true
    }

    fn last_failed_at(&self, source: u32) -> f64 {
        match self.entries[source as usize].health {
            Health::Working | Health::Held { failed_at: None } => f64::NEG_INFINITY,
            Health::Recovering { failed_at }
            | Health::Held {
                failed_at: Some(failed_at),
            } => failed_at,
        }
    }
}
