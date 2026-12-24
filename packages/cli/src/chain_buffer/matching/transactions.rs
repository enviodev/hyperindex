//! A chain's transaction handlers, and which of them a transaction belongs to.
//! The conditions are source-agnostic: each source maps what it can to its own
//! protocol, and every copy of a row matches the same handlers whichever source
//! fetched it.

use crate::chain_buffer::tables::table::RowRef;
use crate::ecosystems::evm::fields::EvmTransactionField;
use crate::ecosystems::evm::filterable_fields::EvmJoinedRowConditions;
use crate::ecosystems::field_conditions::AllowedValues;

/// One `indexer.onTransaction` registration, as compiled for a chain. Its index
/// is its position among the chain's.
#[derive(Clone, Debug)]
pub struct TransactionHandlerRegistration {
    pub(crate) conditions: EvmJoinedRowConditions,
    /// The fields the handler reads, as the transactions table's bitmask.
    pub(crate) transaction_fields_for_handler: u64,
    /// The fields the handler reads, as the blocks table's bitmask.
    pub(crate) block_fields_for_handler: u64,
}

impl TransactionHandlerRegistration {
    /// The transaction fields a row needs, to be matched and handled.
    pub(crate) fn transaction_fields_to_fetch(&self) -> u64 {
        let conditions = &self.conditions.transaction;
        self.transaction_fields_for_handler
            | conditions
                .fields()
                .fold(0, |mask, field| mask | field.bit())
    }

    /// The block fields a row needs, to be matched and handled.
    pub(crate) fn block_fields_to_fetch(&self) -> u64 {
        let conditions = &self.conditions.block;
        self.block_fields_for_handler
            | conditions
                .fields()
                .fold(0, |mask, field| mask | field.bit())
    }

    /// Whether a stored row's own fields match. Its block is checked apart,
    /// once the block is known.
    pub(crate) fn matches_transaction(&self, row: &RowRef) -> bool {
        self.conditions
            .transaction
            .all_hold(|field, allowed| transaction_field_matches(row, field, allowed))
    }

    /// `block` is looked up only for a handler with a condition on it.
    fn matches_block<'a>(&self, block: impl FnOnce() -> Option<RowRef<'a>>) -> bool {
        let conditions = &self.conditions.block;
        conditions.is_empty()
            || block().is_some_and(|row| {
                conditions.all_hold(|field, allowed| {
                    row.matches(field as usize, allowed, no_referenced_contract)
                })
            })
    }
}

/// A transaction handler's `where` compares with no contract's addresses.
fn no_referenced_contract(_: usize, _: &[u8]) -> bool {
    false
}

pub(crate) fn transaction_field_matches(
    row: &RowRef,
    field: EvmTransactionField,
    allowed: &AllowedValues,
) -> bool {
    if field == EvmTransactionField::TransactionIndex {
        return allowed.allow_bytes(&row.position().to_be_bytes(), no_referenced_contract);
    }
    row.matches(field as usize, allowed, no_referenced_contract)
}

/// A chain's transaction handlers, in registration order.
#[derive(Default)]
pub(crate) struct TransactionMatcher {
    registrations: Vec<TransactionHandlerRegistration>,
}

impl TransactionMatcher {
    pub(crate) fn new(registrations: Vec<TransactionHandlerRegistration>) -> Self {
        TransactionMatcher { registrations }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.registrations.is_empty()
    }

    pub(crate) fn registration(&self, index: u32) -> Option<&TransactionHandlerRegistration> {
        self.registrations.get(index as usize)
    }

    /// A query selecting any transaction handler fetches for all of them, as
    /// they share one partition.
    pub(crate) fn registrations(&self) -> &[TransactionHandlerRegistration] {
        &self.registrations
    }

    /// Calls `f` with the index of every registration the transaction belongs
    /// to, in order.
    pub(crate) fn for_each_match<'a>(
        &self,
        row: &RowRef,
        mut block: impl FnMut() -> Option<RowRef<'a>>,
        mut f: impl FnMut(u32),
    ) {
        for (index, registration) in (0u32..).zip(&self.registrations) {
            if registration.matches_transaction(row) && registration.matches_block(&mut block) {
                f(index);
            }
        }
    }

    /// Whether any handler may run on the transaction, its block unseen.
    pub(crate) fn may_match_any(&self, row: &RowRef) -> bool {
        self.registrations
            .iter()
            .any(|registration| registration.matches_transaction(row))
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use crate::ecosystems::evm::filterable_fields::parse_transaction_handler_conditions;

    /// A handler with the `where` a user would write, reading no field.
    pub(crate) fn handler_with(given: serde_json::Value) -> TransactionHandlerRegistration {
        TransactionHandlerRegistration {
            conditions: parse_transaction_handler_conditions(&given).unwrap(),
            transaction_fields_for_handler: 0,
            block_fields_for_handler: 0,
        }
    }
}
