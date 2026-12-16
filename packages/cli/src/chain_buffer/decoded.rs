//! Events that arrive already decoded, from a test's scripted source:
//! their key, registration and record, read by the walk in order with every
//! other row.

use std::collections::BTreeMap;

use crate::js_value::JsTape;

#[derive(Clone)]
pub(crate) struct DecodedEvent {
    pub(crate) block_number: u64,
    pub(crate) is_block: bool,
    pub(crate) log_index: u64,
    pub(crate) order_path: Vec<i64>,
    pub(crate) registration: u32,
    pub(crate) tape: JsTape,
    pub(crate) transaction_index: Option<u32>,
    pub(crate) block_from_store: bool,
}

type Key = (u64, bool, u64, Vec<i64>, u32);

impl DecodedEvent {
    fn key(&self) -> Key {
        (
            self.block_number,
            self.is_block,
            self.log_index,
            self.order_path.clone(),
            self.registration,
        )
    }
}

/// Decoded events in processing order, one per key: the first one stored
/// stays.
#[derive(Default, Clone)]
pub(crate) struct DecodedEvents {
    events: BTreeMap<Key, DecodedEvent>,
}

impl DecodedEvents {
    pub(crate) fn len(&self) -> usize {
        self.events.len()
    }

    pub(crate) fn insert(&mut self, event: DecodedEvent) -> bool {
        let key = event.key();
        if self.events.contains_key(&key) {
            return false;
        }
        self.events.insert(key, event);
        true
    }

    pub(crate) fn merge(&mut self, other: &DecodedEvents) -> usize {
        other
            .events
            .values()
            .filter(|event| self.insert((*event).clone()))
            .count()
    }

    fn range(&self, from_block: u64, to_block: u64) -> impl Iterator<Item = &DecodedEvent> {
        self.events
            .range((from_block, false, 0, Vec::new(), 0)..)
            .take_while(move |(key, _)| key.0 <= to_block)
            .map(|(_, event)| event)
    }

    pub(crate) fn copy_range(&self, from_block: u64, to_block: u64) -> Vec<DecodedEvent> {
        self.range(from_block, to_block).cloned().collect()
    }

    pub(crate) fn count_range(&self, from_block: u64, to_block: u64) -> usize {
        self.range(from_block, to_block).count()
    }

    /// Blocks holding an event of a registration `registers` accepts.
    pub(crate) fn registering_blocks(&self, registers: impl Fn(u32) -> bool) -> Vec<u64> {
        let mut blocks: Vec<u64> = self
            .events
            .values()
            .filter(|event| !event.is_block && registers(event.registration))
            .map(|event| event.block_number)
            .collect();
        blocks.dedup();
        blocks
    }

    pub(crate) fn remove_block_range(&mut self, from_block: u64, to_block: u64) -> usize {
        let before = self.events.len();
        self.events
            .retain(|key, _| key.0 < from_block || key.0 > to_block);
        before - self.events.len()
    }

    pub(crate) fn first_block(&self) -> Option<u64> {
        self.events.keys().next().map(|key| key.0)
    }
}
