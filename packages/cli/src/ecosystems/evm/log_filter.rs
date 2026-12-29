//! A registration's resolved `where`: what each alternative asks of a log's
//! topics and data. One value serves both ends: a query sends the part a
//! source can filter by, and matching checks all of it on every fetched log,
//! so a source may always return more than was asked.

use std::sync::Arc;

use alloy_primitives::hex;

use crate::ecosystems::value_filter::{ValueFilter, Word, WordFilter};

/// A log's topics by position and its data.
#[derive(Clone, Copy)]
pub(crate) struct LogContent<'a> {
    pub(crate) topics: [Option<&'a [u8]>; 4],
    pub(crate) data: &'a [u8],
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum TopicFilter {
    Any,
    Word(WordFilter),
    /// The topic must be the padded form of an address registered for the
    /// registration's own contract, at or before the log's block. A query
    /// expands it to the topics of the addresses its partition holds, or
    /// leaves it open (see `LogFilter::topics_keyed_by_each_contract_address`);
    /// matching checks it against the address store.
    ContractAddresses,
}

impl TopicFilter {
    pub(crate) fn one_of(topics: impl IntoIterator<Item = Word>) -> Self {
        let mut topics: Vec<Word> = topics.into_iter().collect();
        topics.sort_unstable();
        topics.dedup();
        TopicFilter::Word(WordFilter::OneOf(topics))
    }

    /// The topics it lists, `None` when it lists none and a query leaves the
    /// position open.
    pub(crate) fn listed(&self) -> Option<&[Word]> {
        match self {
            TopicFilter::Word(WordFilter::OneOf(topics)) => Some(topics),
            TopicFilter::Any
            | TopicFilter::Word(WordFilter::InRange(_))
            | TopicFilter::ContractAddresses => None,
        }
    }

    fn matches(&self, topic: Option<&[u8]>, is_contract_address: &impl Fn(&[u8]) -> bool) -> bool {
        let topic = topic.and_then(|topic| <&Word>::try_from(topic).ok());
        match (self, topic) {
            (TopicFilter::Any, _) => true,
            (_, None) => false,
            (TopicFilter::Word(filter), Some(topic)) => filter.matches(topic),
            (TopicFilter::ContractAddresses, Some(topic)) => {
                topic[..12].iter().all(|byte| *byte == 0) && is_contract_address(&topic[12..])
            }
        }
    }

    /// The position's values in a query, empty matching any.
    fn query_topics(&self, address_topics: &[String]) -> Vec<String> {
        match self {
            TopicFilter::ContractAddresses => address_topics.to_vec(),
            TopicFilter::Any | TopicFilter::Word(_) => self
                .listed()
                .unwrap_or_default()
                .iter()
                .map(hex::encode_prefixed)
                .collect(),
        }
    }
}

/// A non-indexed param's filter. No source filters by a log's data.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DataFilter {
    /// The word of the data the param's value sits in, or for a `string` or
    /// `bytes` the one holding its offset.
    pub(crate) word_index: usize,
    pub(crate) value: ValueFilter,
}

impl DataFilter {
    /// `false` for data too short to hold the param, which doesn't decode
    /// either.
    fn matches(&self, data: &[u8]) -> bool {
        let Some(word) = word_at(data, self.word_index * 32) else {
            return false;
        };
        match &self.value {
            ValueFilter::Word(filter) => filter.matches(word),
            ValueFilter::BytesOneOf(_) => {
                bytes_at(data, word).is_some_and(|bytes| self.value.matches_bytes(bytes))
            }
        }
    }
}

fn word_at(data: &[u8], start: usize) -> Option<&Word> {
    data.get(start..start.checked_add(32)?)?.try_into().ok()
}

fn length_of(word: &Word) -> Option<usize> {
    let (high, low) = word.split_at(24);
    if high.iter().any(|byte| *byte != 0) {
        return None;
    }
    usize::try_from(u64::from_be_bytes(low.try_into().ok()?)).ok()
}

/// The bytes whose length sits at `offset`, counted from the
/// start of the data.
fn bytes_at<'a>(data: &'a [u8], offset: &Word) -> Option<&'a [u8]> {
    let offset = length_of(offset)?;
    let length = length_of(word_at(data, offset)?)?;
    let start = offset.checked_add(32)?;
    data.get(start..start.checked_add(length)?)
}

/// An address param's place in a log.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum AddressParam {
    Topic(usize),
    DataWord(usize),
}

impl AddressParam {
    /// `None` when the log doesn't hold an address there.
    fn read<'a>(self, log: &LogContent<'a>) -> Option<&'a [u8]> {
        let word = match self {
            AddressParam::Topic(position) => <&Word>::try_from(log.topics[position]?).ok()?,
            AddressParam::DataWord(word_index) => word_at(log.data, word_index * 32)?,
        };
        let (padding, address) = word.split_at(12);
        padding.iter().all(|byte| *byte == 0).then_some(address)
    }
}

/// One alternative of a `where`: all of it must hold.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct LogFilter {
    pub(crate) topics: [TopicFilter; 4],
    pub(crate) data: Vec<DataFilter>,
    /// Params that must be an address of the contract at a position of the
    /// `where`'s `ReferencedContracts`. No query depends on them, unlike
    /// `TopicFilter::ContractAddresses`, so nothing refetches a log dropped
    /// before the address it names was registered: they are left out of
    /// `may_match`.
    pub(crate) address_params: Vec<(AddressParam, usize)>,
}

