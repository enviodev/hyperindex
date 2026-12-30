#![cfg_attr(
    test,
    expect(
        clippy::disallowed_methods,
        reason = "tests may sleep and time out on the real clock; the code they test may not"
    )
)]

mod addon_runtime;
mod address_store;
#[cfg(test)]
mod allocation_counter;
mod arrow_columns;
mod chain_buffer;
mod cli_args;
mod clock;
mod ecosystems;
mod entity_filter;
mod fetching;
#[cfg_attr(
    test,
    expect(
        dead_code,
        reason = "the addon registers its class; a test build has no registration"
    )
)]
mod indexer;
mod js_thread;
mod task_thread;
pub(crate) use cli_args::clap_definitions;
pub(crate) use cli_args::init_config;
mod codegen;
mod commands;
mod config_parsing;
mod constants;
mod docker_env;
mod engine;
mod executor;
mod heap_guard;
mod hex;
mod hypersync_http;
mod js_number;
mod js_value;
#[cfg(test)]
mod layers;
mod logger;
#[cfg_attr(
    test,
    expect(
        dead_code,
        reason = "the addon registers these; a test build has no registration"
    )
)]
mod napi;
#[cfg_attr(
    test,
    expect(
        dead_code,
        reason = "the addon registers it; a test build has no registration"
    )
)]
mod process_end;
mod process_resources;
mod project_paths;
mod registration_start_block;
mod running_batch;
mod scripts;
mod service_health;
mod sources;
mod storage;
mod template_dirs;
#[cfg(test)]
mod test_servers;
#[cfg(test)]
mod test_tls;
mod text_position;
mod ts_loader;
mod tui;
mod type_schema;
mod utils;

// The crate's whole Rust API: what `examples/script.rs` and
// `tests/hypersync_health.rs` link against. Everything else reaches its
// callers through `#[napi]`. `dead_code` cannot check an exported item or the
// methods of an exported type, so nothing joins this list without a caller
// outside the crate.
pub use config_parsing::hypersync_endpoints::all_hypersync_endpoints;
pub use executor::run_script_from_process_args;
pub use scripts::print_missing_networks::Diff;
