//! The one module that reads the process environment, visible only to
//! `config_parsing`: everything the environment sets reaches the rest of the
//! crate as config, a `RunSettings`, a `ProcessEnv` or a `ProjectEnv`.
#![expect(
    clippy::disallowed_methods,
    reason = "the one module the environment is read in"
)]

use std::ffi::OsString;

/// The variable's value, when it is set and valid Unicode.
pub(super) fn var(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

pub(super) fn var_os(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}

pub(super) fn is_set(name: &str) -> bool {
    std::env::var_os(name).is_some()
}
