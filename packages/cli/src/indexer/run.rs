//! `envio start` and `envio dev` once the command's own work is done: loads
//! the config, decides whether the run splits across processes, makes the
//! indexer and has JavaScript run the handlers on it, and says what the
//! process exits with.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use napi::bindgen_prelude::{Function, JsObjectValue, Object, Unknown};

use super::Indexer;
use super::config::{CommandFields, RunConfig, RunConfigHandle};
use super::host::{Host, PlannedWorker, StartIndexerOptions};
use super::startup::Purpose;
use super::supervisor::{self, ForkSettings, Group, Outcome, WorkerFailed, worker_name};
use super::{MakeOptions, ServeOptions};
use crate::clock::ClockHandle;
use crate::config_parsing::run_settings::{ClickHouseSettings, RunSettings};
use crate::executor::{Migration, MigrationAction, StartRun};
use crate::logger::Level;
use crate::process_end::{EndingSignal, handle_signals};
use serde_json::json;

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
        is_dev,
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
    // A split run's workers find the config the operator named from it.
    let config_path = indexer_config
        .parsed_project_paths
        .config_relative_to_root()
        .to_string_lossy()
        .into_owned();
    let command = CommandFields {
        isolated_chains: (!chains.is_empty()).then(|| {
            chains
                .iter()
                .map(|&chain| i64::try_from(chain).unwrap_or(i64::MAX))
                .collect()
        }),
        is_dev: Some(is_dev),
        project_flags: Some(project_flags),
    };
    let mut env = RunSettings::from_process().map_err(napi::Error::from_reason)?;
    if let Some(click_house) = click_house {
        env.click_house = ClickHouseSettings {
            host: Some(click_house.host),
            username: Some(click_house.username),
            password: Some(click_house.password),
            database: Some(click_house.database),
            ..env.click_house
        };
    }
    let run_config = RunConfigHandle::for_run(Arc::new(indexer_config), command, env)?;
    let config = run_config.inner.clone();
    if !host.load(run_config).await? {
        return Ok(FAILURE);
    }
    match supervisor::plan_for_run(&config) {
        Some(workers) => supervise(config, &workers, Split { reset, config_path }, &host).await,
        None => index(config, reset, &host).await,
    }
}

fn exit_code(succeeded: bool) -> ExitCode {
    if succeeded { SUCCESS } else { FAILURE }
}

/// Where the indexer keeps its effect cache: under the project root, which
/// the run works from.
fn cache_dir() -> napi::Result<PathBuf> {
    std::env::current_dir()
        .map(|directory| directory.join(".envio").join("cache"))
        .map_err(|error| {
            napi::Error::from_reason(format!("Failed reading the working directory: {error}"))
        })
}

/// Runs `envio local db-migrate` on the process's logger.
pub(crate) async fn migrate(migration: Migration, host: &Host) -> napi::Result<()> {
    let Migration { config, action } = migration;
    let logger = host.logger.bind(vec![]);
    match action {
        MigrationAction::Up => super::migrate(&config, false, cache_dir()?, &logger).await,
        MigrationAction::Setup => super::migrate(&config, true, cache_dir()?, &logger).await,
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
        is_development_mode: config.host.is_dev,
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
                &[],
                HashMap::new(),
                logger,
                &ClockHandle::real(),
            )
        })
        .await??;
    started.await
}

/// Runs every chain in this process. The handlers are type-checked while
/// the storage is made ready, and a check that fails ends the run there.
async fn index(config: Arc<RunConfig>, reset: bool, host: &Host) -> napi::Result<ExitCode> {
    let Some(indexer) = make_checked(config, Purpose::Index, reset, host).await? else {
        return Ok(FAILURE);
    };
    let finished = host
        .start_indexer(
            indexer,
            StartIndexerOptions {
                hold_realtime: false,
            },
        )
        .await?;
    Ok(exit_code(finished))
}

