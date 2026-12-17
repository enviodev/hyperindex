use crate::config_parsing::run_settings::RunCommand;
use crate::{
    commands,
    config_parsing::indexer_config::IndexerConfig,
    docker_env,
    executor::StartRun,
    project_paths::ParsedProjectPaths,
    service_health::{self, EndpointHealth},
};
use anyhow::{Context, Result, anyhow};

pub(super) async fn run_dev(
    project_paths: ParsedProjectPaths,
    restart: bool,
    project_flags: &str,
) -> Result<StartRun> {
    let config =
        IndexerConfig::parse_from_project_files(&project_paths).context("Failed parsing config")?;

    // Always regenerate before launching: the run compares the config with
    // the database itself (`indexer/resume_plan.rs`), so there's no separate
    // file-based codegen-staleness gate to maintain.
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

    // Whether the existing schema is resumed, built afresh or refused is the
    // run's decision (`indexer/resume_plan.rs`). `restart` only forces a reset.
    Ok(StartRun {
        config,
        reset: restart,
        command: RunCommand::Dev,
        click_house: up_result.click_house,
        chains: vec![],
        project_flags: project_flags.to_string(),
    })
}