/// The alternatives of a `where`, any of which may hold. Empty when it is
/// `false`, matching nothing.
pub(crate) type LogFilters = Arc<[LogFilter]>;

impl LogFilter {
    /// Whether the log matches, or will once more addresses are registered.
    pub(crate) fn may_match(
        &self,
        log: &LogContent,
        is_contract_address: impl Fn(&[u8]) -> bool,
    ) -> bool {
        self.topics
            .iter()
            .zip(log.topics)
            .all(|(filter, topic)| filter.matches(topic, &is_contract_address))
            && self.data.iter().all(|filter| filter.matches(log.data))
    }

    /// The rest of the filter, decided once every earlier block's
    /// contractRegister has run. `is_address_of` takes a contract's position.
    pub(crate) fn address_params_match(
        &self,
        log: &LogContent,
        is_address_of: impl Fn(usize, &[u8]) -> bool,
    ) -> bool {
        self.address_params.iter().all(|(param, contract)| {
            param
                .read(log)
                .is_some_and(|address| is_address_of(*contract, address))
        })
    }

    /// The query's topics with every `ContractAddresses` position as
    /// `address_topics`: exact only when they are all of the contract's
    /// addresses, since a log pairing one of them with an address of another
    /// partition matches neither query.
    pub(crate) fn query_topics(&self, address_topics: &[String]) -> [Vec<String>; 4] {
        self.topics
            .each_ref()
            .map(|filter| filter.query_topics(address_topics))
    }

    /// For a partition holding part of the contract's addresses: one query
    /// alternative per `ContractAddresses` position, that position as
    /// `address_topics` and the others open; none without such a position.
    /// Every address of a log sits in some partition, and that partition's
    /// alternative for the address's position fetches the log, even from
    /// blocks another partition fetched before the address was registered
    /// (matching runs as a page is fetched, so that one dropped it).
    pub(crate) fn topics_keyed_by_each_contract_address(
        &self,
        address_topics: &[String],
    ) -> Vec<[Vec<String>; 4]> {
        self.topics
            .iter()
            .enumerate()
            .filter(|(_, filter)| matches!(filter, TopicFilter::ContractAddresses))
            .map(|(key, _)| self.topics_keyed_by(Some(key), address_topics))
            .collect()
    }

    /// Every `ContractAddresses` position open: for a query whose emitters
    /// already narrow it to the partition.
    pub(crate) fn topics_with_contract_addresses_open(&self) -> [Vec<String>; 4] {
        self.topics_keyed_by(None, &[])
    }

    /// How many positions take the contract's addresses.
    pub(crate) fn contract_address_positions(&self) -> usize {
        self.topics
            .iter()
            .filter(|filter| matches!(filter, TopicFilter::ContractAddresses))
            .count()
    }

    fn topics_keyed_by(&self, key: Option<usize>, address_topics: &[String]) -> [Vec<String>; 4] {
        std::array::from_fn(|position| {
            let filter = &self.topics[position];
            let is_open = matches!(filter, TopicFilter::ContractAddresses) && Some(position) != key;
            if is_open {
                Vec::new()
            } else {
                filter.query_topics(address_topics)
            }
        })
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    /// A filter of topics alone, spelled as a query spells it: `Some([])`
    /// matches any topic and `None` the contract's addresses.
    pub(crate) fn topics(positions: [Option<Vec<String>>; 4]) -> LogFilter {
        LogFilter {
            topics: positions.map(|position| match position {
                None => TopicFilter::ContractAddresses,
                Some(topics) if topics.is_empty() => TopicFilter::Any,
                Some(topics) => TopicFilter::one_of(
                    topics
                        .iter()
                        .map(|topic| hex::decode(topic).unwrap().try_into().unwrap()),
                ),
            }),
            data: vec![],
            address_params: vec![],
        }
    }

    /// The filter of a registration without a `where`.
    pub(crate) fn topic0(sighash: &str) -> LogFilter {
        topics([
            Some(vec![sighash.to_string()]),
            Some(vec![]),
            Some(vec![]),
            Some(vec![]),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The words of `data`, each the big-endian form of its number.
    fn data_of(words: &[u64]) -> Vec<u8> {
        words
            .iter()
            .flat_map(|word| [[0u8; 24].as_slice(), &word.to_be_bytes()].concat())
            .collect()
    }

    #[test]
    fn data_that_does_not_hold_the_param_matches_no_filter() {
        let bytes = |word_index| DataFilter {
            word_index,
            value: ValueFilter::BytesOneOf(vec![vec![0; 3]]),
        };
        let mut huge_offset = data_of(&[0, 3]);
        huge_offset[..32].fill(0xff);
        let mut huge_length = data_of(&[32, 0, 0]);
        huge_length[32..64].fill(0xff);
        assert_eq!(
            [
                bytes(0).matches(&data_of(&[32, 3, 0])),
                // The bytes, their length and the offset each past the end.
                bytes(0).matches(&data_of(&[32, 3])),
                bytes(0).matches(&data_of(&[64, 3])),
                bytes(1).matches(&data_of(&[32])),
                bytes(0).matches(&data_of(&[u64::MAX, 3])),
                bytes(0).matches(&data_of(&[32, u64::MAX, 0])),
                bytes(0).matches(&huge_offset),
                bytes(0).matches(&huge_length),
            ],
            [true, false, false, false, false, false, false, false]
        );
    }
}
