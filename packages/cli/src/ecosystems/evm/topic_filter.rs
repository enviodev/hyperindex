use alloy_primitives::hex;
use anyhow::{Context, Result};
use hypersync_client::format::{Hex, LogArgument};

use crate::ecosystems::evm::registration::OnEventRegistrationInput;

/// One alternative of a registration's resolved `where`, a constraint per topic
/// position: `Some([])` matches any value, `Some(values)` one of `values`, and
/// `None` is the "currently registered addresses of this contract" marker.
#[derive(Clone)]
pub struct TopicFilterInput {
    pub topic0: Option<Vec<String>>,
    pub topic1: Option<Vec<String>>,
    pub topic2: Option<Vec<String>>,
    pub topic3: Option<Vec<String>>,
}

enum TopicConstraint {
    Any,
    /// Never empty: an empty value list crosses the boundary as `Any`.
    Values(Vec<[u8; 32]>),
    /// The topic must be the padded form of an address registered for the
    /// registration's own contract, at or before the log's block. A query
    /// expands it to the topics of the addresses its partition holds, or
    /// leaves it open (see `TopicFilter::keyed_by_each_contract_address`);
    /// matching checks it against the address store.
    ContractAddresses,
}

impl TopicConstraint {
    fn parse(input: Option<&Vec<String>>) -> Result<Self> {
        Ok(match input {
            None => TopicConstraint::ContractAddresses,
            Some(values) if values.is_empty() => TopicConstraint::Any,
            Some(values) => TopicConstraint::Values(
                values
                    .iter()
                    .map(|v| {
                        LogArgument::decode_hex(v)
                            .map(|arg| **arg)
                            .with_context(|| format!("decode topic filter value {v}"))
                    })
                    .collect::<Result<_>>()?,
            ),
        })
    }

    /// The position's values in a query, empty matching any.
    fn materialize(&self, address_topics: &[String]) -> Vec<String> {
        match self {
            TopicConstraint::Any => Vec::new(),
            TopicConstraint::Values(values) => values.iter().map(hex::encode_prefixed).collect(),
            TopicConstraint::ContractAddresses => address_topics.to_vec(),
        }
    }
}

/// One DNF alternative: a constraint for each of the four topic positions.
pub(crate) struct TopicFilter([TopicConstraint; 4]);

impl TopicFilter {
    /// Every `ContractAddresses` position as `address_topics`: exact only when
    /// they are all of the contract's addresses, since a log pairing one of
    /// them with an address of another partition matches neither query.
    pub(crate) fn materialize(&self, address_topics: &[String]) -> [Vec<String>; 4] {
        self.0.each_ref().map(|c| c.materialize(address_topics))
    }

    /// For a partition holding part of the contract's addresses: one query
    /// alternative per `ContractAddresses` position, that position as
    /// `address_topics` and the others open; none without such a position.
    /// Every address of a log sits in some partition, and that partition's
    /// alternative for the address's position fetches the log, even from
    /// blocks another partition fetched before the address was registered
    /// (matching runs as a page is fetched, so that one dropped it).
    pub(crate) fn keyed_by_each_contract_address(
        &self,
        address_topics: &[String],
    ) -> Vec<[Vec<String>; 4]> {
        self.0
            .iter()
            .enumerate()
            .filter(|(_, c)| matches!(c, TopicConstraint::ContractAddresses))
            .map(|(key, _)| self.keyed_by(Some(key), address_topics))
            .collect()
    }

    /// Every `ContractAddresses` position open: for a query whose emitters
    /// already narrow it to the partition.
    pub(crate) fn contract_addresses_open(&self) -> [Vec<String>; 4] {
        self.keyed_by(None, &[])
    }

    /// How many positions take the contract's addresses.
    pub(crate) fn contract_address_positions(&self) -> usize {
        self.0
            .iter()
            .filter(|c| matches!(c, TopicConstraint::ContractAddresses))
            .count()
    }

    fn keyed_by(&self, key: Option<usize>, address_topics: &[String]) -> [Vec<String>; 4] {
        std::array::from_fn(|position| {
            let constraint = &self.0[position];
            let is_open =
                matches!(constraint, TopicConstraint::ContractAddresses) && Some(position) != key;
            if is_open {
                Vec::new()
            } else {
                constraint.materialize(address_topics)
            }
        })
    }
}

/// A registration's resolved `where` in DNF: the outer Vec is an OR of
/// alternatives. A registration with no `where` carries one alternative
/// pinning topic0 to its signature. An empty DNF (`where: false`) matches
/// nothing; such a registration is dropped before it reaches a source (see
/// `HandlerRegister`).
pub(crate) struct TopicFilters(Vec<TopicFilter>);

impl TopicFilters {
    pub(crate) fn parse(registration: &OnEventRegistrationInput) -> Result<Self> {
        let alternatives = registration
            .topic_filters
            .iter()
            .map(|input| {
                Ok(TopicFilter([
                    TopicConstraint::parse(input.topic0.as_ref())?,
                    TopicConstraint::parse(input.topic1.as_ref())?,
                    TopicConstraint::parse(input.topic2.as_ref())?,
                    TopicConstraint::parse(input.topic3.as_ref())?,
                ]))
            })
            .collect::<Result<Vec<_>>>()
            .context("parse topic filters")?;
        // Without a signature (an anonymous event) an unconstrained topic0
        // would fetch every log of the address (or of the chain, for a
        // wildcard).
        anyhow::ensure!(
            registration.sighash.is_some()
                || alternatives
                    .iter()
                    .all(|alternative| matches!(alternative.0[0], TopicConstraint::Values(_))),
            "Registration {} of the anonymous event {} must filter topic0 by values in every \
             alternative",
            registration.index,
            registration.event_name,
        );
        Ok(Self(alternatives))
    }

    pub(crate) fn alternatives(&self) -> &[TopicFilter] {
        &self.0
    }
}