/// The run's serving indexer, made while the host type-checks the handlers.
/// None once the check failed, which it has logged: the run ends there.
async fn make_checked(
    config: Arc<RunConfig>,
    purpose: Purpose,
    reset: bool,
    host: &Host,
) -> napi::Result<Option<Indexer>> {
    let serve = ServeOptions {
        port: None,
        keep_process_alive: true,
        draws_progress: true,
    };
    let made = make_indexer(config, purpose, reset, Some(serve), host);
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

/// What a split run needs beyond the config.
struct Split {
    reset: bool,
    /// Where the workers find the config, relative to the project root.
    config_path: String,
}

/// Runs the chains in `workers`' processes: creates the schema for every
/// chain, forks a worker per plan entry, and serves the run's metrics, console
/// and display from what they report. Settles once every worker has exited.
async fn supervise(
    config: Arc<RunConfig>,
    workers: &[PlannedWorker],
    split: Split,
    host: &Host,
) -> napi::Result<ExitCode> {
    // Every chain's state has to exist before a worker resumes it: an
    // isolated run refuses to initialize, precisely so it can't create rows
    // for its own chains and leave the chains it skipped with nothing to
    // resume. The handlers are checked here once, so the workers don't each
    // check the same handlers. The supervisor serves the run's metrics,
    // console and display from what its workers report.
    let Some(indexer) = make_checked(config.clone(), Purpose::Supervise, split.reset, host).await?
    else {
        return Ok(FAILURE);
    };
    let indexer = Arc::new(indexer);
    {
        let indexer = indexer.clone();
        host.on_js_thread(move |env| indexer.start_supervising(env))
            .await?;
    }
    // Its workers get the whole connection budget.
    indexer.storage()?.inner.close();

    let logger = host.logger.bind(vec![]);
    // The counts ride as fields rather than in the sentence: the connection
    // limit is the only setting that decides any of this, and a reader who
    // wants to change it has nothing else to go on.
    logger.log(
        Level::INFO,
        "Indexing will be split across multiple processes for faster and more reliable indexing.",
        &json!({
            "chains": config.startup.chains.len(),
            "processes": workers.len(),
            "maxConnections": config.settings.db.max_connections,
        }),
    );

    // Whichever signal asks the run to stop, the supervisor is the one that
    // stops the workers: an interrupt from the terminal reaches them too, but
    // they leave it to the supervisor.
    let (stop_sender, mut stop) = tokio::sync::mpsc::unbounded_channel();
    host.on_js_thread(move |env| {
        handle_signals(
            env,
            &[EndingSignal::Terminate, EndingSignal::Interrupt],
            move || {
                let _ = stop_sender.send(());
            },
        )
    })
    .await??;

    // Decided before the first fork: it is what makes a worker's output the
    // supervisor's to print.
    let draws_progress = config.settings.tui;
    let group = Group::fork(
        workers,
        &host.entry().await?,
        &ForkSettings {
            // A run that resumed with every chain already caught up owes
            // nobody a wait: its workers start realtime and there is no
            // barrier to open.
            hold_realtime: !indexer.is_realtime(),
            is_dev: config.host.is_dev,
            config_path: split.config_path,
            run_settings: config.settings.clone(),
            pipe_output: draws_progress,
        },
        &supervisor::print_output(),
        logger.clone(),
    )
    .map_err(|error| {
        napi::Error::from_reason(format!(
            "Failed to listen for the indexer's workers: {error}"
        ))
    })?;
    let outcome = group
        .run(
            |worker, snapshot| {
                if let Err(error) = indexer.add_worker_snapshot(worker_name(worker), snapshot) {
                    logger.log(
                        Level::ERROR,
                        "A worker's report couldn't be read.",
                        &json!({ "err": error.reason }),
                    );
                }
            },
            &mut stop,
        )
        .await;

    // The server and the signal listeners would keep this process up after
    // its last worker is gone, so the group's end has to end the process. A
    // display is the exception, as it is for a single process: it keeps the
    // final state on screen until a stop signal ends it.
    match outcome {
        Err(WorkerFailed) => {
            logger.log(Level::ERROR, WorkerFailed::MESSAGE, &json!({}));
            Ok(FAILURE)
        }
        Ok(Outcome::Stopped) => Ok(SUCCESS),
        Ok(Outcome::Finished) if !draws_progress => {
            logger.log(Level::INFO, "Exiting with success", &json!({}));
            Ok(SUCCESS)
        }
        Ok(Outcome::Finished) => {
            stop.recv().await;
            Ok(SUCCESS)
        }
    }
}
