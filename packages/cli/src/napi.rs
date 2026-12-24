use crate::clap_definitions::CommandLineArgs;
use anyhow::Context;
use clap::{CommandFactory, FromArgMatches};
use napi::Env;

/// What tests read of the settings the environment gives a run, with no
/// config loaded: where logs go, how often chain metadata is written, the
/// Postgres port and the HyperSync token.
#[napi_derive::napi(namespace = "testing")]
pub(crate) fn environment() -> napi::Result<serde_json::Value> {
    let settings = crate::config_parsing::run_settings::RunSettings::from_process()
        .map_err(napi::Error::from_reason)?;
    let mut read = serde_json::json!({
        "logger": settings.logger,
        "chainMetadataIntervalMillis": settings.throttle.chain_metadata_interval_millis,
        "pgPort": settings.db.port,
    });
    if let Some(token) = settings.envio_api_token {
        read["envioApiToken"] = token.into();
    }
    Ok(read)
}

/// Puts the project's `.env` into `process.env`, under what the environment
/// already sets, as the process starts: the logger and the run's settings read
/// it, and so do handlers. The project is the directory `--directory` names in `args`,
/// or the working directory.
#[napi_derive::napi]
pub(crate) fn load_project_dotenv(env: Env, args: Vec<String>) -> napi::Result<()> {
    // A split run's worker inherits what its supervisor loaded.
    if crate::config_parsing::process_env::ProcessEnv::read()
        .internal_worker
        .is_some()
    {
        return Ok(());
    }
    let directory = CommandLineArgs::command()
        .try_get_matches_from(std::iter::once("envio".to_string()).chain(args))
        .ok()
        .and_then(|matches| CommandLineArgs::from_arg_matches(&matches).ok())
        .and_then(|command_line_args| command_line_args.project_paths.directory);
    put_dotenv_into_process(
        env,
        std::path::Path::new(directory.as_deref().unwrap_or(".")),
    )
}

/// Sets each variable the `.env` of `project_root` sets, and the environment
/// doesn't, in `process.env`: Node's own setter, which keeps its copy and the
/// process's in step.
pub(crate) fn put_dotenv_into_process(
    env: Env,
    project_root: &std::path::Path,
) -> napi::Result<()> {
    use napi::bindgen_prelude::{JsObjectValue, Object};
    let process: Object = env.get_global()?.get_named_property("process")?;
    let mut process_env: Object = process.get_named_property("env")?;
    for (name, value) in crate::config_parsing::project_env::dotenv_vars(project_root) {
        if !process_env.has_named_property(&name)? {
            process_env.set_named_property(&name, value)?;
        }
    }
    Ok(())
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

/// Runs the command `args` names. Settles with `null` once a command that
/// finishes in Rust is done, and with the exit code once a run that `host`
/// helped with has ended: `envio start` and `envio dev`. `host` is what
/// JavaScript does for a run: `CliHost.res` makes it.
#[napi_derive::napi(ts_return_type = "Promise<number | null>")]
pub(crate) fn run_cli<'env>(
    env: &'env napi::Env,
    args: Vec<String>,
    envio_package_dir: Option<String>,
    host: napi::bindgen_prelude::Object,
) -> napi::Result<napi::bindgen_prelude::PromiseRaw<'env, Option<i32>>> {
    let host = crate::indexer::host::Host::of(*env, &host)?;
    let internal_worker = crate::config_parsing::process_env::ProcessEnv::read().internal_worker;
    env.spawn_future(async move {
        // A split run's worker: its supervisor started it with no arguments.
        // A copy of the variable left in a shell comes with no channel, and
        // starts nothing.
        if let Some(json) = internal_worker
            && let Some(supervisor) = crate::indexer::worker::take_channel()
        {
            let settings = crate::indexer::supervisor::WorkerSettings::parse(&json).map_err(|error| {
                napi::Error::from_reason(format!(
                    "Invalid ENVIO_INTERNAL_WORKER, which `envio start` sets for the processes of a split run: {error}. Run `envio start` again; to run a command yourself, unset ENVIO_INTERNAL_WORKER."
                ))
            })?;
            return crate::indexer::worker::run(settings, supervisor, host)
                .await
                .map(Some);
        }
        let mut full_args = vec!["envio".to_string()];
        full_args.extend(args);

        let matches = match CommandLineArgs::command()
            .version(crate::config_parsing::indexer_config::VERSION)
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

        let run = crate::executor::execute(command_line_args, envio_package_dir.as_deref())
            .await
            .map_err(|e| napi::Error::from_reason(format!("{e:#}")))?;

        match run {
            None => Ok(None),
            Some(crate::executor::HostWork::Run(run)) => {
                crate::indexer::run::start(*run, host).await.map(Some)
            }
            Some(crate::executor::HostWork::Migrate(migration)) => {
                crate::indexer::run::migrate(*migration, &host).await?;
                Ok(None)
            }
        }
    })
}
