//! The keys a table ever had written, as a Bloom filter: one that says a key
//! was never written is right, one that says it may have been is wrong about
//! one key in a hundred. It grows by adding filters twice as large as the
//! last, so it needs no size up front and keeps about ten bits a key.

use std::hash::{DefaultHasher, Hash, Hasher};

use super::value::Key;

/// Bits per key at a filter's capacity, for about one wrong "may have been"
/// in a hundred with `HASHES` hashes.
const BITS_PER_KEY: usize = 10;
const HASHES: u64 = 7;
const FIRST_CAPACITY: usize = 1 << 14;

struct Filter {
    bits: Vec<u64>,
    capacity: usize,
    inserted: usize,
}

impl Filter {
    fn new(capacity: usize) -> Self {
        Filter {
            bits: vec![0; (capacity * BITS_PER_KEY).div_ceil(64)],
            capacity,
            inserted: 0,
        }
    }

    fn positions(&self, hash: u64) -> impl Iterator<Item = usize> + use<> {
        let bit_count = (self.bits.len() * 64) as u64;
        let (first, second) = (hash, hash.rotate_left(32) | 1);
        (0..HASHES).map(move |index| {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "below the bit count, which is a usize"
            )]
            let position = (first.wrapping_add(index.wrapping_mul(second)) % bit_count) as usize;
            position
        })
    }

    fn insert(&mut self, hash: u64) {
        for position in self.positions(hash) {
            self.bits[position / 64] |= 1 << (position % 64);
        }
        self.inserted += 1;
    }

    fn may_contain(&self, hash: u64) -> bool {
        self.positions(hash)
            .all(|position| self.bits[position / 64] & (1 << (position % 64)) != 0)
    }
}

#[derive(Default)]
pub(crate) struct Written {
    filters: Vec<Filter>,
}

fn hash_of(key: &Key) -> u64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    hasher.finish()
}

impl Written {
    pub(crate) fn insert(&mut self, key: &Key) {
        let hash = hash_of(key);
        if self.filters.iter().any(|filter| filter.may_contain(hash)) {
            return;
        }
        let is_full = self
            .filters
            .last()
            .is_none_or(|filter| filter.inserted >= filter.capacity);
        if is_full {
            let capacity = self
                .filters
                .last()
                .map_or(FIRST_CAPACITY, |filter| filter.capacity * 2);
            self.filters.push(Filter::new(capacity));
        }
        if let Some(filter) = self.filters.last_mut() {
            filter.insert(hash);
        }
    }

    /// False only for a key never inserted.
    pub(crate) fn may_contain(&self, key: &Key) -> bool {
        let hash = hash_of(key);
        self.filters.iter().any(|filter| filter.may_contain(hash))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn every_inserted_key_may_be_there_and_few_others_are_said_to_be() {
        let mut written = Written::default();
        let key = |index: usize| Key::Text(format!("0x{index:040x}").into());
        for index in 0..100_000 {
            written.insert(&key(index));
        }
        let missed = (0..100_000)
            .filter(|&index| !written.may_contain(&key(index)))
            .count();
        let wrongly_there = (100_000..200_000)
            .filter(|&index| written.may_contain(&key(index)))
            .count();
        assert_eq!((missed, wrongly_there < 3_000), (0, true));
    }
}
