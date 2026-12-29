//! What a `where` asks of one fixed-size value. Every integer, address, hash
//! and bool of every ecosystem fits a 256-bit word, so a table's column takes
//! part in filtering once it can be read as one.

/// A value as a 32-byte big-endian word, as the EVM ABI pads it.
pub(crate) type Word = [u8; 32];

/// How the words of a type order as numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WordOrder {
    Unsigned,
    TwosComplement,
}

impl WordOrder {
    /// The word whose bytes compare as `word`'s number does. Its own inverse.
    fn sort_key(self, mut word: Word) -> Word {
        match self {
            WordOrder::Unsigned => {}
            WordOrder::TwosComplement => word[0] ^= 0x80,
        }
        word
    }
}

/// Every number from `min` to `max`, both sort keys of `order`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WordRange {
    order: WordOrder,
    min: Word,
    max: Word,
}

impl WordRange {
    fn contains(&self, word: Word) -> bool {
        let key = self.order.sort_key(word);
        self.min <= key && key <= self.max
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum WordFilter {
    /// Sorted, without repeats and never empty.
    OneOf(Vec<Word>),
    InRange(WordRange),
}

impl WordFilter {
    pub(crate) fn matches(&self, word: &Word) -> bool {
        match self {
            WordFilter::OneOf(words) => words.binary_search(word).is_ok(),
            WordFilter::InRange(range) => range.contains(*word),
        }
    }
}

/// What a `where` asks of one value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ValueFilter {
    Word(WordFilter),
    /// A `string` or `bytes`, one of these.
    BytesOneOf(Vec<Vec<u8>>),
}

/// `bytes` padded to a word, `None` when longer than one.
fn word_of(bytes: &[u8]) -> Option<Word> {
    let mut word = [0; 32];
    word[32usize.checked_sub(bytes.len())?..].copy_from_slice(bytes);
    Some(word)
}

impl ValueFilter {
    /// `bytes` is the value itself: a number big-endian, of any width.
    pub(crate) fn matches_bytes(&self, bytes: &[u8]) -> bool {
        match self {
            ValueFilter::Word(filter) => word_of(bytes).is_some_and(|word| filter.matches(&word)),
            ValueFilter::BytesOneOf(values) => values.iter().any(|value| value == bytes),
        }
    }

    pub(crate) fn matches_u64(&self, value: u64) -> bool {
        self.matches_bytes(&value.to_be_bytes())
    }
}

/// The operators a `where` applies to one value, all of which must hold.
pub(crate) struct WordConditions {
    order: WordOrder,
    /// `None` until an operator lists values.
    values: Option<Vec<Word>>,
    /// Inclusive bounds, as sort keys.
    min: Word,
    max: Word,
    /// A bound left no word on its side, as `_gt` the highest one does.
    is_out_of_words: bool,
}

impl WordConditions {
    pub(crate) fn new(order: WordOrder) -> Self {
        WordConditions {
            order,
            values: None,
            min: [0; 32],
            max: [0xff; 32],
            is_out_of_words: false,
        }
    }

    pub(crate) fn one_of(&mut self, mut words: Vec<Word>) {
        if let Some(earlier) = &self.values {
            words.retain(|word| earlier.contains(word));
        }
        words.sort_unstable();
        words.dedup();
        self.values = Some(words);
    }

    pub(crate) fn at_least(&mut self, word: Word) {
        self.min = self.min.max(self.order.sort_key(word));
    }

    pub(crate) fn at_most(&mut self, word: Word) {
        self.max = self.max.min(self.order.sort_key(word));
    }

    pub(crate) fn above(&mut self, word: Word) {
        match next(self.order.sort_key(word)) {
            Some(key) => self.min = self.min.max(key),
            None => self.is_out_of_words = true,
        }
    }

    pub(crate) fn below(&mut self, word: Word) {
        match previous(self.order.sort_key(word)) {
            Some(key) => self.max = self.max.min(key),
            None => self.is_out_of_words = true,
        }
    }

