//! What one attempt at a request asks a source for, built from the request and
//! the chain's buffer for every source alike: the log selection, and how a
//! query reads the blocks table for the block handlers. A source translates it
//! to its wire format and nothing more.

use anyhow::Result;

use super::{FetchRequest, RequestSelection};
use crate::address_store::AddressSet;
use crate::chain_buffer::schedule::BlockQuery;
use crate::chain_buffer::selection::{evm, fuel, svm};
use crate::chain_buffer::{ChainBuffer, Registrations};

pub(crate) enum AskedLogs {
    Evm(evm::BuiltSelection),
    Fuel(fuel::BuiltSelection),
    Svm(svm::BuiltSelection),
}

pub(crate) struct Ask {
    pub(crate) from_block: i64,
    /// Inclusive: the request's own end, or the narrower one a refused
    /// attempt suggested. None asks for everything the source has.
    pub(crate) to_block: Option<i64>,
    pub(crate) logs: AskedLogs,
    pub(crate) event_registration_indexes: Vec<i64>,
    pub(crate) block_registration_indexes: Vec<i64>,
    pub(crate) transaction_registration_indexes: Vec<i64>,
    /// How a range read reads the blocks table, for the block handlers. A
    /// query selecting nothing else starts at the first block one needs and
    /// leaves out blocks none runs on; Fuel has no block handlers.
    pub(crate) block_query: Option<BlockQuery>,
}

impl Ask {
    pub(crate) fn evm_logs(&self) -> &evm::BuiltSelection {
        match &self.logs {
            AskedLogs::Evm(logs) => logs,
            _ => unreachable!("an EVM source is asked an EVM selection"),
        }
    }

    pub(crate) fn fuel_logs(&self) -> &fuel::BuiltSelection {
        match &self.logs {
            AskedLogs::Fuel(logs) => logs,
            _ => unreachable!("a Fuel source is asked a Fuel selection"),
        }
    }

    pub(crate) fn svm_logs(&self) -> &svm::BuiltSelection {
        match &self.logs {
            AskedLogs::Svm(logs) => logs,
            _ => unreachable!("an SVM source is asked an SVM selection"),
        }
    }

    /// The block read, for a source whose ecosystem has block handlers.
    pub(crate) fn block_query(&self) -> &BlockQuery {
        self.block_query
            .as_ref()
            .expect("an ecosystem with block handlers plans a block read")
    }
}

impl FetchRequest {
    /// The ask for one attempt ending at `to_block`.
    pub(crate) fn ask(
        &self,
        buffer: &ChainBuffer,
        to_block: Option<i64>,
        reorgable_from: Option<i64>,
    ) -> Result<Ask> {
        Ask::build(
            buffer,
            self.address_set(),
            self.selection(to_block),
            self.requested_from_block(),
            to_block,
            reorgable_from,
        )
    }
}

impl Ask {
    pub(crate) fn build(
        buffer: &ChainBuffer,
        address_set: &AddressSet,
        selection: RequestSelection,
        from_block: i64,
        to_block: Option<i64>,
        reorgable_from: Option<i64>,
    ) -> Result<Ask> {
        let shared = buffer.shared();
        let plan_block_read = |blocks_only: bool, holds: &dyn Fn(u64, u64) -> bool| {
            shared.schedule.plan(
                &selection.on_block_registration_indexes,
                from_block,
                to_block,
                blocks_only,
                reorgable_from,
                holds,
            )
        };
        let (logs, block_query) = match &shared.registrations {
            Registrations::Evm(evm) => {
                let blocks_only = selection.on_event_registration_indexes.is_empty()
                    && selection.on_transaction_registration_indexes.is_empty();
                (
                    AskedLogs::Evm(evm.selection.build(
                        &selection.on_event_registration_indexes,
                        address_set,
                        &selection.client_filtered,
                    )?),
                    Some(plan_block_read(blocks_only, &|block, mask| {
                        buffer.has_block_fields(block, mask)
                    })?),
                )
            }
            Registrations::Fuel(fuel) => (
                AskedLogs::Fuel(fuel.selection.build(
                    &selection.on_event_registration_indexes,
                    address_set,
                    &selection.client_filtered,
                )?),
                None,
            ),
            // A slot's block is never kept between pages, so the buffer holds
            // none of the fields a handler reads.
            Registrations::Svm(svm) => (
                AskedLogs::Svm(
                    svm.selection
                        .build(&selection.on_event_registration_indexes)?,
                ),
                Some(plan_block_read(
                    selection.on_event_registration_indexes.is_empty(),
                    &|_, _| false,
                )?),
            ),
        };
        Ok(Ask {
            from_block,
            to_block,
            logs,
            block_registration_indexes: selection.on_block_registration_indexes,
            event_registration_indexes: selection.on_event_registration_indexes,
            transaction_registration_indexes: selection.on_transaction_registration_indexes,
            block_query,
        })
    }
}
