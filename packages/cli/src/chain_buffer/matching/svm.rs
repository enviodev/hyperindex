//! A chain's SVM instruction registrations compiled once, and which of them a
//! fetched instruction belongs to. Like EVM matching it reads the address
//! store and nothing else.

use parking_lot::{RwLock, RwLockReadGuard};
use std::sync::Arc;

use anyhow::Result;

use super::{ContractRegisters, RowMatch};
use crate::address_store::{AddressStore, StoreInner};
use crate::chain_buffer::selection::svm::{
    Instruction, Registration, SelectedInstruction, SelectionBuilder,
};
use crate::chain_buffer::tables::svm::InstructionView;

pub(crate) struct SvmMatcher {
    /// Every config instruction with all of its registrations.
    instructions: Vec<SelectedInstruction>,
    pub(crate) contract_registers: ContractRegisters,
    store: Arc<RwLock<StoreInner>>,
}

impl SvmMatcher {
    pub(crate) fn new(
        selection: &SelectionBuilder,
        contract_registers: ContractRegisters,
        address_store: &AddressStore,
    ) -> Result<Self> {
        Ok(SvmMatcher {
            instructions: selection
                .build(&selection.registration_indexes())?
                .instructions,
            contract_registers,
            store: address_store.handle(),
        })
    }

    pub(crate) fn read_store(&self) -> RwLockReadGuard<'_, StoreInner> {
        self.store.read()
    }

    /// The registrations the call may belong to, by the config instruction they
    /// hang off, its joined rows aside. Several instructions can take one call:
    /// a program-wide one alongside a keyed one, or a 1-byte family alongside its
    /// 2-byte member.
    pub(crate) fn matches<'a>(
        &'a self,
        call: &'a InstructionView,
        store: &'a StoreInner,
    ) -> impl Iterator<Item = (&'a Instruction, impl Iterator<Item = &'a Registration>)> {
        self.instructions
            .iter()
            .filter(|selected| selected.instruction.matches(call))
            .map(move |selected| {
                let instruction = &*selected.instruction;
                let registrations = selected
                    .registrations
                    .iter()
                    .map(|registration| &**registration)
                    .filter(move |registration| {
                        registration.matches_scope(instruction, call, store)
                    });
                (instruction, registrations)
            })
    }

    pub(crate) fn classify(&self, call: &InstructionView, store: &StoreInner) -> RowMatch {
        let mut found = RowMatch::default();
        for registration in self.matches(call, store).flat_map(|(_, matched)| matched) {
            found.kept = true;
            found.registers |= self.contract_registers.has(registration.index);
        }
        found
    }
}
