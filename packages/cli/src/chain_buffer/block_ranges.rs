//! Sets of blocks kept as ranges.

/// Half-open ranges, ascending, none touching the next.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct BlockRanges(Vec<(u64, u64)>);

impl BlockRanges {
    pub(crate) fn add(&mut self, from: u64, to_exclusive: u64) {
        if from >= to_exclusive {
            return;
        }
        let start = self.0.partition_point(|(_, to)| *to < from);
        let end = self.0.partition_point(|(start, _)| *start <= to_exclusive);
        let joined = self.0[start..end]
            .iter()
            .fold((from, to_exclusive), |(from, to), range| {
                (from.min(range.0), to.max(range.1))
            });
        self.0.splice(start..end, [joined]);
    }

    pub(crate) fn add_all(&mut self, other: &BlockRanges) {
        for (from, to_exclusive) in other.iter() {
            self.add(from, to_exclusive);
        }
    }

    /// Removes blocks `[from, to]`.
    pub(crate) fn remove(&mut self, from: u64, to: u64) {
        self.0 = self
            .0
            .iter()
            .flat_map(|&(start, end)| {
                [
                    (start, end.min(from)),
                    (start.max(to.saturating_add(1)), end),
                ]
            })
            .filter(|(start, end)| start < end)
            .collect();
    }

    /// Each range, ascending.
    pub(crate) fn iter(&self) -> impl Iterator<Item = (u64, u64)> + '_ {
        self.0.iter().copied()
    }

    pub(crate) fn contains(&self, block_number: u64) -> bool {
        let after = self.0.partition_point(|(from, _)| *from <= block_number);
        after > 0 && block_number < self.0[after - 1].1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_agree_with_a_set_of_blocks() {
        let edits = [
            (true, 5, 8),
            (true, 12, 15),
            (true, 8, 9),
            (true, 20, 20),
            (true, 1, 3),
            (false, 6, 12),
            (true, 2, 6),
            (true, 0, 30),
            (false, 0, 4),
            (false, 10, 10),
            (false, 25, 40),
        ];
        let mut ranges = BlockRanges::default();
        let mut set = std::collections::BTreeSet::new();
        for (adds, from, to) in edits {
            if adds {
                ranges.add(from, to);
                set.extend(from..to);
            } else {
                ranges.remove(from, to);
                set.retain(|block| !(from..=to).contains(block));
            }
            assert_eq!(
                (0..45)
                    .filter(|block| ranges.contains(*block))
                    .collect::<Vec<_>>(),
                set.iter().copied().collect::<Vec<_>>()
            );
        }
        assert_eq!(ranges, BlockRanges(vec![(5, 10), (11, 25)]));
    }
}
