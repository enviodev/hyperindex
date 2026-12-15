use crate::clap_definitions::CommandLineArgs;
use anyhow::Context;
use clap::{CommandFactory, FromArgMatches};

/// Every environment variable the indexer runtime uses, read and validated
/// once, as JSON in the shape of `IndexerEnv.t`: what a test reads with no
/// config loaded.
#[napi_derive::napi(namespace = "testing")]
pub(crate) fn indexer_env() -> napi::Result<String> {
    let env = crate::config_parsing::indexer_env::IndexerEnv::from_process()
        .map_err(napi::Error::from_reason)?;
    serde_json::to_string(&env)
        .map_err(|e| napi::Error::from_reason(format!("Failed serializing the environment: {e}")))
}

/// What a split run's supervisor told the process it forked
/// (`ENVIO_INTERNAL_WORKER`): unset in any other process.
#[napi_derive::napi]
pub(crate) fn internal_worker() -> napi::Result<Option<String>> {
    crate::config_parsing::indexer_env::IndexerEnv::from_process()
        .map(|env| env.internal_worker)
        .map_err(napi::Error::from_reason)
}

/// The environment a forked worker starts with: this process's, with
/// `overrides` set over it.
#[napi_derive::napi]
pub(crate) fn forked_environment(
    overrides: std::collections::HashMap<String, String>,
) -> std::collections::HashMap<String, String> {
    crate::config_parsing::process_env::forked_environment(overrides)
}

#[napi_derive::napi]
pub(crate) fn load_ts(path: String) -> napi::Result<String> {
    crate::ts_loader::load(std::path::Path::new(&path)).map_err(napi::Error::from_reason)
}

#[napi_derive::napi]
pub(crate) fn ts_check_handler_format(path: String) -> napi::Result<()> {
    crate::ts_loader::check_handler_format(std::path::Path::new(&path))
        .map_err(napi::Error::from_reason)
}

#[napi_derive::napi]
pub(crate) fn ts_resolve_candidates(specifier: String, parent_url: Option<String>) -> Vec<String> {
    crate::ts_loader::resolve_candidates(&specifier, parent_url.as_deref())
}

#[napi_derive::napi]
pub(crate) fn ts_not_found_candidates(
    code: String,
    url: Option<String>,
    message: String,
) -> Vec<String> {
    crate::ts_loader::not_found_candidates(&code, url.as_deref(), &message)
}

/// Returns a JSON-encoded `Command` for JS to dispatch, or `None` when
/// Rust has handled the command end-to-end (help/version, codegen, init,
/// stop, docker up/down). The Node process then exits with code 0.
#[napi_derive::napi]
pub(crate) async fn run_cli(
    args: Vec<String>,
    envio_package_dir: Option<String>,
) -> napi::Result<Option<String>> {
    let mut full_args = vec!["envio".to_string()];
    full_args.extend(args);

    let matches = match CommandLineArgs::command()
        .version(crate::config_parsing::system_config::VERSION)
        .try_get_matches_from(&full_args)
    {
        Ok(m) => m,
        Err(e) if !e.use_stderr() => {
            // Help / version: clap writes to stdout; nothing for JS to do.
            print!("{e}");
            return Ok(None);
        }
        Err(e) => return Err(napi::Error::from_reason(format!("{e}"))),
    };

    let command_line_args = CommandLineArgs::from_arg_matches(&matches)
        .context("Failed parsing command line arguments")
        .map_err(|e| napi::Error::from_reason(format!("{e:#}")))?;

    let command = crate::executor::execute(command_line_args, envio_package_dir.as_deref())
        .await
        .map_err(|e| napi::Error::from_reason(format!("{e:#}")))?;

    match command {
        None => Ok(None),
        Some(cmd) => serde_json::to_string(&cmd)
            .map(Some)
            .map_err(|e| napi::Error::from_reason(format!("Failed serializing command: {e}"))),
    }
}
