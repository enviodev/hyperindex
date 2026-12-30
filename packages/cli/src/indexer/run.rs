//! `envio start` and `envio dev` once the command's own work is done: loads
//! the config, makes the indexer and has JavaScript run the handlers on it, and
//! says what the process exits with.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use napi::bindgen_prelude::{Function, JsObjectValue, Object, Unknown};

use super::Indexer;
use super::config::{RunConfig, RunConfigHandle};
use super::host::Host;
use super::startup::Purpose;
use super::{MakeOptions, ServeOptions};
use crate::clock::ClockHandle;
use crate::config_parsing::run_settings::ClickHouseSettings;
use crate::executor::{Migration, MigrationAction, StartRun};

/// What a run that ended exits the process with. A run that keeps going, as
/// `envio dev` does once every chain is at its end block, never ends.
pub(crate) type ExitCode = i32;

pub(crate) const SUCCESS: ExitCode = 0;
pub(crate) const FAILURE: ExitCode = 1;

/// Starts the run `run` describes and settles once it has ended.
pub(crate) async fn start(run: StartRun, host: Host) -> napi::Result<ExitCode> {
    let StartRun {
        config: indexer_config,
        reset,
        command,
        click_house,
        chains,
        project_flags,
    } = run;
    let project_root = indexer_config.parsed_project_paths.project_root.clone();
    // Handler files, the effect cache and the generated code are all found
    // from the project root. Node caches its working directory and only its
    // own `process.chdir` clears that cache, so the change goes through it.
    let directory = project_root.to_string_lossy().into_owned();
    host.on_js_thread(move |env| -> napi::Result<()> {
        let process: Object = env.get_global()?.get_named_property("process")?;
        let chdir: Function<String, Unknown> = process.get_named_property("chdir")?;
        chdir.apply(process, directory)?;
        Ok(())
    })
    .await?
    .map_err(|error| {
        napi::Error::from_reason(format!(
            "Failed to enter the project directory {}: {error}",
            project_root.display()
        ))
    })?;
    let run_config = RunConfigHandle::for_run(Arc::new(indexer_config), |settings| {
        settings.command = command;
        settings.isolated_chains = (!chains.is_empty()).then(|| {
            chains
                .iter()
                .map(|&chain| i64::try_from(chain).unwrap_or(i64::MAX))
                .collect()
        });
        settings.project_flags = project_flags;
        // `envio dev`'s own ClickHouse, which the environment may not name.
        if let Some(click_house) = click_house {
            settings.click_house = ClickHouseSettings {
                host: Some(click_house.host),
                username: Some(click_house.username),
                password: Some(click_house.password),
                database: Some(click_house.database),
                ..settings.click_house.clone()
            };
        }
    })?;
    let config = run_config.inner.clone();
    if !host.load(run_config).await? {
        return Ok(FAILURE);
    }
    let Some(indexer) = make_checked(config, reset, &host).await? else {
        return Ok(FAILURE);
    };
    let finished = host.start_indexer(indexer).await?;
    Ok(if finished { SUCCESS } else { FAILURE })
}

/// Where a project keeps its effect cache.
pub(crate) fn cache_dir_of(project_root: &std::path::Path) -> PathBuf {
    project_root.join(".envio").join("cache")
}

/// The effect cache of the project a run works from: a run enters its
/// project root before it starts.
fn cache_dir() -> napi::Result<PathBuf> {
    std::env::current_dir()
        .map(|directory| cache_dir_of(&directory))
        .map_err(|error| {
            napi::Error::from_reason(format!("Failed reading the working directory: {error}"))
        })
}

/// Runs `envio local db-migrate` on the process's logger.
pub(crate) async fn migrate(migration: Migration, host: &Host) -> napi::Result<()> {
    let Migration {
        config,
        action,
        cache_dir,
    } = migration;
    let logger = host.logger.bind(vec![]);
    match action {
        MigrationAction::Up => super::migrate(&config, false, cache_dir, &logger).await,
        MigrationAction::Setup => super::migrate(&config, true, cache_dir, &logger).await,
        MigrationAction::Down => super::drop_schema(&config, &logger).await,
    }
    .map_err(napi::Error::from_reason)
}

/// Makes the indexer of `config` the way a run serves it, on the stores the
/// environment names.
pub(crate) async fn make_indexer(
    config: Arc<RunConfig>,
    purpose: Purpose,
    reset: bool,
    serve: Option<ServeOptions>,
    host: &Host,
) -> napi::Result<Indexer> {
    let logger = host.logger.bind(vec![]);
    let options = MakeOptions {
        purpose,
        storage: None,
        reset,
        head_retry: None,
        cache_dir: cache_dir()?.to_string_lossy().into_owned(),
        source_timing: None,
        serve,
    };
    let started = host
        .on_js_thread(move |env| {
            Indexer::prepare(
                env,
                config,
                options,
                HashMap::new(),
                logger,
                &ClockHandle::real(),
            )
        })
        .await??;
    started.await
}

/// The run's serving indexer, made while the host type-checks the handlers. A
/// check that fails ends the run there: None, and the host has logged it.
async fn make_checked(
    config: Arc<RunConfig>,
    reset: bool,
    host: &Host,
) -> napi::Result<Option<Indexer>> {
    let serve = ServeOptions {
        port: None,
        keep_process_alive: true,
        draws_progress: true,
    };
    let made = make_indexer(config, Purpose::Index, reset, Some(serve), host);
    let checked = async {
        match host.type_check().await.map_err(Some)? {
            true => Ok(()),
            false => Err(None),
        }
    };
    match tokio::try_join!(async { made.await.map_err(Some) }, checked) {
        Ok((indexer, ())) => Ok(Some(indexer)),
        Err(Some(error)) => Err(error),
        Err(None) => Ok(None),
    }
}
