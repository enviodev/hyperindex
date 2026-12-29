//! Borsh decoding of an instruction under each registration it matched, and
//! the logs each registration selected.

use crate::chain_buffer::matching::svm::SvmMatcher;
use crate::chain_buffer::selection::svm::Registration;
use crate::chain_buffer::tables::svm::{
    InstructionView, account_arguments, decode_path, instruction_logs,
};
use crate::chain_buffer::tables::table::RowRef;
use crate::chain_buffer::walk::Item;
use crate::js_value::JsTape;

/// The logs as a registration selected them: each of `kind` and `message`
/// it chose, absent ones left out.
fn logs_tape(logs: &[(String, String)], columns: &[&str]) -> JsTape {
    let want_kind = columns.contains(&"kind");
    let want_message = columns.contains(&"message");
    let mut tape = JsTape::new();
    tape.arr(logs.len());
    for (kind, message) in logs {
        tape.obj(2);
        tape.key("kind");
        if want_kind {
            tape.str(kind);
        } else {
            tape.undefined();
        }
        tape.key("message");
        if want_message {
            tape.str(message);
        } else {
            tape.undefined();
        }
    }
    tape
}

/// One item per matched registration `accepts` keeps, in registration order. An
/// instruction whose declared layout rejects the call's data gives none of its
/// registrations an item.
pub(crate) fn instruction_items(
    row: &RowRef,
    call: &InstructionView,
    matcher: &SvmMatcher,
    mut accepts: impl FnMut(&Registration) -> bool,
    items: &mut Vec<Item>,
) {
    let store = matcher.read_store();
    let mut accepted: Vec<(u32, Item)> = Vec::new();
    for (instruction, matched) in matcher.matches(call, &store) {
        let mut registrations = matched.filter(|it| accepts(it)).peekable();
        if registrations.peek().is_none() {
            continue;
        }
        let args = match &instruction.args {
            None => None,
            Some(schema) => match schema.decode(call.data) {
                None => continue,
                args => args,
            },
        };
        for registration in registrations {
            let logs = (!registration.log_columns.is_empty())
                .then(|| logs_tape(&instruction_logs(row), &registration.log_columns));
            let item = Item::Svm {
                slot: call.slot,
                transaction_index: call.transaction_index,
                path: decode_path(row.tiebreak()),
                registration: registration.index,
                program_id: call.program_id.to_string(),
                accounts: account_arguments(row),
                data: call.data.to_vec(),
                is_inner: call.is_inner,
                args: args.clone().filter(|_| registration.selects_args),
                logs,
            };
            accepted.push((registration.index, item));
        }
    }
    accepted.sort_unstable_by_key(|(registration, _)| *registration);
    items.extend(accepted.into_iter().map(|(_, item)| item));
}
