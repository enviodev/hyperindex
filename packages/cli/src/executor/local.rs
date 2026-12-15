use crate::{
    cli_args::clap_definitions::{DbMigrateSubcommands, LocalCommandTypes, LocalDockerSubcommands},
    config_parsing::{indexer_env::IndexerEnv, system_config::SystemConfig},
    docker_env,
    executor::{HostWork, Migration, MigrationAction},
    indexer::config::{CommandFields, IndexerConfig},
    project_paths::ParsedProjectPaths,
};
use anyhow::{Context, Result};
use std::sync::Arc;

pub(super) async fn run_local(
    local_commands: &LocalCommandTypes,
    project_paths: &ParsedProjectPaths,
    project_flags: &str,
) -> Result<Option<HostWork>> {
    let config =
        SystemConfig::parse_from_project_files(project_paths).context("Failed parsing config")?;

    match local_commands {
        LocalCommandTypes::Docker(subcommand) => match subcommand {
            LocalDockerSubcommands::Up => {
                // local docker up intentionally doesn't propagate indexer_env
                // since it doesn't spawn the indexer; callers are expected
                // to run `envio start`/`envio dev` afterwards, which will
                // compute the indexer_env fresh.
                docker_env::up(docker_env::UpOptions {
                    project_root: &config.parsed_project_paths.project_root,
                    clickhouse: config.storage.clickhouse.is_some(),
                })
                .await?;
                Ok(None)
            }
            LocalDockerSubcommands::Down => {
                docker_env::down().await?;
                Ok(None)
            }
        },
        LocalCommandTypes::DbMigrate(subcommand) => {
            let env = IndexerEnv::from_process().map_err(anyhow::Error::msg)?;
            let config = IndexerConfig::new(
                &config,
                &CommandFields {
                    project_flags: Some(project_flags.to_string()),
                    ..CommandFields::default()
                },
                Arc::new(env),
            )?;
            let action = match subcommand {
                DbMigrateSubcommands::Up => MigrationAction::Up,
                DbMigrateSubcommands::Setup => MigrationAction::Setup,
                DbMigrateSubcommands::Down => MigrationAction::Down,
            };
            Ok(Some(HostWork::Migrate(Migration { config, action })))
        }
    }
}
