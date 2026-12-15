use crate::{
    commands,
    config_parsing::system_config::SystemConfig,
    docker_env,
    executor::StartRun,
    project_paths::ParsedProjectPaths,
    service_health::{self, EndpointHealth},
};
use anyhow::{Context, Result, anyhow};

pub(super) async fn run_dev(project_paths: ParsedProjectPaths, restart: bool) -> Result<StartRun> {
    let config =
        SystemConfig::parse_from_project_files(&project_paths).context("Failed parsing config")?;

    // Always regenerate before launching: the JS runtime does the
    // config-vs-DB compatibility check, so there's no separate file-based
    // codegen-staleness gate to maintain.
    commands::codegen::run_codegen(&config).context("Failed running codegen")?;

    let up_result = docker_env::up(docker_env::UpOptions {
        project_root: &config.parsed_project_paths.project_root,
        clickhouse: config.storage.clickhouse.is_some(),
    })
    .await
    .context("Failed starting Docker containers")?;

    if up_result.hasura_enabled {
        let hasura_health = service_health::fetch_hasura_healthz_with_retry().await;

        match hasura_health {
            EndpointHealth::Unhealthy(err_message) => {
                Err(anyhow!(err_message)).context("Failed to start hasura")?;
            }
            EndpointHealth::Healthy => {}
        }
    }

    // DB compatibility and migration decisions live in ReScript: the runtime
    // reads `envio_info`, compares against the current config, and either
    // reuses the existing schema, initializes a fresh one, or errors out on
    // incompatible changes. `restart` only forces a reset.
    Ok(StartRun {
        config,
        reset: restart,
        is_dev: true,
        env: up_result.indexer_env,
        chains: vec![],
        project_flags: String::new(),
    })
}
