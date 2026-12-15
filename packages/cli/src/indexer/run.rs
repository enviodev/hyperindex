//! `envio start` and `envio dev` once the command's own work is done: loads
//! the config, decides whether the run splits across processes, makes the
//! indexer and has JavaScript run the handlers on it, and says what the
//! process exits with.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use super::Indexer;
use super::config::{CommandFields, IndexerConfig, ProjectConfig};
use super::host::{Host, StartIndexerOptions, SuperviseOptions};
use super::startup::Purpose;
use super::supervisor;
use super::{MakeOptions, ServeOptions};
use crate::clock::ClockHandle;
use crate::executor::StartRun;

/// What a run that ended exits the process with. A run that keeps going, as
/// `envio dev` does once every chain is at its end block, never ends.
pub(crate) type ExitCode = i32;

const SUCCESS: ExitCode = 0;
const FAILURE: ExitCode = 1;

/// Starts the run `run` describes and settles once it has ended.
pub(crate) async fn start(run: StartRun, host: Host) -> napi::Result<ExitCode> {
    let StartRun {
        config: system,
        reset,
        is_dev,
        env,
        chains,
        project_flags,
    } = run;
    let project_root = system.parsed_project_paths.project_root.clone();
    // Handler files, the effect cache and the generated code are all found
    // from the project root.
    std::env::set_current_dir(&project_root).map_err(|error| {
        napi::Error::from_reason(format!(
            "Failed to enter the project directory {}: {error}",
            project_root.display()
        ))
    })?;
    // A split run's workers find the config the operator named from it.
    let config_path = system
        .parsed_project_paths
        .config_relative_to_root()
        .to_string_lossy()
        .into_owned();
    let env: Vec<(String, String)> = std::iter::once(("ENVIO_CONFIG".to_string(), config_path))
        .chain(env)
        .collect();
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
    let project_config = ProjectConfig::for_run(
        Arc::new(system),
        command,
        env.iter()
            .map(|(name, value)| (name.clone(), Some(value.clone())))
            .collect(),
    )?;
    let config = project_config.inner.clone();
    if !host.load(project_config).await? {
        return Ok(FAILURE);
    }
    match supervisor::plan_for_run(&config) {
        Some(workers) => Ok(exit_code(
            host.supervise(SuperviseOptions {
                workers,
                reset,
                env: env.into_iter().collect(),
            })
            .await?,
        )),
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

/// Makes the indexer of `config` the way a run serves it, on the stores the
/// environment names.
async fn make_indexer(
    config: Arc<IndexerConfig>,
    purpose: Purpose,
    reset: bool,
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
        serve: Some(ServeOptions {
            port: None,
            keep_process_alive: true,
            draws_progress: true,
        }),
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
async fn index(config: Arc<IndexerConfig>, reset: bool, host: &Host) -> napi::Result<ExitCode> {
    let made = make_indexer(config, Purpose::Index, reset, host);
    let checked = async {
        match host.type_check().await.map_err(Some)? {
            true => Ok(()),
            false => Err(None),
        }
    };
    let indexer = match tokio::try_join!(async { made.await.map_err(Some) }, checked) {
        Ok((indexer, ())) => indexer,
        Err(Some(error)) => return Err(error),
        // Logged by the check.
        Err(None) => return Ok(FAILURE),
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