    /// `None` when no word meets every condition.
    pub(crate) fn finish(self) -> Option<WordFilter> {
        if self.is_out_of_words || self.min > self.max {
            return None;
        }
        let range = WordRange {
            order: self.order,
            min: self.min,
            max: self.max,
        };
        let Some(mut words) = self.values else {
            return Some(WordFilter::InRange(range));
        };
        words.retain(|word| range.contains(*word));
        (!words.is_empty()).then_some(WordFilter::OneOf(words))
    }
}

fn next(mut key: Word) -> Option<Word> {
    for byte in key.iter_mut().rev() {
        let (sum, carries) = byte.overflowing_add(1);
        *byte = sum;
        if !carries {
            return Some(key);
        }
    }
    None
}

fn previous(mut key: Word) -> Option<Word> {
    for byte in key.iter_mut().rev() {
        let (difference, borrows) = byte.overflowing_sub(1);
        *byte = difference;
        if !borrows {
            return Some(key);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::I256;

    fn word(value: i64) -> Word {
        I256::try_from(value).unwrap().to_be_bytes()
    }

    fn filter(
        order: WordOrder,
        conditions: impl FnOnce(&mut WordConditions),
    ) -> Option<WordFilter> {
        let mut built = WordConditions::new(order);
        conditions(&mut built);
        built.finish()
    }

    fn matched(filter: Option<WordFilter>) -> Vec<i64> {
        let filter = filter.expect("some word matches");
        [i64::MIN, -257, -256, -1, 0, 1, 255, 256, i64::MAX]
            .into_iter()
            .filter(|value| filter.matches(&word(*value)))
            .collect()
    }

    #[test]
    fn bounds_order_words_as_the_numbers_they_hold() {
        use WordOrder::{TwosComplement, Unsigned};
        assert_eq!(
            [
                matched(filter(TwosComplement, |it| it.above(word(-256)))),
                matched(filter(TwosComplement, |it| it.at_least(word(-256)))),
                matched(filter(TwosComplement, |it| it.below(word(256)))),
                matched(filter(TwosComplement, |it| it.at_most(word(0)))),
                matched(filter(TwosComplement, |it| {
                    it.above(word(-257));
                    it.below(word(1));
                })),
                // A negative number's word is among the highest unsigned ones.
                matched(filter(Unsigned, |it| it.above(word(255)))),
                matched(filter(Unsigned, |it| {
                    it.one_of(vec![word(256), word(1), word(0), word(1)]);
                    it.below(word(256));
                })),
            ],
            [
                vec![-1, 0, 1, 255, 256, i64::MAX],
                vec![-256, -1, 0, 1, 255, 256, i64::MAX],
                vec![i64::MIN, -257, -256, -1, 0, 1, 255],
                vec![i64::MIN, -257, -256, -1, 0],
                vec![-256, -1, 0],
                vec![i64::MIN, -257, -256, -1, 256, i64::MAX],
                vec![0, 1],
            ]
        );
    }

    #[test]
    fn conditions_no_word_meets_build_no_filter() {
        use WordOrder::{TwosComplement, Unsigned};
        assert_eq!(
            [
                filter(Unsigned, |it| it.below(word(0))),
                filter(Unsigned, |it| it.above(word(-1))),
                filter(TwosComplement, |it| it.above(I256::MAX.to_be_bytes())),
                filter(TwosComplement, |it| it.below(I256::MIN.to_be_bytes())),
                filter(Unsigned, |it| {
                    it.above(word(5));
                    it.at_most(word(5));
                }),
                filter(Unsigned, |it| {
                    it.one_of(vec![word(1)]);
                    it.one_of(vec![word(2)]);
                }),
                filter(Unsigned, |it| it.one_of(vec![])),
            ],
            [None, None, None, None, None, None, None]
        );
    }
}
