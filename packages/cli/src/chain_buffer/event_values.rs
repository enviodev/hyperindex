//! What Rust keeps of an event it handed to JavaScript: the values a handler
//! makes ids of.

use super::walk::Item;
use crate::ecosystems::evm::registration::{EvmParams, ParamCell};

pub(crate) struct EventValues {
    registration: u32,
    src_address: String,
    params: Params,
}

enum Params {
    Evm(EvmParams),
    /// As text, none for a nested one.
    Fuel(Vec<Option<String>>),
}

impl EventValues {
    /// None for an item with no params to read.
    pub(crate) fn of(item: Item) -> Option<EventValues> {
        match item {
            Item::EvmLog {
                registration,
                src_address,
                params,
                ..
            } => Some(EventValues {
                registration,
                src_address,
                params: Params::Evm(params),
            }),
            Item::Fuel {
                registration,
                src_address,
                params,
                ..
            } => Some(EventValues {
                registration,
                src_address,
                params: Params::Fuel(params.field_texts()),
            }),
            Item::Svm { .. }
            | Item::Block { .. }
            | Item::Transaction { .. }
            | Item::Decoded { .. } => None,
        }
    }

    pub(crate) fn registration(&self) -> u32 {
        self.registration
    }

    pub(crate) fn src_address(&self) -> &str {
        &self.src_address
    }

    pub(crate) fn param_count(&self) -> usize {
        match &self.params {
            Params::Evm(params) => params.cells.len(),
            Params::Fuel(texts) => texts.len(),
        }
    }

    /// The param as JavaScript writes it into text. None for a boolean, an
    /// array or a tuple.
    pub(crate) fn param(&self, index: usize) -> Option<&str> {
        match &self.params {
            Params::Evm(params) => match params.cells.get(index)? {
                ParamCell::Text(text) => Some(text),
                ParamCell::Bool(_) | ParamCell::Tape(_) => None,
            },
            Params::Fuel(texts) => texts.get(index)?.as_deref(),
        }
    }

    #[cfg(test)]
    pub(crate) fn for_tests(registration: u32, src_address: &str, params: &[&str]) -> Self {
        EventValues {
            registration,
            src_address: src_address.to_owned(),
            params: Params::Fuel(params.iter().map(|&text| Some(text.to_owned())).collect()),
        }
    }
}
