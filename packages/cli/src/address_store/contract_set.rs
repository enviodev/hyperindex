//! How fetching names a chain's contracts: by their position in the address
//! store's contract list, fixed for the run. Names are read back from the store
//! only where something outside fetching needs them: a source request, a log
//! line, an error.

/// A contract's position in its chain's address store contract list. The store
/// holds at most `u16::MAX` contracts, so the index fits the column the store
/// already keeps it in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct ContractIdx(pub(crate) u16);

impl ContractIdx {
    pub(crate) fn as_usize(self) -> usize {
        usize::from(self.0)
    }
}

impl From<ContractIdx> for u32 {
    fn from(contract_idx: ContractIdx) -> u32 {
        u32::from(contract_idx.0)
    }
}

/// A set of one chain's contracts, one bit per contract index. Iterates in
/// index order.
#[derive(Clone, Default)]
pub(crate) struct ContractSet {
    words: Vec<u64>,
}

impl ContractSet {
    fn position(contract_idx: ContractIdx) -> (usize, u64) {
        let idx = contract_idx.as_usize();
        (idx / 64, 1u64 << (idx % 64))
    }

    /// Adds the contract, answering whether it was absent.
    pub(crate) fn insert(&mut self, contract_idx: ContractIdx) -> bool {
        let (word, bit) = Self::position(contract_idx);
        if word >= self.words.len() {
            self.words.resize(word + 1, 0);
        }
        let was_absent = self.words[word] & bit == 0;
        self.words[word] |= bit;
        was_absent
    }

    pub(crate) fn contains(&self, contract_idx: ContractIdx) -> bool {
        let (word, bit) = Self::position(contract_idx);
        self.words.get(word).is_some_and(|w| w & bit != 0)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.words.iter().all(|&w| w == 0)
    }

    pub(crate) fn len(&self) -> usize {
        self.words.iter().map(|w| w.count_ones() as usize).sum()
    }

    pub(crate) fn union(&self, other: &ContractSet) -> ContractSet {
        let (longer, shorter) = if self.words.len() >= other.words.len() {
            (self, other)
        } else {
            (other, self)
        };
        let mut words = longer.words.clone();
        for (word, &other_word) in words.iter_mut().zip(&shorter.words) {
            *word |= other_word;
        }
        ContractSet { words }
    }

    #[allow(
        clippy::cast_possible_truncation,
        reason = "a set only ever holds indexes below u16::MAX"
    )]
    pub(crate) fn iter(&self) -> impl Iterator<Item = ContractIdx> + '_ {
        self.words.iter().enumerate().flat_map(|(word_idx, &word)| {
            (0..64)
                .filter(move |bit| word & (1u64 << bit) != 0)
                .map(move |bit| ContractIdx((word_idx * 64 + bit) as u16))
        })
    }
}

impl FromIterator<ContractIdx> for ContractSet {
    fn from_iter<I: IntoIterator<Item = ContractIdx>>(contract_idxs: I) -> Self {
        let mut set = ContractSet::default();
        for contract_idx in contract_idxs {
            set.insert(contract_idx);
        }
        set
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_indexes_across_words_in_index_order() {
        let set: ContractSet = [
            ContractIdx(130),
            ContractIdx(3),
            ContractIdx(64),
            ContractIdx(3),
        ]
        .into_iter()
        .collect();
        let union = set.union(&[ContractIdx(1)].into_iter().collect());
        assert_eq!(
            (
                union.iter().collect::<Vec<_>>(),
                union.len(),
                union.contains(ContractIdx(64)),
                union.contains(ContractIdx(65)),
                union.contains(ContractIdx(9_000)),
                ContractSet::default().is_empty(),
            ),
            (
                vec![
                    ContractIdx(1),
                    ContractIdx(3),
                    ContractIdx(64),
                    ContractIdx(130)
                ],
                4,
                true,
                false,
                false,
                true,
            )
        );
    }
}
